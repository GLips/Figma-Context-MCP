/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { noteScratchNodeCreated, noteScratchNodeRemoved, observeDocumentChanges } from "./document-changes.js";

// One page whose nodechange listeners the test fires by hand, as Figma would, late.
function stubFigma(): (ids: string[]) => void {
  const listeners = new Set<(event: unknown) => void>();
  const page = { id: "0:1", name: "Page", removed: false, on: (_: string, cb: (e: unknown) => void) => listeners.add(cb), off: (_: string, cb: (e: unknown) => void) => listeners.delete(cb) };
  (globalThis as { figma?: unknown }).figma = { root: { children: [page] }, on() {}, off() {} };
  return (ids) => { for (const cb of listeners) cb({ nodeChanges: ids.map((id) => ({ type: "PROPERTY_CHANGE", id, origin: "LOCAL" })) }); };
}

test("a measuring copy's events are no Write once it is removed, even when they arrive before the removal", () => {
  const deliver = stubFigma();
  const run = observeDocumentChanges();
  noteScratchNodeCreated("50:1");
  deliver(["50:1"]);
  noteScratchNodeRemoved("50:1");
  deliver(["50:1"]);
  assert.equal(run.changedSoFar(), false);
  run.stop();
  // Late, in the next run: still excluded.
  const next = observeDocumentChanges();
  deliver(["50:1"]);
  assert.equal(next.changedSoFar(), false);
  // Any other node's change is a Write.
  deliver(["50:2"]);
  assert.equal(next.changedSoFar(), true);
  next.stop();
});

test("a measuring copy that was never removed still meters as a Write", () => {
  const deliver = stubFigma();
  const run = observeDocumentChanges();
  noteScratchNodeCreated("60:1");
  deliver(["60:1"]);
  assert.equal(run.changedSoFar(), true);
  run.stop();
});
