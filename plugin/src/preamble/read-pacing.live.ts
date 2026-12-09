/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A long read hands Figma its thread back (thread-pacer.ts), and a run cancelled while it is paused
// stops there. A timer firing mid-read is what a repaint or a click would be, and a CANCEL arrives
// the same way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { get } from "./read.js";
import { edit } from "./edit.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";
import type { RunCancelCause } from "./host.js";
import { warnings } from "./warnings.js";
import { resultForEgress } from "./egress.js";
import { createThreadPacer } from "../thread-pacer.js";

// Enough nodes that the read runs well past one stretch of work.
function buildLargeFrame(cards = 600): string {
  const root = figma.createFrame();
  figma.currentPage.appendChild(root);
  for (let card = 0; card < cards; card++) {
    const frame = figma.createFrame();
    root.appendChild(frame);
    for (let leaf = 0; leaf < 9; leaf++) frame.appendChild(figma.createRectangle());
  }
  return root.id;
}

// Figma delivers the creation events of a frame this large in batches over seconds, well past the
// ~100 ms read-changes.ts allows for, so a read soon after would count them as changes. Waiting
// until they stop keeps a test about one write from being decided by the build's events.
async function buildSettledLargeFrame(): Promise<string> {
  let id = "";
  let rootDelivered = false;
  let delivered = 0;
  const onChange = (event: NodeChangeEvent): void => {
    delivered += event.nodeChanges.length;
    if (event.nodeChanges.some((change) => change.id === id)) rootDelivered = true;
  };
  figma.currentPage.on("nodechange", onChange);
  id = buildLargeFrame();
  // Settled once the root's own event has come and a few polls pass with nothing more.
  let quietPolls = 0;
  while (!rootDelivered || quietPolls < 3) {
    const before = delivered;
    await new Promise((resolve) => setTimeout(resolve, 300));
    quietPolls = delivered === before ? quietPolls + 1 : 0;
  }
  figma.currentPage.off("nodechange", onChange);
  return id;
}

test("a long get lets other work run while it reads", async () => {
  installIdleFlcmHost();
  const id = buildLargeFrame();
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
  const id = buildLargeFrame();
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

// A change made this far into a read lands past its first ~100 ms, which the read never watches
// (read-changes.ts), and Figma delivers the change's event at a later pause.
const MID_READ_MS = 200;

test("a node the read took that changes mid-read is named on the result; an edit elsewhere is not", async () => {
  installIdleFlcmHost();
  const elsewhere = figma.createFrame();
  figma.currentPage.appendChild(elsewhere);
  const id = buildLargeFrame(2000);
  const card = (await figma.getNodeByIdAsync(id)).children[3];
  const before = warnings.events.length;
  setTimeout(() => (elsewhere.name = "moved"), MID_READ_MS);
  await get(id);
  assert.deepEqual(warnings.events.slice(before), []);

  setTimeout(() => {
    card.name = "changed";
    elsewhere.name = "moved again";
  }, MID_READ_MS);
  const started = Date.now();
  await get(id);
  assert.ok(Date.now() - started > MID_READ_MS + 100, "the read outlasts the change's delivery");
  const said = warnings.events.slice(before).map((record) => record.message);
  assert.equal(said.length, 1);
  assert.match(said[0], new RegExp(`flcm\\.get: 1 node\\(s\\) or style\\(s\\) this read took changed while it ran \\(${card.id}\\)`));
});

test("a write of the run's own that lands mid-read still warns", async () => {
  installIdleFlcmHost();
  const id = await buildSettledLargeFrame();
  const card = (await figma.getNodeByIdAsync(id)).children[3];
  const before = warnings.events.length;
  // Started once the read is under way, so the write lands inside the read's window.
  const write = new Promise((resolve) => setTimeout(() => resolve(edit(card.id, { width: 321 })), MID_READ_MS));
  await Promise.all([get(id), write]);
  const said = warnings.events.slice(before).map((record) => record.message);
  assert.equal(said.length, 1);
  // Which warning depends on whether Figma delivered the write's event before the read ended: if
  // it did, the read names the node; if not, it names the unawaited write. Figma can also send a
  // REMOTE parent change for the freshly built root mid-read, named beside the node.
  assert.match(
    said[0],
    new RegExp(`flcm\\.get: (a write of this run's landed while this read ran|\\d+ node\\(s\\) or style\\(s\\) this read took changed while it ran \\([^)]*${card.id})`),
  );
});

test("a long read's reply pauses as it is built, and carries what an unpaused one does", async () => {
  installIdleFlcmHost();
  const read = await get(buildLargeFrame());
  const isFigmaNode = async () => false;
  // A pause every thousandth ask, so even a quick copy pauses; asked again before it ends, the same
  // pause, as the real pacer answers.
  const pace = createThreadPacer({ isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) });
  let asked = 0;
  let pending: Promise<void> | undefined;
  const due = (): Promise<void> | undefined => {
    if (!pending && ++asked % 1000 === 0) pending = pace.pauseNow()?.then(() => (pending = undefined));
    return pending;
  };
  const everyItem = { ...pace, due };
  const unpaced = await resultForEgress(read, { ...pace, due: () => undefined }, isFigmaNode);
  let ranMidReply = 0;
  let building = true;
  const tick = (): void => {
    if (!building) return;
    ranMidReply++;
    setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
  const paced = await resultForEgress(read, everyItem, isFigmaNode);
  building = false;
  assert.equal(paced, unpaced);
  assert.ok(ranMidReply > 1, `a timer ran ${ranMidReply} time(s) while the reply was built`);
});

test("a write the run awaited before reading, its event late, is not named as a change", { todo: "fig-206 finding: on a page this large Figma delivers an awaited edit's own event ~220 ms into the next read, past read-changes.ts's ~100 ms allowance, so the read names the finished write as changed under it" }, async () => {
  installIdleFlcmHost();
  const id = await buildSettledLargeFrame();
  const card = (await figma.getNodeByIdAsync(id)).children[3];
  // Figma delivers the edit's event at a later task, after the read has started.
  await edit(card.id, { width: 321 });
  const before = warnings.events.length;
  await get(id);
  assert.deepEqual(warnings.events.slice(before), []);
});
