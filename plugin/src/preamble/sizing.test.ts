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
import { warnings as diagnostics } from "./warnings.js";
const warnings = () => diagnostics.summary();
beforeEach(() => {
  figma = createFigmaMock();
  diagnostics.discardFrom(0);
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
    diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
  const handles = await editMany([
    { id: specNode(built, "clipped").id, width: 90 },
    { id: specNode(built, "outer").id, width: 190 },
    { id: specNode(built, "nested").id, height: 35 },
  ]);
  assert.equal(handles.length, 3);
  const overflow = warnings().filter((message) => message.includes(" overflows "));
  assert.equal(overflow.length, 2);
  assert.ok(overflow.some(line => line.includes("the parent clips")));
  assert.ok(overflow.some(line => line.includes("the parent does not clip")));
  assert.ok(overflow.join("\n").includes(specNode(built, "clipped").id));
  assert.ok(overflow.join("\n").includes(specNode(built, "nested").id));
  assert.ok(!overflow.join("\n").includes(specNode(built, "unaffected").id));
  assert.equal(overflow.join("\n").split(specNode(built, "nested").id).length, 2);
  diagnostics.discardFrom(0);
  await edit(specNode(built, "clipped"), { opacity: 0.5 });
  assert.equal(warnings().length, 0);
});

test("overflow is measured after all batch sizes settle", async () => {
  const built = await render({
    type: "FRAME",
    width: 200,
    height: 100,
    children: [{ type: "RECTANGLE", key: "child", width: 180, height: 40 }],
  });
  diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
  await edit(built, { width: 100 });
  assert.match(warnings().join("\n"), / overflows /);
  child.absoluteTransform = [
    [0, -1, -20],
    [1, 0, 80],
  ];
  diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
  const clipped = await render({ type: "FRAME", name: "List", width: 100, height: 100, clip: true, children: [
    { type: "RECTANGLE", name: "Row", width: 100, height: 124 },
  ] });
  assert.equal(warnings()[0], '[warn] ' + clipped.children![0].id + ' "Row" overflows ' + clipped.id + ' "List" by 24px on y; the parent clips, so the excess is invisible.');
});

// createComponentFromNode replaces the frame the build sized with a new COMPONENT node, and live
// throws on every read of the frame it destroyed. Diagnostics must judge the component instead.
test("a built or promoted component's sizing diagnostics follow the component, not the frame it replaced", async () => {
  const built = await component({ type: "FRAME", name: "Card", left: 0, top: 0, width: 100, height: 40, children: [
    { type: "RECTANGLE", name: "Bar", width: 200, height: 20 },
  ] }, { name: "Card" });
  assert.deepEqual(warnings(), ['[warn] ' + built.children![0].id + ' "Bar" overflows ' + built.id + ' "Card" by 100px on x; the parent does not clip, so the excess paints outside it.']);
  diagnostics.discardFrom(0);

  const live = await render({ type: "FRAME", name: "Tile", left: 300, top: 0, width: 300, height: 40, children: [
    { type: "RECTANGLE", name: "Fill", width: 150, height: 20 },
  ] });
  diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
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
  diagnostics.discardFrom(0);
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
