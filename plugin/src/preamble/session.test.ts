/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSession, storeLast } from "./session.js";
import { createThreadPacer } from "../thread-pacer.js";

const pace = createThreadPacer({ isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) });

test("a return over the session's budget is never copied past it, and leaves last unset", async () => {
  const session = createSession();
  session.kept = "x".repeat(1_000_000);
  // A copy that went on past the budget would reach the function and refuse it as not plain data.
  const over = ["y".repeat(800_000), "z".repeat(800_000), () => "never reached"];
  assert.equal(await storeLast(session, over, pace), false);
  assert.equal("last" in session, false);
  assert.equal(await storeLast(session, { small: [1, 2] }, pace), true);
  assert.deepEqual(session.last, { small: [1, 2] });
});
