import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpServer, stopHttpServer } from "../server.js";
import type { AddressInfo } from "net";
import { request } from "http";
import type { FigmaCredential } from "../services/figma.js";
import { spawn, type ChildProcess } from "child_process";

const dummyAuth: FigmaCredential = { kind: "pat", token: "test-key-not-used" };

describe("StreamableHTTP transport", () => {
  let port: number;

  beforeAll(async () => {
    const httpServer = await startHttpServer(
      "127.0.0.1",
      0,
      { credential: dummyAuth, imageDir: null, plugin: null },
      {},
    );
    port = (httpServer.address() as AddressInfo).port;
  }, 15_000);

  afterAll(async () => {
    try {
      await stopHttpServer();
    } catch {
      // Server may not have started
    }
  });

  it("connects, initializes, and lists tools via /mcp", async () => {
    const client = new Client({ name: "test-streamable", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    await client.connect(transport);

    const { tools } = await client.listTools();
    const toolNames = tools.map((t) => t.name);

    expect(toolNames).toContain("get_figma_data");
    expect(toolNames).toContain("download_figma_images");

    await client.close();
  }, 15_000);

  it("connects, initializes, and lists tools via /sse (backward compat)", async () => {
    const client = new Client({ name: "test-sse-compat", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/sse`));

    await client.connect(transport);

    const { tools } = await client.listTools();
    const toolNames = tools.map((t) => t.name);

    expect(toolNames).toContain("get_figma_data");
    expect(toolNames).toContain("download_figma_images");

    await client.close();
  }, 15_000);

  it("responses contain no mcp-session-id header", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
        id: 1,
      }),
    });
    expect(res.headers.get("mcp-session-id")).toBeNull();
  }, 15_000);
});

describe("Method not allowed", () => {
  let port: number;

  beforeAll(async () => {
    const httpServer = await startHttpServer(
      "127.0.0.1",
      0,
      { credential: dummyAuth, imageDir: null, plugin: null },
      {},
    );
    port = (httpServer.address() as AddressInfo).port;
  }, 15_000);

  afterAll(async () => {
    try {
      await stopHttpServer();
    } catch {
      // Server may not have started
    }
  });

  it("GET /mcp returns 405", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "GET" });
    expect(res.status).toBe(405);
  });

  it("DELETE /mcp returns 405", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "DELETE" });
    expect(res.status).toBe(405);
  });

  it("GET /sse returns 405", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/sse`, { method: "GET" });
    expect(res.status).toBe(405);
  });

  it("DELETE /sse returns 405", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/sse`, { method: "DELETE" });
    expect(res.status).toBe(405);
  });
});

describe("Browser requests", () => {
  let port: number;
  const listTools = JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 });

  beforeAll(async () => {
    const httpServer = await startHttpServer(
      "127.0.0.1",
      0,
      { credential: dummyAuth, imageDir: null, plugin: null },
      {},
    );
    port = (httpServer.address() as AddressInfo).port;
  }, 15_000);

  afterAll(async () => {
    await stopHttpServer();
  });

  // The cross-site request a page can send without a preflight: a CORS-safelisted content type whose
  // parameter smuggles in the string `application/json`.
  it.each([
    ["/mcp", "https://evil.example"],
    ["/mcp", "null"],
    ["/sse", "https://evil.example"],
    ["/sse", "null"],
  ])("POST %s with Origin %s is refused", async (path, origin) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "text/plain; charset=application/json",
        Accept: "application/json, text/event-stream",
      },
      body: listTools,
    });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("get_figma_data");
  });

  it("refuses a POST whose media type only mentions application/json", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain; charset=application/json",
        Accept: "application/json, text/event-stream",
      },
      body: listTools,
    });
    expect(res.status).toBe(415);
  });

  it("refuses a Host that doesn't name this loopback port (DNS rebinding)", async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "/mcp",
          headers: { Host: `rebound.example:${port}`, "Content-Type": "application/json" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end(listTools);
    });
    expect(status).toBe(403);
  });
});

describe("Multi-client test", () => {
  let port: number;

  beforeAll(async () => {
    const httpServer = await startHttpServer(
      "127.0.0.1",
      0,
      { credential: dummyAuth, imageDir: null, plugin: null },
      {},
    );
    port = (httpServer.address() as AddressInfo).port;
  }, 15_000);

  afterAll(async () => {
    try {
      await stopHttpServer();
    } catch {
      // Server may not have started
    }
  });

  it("multiple StreamableHTTP clients work concurrently", async () => {
    const clientA = new Client({ name: "test-a", version: "1.0.0" });
    const transportA = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    const clientB = new Client({ name: "test-b", version: "1.0.0" });
    const transportB = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/sse`));

    await Promise.all([clientA.connect(transportA), clientB.connect(transportB)]);

    const [toolsA, toolsB] = await Promise.all([clientA.listTools(), clientB.listTools()]);

    expect(toolsA.tools.map((t) => t.name)).toContain("get_figma_data");
    expect(toolsB.tools.map((t) => t.name)).toContain("get_figma_data");

    await Promise.all([clientA.close(), clientB.close()]);
  }, 15_000);
});

describe("Server lifecycle", () => {
  it("starts and listens on assigned port", async () => {
    const httpServer = await startHttpServer(
      "127.0.0.1",
      0,
      { credential: dummyAuth, imageDir: null, plugin: null },
      {},
    );
    const port = (httpServer.address() as AddressInfo).port;

    expect(port).toBeGreaterThan(0);

    await stopHttpServer();
  }, 15_000);

  it("stopHttpServer shuts down cleanly without hanging", async () => {
    await startHttpServer(
      "127.0.0.1",
      0,
      { credential: dummyAuth, imageDir: null, plugin: null },
      {},
    );

    const timeout = new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), 5_000).unref(),
    );
    const result = await Promise.race([stopHttpServer().then(() => "stopped" as const), timeout]);

    expect(result).toBe("stopped");
  }, 15_000);
});

describe("Process-level HTTP startup", () => {
  let child: ChildProcess;

  afterEach(() => {
    if (child?.pid && !child.killed) {
      child.kill("SIGTERM");
    }
  });

  /**
   * Spawn bin.ts on an OS-chosen port and resolve with the port it logs once listening. A fixed
   * port collides when several worktrees run the suite at once.
   */
  function spawnAndWaitForReady(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      child = spawn("tsx", ["src/bin.ts", `--figma-api-key=test-key`, `--port=0`], {
        stdio: ["pipe", "pipe", "pipe"],
      });

      const timeout = setTimeout(() => {
        reject(new Error("Server did not become ready within 15 seconds"));
      }, 15_000);

      // Logger writes to stdout in HTTP mode and stderr otherwise; the config block logs to
      // stdout via console.log. Watch both streams to catch the "listening" message regardless.
      const onData = (chunk: Buffer) => {
        const listening = /HTTP server listening on port (\d+)/.exec(chunk.toString());
        if (listening) {
          clearTimeout(timeout);
          resolve(Number(listening[1]));
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);

      child.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });

      child.on("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Process exited unexpectedly with code ${code}`));
      });
    });
  }

  it("starts HTTP server and accepts MCP initialize request", async () => {
    const port = await spawnAndWaitForReady();
    expect(port).toBeGreaterThan(0);

    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
        id: 1,
      }),
    });

    expect(res.ok).toBe(true);
    const text = await res.text();
    expect(text).toContain("serverInfo");
  }, 30_000);
});
