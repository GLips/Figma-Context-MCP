/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { codeModeExtension } from "~/commercial/tools/code-mode-tools.js";
import { createServer } from "~/mcp/index.js";
import type { PluginBridge } from "~/commercial/plugin-bridge/bridge.js";
import type { PluginBridgeRuntime } from "~/commercial/plugin-bridge/index.js";
import {
  createTestWriteAccess,
  targetedTestCall,
  linkedTestResolution,
  TEST_DOCUMENT,
  TEST_PLUGIN_LINK,
} from "./fixtures/write-access.js";

/**
 * The point of these tests is the SDK parse seam, not our string formatting — so they drive a real
 * Client/Server pair over InMemoryTransport. Anything less (calling the handler directly) would pass
 * even if the SDK silently stripped the bad key on the way in, which is the exact bug this closes.
 */
function connectedServer(
  request = vi.fn().mockImplementation(async (_link: unknown, _payload: { type: string }) => ({
    image: "iVBORw0KGgo=",
  })),
) {
  const bridge = {
    submitRun: request,
    // A plugin is on the wire in these tests, so the disconnect reply never fires.
    targetCall: targetedTestCall,
    resolveLink: linkedTestResolution,
  } as unknown as PluginBridge;
  const runtime: PluginBridgeRuntime = {
    bridge,
    writeMeter: createTestWriteAccess().writeMeter,
    readSavedScript: () => Promise.reject(new Error("no saved scripts in this test")),
    readAssetFile: () => Promise.reject(new Error("no local images in this test")),
    pluginPresence: () => "connected",
    onFirstConnect: () => {},
  };
  const server = createServer(
    { credential: { kind: "pat", token: "test-key" }, imageDir: process.cwd(), plugin: runtime },
    { transport: "stdio", extensions: [codeModeExtension(runtime, { codeMode: false })] },
  );
  const client = new Client({ name: "fail-loud-test-client", version: "1.0.0" });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const ready = Promise.all([client.connect(clientT), server.connect(serverT)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    await ready;
    return client.request(
      { method: "tools/call", params: { name, arguments: args } },
      CallToolResultSchema,
    );
  };
  return { call, request, close: () => Promise.all([client.close(), server.close()]) };
}

const textOf = (result: { content: unknown[] }) =>
  result.content.map((c) => (c as { text?: string }).text ?? "").join("\n");

describe("unknown MCP tool params fail loud", () => {
  it("names the bad key, suggests the real one, and does not run the call", async () => {
    const { call, request, close } = connectedServer();
    const result = await call("get_screenshot", { intent: "Test run", node_id: "1:2" });

    // Retryable, NOT terminal: an isError reply is what made the agent abandon node-targeting.
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('"node_id"');
    expect(textOf(result)).toContain('"nodeId"');
    expect(request).not.toHaveBeenCalled();
    await close();
  });

  it("still runs a call whose params are all known", async () => {
    const { call, request, close } = connectedServer();
    const result = await call("get_screenshot", { intent: "  Test run ", nodeId: "1:2", scale: 2 });

    expect(request).toHaveBeenCalledWith(
      TEST_PLUGIN_LINK,
      {
        type: "SCREENSHOT",
        intent: "Test run",
        documentId: TEST_DOCUMENT.documentId,
        capture: { nodeId: "1:2" },
        scale: 2,
      },
      expect.any(String),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    await close();
  });

  it("applies to every code-mode tool, not just get_screenshot", async () => {
    const { call, close } = connectedServer();
    const result = await call("get_flcm_reference", { section: ["props"] });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('"section"');
    // No near-miss suggestion here (singular/plural isn't a case/separator slip) — the listed valid
    // params carry the fix instead.
    expect(textOf(result)).toContain("Valid parameter: sections.");
    await close();
  });
});

describe("intent", () => {
  it.each([
    ["figma_execute_code", { code: "return 1" }, "intent is required"],
    ["figma_execute_code", { code: "return 1", intent: "   " }, "intent is blank"],
    ["get_screenshot", { intent: "Build the card\nthen delete the page" }, "line break"],
    ["get_screenshot", { intent: "x".repeat(81) }, "longer than 80 characters"],
  ])("%s refuses %j before sending anything, with how to fix it", async (tool, args, why) => {
    const { call, request, close } = connectedServer();
    const result = await call(tool, args);

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain(why);
    expect(textOf(result)).toContain("This call did not run");
    expect(request).not.toHaveBeenCalled();
    await close();
  });
});

describe("get_flcm_reference section ids", () => {
  it("answers a wrong section id with the valid list instead of an SDK validation error", async () => {
    const { call, close } = connectedServer();
    const result = await call("get_flcm_reference", { sections: ["mental-model", "prop"] });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("# flcm reference");
    expect(textOf(result)).toMatch(/Ignored unknown section: "prop"\. Valid: /);
    await close();
  });
});

describe("get_screenshot target and scale checks", () => {
  it("rejects two targets at once rather than picking one", async () => {
    const { call, request, close } = connectedServer();
    const result = await call("get_screenshot", { intent: "Test run", nodeId: "1:2", key: "card" });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toMatch(/ambiguous/i);
    expect(request).not.toHaveBeenCalled();
    await close();
  });

  it("rejects an out-of-range scale", async () => {
    const { call, request, close } = connectedServer();
    const result = await call("get_screenshot", { intent: "Test run", scale: 40 });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("40");
    expect(request).not.toHaveBeenCalled();
    await close();
  });
});
