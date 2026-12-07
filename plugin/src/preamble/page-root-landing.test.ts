/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { settlePageRootLanding } from "./page-root-landing.js";

// Figma can list a page-level node it cannot read (inherited slot content moved onto the page).
// The landing reads every page child, so it must not turn that node into a failed render.
test("an unreadable page-level node does not fail the next render", () => {
  const page: any = { type: "PAGE", children: [] };
  const zombie: any = { id: "3:1", parent: page };
  for (const key of ["name", "visible", "absoluteBoundingBox"]) {
    Object.defineProperty(zombie, key, { get() { throw new Error("in get_" + key + ": The node does not exist"); } });
  }
  const next = { id: "4:1", name: "next", parent: page, x: 0, y: 0, absoluteBoundingBox: { x: 0, y: 0, width: 440, height: 900 } };
  page.children.push(zombie, next);
  settlePageRootLanding(next, "flcm.render", "default");
  assert.deepEqual([next.x, next.y], [0, 0]);
});
