/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "./runtime.js";
import type { FlcmError } from "./flcm-error.js";

test("an flcm legality check on a nested node refuses before any write, naming that node's path", async () => {
  const before = figma.currentPage.children.length;
  await assert.rejects(
    render({ type: "FRAME", name: "Card", layout: { mode: "row" }, children: [{ type: "RECTANGLE", name: "Bar", width: "50%", height: 4 }] }),
    (err: FlcmError) => {
      assert.equal(err.kind, "authoring");
      assert.equal(err.path, "flcm.render.spec.children[0]");
      assert.match(err.message, /^flcm\.render: RECTANGLE "Bar" at spec\.children\[0\]: a percent w\/h/);
      assert.doesNotMatch(err.message, /Figma refused/);
      return true;
    },
  );
  assert.equal(figma.currentPage.children.length, before);
});
