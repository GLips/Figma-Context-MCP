/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeResizeReadBack } from "./sizing-diagnostics.js";

// Outside an instance no refused resize has been seen live, so a miss warns rather than failing the
// write. A bound excuses only the size it clamps to, never an ignored resize.
test("a resize Figma ignores outside an instance warns instead of failing", () => {
  // An inert bound, as a frame that left auto layout may keep.
  assert.deepEqual(judgeResizeReadBack({ maxHeight: 40 }, "height", 48, 60, false), { kind: "warning", text: "asked for height 48; Figma made it 60" });
  assert.equal(judgeResizeReadBack({ minWidth: 160 }, "width", 145, 160, false), undefined);
});
