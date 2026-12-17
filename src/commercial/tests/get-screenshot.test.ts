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
import type { ServerRequest } from "@framelink/plugin/protocol";
import type { PluginBridge } from "~/commercial/plugin-bridge/bridge.js";
import type { PluginBridgeRuntime } from "~/commercial/plugin-bridge/index.js";
import type { WriteMeter } from "~/commercial/entitlement/write-meter.js";
import { targetedTestCall, linkedTestResolution } from "./fixtures/write-access.js";

// get_screenshot is a run of flcm.screenshot: these pin what it sends and how the run's PNG comes back.
function connectedServer() {
  const request = vi.fn().mockImplementation(async () => ({
    type: "EXECUTE_CODE_RESULT",
    resultJson: JSON.stringify({ screenshot: 1, width: 40, height: 40 }),
    console: [],
    errors: null,
    documentChanged: false,
    images: ["AQ=="],
  }));
  const bridge = {
    submitRun: request,
    targetCall: targetedTestCall,
    resolveLink: linkedTestResolution,
  } as unknown as PluginBridge;
  const runtime: PluginBridgeRuntime = {
    bridge,
    // A screenshot only looks, so it must never ask for the Write allowance.
    writeMeter: {
      authorize: () => Promise.reject(new Error("a screenshot asked for the Write allowance")),
    } as unknown as WriteMeter,
    readSavedScript: () => Promise.reject(new Error("no saved scripts in this test")),
    readAssetFile: () => Promise.reject(new Error("no local images in this test")),
    pluginPresence: () => "connected",
    onFirstConnect: () => {},
  };
  const server = createServer(
    { credential: { kind: "pat", token: "test-key" }, imageDir: process.cwd(), plugin: runtime },
    { transport: "stdio", extensions: [codeModeExtension(runtime, { codeMode: false })] },
  );
  const client = new Client({ name: "get-screenshot-test-client", version: "1.0.0" });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const ready = Promise.all([client.connect(clientT), server.connect(serverT)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    await ready;
    return client.request(
      { method: "tools/call", params: { name, arguments: args } },
      CallToolResultSchema,
    );
  };
  const sent = () =>
    request.mock.calls[0]?.[1] as Extract<ServerRequest, { type: "EXECUTE_CODE" }> | undefined;
  return { call, request, sent, close: () => Promise.all([client.close(), server.close()]) };
}

describe("get_screenshot", () => {
  it("runs flcm.screenshot on the node, outside the Write allowance, and answers with its PNG", async () => {
    const { call, sent, close } = connectedServer();
    try {
      const result = await call("get_screenshot", {
        intent: "Test run",
        nodeId: "1:2",
        context: true,
        margin: 0,
      });
      // A node id travels as { id }, so flcm never reads it as a key.
      expect(sent()?.code).toBe(
        'return await flcm.screenshot({"id":"1:2"}, {"context":true,"margin":0});',
      );
      expect(result.content.map((part) => part.type)).toEqual(["text", "image"]);
      expect(result.content[1]).toEqual({ type: "image", data: "AQ==", mimeType: "image/png" });
      expect(result.structuredContent).toMatchObject({ status: "completed", screenshots: 1 });
    } finally {
      await close();
    }
  });

  it("a key with no session starts a fresh one and names it, so the agent can keep working there", async () => {
    const { call, sent, close } = connectedServer();
    try {
      const result = await call("get_screenshot", { intent: "Test run", key: "card" });
      expect(sent()?.code).toBe('return await flcm.screenshot("card", {});');
      expect(sent()?.session).toMatchObject({ create: true });
      const handle = sent()!.session.handle;
      expect(result.content[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining(`Session: ${handle}`),
      });
      expect(result.structuredContent).toMatchObject({ session: handle });
    } finally {
      await close();
    }
  });

  it.each([
    [{}, /needs a target.*page's id as nodeId/],
    [{ nodeId: "1:2", key: "card" }, /ambiguous/],
  ])("names one target, or is refused retryably without a run: %j", async (target, message) => {
    const { call, request, close } = connectedServer();
    try {
      const result = await call("get_screenshot", { intent: "Test run", ...target });
      expect(result.isError).toBeFalsy();
      expect(JSON.stringify(result.content)).toMatch(message);
      expect(request).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });
});
