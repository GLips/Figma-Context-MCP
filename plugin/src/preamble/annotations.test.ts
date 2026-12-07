/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The cleanup a failed verb runs over the annotation categories it created. Annotations in a
// document are checked in annotations.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { removeAnnotationCategoriesAfterFailure } from "./annotation-categories.js";
import { FlcmError } from "./flcm-error.js";

test("a category that refuses removal never becomes the failure the agent sees, and the rest still go", () => {
  const removed: string[] = [];
  const category = (label: string, refuses = false) => ({
    label,
    remove() {
      if (refuses) throw new Error("Figma refused the removal");
      removed.push(label);
    },
  });
  const err = removeAnnotationCategoriesAfterFailure(
    [category("Stuck", true), category("Fine")],
    new FlcmError("figma", "Figma refused annotations."),
  ) as FlcmError;
  assert.ok(err.reason.startsWith("Figma refused annotations."));
  assert.match(err.reason, /The exception is annotation categories .*still in the file: "Stuck" \(.*Figma refused the removal.*\)/);
  assert.deepEqual(removed, ["Fine"]);
});
