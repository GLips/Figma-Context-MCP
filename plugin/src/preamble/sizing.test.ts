/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { specNode } from "../../harness/spec-node.js";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { edit } from "./edit.js";
import { editMany } from "./edit-many.js";
import { find } from "./read.js";
import { append, render, replace } from "./structure.js";
import { component } from "./component.js";
import { sceneNodeToSnapshot } from "./node-to-snapshot.js";
import { simplify } from "@framelink/core";

let figma: ReturnType<typeof createFigmaMock>;
import { EMPTY_WARNING_CHECKPOINT, warnings as diagnostics } from "./warnings.js";
const warnings = () => diagnostics.summary();
beforeEach(() => {
  figma = createFigmaMock();
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
});
const boundKeys = ["minWidth", "maxWidth", "minHeight", "maxHeight"] as const;
const boundsOf = (node: any) => Object.fromEntries(boundKeys.map((key) => [key, node[key]]));

test("four bounds survive creation, canonical/plugin reads, edits, and explicit clearing", async () => {
  const bounds = { minWidth: 160, maxWidth: 240, minHeight: 40, maxHeight: 80 };
  const built = await render({
    type: "FRAME",
    width: 200,
    height: 60,
    layout: { mode: "row" },
    ...bounds,
  });
  const node = await figma.getNodeByIdAsync(built.id);
  assert.deepEqual(boundsOf(built), bounds);
  const snapshot = await sceneNodeToSnapshot(node, async () => null);
  assert.deepEqual(boundsOf(snapshot), bounds);
  const result = await simplify([snapshot]);
  assert.deepEqual(boundsOf(result.nodes[0]), bounds);
  assert.deepEqual(boundsOf((await find({ type: "FRAME" }))[0]), bounds);
  await edit(node.id, { width: 210 });
  assert.deepEqual(boundsOf(node), bounds);
  await edit(node.id, {
    minWidth: "none",
    maxWidth: "none",
    minHeight: "none",
    maxHeight: "none",
  });
  assert.deepEqual(boundsOf(node), {
    minWidth: null,
    maxWidth: null,
    minHeight: null,
    maxHeight: null,
  });
  assert.deepEqual(
    boundsOf((await simplify([await sceneNodeToSnapshot(node, async () => null)])).nodes[0]),
    Object.fromEntries(boundKeys.map((key) => [key, undefined])),
  );
});

// Figma takes a bound only on a node already inside an auto-layout parent, so a fresh child's bounds
// must land after it does. fill + minWidth in a wrapping row is how an agent gets an N-up grid.
test("a created child takes all four bounds inside an auto-layout parent, through render and append", async () => {
  const bounds = { minWidth: 200, maxWidth: 300, minHeight: 40, maxHeight: 80 };
  const card = { type: "FRAME", width: "fill", height: 60, ...bounds } as const;
  const grid = await render({ type: "FRAME", width: 500, layout: { mode: "row", wrap: true }, children: [card, { type: "TEXT", text: "x", ...bounds }] });
  for (const child of grid.children!) assert.deepEqual(boundsOf(await figma.getNodeByIdAsync(child.id)), bounds);
  const appended = await append(grid, card);
  const node = await figma.getNodeByIdAsync(appended.id);
  assert.deepEqual(boundsOf(node), bounds);
  assert.ok(node.width >= 200);
});

test("same-edit bounds clamp successfully and warnings report requested, bound and actual values", async () => {
  const built = await render({ type: "FRAME", width: 200, height: 60, layout: { mode: "row" } });
  for (const [key, axis, bound, requested] of [
    ["minWidth", "width", 160, 145],
    ["maxWidth", "width", 240, 260],
    ["minHeight", "height", 40, 25],
    ["maxHeight", "height", 80, 95],
  ] as const) {
    diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
    const handle = await edit(built, { [key]: bound, [axis]: requested, opacity: 0.5 });
    assert.equal(handle[axis], bound);
    assert.equal((await figma.getNodeByIdAsync(handle.id)).opacity, 0.5);
    assert.match(
      warnings().join("\n"),
      new RegExp(key + " " + bound + ".*" + axis + ": asked for " + requested + ", Figma made it " + bound),
    );
    assert.doesNotMatch(warnings().join("\n"), /rollback|failed/);
  }
});

test("instance-only bounds persist through resize and clear without changing the component", async () => {
  const component = figma.createComponent();
  component.layoutMode = "HORIZONTAL";
  component.primaryAxisSizingMode = "FIXED";
  component.counterAxisSizingMode = "FIXED";
  component.resize(200, 60);
  const built = await render({ type: "INSTANCE", componentId: component.id });
  const node = await figma.getNodeByIdAsync(built.id);
  await edit(built, { minWidth: 160 });
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const resized = await edit(built, { width: 145 });
  assert.equal(resized.width, 160);
  assert.equal(node.minWidth, 160);
  assert.equal(component.minWidth, null);
  assert.match(warnings().join("\n"), /minWidth 160.*width: asked for 145, Figma made it 160/);
  await edit(built, { minWidth: "none", width: 145 });
  assert.equal(node.width, 145);
  assert.equal(node.minWidth, null);
});

test("contradictory and malformed bounds reject before batch writes, valid interval moves succeed", async () => {
  const built = await render({
    type: "FRAME",
    width: 80,
    height: 80,
    layout: { mode: "row" },
    minWidth: 20,
    maxWidth: 100,
  });
  const node = await figma.getNodeByIdAsync(built.id);
  const before = [...figma.undoLog];
  await assert.rejects(
    editMany([{ id: built.id, minWidth: 120, opacity: 0.5 }]),
    /minWidth 120 exceeds maxWidth 100/,
  );
  assert.equal(node.opacity, 1);
  assert.deepEqual(figma.undoLog, before);
  for (const value of [0, -1, NaN, Infinity, "20px"])
    await assert.rejects(edit(built, { maxHeight: value } as any), /finite positive/);
  await assert.rejects(
    render({ type: "FRAME", minHeight: 80, maxHeight: 40 }),
    /minHeight 80 exceeds maxHeight 40/,
  );
  await edit(built, { minWidth: 120, maxWidth: 200, width: 150 });
  assert.equal(node.width, 150);
});

test("overflow warning deduplicates clipped/unclipped containers, includes preexisting nested overflow, and excludes unaffected siblings", async () => {
  const built = await render({
    type: "FRAME",
    width: 500,
    height: 300,
    children: [
      {
        type: "FRAME",
        key: "clipped",
        width: 100,
        height: 100,
        clip: true,
        children: [{ type: "RECTANGLE", width: 150, height: 20 }],
      },
      {
        type: "FRAME",
        key: "outer",
        width: 200,
        height: 100,
        left: 200,
        children: [
          {
            type: "FRAME",
            key: "nested",
            width: 80,
            height: 40,
            children: [{ type: "RECTANGLE", width: 100, height: 20 }],
          },
        ],
      },
      {
        type: "FRAME",
        key: "unaffected",
        width: 100,
        height: 100,
        top: 150,
        children: [{ type: "RECTANGLE", width: 150, height: 20 }],
      },
    ],
  });
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const handles = await editMany([
    { id: specNode(built, "clipped").id, width: 90 },
    { id: specNode(built, "outer").id, width: 190 },
    { id: specNode(built, "nested").id, height: 35 },
  ]);
  assert.equal(handles.length, 3);
  const lines = warnings();
  const overflow = lines.filter((message) => message.includes(" overflows "));
  assert.equal(overflow.length, 1);
  assert.ok(overflow[0].includes(specNode(built, "nested").id));
  assert.ok(!lines.join("\n").includes(specNode(built, "unaffected").id));
  // The clipped container's crop is a likely bleed: it speaks only through the run's one fold line.
  const clippedChild = specNode(built, "clipped").children![0].id;
  assert.equal(lines.at(-1), "[warn] 1 child cropped by a clipping parent (60px): " + clippedChild + ".");
  // An appearance-only edit moves no box, so it re-judges nothing.
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await edit(specNode(built, "clipped"), { opacity: 0.5 });
  assert.deepEqual(warnings(), []);
});

test("overflow is measured after all batch sizes settle", async () => {
  const built = await render({
    type: "FRAME",
    width: 200,
    height: 100,
    children: [{ type: "RECTANGLE", key: "child", width: 180, height: 40 }],
  });
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await editMany([
    { id: built.id, width: 100 },
    { id: specNode(built, "child").id, width: 80 },
  ]);
  assert.equal(warnings().filter((message) => message.includes(" overflows ")).length, 0);
});

test("a resized parent's nested fill layout is inspected after reflow", async () => {
  const built = await render({
    type: "FRAME",
    width: 200,
    height: 100,
    layout: { mode: "row" },
    children: [
      {
        type: "FRAME",
        key: "nested",
        width: "fill",
        height: 80,
        children: [{ type: "RECTANGLE", width: 180, height: 20 }],
      },
    ],
  });
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await edit(built, { width: 100 });
  const overflow = warnings().filter((message) => message.includes(" overflows "));
  assert.equal(overflow.length, 1);
  assert.ok(overflow.join("\n").includes(specNode(built, "nested").id));
});

test("overflow uses container-local geometry when the container is rotated", async () => {
  const built = await render({
    type: "FRAME",
    width: 100,
    height: 100,
    children: [{ type: "RECTANGLE", key: "child", width: 20, height: 20 }],
  });
  const root = await figma.getNodeByIdAsync(built.id);
  const child = await figma.getNodeByIdAsync(specNode(built, "child").id);
  root.absoluteTransform = [
    [0, -1, 0],
    [1, 0, 0],
  ];
  child.absoluteTransform = [
    [0, -1, -20],
    [1, 0, 90],
  ];
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await edit(built, { width: 100 });
  assert.match(warnings().join("\n"), / overflows /);
  child.absoluteTransform = [
    [0, -1, -20],
    [1, 0, 80],
  ];
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await edit(built, { width: 100 });
  assert.equal(warnings().length, 0);
});

test("a subtree replace takes its overflow off the canvas with it", async () => {
  const built = await render({
    type: "FRAME", name: "shell", width: 200, height: 100, layout: { mode: "row", gap: 0 },
    children: [
      { type: "FRAME", key: "old", width: "fill", height: "fill", layout: { mode: "row" }, children: [
        // Squeezed to nothing while the replacement shares the row, and gone by the time
        // diagnostics look — `removed` answers only for the node replace() deleted, not its children.
        { type: "FRAME", width: "fill", height: "fill", layout: { mode: "row" }, children: [{ type: "RECTANGLE", width: 150, height: 20 }] },
      ] },
    ],
  });
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await replace(specNode(built, "old").id, {
    type: "FRAME", width: "50%", height: "fill", layout: { mode: "row" },
    children: [{ type: "RECTANGLE", width: 20, height: 20 }],
  });
  assert.equal(warnings().join("\n"), "");
});

test("overflow names the worst child, axis and excess, counts other children, and explains clipping", async () => {
  const r = await render({ type: "FRAME", name: "Header", width: 100, height: 100, children: [
    { type: "RECTANGLE", name: "Scrim", width: 200, height: 100 },
    { type: "RECTANGLE", name: "Badge", width: 120, height: 100 },
  ] });
  assert.equal(warnings().find(line => line.includes('"Scrim"')), '[warn] ' + r.children![0].id + ' "Scrim" overflows ' + r.id + ' "Header" by 100px on x and 1 more; the parent does not clip, so the excess paints outside it.');
});

test("a clipping parent's hidden children get their own line; its partial crops fold into one line per run", async () => {
  const list = await render({ type: "FRAME", name: "List", width: 100, height: 100, clip: true, children: [
    { type: "RECTANGLE", name: "Row", width: 100, height: 124 },
    { type: "RECTANGLE", name: "Lost", width: 20, height: 20, left: 300, top: 0 },
  ] });
  const strip = await render({ type: "FRAME", name: "Strip", left: 400, width: 100, height: 100, clip: true, children: [
    { type: "RECTANGLE", name: "Bleed", width: 140, height: 100 },
  ] });
  const [row, lost] = list.children!;
  assert.deepEqual(warnings(), [
    '[warn] ' + lost.id + ' "Lost" sits entirely outside ' + list.id + ' "List", which clips, so it can\'t be seen at all.',
    "[warn] 2 children cropped by clipping parents (largest 40px): " + row.id + ", " + strip.children![0].id + ".",
  ]);
  // On the container's handle, its own detail.
  assert.match(list.warnings![0].message, new RegExp("1 child is cropped by " + list.id + ' "List" \\(largest 24px\\): ' + row.id));
});

test("overflow inside an instance is its component's design, not the author's, and is not reported", async () => {
  const photo = await component({ type: "FRAME", name: "Photo/Hero", width: 100, height: 100, children: [
    { type: "RECTANGLE", name: "Image", width: 160, height: 100 },
  ] });
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  await render({ type: "INSTANCE", componentId: photo.id, left: 500, top: 0 });
  assert.deepEqual(warnings(), []);
});

test("overflow a later verb in the call fixes is not reported", async () => {
  const card = await render({ type: "FRAME", name: "Card", width: 100, height: 100, children: [
    { type: "RECTANGLE", name: "Bar", width: 140, height: 20 },
  ] });
  assert.match(warnings().join("\n"), /"Bar" overflows/);
  await edit(card, { width: 200 });
  assert.deepEqual(warnings(), []);
});

test("a verb that rolls back leaves the conditions exactly as they stood before it", async () => {
  const card = await render({ type: "FRAME", name: "Card", width: 100, height: 100, children: [
    { type: "RECTANGLE", name: "Bar", width: 140, height: 20 },
  ] });
  const before = warnings();
  assert.equal(before.length, 1);
  // The success commit is the one failure point after the conditions are re-judged (the width fixed
  // the overflow, so the record was removed): the rollback must put it back.
  const commit = figma.commitUndo.bind(figma);
  let commits = 0;
  figma.commitUndo = () => { if (++commits === 2) throw new Error("refused"); commit(); };
  await assert.rejects(edit(card, { width: 300 }));
  figma.commitUndo = commit;
  assert.deepEqual(warnings(), before);
});

test("a root moved clear later in the call no longer reports landing on top of other work", async () => {
  await render({ type: "FRAME", name: "first", width: 100, height: 100 });
  const second = await render({ type: "FRAME", name: "second", left: 0, top: 0, width: 100, height: 100 });
  assert.match(warnings().join("\n"), /"second" at 0,0 \(100×100\) landed on top of 1 node/);
  await edit(second, { left: 300 } as never);
  assert.deepEqual(warnings(), []);
});

test("overflow along an axis a clipping frame scrolls on is not reported, and the other axis still is", async () => {
  const list = await render({ type: "FRAME", name: "List", width: 100, height: 100, clip: true, overflowY: "auto", children: [
    { type: "RECTANGLE", name: "Rows", width: 100, height: 400 },
  ] });
  assert.deepEqual(warnings(), []);
  await edit(list.children![0], { width: 150 });
  assert.match(warnings().join("\n"), /1 child cropped by a clipping parent \(50px\)/);
});

test("a scrolling frame that doesn't clip still reports what paints outside it", async () => {
  await render({ type: "FRAME", name: "Feed", width: 100, height: 100, overflowY: "auto", children: [
    { type: "RECTANGLE", name: "Rows", width: 100, height: 400 },
  ] });
  assert.match(warnings().join("\n"), /"Rows" overflows .* by 300px on y;/);
});

// createComponentFromNode replaces the frame the build sized with a new COMPONENT node, and live
// throws on every read of the frame it destroyed. Diagnostics must judge the component instead.
test("a built or promoted component's sizing diagnostics follow the component, not the frame it replaced", async () => {
  const built = await component({ type: "FRAME", name: "Card", left: 0, top: 0, width: 100, height: 40, children: [
    { type: "RECTANGLE", name: "Bar", width: 200, height: 20 },
  ] }, { name: "Card" });
  assert.deepEqual(warnings(), ['[warn] ' + built.children![0].id + ' "Bar" overflows ' + built.id + ' "Card" by 100px on x; the parent does not clip, so the excess paints outside it.']);
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);

  const live = await render({ type: "FRAME", name: "Tile", left: 300, top: 0, width: 300, height: 40, children: [
    { type: "RECTANGLE", name: "Fill", width: 150, height: 20 },
  ] });
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const promoted = await component({ id: live.id, width: 100 } as never, { name: "Tile" });
  assert.deepEqual(warnings(), ['[warn] ' + live.children![0].id + ' "Fill" overflows ' + promoted.id + ' "Tile" by 50px on x; the parent does not clip, so the excess paints outside it.']);
});

// Outside an instance no refused resize has been seen live, so a miss warns rather than failing the
// write. A bound excuses only the size it clamps to, never an ignored resize.
test("a resize Figma ignores outside an instance warns instead of failing", async () => {
  const built = await render({ type: "FRAME", width: 200, height: 60 });
  const node = await figma.getNodeByIdAsync(built.id);
  // An inert bound, as a frame that left auto layout may keep; Figma refuses writing one here.
  node._maxHeight = 40;
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  node.resize = () => {};
  await edit(built, { height: 48 });
  assert.match(warnings().join("\n"), /flcm\.edit: asked for height 48; Figma made it 60/);
  await edit(built, { maxHeight: "none" });
  assert.equal(node.maxHeight, null);
});

// A built node is sized before its words are recorded; the clamp and the miss still excuse them.
test("a node render builds keeps its clamp and resize-miss warnings instead of rolling back", async () => {
  const clamped = await render({ type: "FRAME", layout: { mode: "row" }, children: [{ type: "RECTANGLE", name: "C", width: 50, height: 10, minWidth: 100 }] });
  assert.equal((await figma.getNodeByIdAsync(clamped.children![0].id)).width, 100);
  assert.match(warnings().join("\n"), /size constrained by minWidth 100/);
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const create = figma.createRectangle.bind(figma);
  figma.createRectangle = () => {
    const rect = create();
    const resize = rect.resize.bind(rect);
    rect.resize = (width: number, height: number) => resize(Math.min(width, 30), height);
    return rect;
  };
  const missed = await render({ type: "FRAME", width: 100, height: 100, children: [{ type: "RECTANGLE", width: 50, height: 10 }] });
  assert.equal((await figma.getNodeByIdAsync(missed.children![0].id)).width, 30);
  assert.match(warnings().join("\n"), /asked for width 50; Figma made it 30/);
});
