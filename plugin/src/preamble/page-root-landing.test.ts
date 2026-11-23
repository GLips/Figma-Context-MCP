/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The papercut this exists for: an agent building a comparison board renders V1, V2, V3 with no
// `left`/`top`, holding handles, not a canvas. What must not regress: unplaced roots and copies
// line up clear of what's on the page, and a spot the agent chose is kept, and noted if it covers.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";

import { render, append, clone } from "./structure.js";
import { component } from "./component.js";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./warnings.js";

let figma = createFigmaMock();
// What the run's summary says about placements, without the [warn] tag.
const said = (): string[] => warnings.summary().map((line) => line.replace(/^\[warn\] /, ""));

beforeEach(() => {
  figma = createFigmaMock();
  warnings.discardFrom(EMPTY_WARNING_CHECKPOINT);
});

const nodeOf = async (handle: { id: string }) => figma.getNodeByIdAsync(handle.id);
const renderRoot = async (name: string, at?: { left?: number; top?: number }) =>
  nodeOf(await render({ type: "FRAME", name, width: 440, height: 900, ...at }));
const spot = (node: any) => [node.x, node.y];

test("unplaced renders line up side by side, the first at the origin, with no note", async () => {
  const v1 = await renderRoot("V1");
  const v2 = await renderRoot("V2");
  const v3 = await renderRoot("V3");
  assert.deepEqual([spot(v1), spot(v2), spot(v3)], [[0, 0], [540, 0], [1080, 0]]);
  assert.deepEqual(said(), []);
});

test("an unplaced root moves only when its spot is taken, and right of ALL page content", async () => {
  await renderRoot("far", { left: 2000, top: 2000 });
  // The origin is free: it stays there although content sits further right.
  const free = await renderRoot("free");
  assert.deepEqual(spot(free), [0, 0]);
  // Taken: it clears everything on the page, not just the node it covered, and keeps its y.
  const moved = await nodeOf(await append(figma.currentPage.id, { type: "FRAME", name: "moved", width: 100, height: 100 }));
  assert.deepEqual(spot(moved), [2540, 0]);
});

test("an authored spot is kept exactly, and noted only when it covers something", async () => {
  await renderRoot("card");
  const half = await renderRoot("half", { left: 220 });
  assert.deepEqual(spot(half), [220, 0]);
  assert.equal(said().length, 1);
  assert.match(said()[0], /^flcm\.render: "half" at 220,0 \(440×900\) landed on top of 1 node/);
  assert.match(said()[0], /"card" at 0,0 \(440×900\) covers 50% of it/);

  warnings.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await renderRoot("clear", { left: 5000, top: 0 });
  // A graze under the floor is adjacency, not coverage.
  await renderRoot("graze", { left: 5438, top: 0 });
  assert.deepEqual(said(), []);
});

test("an overlapping root turned into a component keeps its warning", async () => {
  await renderRoot("card");
  const half = await renderRoot("half", { left: 220 });
  warnings.markDelivered(warnings.events);
  const made = await component(half.id, { name: "Half" });
  assert.match(said().join("\n"), new RegExp('"Half" at 220,0 \\(440×900\\) landed on top of 1 node'));
  assert.ok(made.id !== half.id);
});

test("a copy on its own page lands beside the original; on an empty page it keeps the coordinates", async () => {
  const v1 = await renderRoot("V1");
  const beside = await nodeOf(await clone(v1.id));
  assert.deepEqual(spot(beside), [540, 0]);

  const empty = figma.createPage();
  const across = await nodeOf(await clone(v1.id, empty.id));
  assert.deepEqual(spot(across), [0, 0]);

  // A copy given its own spot keeps it, and is told what it covers.
  const placed = await nodeOf(await clone(v1.id, { left: 100, top: 0 }));
  assert.deepEqual(spot(placed), [100, 0]);
  assert.match(said().join("\n"), /^flcm\.clone: "V1" at 100,0/m);
});

test("a straight line root, with no area of its own, still lands clear", async () => {
  await nodeOf(await render({ type: "LINE", name: "rule", width: 200 }));
  const second = await nodeOf(await render({ type: "LINE", name: "rule 2", width: 200 }));
  assert.deepEqual(spot(second), [300, 0]);
});

// Figma can list a page-level node it cannot read (inherited slot content moved onto the page).
// The landing reads every page child, so it must not turn that node into a failed render.
test("an unreadable page-level node does not fail the next render", async () => {
  const zombie = await renderRoot("zombie", { left: 3000 });
  for (const key of ["name", "visible", "absoluteBoundingBox"]) {
    Object.defineProperty(zombie, key, { get() { throw new Error("in get_" + key + ": The node does not exist"); } });
  }
  const next = await renderRoot("next");
  assert.deepEqual(spot(next), [0, 0]);
});
