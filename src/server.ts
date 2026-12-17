import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { enableLogging, Logger } from "./utils/logger.js";
import { withRequestSecrets } from "./utils/request-secrets.js";
import {
  listenLocalHttpServer,
  isLoopbackBindHost,
  type LocalListenerPolicy,
} from "./utils/local-listener.js";
import { installFigmaProxyDispatcher } from "./utils/figma-proxy-dispatcher.js";
import { createServer, type CreateServerOptions } from "./mcp/index.js";
import { startPluginBridge } from "./commercial/plugin-bridge/index.js";
import {
  codeModeExtension,
  type CodeModeCallerContext,
} from "./commercial/tools/code-mode-tools.js";
import { commentReplyExtension } from "./commercial/tools/reply-to-figma-comment-tool.js";
import { requireGlobalCredential, type ServerConfig } from "./config.js";
import { installFigmaApiBaseUrl, type FigmaCredential } from "./services/figma.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import * as telemetry from "./telemetry/index.js";
import { exitProcessAfterFlush } from "./process-exit.js";

let httpServer: Server | null = null;
// Set across the bind's await, so a second start can't slip past the running check meanwhile.
let httpServerStarting = false;

type ActiveConnection = {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
};
const activeConnections = new Set<ActiveConnection>();

/**
 * Start the MCP server in either stdio or HTTP mode.
 */
export async function startServer(config: ServerConfig): Promise<void> {
  enableLogging({ http: !config.isStdioMode });
  // Stdio has no per-request credential channel, so the server is unusable
  // without something resolved at startup. Fail fast BEFORE any side effects
  // (proxy install, telemetry init).
  const credential = config.isStdioMode
    ? requireGlobalCredential(config.credential)
    : config.credential;

  installFigmaProxyDispatcher(config.proxy);
  installFigmaApiBaseUrl(config.figmaApiBaseUrl);

  const telemetryEnabled = telemetry.initTelemetry({
    enabled: config.telemetryEnabled,
    redactFromTelemetry: credential ? [credential.token] : [],
  });

  if (telemetryEnabled) {
    // stderr (not Logger.log) because in HTTP mode Logger.log writes to stdout,
    // and in stdio mode stdout is reserved for MCP protocol messages. stderr
    // is safe in both modes.
    process.stderr.write(
      "Usage telemetry enabled. Disable: FRAMELINK_TELEMETRY=off or DO_NOT_TRACK=1\n",
    );
  }

  // The WS relay to the Figma plugin always starts with the server, both transports: the plugin's
  // relay (ui.ts) holds a persistent socket open whenever the plugin runs in Figma, and its connection is
  // what advertises the code-mode tools. One loopback port from the block; negligible when unused.
  const pluginBridge = startPluginBridge({
    assetRoot: config.assetRoot,
    framelinkApiUrl: config.framelinkApiUrl,
    acceptUploads: true,
  });

  const serverOptions: CreateServerOptions<CodeModeCallerContext> = {
    transport: config.isStdioMode ? "stdio" : "http",
    outputFormat: config.outputFormat,
    skipImageDownloads: config.skipImageDownloads,
    telemetry: telemetryEnabled,
    extensions: [
      codeModeExtension(pluginBridge, { codeMode: config.codeMode }),
      commentReplyExtension(),
    ],
  };
  // Everything this machine's operator may spend. Only a caller proven to be the operator gets it.
  const operator: CodeModeCallerContext = {
    credential,
    imageDir: config.imageDir,
    plugin: pluginBridge,
  };

  if (config.isStdioMode) {
    // MCP clients spawn stdio servers with whatever cwd they were started in,
    // which is rarely the user's project root. Warn so a missing --image-dir
    // doesn't silently send images to e.g. the client's install directory.
    // Gated on !skipImageDownloads — without the download tool the warning
    // is misleading.
    if (config.configSources.imageDir === "default" && !config.skipImageDownloads) {
      process.stderr.write(
        `Warning: --image-dir not set; download_figma_images will save under the server's cwd (${config.imageDir}). ` +
          `MCP clients often launch the server outside your project root — set IMAGE_DIR or pass --image-dir to make this explicit.\n`,
      );
    }
    // The asset root is a READ boundary — it decides which of the user's files flcm.image can place
    // into a cloud-synced Figma document, and which scripts scriptPath can run. An MCP client picks the cwd, so a defaulted root may be a
    // directory the user never chose to expose. Warn unconditionally (unlike --image-dir's warning):
    // the code-mode tools can latch on later in the process, so "no plugin yet" proves nothing.
    if (config.configSources.assetRoot === "default") {
      process.stderr.write(
        `Warning: --asset-root not set; flcm.image local file paths and figma_execute_code scriptPaths resolve under the server's cwd (${config.assetRoot}). ` +
          `MCP clients often launch the server outside your project root — set FRAMELINK_ASSET_ROOT or pass --asset-root to choose the boundary deliberately.\n`,
      );
    }
    // A stdio client is a child process of the operator's own MCP client: the operator by definition.
    const server = createServer(operator, serverOptions);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    registerShutdownHandlers(pluginBridge.stop);
  } else {
    console.log(`Initializing Figma MCP Server in HTTP mode on ${config.host}:${config.port}...`);
    await startHttpServer(config.host, config.port, operator, serverOptions);

    registerShutdownHandlers(pluginBridge.stop, async () => {
      Logger.log("Shutting down server...");
      await stopHttpServer();
      Logger.log("Server shutdown complete");
    });
  }
}

/**
 * Register SIGINT + SIGTERM handlers that stop the plugin relay, run mode-specific cleanup and then
 * flush telemetry before exiting. MCP hosts commonly send SIGTERM, so both
 * signals must be handled in both transport modes.
 *
 * Idempotent: if both signals fire (or a signal fires twice) the second
 * invocation is ignored so we never double-shutdown.
 */
function registerShutdownHandlers(
  stopPluginBridge: () => void,
  onShutdown: () => Promise<void> = async () => {},
): void {
  let shuttingDown = false;
  const handle = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // onShutdown may throw (e.g. stopHttpServer failures); try/finally so the
    // process still exits.
    try {
      // First: every run in flight, attached or detached, settles as a closed link settles it (a
      // Write charged if it may have run). The charge is saved synchronously, a microtask after
      // this, so it lands before the exit's awaits finish.
      stopPluginBridge();
      await onShutdown();
    } finally {
      await exitProcessAfterFlush(0);
    }
  };
  process.on("SIGINT", handle);
  process.on("SIGTERM", handle);
}

export async function startHttpServer(
  host: string,
  port: number,
  /** What the operator may spend: granted whole to every caller of a loopback bind, to none otherwise. */
  operator: CodeModeCallerContext,
  serverOptions: Omit<CreateServerOptions<CodeModeCallerContext>, "transport">,
): Promise<Server> {
  if (httpServer || httpServerStarting) {
    throw new Error("HTTP server is already running");
  }
  enableLogging({ http: true });

  // No supported MCP client runs in a browser, so any Origin — `null` included — is a web page trying
  // to drive the tools. The exact media type closes the CORS-safelisted `text/plain` route around it.
  const loopback = isLoopbackBindHost(host);
  const policy: LocalListenerPolicy = {
    browsers: "refuse",
    checkHost: loopback,
    postMediaType: "application/json",
    refusalBody: (message) => ({
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    }),
  };
  if (!loopback) {
    Logger.log(
      `Listening on ${host}, a network address: each request must bring its own Figma token, ` +
        `and download_figma_images and the Figma plugin tools are refused. The Host header isn't ` +
        `checked against DNS rebinding, so anything that can reach this address can read Figma ` +
        `with its own token.`,
    );
  }

  const app = express();
  app.use(express.json());

  const handlePost = async (req: Request, res: Response) => {
    Logger.log("Received StreamableHTTP request");
    const requestKey = getRequestApiKey(req);
    const requestBearerToken = getRequestBearerToken(req);
    const caller = requestCallerContext(
      loopback,
      operator,
      requestCredential(requestKey, requestBearerToken),
    );
    if (!caller) {
      res.status(401).json({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message:
            `This server listens on a network address, so every request must bring its own Figma ` +
            `token: send X-Figma-Token: <personal access token> or Authorization: Bearer <OAuth token>.`,
        },
        id: null,
      });
      return;
    }
    const requestSecrets = [requestKey, requestBearerToken].filter(
      (secret): secret is string => !!secret,
    );

    // Request-level credentials are not known to telemetry's init-time
    // redaction list, so make them available only for this request scope.
    await withRequestSecrets(requestSecrets, async () => {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const mcpServer = createServer(caller, { ...serverOptions, transport: "http" });
      const conn: ActiveConnection = { transport, server: mcpServer };
      activeConnections.add(conn);
      res.on("close", () => {
        activeConnections.delete(conn);
        transport.close();
        mcpServer.close();
      });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
      Logger.log("StreamableHTTP request handled");
    });
  };

  const handleMethodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").send("Method Not Allowed");
  };

  // Mount stateless StreamableHTTP on both /mcp and /sse.
  // Serving StreamableHTTP at /sse lets existing client configs keep working —
  // modern MCP clients probe with a POST before falling back to SSE.
  for (const path of ["/mcp", "/sse"]) {
    app.post(path, handlePost);
    app.get(path, handleMethodNotAllowed);
    app.delete(path, handleMethodNotAllowed);
  }

  // Express 5 forwards rejected promises from async handlers here.
  // Return a JSON-RPC error instead of Express's default HTML 500.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    Logger.log("Unhandled error:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: ErrorCode.InternalError, message: "Internal server error" },
        id: null,
      });
    }
  });

  httpServerStarting = true;
  try {
    httpServer = await listenLocalHttpServer(policy, app, { port, host });
  } finally {
    httpServerStarting = false;
  }
  // The bound port, not the requested one: `--port 0` lets the OS choose.
  const boundPort = (httpServer.address() as AddressInfo).port;
  Logger.log(`HTTP server listening on port ${boundPort}`);
  Logger.log(`StreamableHTTP endpoint available at http://${host}:${boundPort}/mcp`);
  Logger.log(
    `StreamableHTTP endpoint available at http://${host}:${boundPort}/sse (backward compat)`,
  );
  return httpServer;
}

/**
 * One HTTP request's caller context, or null to refuse it. A loopback bind is reachable only from
 * this machine, so its caller is the operator, who may still send a token to override their own. Any
 * other bind can be reached by anyone, so a caller gets only what it brought: its own token.
 */
function requestCallerContext(
  loopback: boolean,
  operator: CodeModeCallerContext,
  credential: FigmaCredential | undefined,
): CodeModeCallerContext | null {
  if (loopback) return { ...operator, credential: credential ?? operator.credential };
  if (!credential) return null;
  return { credential, imageDir: null, plugin: null };
}

/** A request's own credential: `X-Figma-Token` wins over `Authorization: Bearer`. */
function requestCredential(
  requestKey: string | undefined,
  requestBearerToken: string | undefined,
): FigmaCredential | undefined {
  if (requestKey) return { kind: "pat", token: requestKey };
  if (requestBearerToken) return { kind: "oauth", token: requestBearerToken };
  return undefined;
}

function getRequestApiKey(req: Request): string | undefined {
  const value = req.headers["x-figma-token"];
  if (Array.isArray(value)) return value[0]?.trim() || undefined;
  return value?.trim() || undefined;
}

function getRequestBearerToken(req: Request): string | undefined {
  const value = req.headers.authorization;
  const header = Array.isArray(value) ? value[0] : value;
  const match = header?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}

export async function stopHttpServer(): Promise<void> {
  if (!httpServer) {
    throw new Error("HTTP server is not running");
  }

  // Gracefully close all active MCP connections before tearing down the server
  for (const conn of activeConnections) {
    await conn.transport.close();
    await conn.server.close();
  }
  activeConnections.clear();

  return new Promise((resolve, reject) => {
    httpServer!.close((err) => {
      httpServer = null;
      if (err) reject(err);
      else resolve();
    });
    httpServer!.closeAllConnections();
  });
}
