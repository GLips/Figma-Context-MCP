import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("~/telemetry/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/telemetry/index.js")>();
  return {
    ...actual,
    captureGetFigmaDataCall: vi.fn(),
  };
});

vi.mock("~/services/get-figma-data.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/services/get-figma-data.js")>();
  return {
    ...actual,
    getFigmaData: vi.fn(),
  };
});

import { getFigmaDataTool } from "~/mcp/tools/get-figma-data-tool.js";
import { getFigmaData as runGetFigmaData } from "~/services/get-figma-data.js";
import type { ToolExtra } from "~/mcp/progress.js";

// get_figma_data had no test of its own: every existing test either exercises
// the extractors/transformers it calls into, or (path-validation.test.ts)
// the *other* tool, download_figma_images.

const stubFigmaService = {} as unknown as Parameters<typeof getFigmaDataTool.handler>[1];

const stubExtra = {
  sendNotification: () => Promise.resolve(),
  signal: AbortSignal.timeout(30_000),
} as unknown as ToolExtra;

const fakeResult = {
  formatted: "formatted design data",
  metrics: { simplifiedNodeCount: 3 },
} as unknown as Awaited<ReturnType<typeof runGetFigmaData>>;

async function callTool(params: Record<string, unknown>) {
  return getFigmaDataTool.handler(
    params as any,
    stubFigmaService,
    "yaml",
    "stdio",
    "api_key",
    undefined,
    stubExtra,
  );
}

describe("get_figma_data tool handler", () => {
  beforeEach(() => {
    vi.mocked(runGetFigmaData).mockReset();
  });

  it("rejects a non-alphanumeric fileKey before calling the Figma service", async () => {
    const result = await callTool({ fileKey: "abc/123" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/alphanumeric/i);
    expect(runGetFigmaData).not.toHaveBeenCalled();
  });

  it("rejects a malformed nodeId before calling the Figma service", async () => {
    const result = await callTool({ fileKey: "abc123", nodeId: "not-a-node-id" });

    expect(result.isError).toBe(true);
    expect(runGetFigmaData).not.toHaveBeenCalled();
  });

  it("converts a dash-separated nodeId to the colon form before calling the service", async () => {
    vi.mocked(runGetFigmaData).mockResolvedValue(fakeResult);

    await callTool({ fileKey: "abc123", nodeId: "1-2" });

    expect(runGetFigmaData).toHaveBeenCalledOnce();
    const [, input] = vi.mocked(runGetFigmaData).mock.calls[0];
    expect(input.nodeId).toBe("1:2");
  });

  it("returns the formatted result as text content on success", async () => {
    vi.mocked(runGetFigmaData).mockResolvedValue(fakeResult);

    const result = await callTool({ fileKey: "abc123" });

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "formatted design data" }]);
  });

  it("returns isError with the failure message when the service rejects", async () => {
    vi.mocked(runGetFigmaData).mockRejectedValue(new Error("Figma API is down"));

    const result = await callTool({ fileKey: "abc123" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Error fetching file: Figma API is down");
  });
});
