/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Whose failure a structural verb reports when something throws mid-call. The verbs themselves,
// against Figma, are structure.live.ts's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { asFlcmError } from "./flcm-error.js";

test("a JS engine error mid-call is flcm's bug, not Figma refusing", () => {
  // Figma refuses with a plain Error; a TypeError only comes from code calling something wrongly.
  const engine = asFlcmError(new TypeError("not a function"));
  assert.equal(engine.kind, "internal");
  assert.match(engine.message, /bug in flcm/);
  assert.doesNotMatch(engine.message, /Figma refused/);
  assert.equal(asFlcmError(new Error("not a function")).kind, "figma");
});
