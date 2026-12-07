/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./warnings.js";
import { beginMovedOutDiagnostics, recordLiveMoveIntoNewNode, finishMovedOutDiagnostics } from "./moved-out-diagnostics.js";

const movedWarnings = () => warnings.summary().filter((line) => line.includes("Moved "));

beforeEach(() => {
  warnings.discardFrom(EMPTY_WARNING_CHECKPOINT);
});

// Figma deletes a GROUP once its last child leaves, so its source reads removed.
test("a source Figma deleted because the move emptied it still warns", () => {
  const page = { id: "0:1", type: "PAGE", removed: false, parent: null };
  const group = { id: "1:1", name: "Group", type: "GROUP", removed: false, parent: page, children: [] };
  const into = { id: "2:1", name: "Card", type: "FRAME", removed: false, parent: page, children: [] };
  const node = { id: "1:2", name: "Title", type: "TEXT", removed: false, parent: into };
  beginMovedOutDiagnostics();
  recordLiveMoveIntoNewNode(node, group, into);
  Object.assign(group, { removed: true, parent: null });
  finishMovedOutDiagnostics("render");
  assert.deepEqual(movedWarnings(), [
    "[warn] Moved 1 node out of \"Group\" (id \"1:1\") into new \"Card\" (id \"2:1\"); Figma deleted the emptied source. If you intended a copy, restore the moved nodes and use flcm.clone.",
  ]);
});
