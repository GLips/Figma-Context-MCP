/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What a plugin link must prove before it is driven, and what pairing may confirm.
import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { PROTOCOL_VERSION } from "@framelink/plugin/protocol";
import { PluginBridge } from "~/commercial/plugin-bridge/bridge.js";
import { LinkCredentialStore } from "~/commercial/plugin-bridge/link-credential.js";
import { figmaPluginDir } from "~/commercial/plugin-bridge/plugin-folder.js";
import { Logger } from "~/utils/logger.js";
import { connectFakePlugin, FakePluginSocket } from "./fixtures/fake-plugin-socket.js";
import { TEST_DOCUMENT, TEST_DOCUMENT_REPORT } from "./fixtures/write-access.js";

const bridges: PluginBridge[] = [];
function create(options: ConstructorParameters<typeof PluginBridge>[0] = {}) {
  const bridge = new PluginBridge(options);
  bridges.push(bridge);
  return bridge;
}
afterEach(async () => {
  for (const bridge of bridges.splice(0)) bridge.stop();
  vi.restoreAllMocks();
  await rm(figmaPluginDir(), { recursive: true, force: true });
});

it("an unpaired link is sent only the setup envelope, and nothing it sends is heard", async () => {
  const onGrantChanged = vi.fn();
  const capability = vi.fn();
  const bridge = create({
    events: { onGrantChanged },
    capabilities: new Map([["images.fetch", capability]]),
  });
  const socket = await connectFakePlugin(bridge, { paired: false });

  socket.receive({ type: "DOCUMENT_REPORTED", document: TEST_DOCUMENT_REPORT });
  socket.receive({
    type: "GRANT_CHANGED",
    project: "/p",
    documentId: TEST_DOCUMENT.documentId,
    granted: true,
  });
  socket.receive({
    type: "CHANNEL_REQUEST",
    id: "q",
    executionId: "r",
    capability: "images.fetch",
    payload: [],
  });
  await Promise.resolve();

  expect(await bridge.resolveLink()).toEqual({ kind: "unpaired" });
  expect(bridge.authenticatedLinks()).toEqual([]);
  expect(onGrantChanged).not.toHaveBeenCalled();
  expect(capability).not.toHaveBeenCalled();
  // resolveLink challenged it again; nothing else was sent, not even a channel refusal.
  expect(new Set(socket.frames.map((frame) => frame.type))).toEqual(new Set(["AUTHENTICATE"]));
});

/** Connect a plugin one protocol behind this server, and resolve its link. */
async function connectOlderPlugin() {
  vi.spyOn(Logger, "log").mockImplementation(() => {});
  const bridge = create();
  const socket = new FakePluginSocket(false, null);
  socket.onFrame = (frame) => {
    if (frame.type === "HELLO")
      socket.receive({ type: "HELLO_RESULT", id: frame.id, protocolVersion: PROTOCOL_VERSION - 1 });
  };
  bridge.accept(socket as unknown as WebSocket);
  return { bridge, socket, resolution: await bridge.resolveLink() };
}

it("an older plugin is told to close and reopen by HELLO alone and sent nothing else", async () => {
  await mkdir(figmaPluginDir(), { recursive: true });
  await writeFile(
    join(figmaPluginDir(), "version.json"),
    JSON.stringify({ version: "0.0.0", protocol: PROTOCOL_VERSION, build: "current" }),
  );
  const { bridge, socket, resolution } = await connectOlderPlugin();
  expect(resolution).toMatchObject({ kind: "incompatible" });
  expect(JSON.stringify(resolution)).toContain("has already updated the plugin's files");
  expect(socket.frames.map((frame) => frame.type)).toEqual(["HELLO"]);
  expect(await bridge.offerPairing()).toEqual({ kind: "none" });
});

it("an older plugin isn't told reopening helps while the plugin folder holds no matching build", async () => {
  const { resolution } = await connectOlderPlugin();
  expect(resolution).toMatchObject({ kind: "incompatible" });
  expect(JSON.stringify(resolution)).toContain("holds no plugin");
  expect(JSON.stringify(resolution)).not.toContain("has already updated");
});

it("a wrong proof closes the link", async () => {
  vi.spyOn(Logger, "log").mockImplementation(() => {});
  const bridge = create();
  const socket = new FakePluginSocket(true, { id: "wrong", secret: "guessed" });
  socket.onFrame = (frame) => {
    if (frame.type === "AUTHENTICATE")
      socket.receive({ type: "LINK_PROOF", id: frame.id, proof: "0".repeat(64), owner: null });
  };
  bridge.accept(socket as unknown as WebSocket);

  expect(await bridge.resolveLink()).toMatchObject({ kind: "disconnected" });
  expect(socket.readyState).toBe(3);
});

it("a credential file the server can't read blocks calls with the reason, until it is fixed", async () => {
  vi.spyOn(Logger, "log").mockImplementation(() => {});
  const dir = await mkdtemp(join(tmpdir(), "flcm-credential-"));
  const file = join(dir, "plugin-link-credential.json");
  await writeFile(file, "not json");
  const bridge = create({ linkCredentials: new LinkCredentialStore(dir) });
  bridge.accept(new FakePluginSocket(true, null) as unknown as WebSocket);

  const blocked = await bridge.resolveLink();
  expect(blocked).toMatchObject({ kind: "credential-unusable" });
  expect(JSON.stringify(blocked)).toContain("is malformed. Delete it and pair");

  await rm(file);
  expect(await bridge.resolveLink()).toEqual({ kind: "unpaired" });
  await rm(dir, { recursive: true });
});

it("a confirmation pairs only the link showing its code, once", async () => {
  const bridge = create();
  const shown = await connectFakePlugin(bridge, { paired: false });
  const other = await connectFakePlugin(bridge, { paired: false });

  const offer = await bridge.offerPairing();
  if (offer.kind !== "offered") throw new Error(offer.kind);
  const codeOf = (socket: FakePluginSocket) =>
    String(socket.frames.find((frame) => frame.type === "PAIRING_OFFER")?.code);
  expect(offer.attempts.map((attempt) => attempt.code).sort()).toEqual(
    [codeOf(shown), codeOf(other)].sort(),
  );

  const confirmed = await bridge.confirmPairing(codeOf(shown).toLowerCase().replace("-", " "));
  expect(confirmed).toMatchObject({ kind: "paired", link: { socket: shown } });
  expect(other.frames.some((frame) => frame.type === "PAIR_CONFIRMED")).toBe(false);
  expect(await bridge.resolveLink()).toMatchObject({ kind: "linked", links: [{ socket: shown }] });
  expect(await bridge.confirmPairing(codeOf(shown))).toEqual({ kind: "unknown-code" });
});
