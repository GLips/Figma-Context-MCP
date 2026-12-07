/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as flcm from "./runtime.js";
import type { NodeSpec } from "./schema.js";

test("IR words are rejected and no node constructors, fromRead or move are exported", async () => {
  for (const name of [
    "frame",
    "text",
    "rect",
    "ellipse",
    "line",
    "svg",
    "path",
    "instance",
    "fromRead",
    "move",
  ])
    assert.equal(name in flcm, false);
  await assert.rejects(flcm.render({ type: "RECTANGLE", fills: [] }), /fills/);
  const cycle: NodeSpec = { type: "FRAME" };
  cycle.children = [cycle];
  await assert.rejects(flcm.render(cycle), /spec\.children\[0\]: this object contains itself/);
});
