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
import { installIdleFlcmHost } from "./test-support/paste-back.js";
import type { RunCancelCause } from "./host.js";

// Enough nodes that the mock's read runs well past one stretch of work.
function buildLargeFrame(figma: any): string {
  const root = figma.createFrame();
  figma.currentPage.appendChild(root);
  for (let card = 0; card < 600; card++) {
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
