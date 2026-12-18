/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { contextualBounds } from "./screenshot.js";

test("context margins scale with the layer, within 80-160px, and an explicit 0 frames it exactly", () => {
  assert.deepEqual(contextualBounds({ x: 0, y: 0, width: 10, height: 20 }), { x: -80, y: -80, width: 170, height: 180 });
  assert.equal(contextualBounds({ x: 0, y: 0, width: 1200, height: 20 }).x, -120);
  assert.equal(contextualBounds({ x: 0, y: 0, width: 5000, height: 20 }).x, -160);
  assert.equal(contextualBounds({ x: 0, y: 0, width: 500, height: 20 }, 0).width, 500);
  assert.throws(() => contextualBounds({ x: 0, y: 0, width: 500, height: 20 }, Infinity), /unbounded/);
});
