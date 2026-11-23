/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Wire serialization: a live node — the object Figma itself holds at its id — collapses when logged and is
// rejected on the return path, but every handle / read POJO / agent object must round-trip WHOLE, whatever
// its fields: no shape-collapse, no depth/array truncation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshotForWire, resolveWireSnapshot, type IsFigmaNode } from "./serialize.js";
import type { FlcmError } from "./preamble/flcm-error.js";

// A live node is a Figma class instance; this stands in for FrameNode. Figma (faked at its boundary)
// owns exactly the instances in `document`, by id.
class FrameNode {
  removed = false;
  constructor(readonly id: string, public name: string) {}
  get type() { return "FRAME"; }
  parent: unknown = { children: [this] };
}
function figmaHolding(...nodes: FrameNode[]): { isFigmaNode: IsFigmaNode; asked: string[] } {
  const asked: string[] = [];
  const document = new Map(nodes.map(node => [node.id, node]));
  return { asked, isFigmaNode: async (value) => { asked.push(value.id); return document.get(value.id) === value; } };
}
// As Figma leaves the frame createComponentFromNode replaced: every read but `id` and `removed` throws.
function destroyed(node: FrameNode): FrameNode {
  node.removed = true;
  for (const key of ["name", "type", "parent"]) {
    Object.defineProperty(node, key, { get() { throw new Error(`in get_${key}: The node with id "${node.id}" does not exist`); } });
  }
  return node;
}
const card = new FrameNode("12:34", "Card");

test("a node removed after it was logged reports the identity it had when logged", async () => {
  const live = new FrameNode("7:8", "Before");
  const holding = figmaHolding(live);
  const snapshot = snapshotForWire([live], holding.isFigmaNode);
  live.name = "After";
  live.removed = true;
  assert.deepEqual(await resolveWireSnapshot(snapshot), [{ id: "7:8", name: "Before", type: "FRAME" }]);
});

test("an object referenced twice is asked about once, as is one inside a disowned look-alike", async () => {
  const lookAlike = new FrameNode("3:3", "Copy");
  const inner = new FrameNode("4:4", "Inner");
  inner.parent = null;
  lookAlike.parent = { inner, again: inner };
  const figma = figmaHolding();
  await resolveWireSnapshot(snapshotForWire([lookAlike, lookAlike, inner], figma.isFigmaNode));
  assert.deepEqual(figma.asked.sort(), ["3:3", "4:4"]);
});

test("a logged node collapses to { id, name, type }, while the plain data beside it is kept as it was logged", async () => {
  const meta = { step: 1 };
  const snapshot = snapshotForWire([card, meta], figmaHolding(card).isFigmaNode);
  meta.step = 2;
  assert.deepEqual(await resolveWireSnapshot(snapshot), [{ id: "12:34", name: "Card", type: "FRAME" }, { step: 1 }]);
});


test("a logged removed node is { id, removed }, and a logged cycle is refused", async () => {
  const gone = destroyed(new FrameNode("5:6", "Gone"));
  assert.deepEqual(await resolveWireSnapshot(snapshotForWire([gone], figmaHolding(gone).isFigmaNode)), [{ id: "5:6", removed: true }]);
  const a: Record<string, unknown> = { name: "cycle" };
  a.self = a;
  assert.throws(() => snapshotForWire(a, figmaHolding().isFigmaNode), /contains itself \(a cycle\)/);
});
