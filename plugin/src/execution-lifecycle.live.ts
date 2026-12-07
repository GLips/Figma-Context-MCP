/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What a run's reply carries about the nodes real Figma made: which values are live nodes, and which
// warnings reach the agent. The plugin host can't run inside the plugin, so `endOfRun` and the wire
// helpers repeat its steps at the end of a run (run-executor.ts executeCode), in its order.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as flcm from "./preamble/runtime.js";
import { installIdleFlcmHost } from "./preamble/test-support/paste-back.js";
import { formatFailureForAgent } from "./preamble/flcm-error.js";
import { projectForEgress, projectResultForEgress } from "./preamble/egress.js";
import { mutationQueueIdle } from "./preamble/mutation-lock.js";
import { settleCanvasConditions } from "./preamble/canvas-conditions.js";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./preamble/warnings.js";
import { isFigmaNodeByLookup, resolveWireSnapshot, serializeForWire, snapshotForWire } from "./serialize.js";
import { createThreadPacer } from "./thread-pacer.js";

const isFigmaNode = isFigmaNodeByLookup((id) => figma.getNodeByIdAsync(id));
const pace = () => createThreadPacer({ isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) });
const returnedOverWire = async (value: unknown): Promise<any> => {
  const replyPace = pace();
  return serializeForWire(await projectResultForEgress(value, replyPace), isFigmaNode, "result", replyPace);
};
/** A console.log of `args`, taken as it is logged; resolve it with `loggedOverWire`. */
const logged = (...args: unknown[]) => snapshotForWire(projectForEgress(args, "console"), isFigmaNode);
const loggedOverWire = async (line: ReturnType<typeof logged>): Promise<any[]> => (await resolveWireSnapshot(line, "console")) as any[];

/** The reply once the code returned `returned`: queued verbs drained, canvas settled, then the result and the summary. */
async function endOfRun(returned: unknown): Promise<{ result?: any; failure?: string; summary: string[] }> {
  await mutationQueueIdle();
  settleCanvasConditions();
  const reply: { result?: any; failure?: string } = {};
  try {
    reply.result = await returnedOverWire(returned);
  } catch (err) {
    reply.failure = formatFailureForAgent(err);
  }
  return { ...reply, summary: warnings.summary() };
}

before(() => installIdleFlcmHost());
// Each run evaluates a fresh preamble, so it starts with no warnings.
beforeEach(() => warnings.discardFrom(EMPTY_WARNING_CHECKPOINT));

test("two calls reorder and re-append a stored tree while preserving live ids", async () => {
  // The session keeps plain data, so each later call works from a copy of the handle.
  const stored = (handle: unknown): any => JSON.parse(JSON.stringify(handle));
  const root = await flcm.render({ type: "FRAME", width: 300, height: 300 });
  const before = stored(await flcm.append(root, {
    type: "FRAME", width: 200, height: 200, children: [{ type: "TEXT", text: "First" }, { type: "TEXT", text: "Second" }],
  } as never));
  const screen = stored(before);
  screen.children.unshift(screen.children.pop());
  const after = stored(await flcm.append(root.id, screen));
  assert.equal(after.id, before.id);
  const expected = [before.children[1].id, before.children[0].id];
  assert.deepEqual(after.children.map((n: any) => n.id), expected);
  const live = (await figma.getNodeByIdAsync(before.id)) as FrameNode;
  assert.deepEqual(live.children.map((n) => n.id), expected);
  const promoted = stored(await flcm.component(after));
  assert.equal(((await flcm.get(promoted)).node as any).id, promoted.id);
});

test("a live node is told apart from node-shaped data by Figma's own identity, returned or logged", async () => {
  const card = figma.createFrame();
  card.name = "Card";
  await assert.rejects(returnedOverWire({ card }), (err) =>
    /"Card" .* at return value\.card: your code returned a live Figma node/.test(formatFailureForAgent(err)));
  const meta = { step: 1 };
  const line = logged(card, meta);
  meta.step = 2;
  const nodeShaped = { id: card.id, type: "FRAME", removed: false, name: "mine" };
  assert.deepEqual(await returnedOverWire(nodeShaped), nodeShaped);
  assert.deepEqual(await loggedOverWire(line), [{ id: card.id, name: "Card", type: "FRAME" }, { step: 1 }]);
});

test("the frame a component replaced is a node named by its id: collapsed when logged, refused when returned", async () => {
  const old = figma.createFrame();
  old.name = "Old";
  figma.createComponentFromNode(old);
  assert.deepEqual(await loggedOverWire(logged(old)), [{ id: old.id, removed: true }]);
  await assert.rejects(returnedOverWire({ old }), (err) =>
    /removed node \(id "[^"]+"\) at return value\.old: your code returned a live Figma node/.test(formatFailureForAgent(err)));
});

test("page.new returns without navigating, so a switch Figma would hold never starts", async () => {
  const here = figma.currentPage;
  const made = await flcm.page.new("templates (live test)");
  await flcm.append(made.created.id, { type: "FRAME" });
  assert.equal(figma.currentPage, here);
  assert.equal(made.currentPage.id, here.id);
  const templates = (await figma.getNodeByIdAsync(made.created.id)) as PageNode;
  await templates.loadAsync();
  assert.equal(templates.children.length, 1);
});

test("node warnings follow extracted children, reads and measures; only unseen records reach the summary", async () => {
  const r = await flcm.render({ type: "FRAME", width: 100, height: 100, children: [
    { type: "VECTOR", d: "M15 18 L9 12 L15 6", width: 24, height: 24 },
    { type: "VECTOR", d: "M0 0 L8 0 L0 8 Z", width: 20 },
  ] } as never);
  const line = logged(r.children![0]);
  const reply = await endOfRun({ own: { id: r.children![1].id }, first: await flcm.measure(r.children![0]) });
  assert.deepEqual(Array.from(reply.result.first.warnings, (w: any) => [w.prop, w.authored, w.realized]), [["width", 24, 6], ["height", 24, 12]]);
  const [loggedChild] = await loggedOverWire(line);
  assert.equal(loggedChild.warnings.length, 2);
  assert.equal(reply.summary.length, 1);
  assert.ok(reply.summary[0].includes(r.children![1].id) && reply.summary[0].includes("asked for 20"), reply.summary[0]);
});

test("full get projections retain node warnings through SVG collapse", async () => {
  const r = await flcm.render({ type: "VECTOR", d: "M0 0 L8 0 L0 8 Z", width: 24 } as never);
  const reply = await endOfRun(await flcm.get(r));
  assert.equal(reply.result.node.type, "IMAGE-SVG");
  assert.equal(reply.result.node.warnings[0].realized, 8);
  assert.equal(reply.summary.length, 0);
});

test("a warning after an earlier echo is still reported, and diagnostics do not persist into the next run", async () => {
  const r = await flcm.render({ type: "FRAME", width: 100, height: 100, layout: { mode: "row" } } as never);
  logged(r);
  await flcm.edit(r, { width: 50, minWidth: 80 } as never);
  const reply = await endOfRun(undefined);
  // live-unverified: Figma holds a fixed-width auto-layout frame at its minWidth when resized below it.
  assert.ok(reply.summary.some((line) => line.includes("asked for 50, Figma made it 80")), reply.summary.join("\n"));
  warnings.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const next = await endOfRun(await flcm.get(r.id));
  assert.equal(next.result.node.warnings, undefined);
  assert.equal(next.summary.length, 0);
});

test("failed serialization does not suppress warnings", async () => {
  const r = await flcm.render({ type: "VECTOR", d: "M0 0 L8 0 L0 8 Z", width: 24 } as never);
  const cyclic: Record<string, unknown> = { r };
  cyclic.self = cyclic;
  const reply = await endOfRun(cyclic);
  assert.match(reply.failure!, /contains itself \(a cycle\)/);
  assert.equal(reply.summary.length, 1);
});

test("an overflow rides on its container's handle, and leaves the summary once echoed", async () => {
  const reply = await endOfRun(await flcm.render({ type: "FRAME", name: "Header", width: 100, height: 100,
    children: [{ type: "RECTANGLE", name: "Scrim", width: 200, height: 100 }] } as never));
  assert.match(reply.result.warnings[0].message, /"Scrim" overflows .*"Header" by 100px on x; the parent does not clip/);
  assert.equal(reply.result.children[0].warnings, undefined);
  assert.equal(reply.summary.length, 0);
});

test("a raw figma.* fix after the last verb clears the condition at the run's end", async () => {
  const r = await flcm.render({ type: "FRAME", name: "Header", width: 100, height: 100,
    children: [{ type: "RECTANGLE", name: "Scrim", width: 200, height: 100 }] } as never);
  ((await figma.getNodeByIdAsync(r.id)) as FrameNode).resize(300, 100);
  const reply = await endOfRun(r.id);
  assert.equal(reply.summary.length, 0);
});

test("a returned handle carries the warnings of the canvas the run left, after an unawaited fix lands", async () => {
  const r = await flcm.render({ type: "FRAME", name: "Header", width: 100, height: 100,
    children: [{ type: "RECTANGLE", name: "Scrim", width: 200, height: 100 }] } as never);
  void flcm.edit(r, { width: 300 } as never);
  const reply = await endOfRun(r);
  assert.equal(reply.result.warnings, undefined);
  assert.equal(reply.summary.length, 0);
});
