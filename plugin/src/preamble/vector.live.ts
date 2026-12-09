/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// An SVG import is a frame of vectors (a <g> inside it a nested container); path data is a native
// vector whose box is its geometry's bounding box.
import { test } from "node:test";
import assert from "node:assert/strict";

import { render } from "./structure.js";
import { edit } from "./edit.js";
import { editMany } from "./edit-many.js";
import { EMPTY_WARNING_CHECKPOINT, warnings as diagnostics } from "./warnings.js";

// Every vector under the imported frame, in document order — what theming has to reach.
const artOf = (frame: any): any[] =>
  (frame.children ?? []).flatMap((child: any) => (child.type === "VECTOR" ? [child] : artOf(child)));

// Path data by its commands and numbers: Figma respaces the data it stores ("M8 5" reads "M 8 5").
const pathsOf = (paths: readonly { windingRule: string; data: string }[]) =>
  paths.map(({ windingRule, data }) => ({ windingRule, data: data.match(/[A-Za-z]|-?\d*\.?\d+/g) }));

// Two shapes, one inside a group, both baked with a color and a stroke the authored paint must replace.
const GROUPED_ART =
  '<svg viewBox="0 0 24 24"><path d="M2 2 L10 2 L10 10 Z" fill="#0B1020" stroke="#00FF00"/>' +
  '<g><path d="M12 12 L22 12 L22 22 Z" fill="#0B1020" stroke="#00FF00"/></g></svg>';
const ONE_SHAPE = '<svg viewBox="0 0 24 24"><path d="M2 2 L22 2 L12 22 Z"/></svg>';

test("VECTOR builds a VECTOR carrying the path data, themed by fill", async () => {
  const out = await render({ type: "VECTOR", d: "M8 5 L19 12 L8 19 Z", fill: "#6366F1" });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.type, "VECTOR");
  // Figma moves the path to the node's origin, and stores a closed path's line back to its start.
  assert.deepEqual(pathsOf(node.vectorPaths), pathsOf([{ windingRule: "NONZERO", data: "M0 0 L11 7 L0 14 L0 0 Z" }]));
  assert.equal(node.fills[0].type, "SOLID");
});

test("a path's box is the path's bounding box; width/height are ignored with property divergences on the node", async () => {
  // The bug this exists for: a 6x12 chevron authored "on a 24 grid" used to be stretched to 24x24,
  // non-uniformly, and the reply echoed 24x24 as though it had meant something.
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const out = await render({ type: "VECTOR", d: "M15 18 L9 12 L15 6", stroke: "#111", width: 24, height: 24 });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.width, 6);
  assert.equal(node.height, 12);

  // Property divergences only: the root may also land on an earlier test's root.
  assert.deepEqual(out.warnings?.filter((w) => w.prop !== undefined).map(({ id, prop, authored, realized }) => ({ id, prop, authored, realized })), [
    { id: out.id, prop: "width", authored: 24, realized: 6 },
    { id: out.id, prop: "height", authored: 24, realized: 12 },
  ]);
  assert.match(out.warnings![0].message, /`scale`.*`svg`/s);
});

test("a path re-authored at its own (pixel-rounded) size is no divergence, so it warns nothing", async () => {
  // A `get` round-trip echoes every vector's realized size back; warning on each buried real warnings.
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const out = await render({ type: "VECTOR", d: "M15 18 L9 12 L15 6", stroke: "#111", width: 6.0001, height: 12, left: 500 });
  assert.equal(out.warnings, undefined);
});

test("scale multiplies the path's natural box, uniformly", async () => {
  const out = await render({ type: "VECTOR", d: "M15 18 L9 12 L15 6", stroke: "#111", scale: 3 });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.width, 18);
  assert.equal(node.height, 36);
});

test("edit and editMany redraw a live path with d or vectorPaths, keeping its box", async () => {
  const out = await render({ type: "VECTOR", d: "M0 0 L10 20", stroke: "#111" });
  await edit(out.id, { width: 30, height: 30 });
  await edit(out.id, { d: "M15 18 L9 12 L15 6" });
  const node = await figma.getNodeByIdAsync(out.id);
  // The 6x12 chevron is stretched onto the 30x30 box, at its origin.
  assert.deepEqual(pathsOf(node.vectorPaths), pathsOf([{ windingRule: "NONZERO", data: "M30 30 L0 15 L30 0" }]));
  assert.deepEqual([node.width, node.height], [30, 30]);

  const paths = [{ data: "M0 0 L8 0 L0 8 Z", windingRule: "EVENODD" as const }];
  await editMany([{ id: out.id, vectorPaths: paths, fill: "#6366F1" }]);
  assert.deepEqual(pathsOf(node.vectorPaths), pathsOf([{ windingRule: "EVENODD", data: "M0 0 L30 0 L0 30 L0 0 Z" }]));
  assert.deepEqual([node.width, node.height], [30, 30]);
  assert.equal(node.fills[0].type, "SOLID");
});

test("scale beside new path data sizes a live path exactly as render sizes a new one", async () => {
  const drawn = await render({ type: "VECTOR", d: "M15 18 L9 12 L15 6", stroke: "#111", scale: 3 });
  const live = await render({ type: "VECTOR", d: "M0 0 L40 40", stroke: "#111" });
  await edit(live.id, { d: "M15 18 L9 12 L15 6", scale: 3 });
  const [a, b] = await Promise.all([figma.getNodeByIdAsync(drawn.id), figma.getNodeByIdAsync(live.id)]);
  assert.deepEqual([b.width, b.height], [a.width, a.height]);
  assert.deepEqual(b.vectorPaths, a.vectorPaths);

  await assert.rejects(edit(live.id, { scale: 2 }), /flcm\.edit\.scale: scale sizes the path that d or vectorPaths draws, and this edit draws none/);
  await assert.rejects(edit(live.id, { d: "M0 0 L1 1", scale: 2, width: 10 }), /scale and width\/height both size the path/);
});

test("VECTOR builds a VECTOR carrying markup; render yields a FRAME with clipsContent cleared", async () => {
  const markup = '<svg viewBox="0 0 24 24"><path d="M12 2 L22 20 L2 20 Z" fill="#0B1020"/></svg>';
  const out = await render({ type: "VECTOR", svg: markup, width: 32, height: 32 });
  const node = await figma.getNodeByIdAsync(out.id);
  // createNodeFromSvg returns a FRAME (a frame of vectors), so the handle reports the real created type.
  assert.equal(node.type, "FRAME");
  assert.equal(node.clipsContent, false); // vector art isn't clipped to its viewBox
  assert.equal(node.width, 32); // an svg import IS a canvas — size words apply to it
});

test("fill/stroke beside svg repaint every vector inside, including nested groups", async () => {
  const out = await render({ type: "VECTOR", svg: GROUPED_ART, fill: "#FF0000", stroke: "none" });
  const frame = await figma.getNodeByIdAsync(out.id);

  const art = artOf(frame);
  assert.equal(art.length, 2, "a flat vector and one nested in a group");
  for (const vector of art) {
    assert.deepEqual(vector.fills[0].color, { r: 1, g: 0, b: 0 }, "the markup's baked color is overridden");
    assert.deepEqual(vector.strokes, [], '"none" clears the strokes the markup baked in');
  }
  // The group is scaffolding, not art: painting it would put a backdrop behind the icon.
  const group = frame.children.find((child: any) => child.type !== "VECTOR");
  // live-unverified: Figma imports the <g> as a container (GROUP or FRAME) beside the flat vector.
  assert.ok(group, "the markup's <g> imports as a container");
  assert.deepEqual("fills" in group ? group.fills : [], []);
});

test("a paint stack beside svg reaches every vector whole, in the same order as any other node", async () => {
  const fill = ["linear-gradient(#FFFFFF00, #FFFFFF)", "#FF0000"];
  const out = await render({ type: "VECTOR", svg: GROUPED_ART, fill });
  const frame = await figma.getNodeByIdAsync(out.id);
  const rect = await figma.getNodeByIdAsync((await render({ type: "RECTANGLE", fill })).id);

  // Each vector's gradient resolves against its own box, so the matrices agree to float noise only.
  const rounded = (paints: unknown) => JSON.stringify(paints, (_key, v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 + 0 : v));
  for (const vector of artOf(frame)) assert.equal(rounded(vector.fills), rounded(rect.fills));
});

test("imported art carries SCALE constraints, so resizing the frame scales the drawing", async () => {
  // The plugin typings promise nothing here, so flcm sets them rather than inherit Top/Left.
  const out = await render({ type: "VECTOR", svg: ONE_SHAPE });
  const frame = await figma.getNodeByIdAsync(out.id);
  const walk = (node: any): any[] => [node, ...(node.children ?? []).flatMap(walk)];
  const art = (frame.children ?? []).flatMap(walk);
  assert.ok(art.length > 0);
  for (const child of art) {
    assert.deepEqual(child.constraints, { horizontal: "SCALE", vertical: "SCALE" }, child.type + " must scale with the canvas");
  }
});

test("VECTOR with no fill is transparent (like the other primitives)", async () => {
  const out = await render({ type: "VECTOR", d: "M0 0 L10 10", stroke: "#fff", strokeWidth: 2 });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual(node.fills, []);
  assert.equal(node.strokes[0].type, "SOLID");
});

test("VECTOR with a fill and no stroke clears Figma's default vector stroke (no unauthored outline)", async () => {
  // figma.createVector() seeds a default black stroke; a fill-only path must come out unstroked to
  // match rect/frame.
  const out = await render({ type: "VECTOR", d: "M0 0 L10 0 L10 10 Z", fill: "#fff" });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.fills[0].type, "SOLID");
  assert.deepEqual(node.strokes, []);
});
