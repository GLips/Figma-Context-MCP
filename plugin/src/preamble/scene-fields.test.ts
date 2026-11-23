/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Every property a read asks of a live node is a host call, so the read's cost is how many it asks.
// This pins the two rules that keep it low; the per-type field lists themselves are proven against
// the typings at compile time (scene-fields.typings.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sceneNodeToSnapshot, type SceneNodeLike } from "./node-to-snapshot.js";

function counted(raw: Record<string, unknown>, reads: Map<string, number>): SceneNodeLike {
  return new Proxy(raw, {
    get(target, key) {
      if (typeof key === "string") reads.set(key, (reads.get(key) ?? 0) + 1);
      return target[key as string];
    },
  }) as unknown as SceneNodeLike;
}

test("a node is asked once per field, and never for a field its type or its parent's layout rules out", async () => {
  const reads = new Map<string, number>();
  // Live, every node answers these; an ellipse under a free-form frame can use none of them.
  const notForAnEllipse = {
    layoutMode: "NONE", paddingTop: 0, itemSpacing: 0, clipsContent: false, characters: "",
    layoutAlign: "INHERIT", layoutGrow: 0, gridRowSpan: 1, gridChildHorizontalAlign: "AUTO",
  };
  const ellipse = counted(
    { ...notForAnEllipse, id: "1:2", name: "Dot", type: "ELLIPSE", width: 4, height: 4, x: 0, y: 0, strokeWeight: 1, cornerRadius: 0 },
    reads,
  );
  await sceneNodeToSnapshot({ id: "1:1", name: "Frame", type: "FRAME", layoutMode: "NONE", children: [ellipse] }, async () => null);

  assert.deepEqual([...reads].filter(([, count]) => count > 1), []);
  assert.deepEqual(Object.keys(notForAnEllipse).filter((field) => reads.has(field)), []);
  assert.ok(reads.has("strokeWeight") && reads.has("layoutSizingHorizontal"));
});
