import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { startHttpServer, stopHttpServer } from "~/server.js";
import { resolveFigmaApiBaseUrl, UsageError } from "~/config.js";

const figmaFileResponse = {
  name: "Base URL Test File",
  lastModified: "2026-01-01T00:00:00Z",
  thumbnailUrl: "",
  version: "1",
  document: {
    id: "0:0",
    name: "Document",
    type: "DOCUMENT",
    children: [{ id: "1:1", name: "Page", type: "CANVAS", visible: true, children: [] }],
  },
  components: {},
  componentSets: {},
  schemaVersion: 0,
  styles: {},
};

const serverAuth = { figmaApiKey: "server-key", figmaOAuthToken: "", useOAuth: false };

describe("Figma API base URL", () => {
  let client: Client | undefined;
  let httpServer: Server | undefined;
  let upstreamUrls: string[];

  beforeEach(() => {
    upstreamUrls = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        // Let the MCP client reach the local test server; answer everything
        // else as if it were the Figma API, recording where it was sent.
        if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
        upstreamUrls.push(url);
        return Response.json(figmaFileResponse);
      }),
    );
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    if (httpServer) {
      await stopHttpServer();
      httpServer = undefined;
    }
    vi.unstubAllGlobals();
  });

  async function callGetFigmaData(figmaApiBaseUrl?: string) {
    httpServer = await startHttpServer("127.0.0.1", 0, serverAuth, { figmaApiBaseUrl });
    const port = (httpServer.address() as AddressInfo).port;
    client = new Client({ name: "figma-api-base-url-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)),
    );
    return client.request(
      {
        method: "tools/call",
        params: { name: "get_figma_data", arguments: { fileKey: "abc123" } },
      },
      CallToolResultSchema,
    );
  }

  it("calls the public Figma API when no base URL is configured", async () => {
    const result = await callGetFigmaData();

    expect(result.isError).toBeUndefined();
    expect(upstreamUrls).toEqual(["https://api.figma.com/v1/files/abc123"]);
  });

  it("sends Figma API calls to the configured base URL, without a doubled slash", async () => {
    const result = await callGetFigmaData("http://figma-proxy.internal/figma/v1/");

    expect(result.isError).toBeUndefined();
    expect(upstreamUrls).toEqual(["http://figma-proxy.internal/figma/v1/files/abc123"]);
  });
});

describe("resolveFigmaApiBaseUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads FIGMA_API_BASE_URL when no flag is given", () => {
    vi.stubEnv("FIGMA_API_BASE_URL", "http://figma-proxy.internal/figma/v1");
    expect(resolveFigmaApiBaseUrl(undefined)).toEqual({
      value: "http://figma-proxy.internal/figma/v1",
      source: "env",
    });
  });

  it("prefers the flag over FIGMA_API_BASE_URL", () => {
    vi.stubEnv("FIGMA_API_BASE_URL", "http://from-env.internal/v1");
    expect(resolveFigmaApiBaseUrl("http://from-flag.internal/v1").value).toBe(
      "http://from-flag.internal/v1",
    );
  });

  it("rejects a value that is not a URL, naming the setting that supplied it", () => {
    vi.stubEnv("FIGMA_API_BASE_URL", "figma-proxy.internal/v1");
    expect(() => resolveFigmaApiBaseUrl(undefined)).toThrow(UsageError);
    expect(() => resolveFigmaApiBaseUrl(undefined)).toThrow(/FIGMA_API_BASE_URL/);
  });

  it("rejects a non-http(s) URL", () => {
    expect(() => resolveFigmaApiBaseUrl("ftp://figma-proxy.internal/v1")).toThrow(
      /--figma-api-base-url/,
    );
  });
});
