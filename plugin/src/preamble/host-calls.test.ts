/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { awaitNative, type FlcmHost, type RunCancelCause } from "./host.js";
import { agentFigma } from "./agent-figma.js";

const globals = globalThis as typeof globalThis & { __flcmHost?: FlcmHost; figma?: unknown };

/** A host whose cancel listeners can be counted and fired. */
function cancellableHost(events: string[] = []) {
  const listeners = new Set<(cause: RunCancelCause) => void>();
  let next = 0;
  const host: FlcmHost = {
    getSession: (initialize) => initialize(),
    callServer: async () => ({}),
    runCancellation: () => null,
    isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
    callStarted: (operation) => (events.push(`start:${operation}`), ++next),
    callSettled: (token) => void events.push(`settled:${token}`),
    onCancelled: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { host, listeners, cancel: (cause: RunCancelCause) => { for (const listener of [...listeners]) listener(cause); } };
}

test("a native await is pending from its start until Figma settles it, and keeps its outcome", async () => {
  const events: string[] = [];
  globals.__flcmHost = cancellableHost(events).host;
  try {
    let resolve!: (value: number) => void;
    const pending = awaitNative("figma.setCurrentPageAsync", () => new Promise<number>(r => { resolve = r; }));
    assert.deepEqual(events, ["start:figma.setCurrentPageAsync"]);
    resolve(42);
    assert.equal(await pending, 42);
    assert.deepEqual(events, ["start:figma.setCurrentPageAsync", "settled:1"]);
    const failure = new Error("native rejection");
    await assert.rejects(awaitNative("figma.loadFontAsync", async () => { throw failure; }), e => e === failure);
    assert.equal(events.at(-1), "settled:2");
  } finally { delete globals.__flcmHost; }
});

test("a Figma call that never returns is abandoned when the run is cancelled, naming the call", async () => {
  const { host, cancel } = cancellableHost();
  globals.__flcmHost = host;
  try {
    const stuck = awaitNative("figma.loadFontAsync", () => new Promise<never>(() => {}));
    globals.figma = { loadFontAsync: () => new Promise<never>(() => {}) };
    const stuckRaw = agentFigma().loadFontAsync({ family: "Inter", style: "Regular" });
    cancel("server");
    for (const call of [stuck, stuckRaw]) {
      await assert.rejects(call, /^FlcmError: figma\.loadFontAsync was still pending when the server cancelled this run, so the run stops here\.$/);
    }
  } finally { delete globals.__flcmHost; delete globals.figma; }
});

test("settled Figma calls leave no cancel listener behind", async () => {
  const { host, listeners } = cancellableHost();
  globals.__flcmHost = host;
  globals.figma = { loadFontAsync: async () => {} };
  try {
    const agent = agentFigma();
    for (let call = 0; call < 1_000; call++) {
      await agent.loadFontAsync({ family: "Inter", style: "Regular" });
      await awaitNative("figma.listAvailableFontsAsync", async () => []);
    }
    assert.equal(listeners.size, 0);
  } finally { delete globals.__flcmHost; delete globals.figma; }
});

test("the agent's raw font loads make one Figma call per font, reported, with Figma's own outcome", async () => {
  const events: string[] = [];
  globals.__flcmHost = cancellableHost(events).host;
  const calls: string[] = [];
  const failure = new Error("font not available");
  let failNext = true;
  globals.figma = {
    loadFontAsync: async (font: FontName) => {
      calls.push(`${font.family} ${font.style}`);
      if (font.family === "Missing" && failNext) { failNext = false; throw failure; }
    },
  };
  try {
    const agent = agentFigma();
    const fonts = [{ family: "Inter", style: "Regular" }, { family: "Inter", style: "Bold" }, { family: "Roboto", style: "Regular" }];
    // The incident's loop: each node's font, one at a time, then the same again all at once.
    for (let node = 0; node < 30; node++) assert.equal(await agent.loadFontAsync({ ...fonts[node % 3] }), undefined);
    await Promise.all(fonts.flatMap(font => [agent.loadFontAsync(font), agent.loadFontAsync({ ...font })]));
    assert.deepEqual(calls, ["Inter Regular", "Inter Bold", "Roboto Regular"]);
    assert.deepEqual(events.filter(e => e.startsWith("start:")), Array(3).fill("start:figma.loadFontAsync"));

    // A failed load rejects with Figma's error and is tried again next time.
    await assert.rejects(agent.loadFontAsync({ family: "Missing", style: "Regular" }), e => e === failure);
    await agent.loadFontAsync({ family: "Missing", style: "Regular" });
    assert.deepEqual(calls.slice(3), ["Missing Regular", "Missing Regular"]);
  } finally { delete globals.__flcmHost; delete globals.figma; }
});
