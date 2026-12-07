/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The note flcm.detach leaves when it can't name what the instance followed. Its text is built from
// the instance's data alone; detaching a live instance is instance-edit.live.ts's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeDetachedInstance } from "./detach-note.js";

test("the detach note says so when the instance's component or an overridden layer can't be read", () => {
  // A library component this file can't reach reads as null; an override id the scene view doesn't
  // list (a slot child it aliases) names no layer. Neither may stop the detach.
  const instance = { type: "INSTANCE", id: "1:5", name: "Chip", overrides: [{ id: "I999:1;2:3", overriddenFields: ["fills"] }], findAll: () => [] };
  const note = describeDetachedInstance(instance, null);
  assert.match(note, /no longer follows its component \(flcm could not read which one/);
  assert.match(note, /baked in as plain values: a layer flcm could not name \(fills\)\./);
});
