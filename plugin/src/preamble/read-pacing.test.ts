/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A long read hands Figma its thread back (thread-pacer.ts), and a run cancelled while it is paused
// stops there. The mock stands in for Figma: a timer firing mid-read is what a repaint or a click
// would be, and a CANCEL arrives the same way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { get } from "./read.js";
import { edit } from "./edit.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";
import type { RunCancelCause } from "./host.js";
import { warnings } from "./warnings.js";
import { projectForEgress, projectResultForEgress } from "./egress.js";
import { serializeForWire } from "../serialize.js";
import { createThreadPacer } from "../thread-pacer.js";

// Enough nodes that the mock's read runs well past one stretch of work.
function buildLargeFrame(figma: any, cards = 600): string {
  const root = figma.createFrame();
  figma.currentPage.appendChild(root);
  for (let card = 0; card < cards; card++) {
    const frame = figma.createFrame();
    root.appendChild(frame);
    for (let leaf = 0; leaf < 9; leaf++) frame.appendChild(figma.createRectangle());
  }
  return root.id;
}

test("a long get lets other work run while it reads", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const id = buildLargeFrame(figma);
  let readDone = false;
  let ranMidRead = 0;
  const tick = (): void => {
    if (readDone) return;
    ranMidRead++;
    setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
  const { node } = await get(id);
  readDone = true;
  assert.equal(node.children?.length, 600);
  assert.ok(ranMidRead > 1, `a timer ran ${ranMidRead} time(s) during the read`);
});

test("a run cancelled while its read is paused ends the read there", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const listeners = new Set<(cause: RunCancelCause) => void>();
  let cancelled: RunCancelCause | null = null;
  Object.assign((globalThis as any).__flcmHost, {
    runCancellation: () => cancelled,
    onCancelled: (listener: (cause: RunCancelCause) => void) => {
      if (cancelled) listener(cancelled);
      else listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const id = buildLargeFrame(figma);
  // Delivered as a message is: at the first moment the read gives the thread back.
  setTimeout(() => {
    cancelled = "server";
    for (const listener of listeners) listener("server");
  }, 0);
  try {
    await assert.rejects(get(id), (error: any) => error.kind === "run-ended" && /flcm\.get/.test(error.message));
  } finally {
    installIdleFlcmHost();
  }
});

// The page's change listeners, fired by hand as Figma would deliver them: late, at a pause. A change
// made during a read arrives well into it, past Figma's ~100 ms delay (read-changes.ts).
const MID_READ_MS = 200;
function captureNodeChanges(figma: any): (changes: { id: string; node: unknown }[]) => void {
  const listeners = new Set<(event: unknown) => void>();
  figma.currentPage.on = (_: string, listener: (event: unknown) => void) => listeners.add(listener);
  figma.currentPage.off = (_: string, listener: (event: unknown) => void) => listeners.delete(listener);
  return (changes) => {
    for (const listener of listeners)
      listener({ nodeChanges: changes.map(({ id, node }) => ({ type: "PROPERTY_CHANGE", id, node, origin: "REMOTE", properties: ["name"] })) });
  };
}

test("a node the read took that changes mid-read is named on the result; an edit elsewhere is not", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const deliver = captureNodeChanges(figma);
  const elsewhere = figma.createFrame();
  figma.currentPage.appendChild(elsewhere);
  const id = buildLargeFrame(figma, 2000);
  const card = (await figma.getNodeByIdAsync(id)).children[3];
  const before = warnings.events.length;
  setTimeout(() => deliver([{ id: elsewhere.id, node: elsewhere }]), MID_READ_MS);
  await get(id);
  assert.deepEqual(warnings.events.slice(before), []);

  setTimeout(() => deliver([{ id: card.id, node: card }, { id: elsewhere.id, node: elsewhere }]), MID_READ_MS);
  const started = Date.now();
  await get(id);
  assert.ok(Date.now() - started > MID_READ_MS + 100, "the read outlasts the change's delivery");
  const said = warnings.events.slice(before).map((record) => record.message);
  assert.equal(said.length, 1);
  assert.match(said[0], new RegExp(`flcm\\.get: 1 node\\(s\\) or style\\(s\\) this read took changed while it ran \\(${card.id}\\)`));
});

test("a write of the run's own that lands mid-read, with no event for it yet, still warns", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const id = buildLargeFrame(figma);
  const card = (await figma.getNodeByIdAsync(id)).children[3];
  const before = warnings.events.length;
  await Promise.all([get(id), edit(card.id, { width: 321 })]);
  const said = warnings.events.slice(before).map((record) => record.message);
  assert.equal(said.length, 1);
  assert.match(said[0], /flcm\.get: a write of this run's landed while this read ran/);
});

test("a long read's reply pauses as it is built, and carries what an unpaused one does", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const read = await get(buildLargeFrame(figma));
  const isFigmaNode = async () => false;
  const unpaced = await serializeForWire(projectForEgress(read, "result"), isFigmaNode, "result");
  // A pause every thousandth ask, so even the mock's quick copy pauses; asked again before it ends,
  // the same pause, as the real pacer answers.
  const pace = createThreadPacer({ isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) });
  let asked = 0;
  let pending: Promise<void> | undefined;
  const due = (): Promise<void> | undefined => {
    if (!pending && ++asked % 1000 === 0) pending = pace.pauseNow()?.then(() => (pending = undefined));
    return pending;
  };
  const everyItem = { ...pace, due };
  let ranMidReply = 0;
  let building = true;
  const tick = (): void => {
    if (!building) return;
    ranMidReply++;
    setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
  const paced = await serializeForWire(await projectResultForEgress(read, everyItem), isFigmaNode, "result", everyItem);
  building = false;
  assert.deepEqual(paced, unpaced);
  assert.ok(ranMidReply > 1, `a timer ran ${ranMidReply} time(s) while the reply was built`);
});

test("a write the run awaited before reading, its event late, is not named as a change", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const deliver = captureNodeChanges(figma);
  const id = buildLargeFrame(figma);
  const card = (await figma.getNodeByIdAsync(id)).children[3];
  await edit(card.id, { width: 321 });
  // Figma delivers the edit's event at a later task, as the read starts.
  setTimeout(() => deliver([{ id: card.id, node: card }]), 0);
  const before = warnings.events.length;
  await get(id);
  assert.deepEqual(warnings.events.slice(before), []);
});
