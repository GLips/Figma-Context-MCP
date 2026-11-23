/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createThreadPacer } from "./thread-pacer.js";

const work = (ms: number): void => {
  const until = Date.now() + ms;
  while (Date.now() < until);
};
const slowYield = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("while Figma shows, a pause is due after 100 ms of work, however long pauses take", async () => {
  const pace = createThreadPacer({ isFigmaShowing: () => true, yieldThread: slowYield(40) });
  work(110);
  await pace.due();
  work(110);
  assert.ok(pace.due(), "a 40 ms pause doesn't stretch the next 100 ms of work");
});

test("hidden, the work between pauses is ten times the last pause, not counting a held minimum", async () => {
  const pace = createThreadPacer({ isFigmaShowing: () => false, yieldThread: slowYield(20) });
  work(110);
  await pace.due();
  work(150);
  assert.equal(pace.due(), undefined, "after a pause of 20 ms or more, 150 ms of work is not yet ten times it");
  work(200);
  await pace.due();
  await pace.pauseNow(120);
  work(600);
  assert.ok(pace.due(), "the stretch stays ten times the last plain pause, well under the 1.2 s a counted 120 ms wait would set");
});
