/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import type { FlcmError } from "./flcm-error.js";
import { specNode } from "../../harness/spec-node.js";
// flcm.edit — the mutate verb. What must not regress silently: a delta applies exactly its fields
// through the shared appliers (the header's named hazard — riding a compiler would inject
// layout.mode "none" and turn a recolor into an auto-layout kill), validation rejects with ZERO
// writes, legality is per node type (create's own word sets), and a Figma refusal surfaces as a
// pointer error carrying the target's identity. The undo scaffold's call sequence is pinned by
// mutation-lock.test.ts, not re-asserted here.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { inNextRun } from "../../harness/next-run.js";
import { image } from "./value-sugar.js";
import { render, edit } from "./runtime.js";
import { get } from "./read.js";

let figma = createFigmaMock();

beforeEach(() => {
  figma = createFigmaMock();
});

async function renderKeyedRowFrame() {
  const out = await render({
    type: "FRAME",
    key: "card",
    fill: "#0000ff",
    layout: { mode: "row", gap: 16, padding: 8 },
    children: [{ type: "RECTANGLE", key: "box", width: 40, height: 40 }],
  });
  return figma.getNodeByIdAsync(specNode(out, "card").id);
}

test("a recolor is a recolor: fill and opacity change, the frame's auto-layout survives", async () => {
  const node = await renderKeyedRowFrame();
  const handle = await edit("card", { fill: "#ff0000", opacity: 0.5 });
  assert.deepEqual(node.fills[0].color, { r: 1, g: 0, b: 0 });
  assert.equal(node.opacity, 0.5);
  // The hazard the module header names: a compiler-routed delta would write layoutMode "NONE".
  assert.equal(node.layoutMode, "HORIZONTAL");
  assert.equal(node.itemSpacing, 16);
  // The returned handle is the node's updated identity + live geometry, same as a find hit.
  assert.equal(handle.id, node.id);
  assert.equal(handle.key, "card");
});

test("visible, locked, and name — scene words — land on the live node", async () => {
  const node = await renderKeyedRowFrame();
  await edit("card", { visible: false, locked: true, name: "hidden card" });
  assert.equal(node.visible, false);
  assert.equal(node.locked, true);
  assert.equal(node.name, "hidden card");
});

test("vocabulary rejections happen before any write: unknown prop, key, bare x/y, empty delta", async () => {
  const node = await renderKeyedRowFrame();
  const logBefore = [...figma.undoLog];
  await assert.rejects(edit("card", { wat: 1 } as never), /flcm\.edit: unknown prop "wat"/);
  await assert.rejects(edit("card", { key: "rekeyed" } as never), /a FRAME doesn't take the prop "key": it is set only when the node is created — .*set it in the render that creates the node/);
  await assert.rejects(edit("card", { x: 10 } as never), /use `left`\/`top`/);
  await assert.rejects(edit("card", {}), /empty/);
  // A mistyped scalar rejects the WHOLE delta — the valid fill beside it must not land as a
  // partial write (QuickJS has no type checking, so this is the runtime's only line of defense).
  await assert.rejects(
    edit("card", { fill: "#ff0000", opacity: "bad" } as never),
    /opacity\b.*must be a number/,
  );
  // Named words whose values are all null/undefined compile to nothing — same hazard as {}.
  await assert.rejects(edit("card", { fill: undefined }), /this delta changes nothing/);
  // All rejected before the entry seal: no undo activity, node untouched.
  assert.deepEqual(figma.undoLog, logBefore);
  assert.deepEqual(node.fills[0].color, { r: 0, g: 0, b: 1 });
});

test("legality is per node type: a LINE takes no fill, exactly as LINE does", async () => {
  const out = await render({
    type: "FRAME",
    width: 100,
    height: 100,
    children: [{ type: "LINE", key: "rule", width: 80 }],
  });
  await assert.rejects(edit("rule", { fill: "#ff0000" }), (err: FlcmError) => {
    assert.equal(err.kind, "authoring");
    assert.equal(err.path, "flcm.edit");
    assert.equal(err.node?.type, "LINE");
    assert.match(err.message, /^flcm\.edit: LINE "LINE" \(id "[^"]+"\): a LINE doesn't take the prop "fill"; drop it\. Every prop a LINE takes is in the "props" section of the flcm reference\./);
    return true;
  });
  const node = await figma.getNodeByIdAsync(specNode(out, "rule").id);
  await edit("rule", { stroke: "#ff0000" });
  assert.deepEqual(node.strokes[0].color, { r: 1, g: 0, b: 0 });
});

test("a node type with no vocabulary of its own takes only the shared words, and the error names both", async () => {
  // A POLYGON is a real node type flcm can't create and has assigned no edit words — the
  // conservative floor. (COMPONENT/COMPONENT_SET/SLOT have their own vocabularies; see
  // component-edit.test.ts.)
  const polygon = figma.createPolygon();
  figma.currentPage.appendChild(polygon);
  await assert.rejects(edit(polygon.id, { fill: "#ff0000" }), /a POLYGON doesn't take the prop "fill"; drop it\. A POLYGON takes only "name", "opacity", /);
  const handle = await edit(polygon.id, { name: "renamed", visible: false });
  assert.equal(polygon.name, "renamed");
  assert.equal(polygon.visible, false);
  assert.equal(handle.id, polygon.id);
  // SLICE has no blend mixin at all — opacity would be an undo step that changed nothing.
  const slice = figma.createSlice();
  await assert.rejects(edit(slice.id, { opacity: 0.5 }), /a SLICE doesn't take the prop "opacity"; drop it\. A SLICE takes only "name", "visible", "locked", "exportSettings"\./);
});

test("an image fill in a delta fetches bytes through the host channel and stamps flcm/image", async () => {
  const node = await renderKeyedRowFrame();
  const url = "https://cdn.example.com/a.jpg";
  const g = globalThis as { __flcmHost?: unknown };
  g.__flcmHost = { callStarted: () => 0, callSettled: () => {}, callServer: async (_capability: string, urls: string[]) =>
      Object.fromEntries(urls.map((u) => [u, Buffer.from("fake-image-bytes").toString("base64")])),
    runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
  try {
    await edit("card", { fill: image(url) });
  } finally {
    delete g.__flcmHost;
  }
  assert.equal(node.fills[0].type, "IMAGE");
  assert.equal(JSON.parse(node.getPluginData("flcm/image")).url, url);
  // Replacing the image with a solid must wipe the provenance — a stale url would claim the
  // solid paint came from an image.
  await edit("card", { fill: "#00ff00" });
  assert.equal(node.getPluginData("flcm/image"), "");
});

test('"none" is the removal word: fill/stroke/effects clear with a real write, not a skip', async () => {
  const out = await render({
    type: "FRAME",
    width: 100,
    height: 100,
    children: [
      {
        type: "RECTANGLE",
        key: "box",
        width: 40,
        height: 40,
        fill: "#0000ff",
        stroke: "#000000",
        effects: { boxShadow: "0px 2px 4px rgba(0, 0, 0, 0.25)" },
      },
    ],
  });
  const node = await figma.getNodeByIdAsync(specNode(out, "box").id);
  assert.equal(node.fills.length, 1);
  assert.equal(node.effects.length, 1);
  await edit("box", { fill: "none", stroke: "none", effects: "none" });
  assert.deepEqual(node.fills, []);
  assert.deepEqual(node.strokes, []);
  assert.deepEqual(node.effects, []);
});

test('clearing an image fill with "none" wipes the flcm/image provenance too', async () => {
  const node = await renderKeyedRowFrame();
  const g = globalThis as { __flcmHost?: unknown };
  g.__flcmHost = { callStarted: () => 0, callSettled: () => {}, callServer: async (_capability: string, urls: string[]) =>
      Object.fromEntries(urls.map((u) => [u, Buffer.from("fake-image-bytes").toString("base64")])),
    runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
  try {
    await edit("card", { fill: image("https://cdn.example.com/b.jpg") });
  } finally {
    delete g.__flcmHost;
  }
  assert.notEqual(node.getPluginData("flcm/image"), "");
  await edit("card", { fill: "none" });
  assert.deepEqual(node.fills, []);
  assert.equal(node.getPluginData("flcm/image"), "");
});

test("fill→fixed/hug is a real inverse: the flow marks fill installed are cleared, not shadowed", async () => {
  const out = await render({
    type: "FRAME",
    key: "row",
    width: 300,
    height: 100,
    layout: { mode: "row" },
    children: [
      { type: "RECTANGLE", key: "grow", width: "fill", height: 40 },
      { type: "RECTANGLE", key: "tall", width: 40, height: "fill" },
    ],
  });
  const grow = await figma.getNodeByIdAsync(specNode(out, "grow").id);
  const tall = await figma.getNodeByIdAsync(specNode(out, "tall").id);
  assert.equal(grow.layoutGrow, 1);
  assert.equal(tall.layoutAlign, "STRETCH");
  await edit("grow", { width: 80 });
  assert.equal(grow.layoutGrow, 0);
  assert.equal(grow.width, 80);
  await edit("tall", { height: 40 });
  assert.equal(tall.layoutAlign, "INHERIT");
});

test('position:"none" returns an absolute child to flow; constraints deltas preserve the unnamed axis', async () => {
  const out = await render({
    type: "FRAME",
    key: "host",
    width: 200,
    height: 200,
    layout: { mode: "row" },
    children: [{ type: "RECTANGLE", key: "badge", width: 20, height: 20, left: 10, top: 10 }],
  });
  const badge = await figma.getNodeByIdAsync(specNode(out, "badge").id);
  assert.equal(badge.layoutPositioning, "ABSOLUTE");
  await edit("badge", { constraints: { x: "right" } });
  assert.equal(badge.constraints.horizontal, "MAX");
  await edit("badge", { constraints: { y: "bottom" } });
  // The unnamed x axis keeps MAX — applyConstraints' both-axes write would have reset it to MIN.
  assert.deepEqual(badge.constraints, { horizontal: "MAX", vertical: "MAX" });
  await edit("badge", { constraints: "none" });
  assert.deepEqual(badge.constraints, { horizontal: "MIN", vertical: "MIN" });
  await edit("badge", { position: "none" });
  assert.equal(badge.layoutPositioning, "AUTO");
});

test("a percent size resolves immediately against the live parent; the hug cycle rejects with zero writes", async () => {
  const out = await render({
    type: "FRAME",
    key: "fixed",
    width: 200,
    height: 100,
    children: [{ type: "RECTANGLE", key: "half", width: 40, height: 40 }],
  });
  const half = await figma.getNodeByIdAsync(specNode(out, "half").id);
  await edit("half", { width: "50%" });
  assert.equal(half.width, 100);
  // The one percent a runtime read can't break: in-flow % child of a hugging auto parent.
  const hug = await render({
    type: "FRAME",
    key: "hugrow",
    layout: { mode: "row" },
    children: [{ type: "RECTANGLE", key: "kid", width: 40, height: 40 }],
  });
  const kid = await figma.getNodeByIdAsync(specNode(hug, "kid").id);
  await assert.rejects(edit("kid", { width: "25%" }), /cycle/);
  assert.equal(kid.width, 40);
});

test('container ripples: alignItems:"stretch" walks the live children, a non-stretch write clears, a direction flip clears stranded marks', async () => {
  const out = await render({
    type: "FRAME",
    key: "row",
    width: 300,
    height: 120,
    layout: { mode: "row" },
    children: [
      { type: "RECTANGLE", key: "a", width: 40, height: 40 },
      { type: "RECTANGLE", key: "b", width: 40, height: 40 },
    ],
  });
  const row = await figma.getNodeByIdAsync(specNode(out, "row").id);
  const a = await figma.getNodeByIdAsync(specNode(out, "a").id);
  await edit("row", { layout: { alignItems: "stretch" } });
  assert.equal(a.layoutAlign, "STRETCH");
  await edit("row", { layout: { alignItems: "flex-start" } });
  assert.equal(a.layoutAlign, "INHERIT");
  // Re-stretch, then flip direction: the stranded marks are cleared by the mode applier.
  await edit("row", { layout: { alignItems: "stretch" } });
  assert.equal(a.layoutAlign, "STRETCH");
  await edit("row", { layout: { mode: "column" } });
  assert.equal(row.layoutMode, "VERTICAL");
  assert.equal(a.layoutAlign, "INHERIT");
  // And a gap-only delta lands without touching the mode (the recolor≠layout-kill discipline).
  await edit("row", { layout: { gap: 24 } });
  assert.equal(row.itemSpacing, 24);
  assert.equal(row.layoutMode, "VERTICAL");
});

test("left/top are presence-preserving per axis: `left` alone moves x and leaves the live y alone", async () => {
  const out = await render({
    type: "FRAME",
    key: "host",
    width: 200,
    height: 200,
    layout: { mode: "row" },
    children: [{ type: "RECTANGLE", key: "badge", width: 20, height: 20, left: 10, top: 10 }],
  });
  const badge = await figma.getNodeByIdAsync(specNode(out, "badge").id);
  await edit("badge", { left: 50 });
  assert.equal(badge.x, 50);
  assert.equal(badge.y, 10);
});

test("a percent on an ALREADY-absolute child of a hugging parent is legal — out of flow, no cycle", async () => {
  const out = await render({
    type: "FRAME",
    key: "hugrow",
    layout: { mode: "row" },
    children: [
      { type: "RECTANGLE", key: "kid", width: 40, height: 40 },
      { type: "RECTANGLE", key: "badge", width: 20, height: 20, left: 0, top: 0 },
    ],
  });
  const row = await figma.getNodeByIdAsync(specNode(out, "hugrow").id);
  const badge = await figma.getNodeByIdAsync(specNode(out, "badge").id);
  // The delta names no `left`/`top` — the guard must thread the LIVE positioning, not assume in-flow.
  await edit("badge", { width: "50%" });
  assert.equal(badge.width, row.width / 2);
});

test("parent-relative words against a PAGE parent reject loud: a page has no bounded size", async () => {
  await render({ type: "FRAME", key: "top", width: 200, height: 100 });
  await assert.rejects(edit("top", { width: "50%" }), /page has no bounded size/);
  await assert.rejects(edit("top", { width: "fill" }), /page has no bounded size/);
});

test('"hug" on a node with nothing to measure rejects; naming mode in the same delta legalizes it', async () => {
  const out = await render({
    type: "FRAME",
    key: "wrap",
    width: 200,
    height: 200,
    children: [
      { type: "RECTANGLE", key: "box", width: 40, height: 40 },
      { type: "FRAME", key: "inner", width: 100, height: 100 },
    ],
  });
  await assert.rejects(edit("box", { width: "hug" }), /"hug" sizes to content/);
  await assert.rejects(edit("inner", { width: "hug" }), /"hug" sizes to content/);
  const inner = await figma.getNodeByIdAsync(specNode(out, "inner").id);
  await edit("inner", { width: "hug", layout: { mode: "row" } });
  assert.equal(inner.layoutMode, "HORIZONTAL");
  assert.equal(inner.primaryAxisSizingMode, "AUTO");
});

test("a layout-mode flip keeps each child's fill on its literal axis, and pins it to px into free-form", async () => {
  const out = await render({
    type: "FRAME",
    key: "row",
    width: 300,
    height: 100,
    layout: { mode: "row" },
    children: [{ type: "RECTANGLE", key: "kid", width: "fill", height: 40 }],
  });
  const row = await figma.getNodeByIdAsync(specNode(out, "row").id);
  const kid = await figma.getNodeByIdAsync(specNode(out, "kid").id);
  const sizing = () => [kid.layoutSizingHorizontal, kid.layoutSizingVertical, kid.width, kid.height];
  // Every layout reads fill as a share of itself, so the fill is re-aimed: grow ↔ stretch ↔ FILL.
  for (const mode of ["column", "grid", "row"] as const) {
    await edit("row", { layout: mode === "grid" ? { mode, gridTemplateColumns: "1fr" } : { mode } });
    assert.deepEqual(sizing(), ["FILL", "FIXED", 300, 40], mode);
  }
  // Read after the flip, the frame pastes back as the same layout.
  await edit("row", { layout: { mode: "column" } });
  const { node: template } = await get(row);
  delete template.id;
  for (const child of template.children ?? []) delete child.id;
  const rebuilt = await figma.getNodeByIdAsync((await render(template)).id);
  const copy = rebuilt.children[0];
  assert.deepEqual([rebuilt.layoutMode, rebuilt.width, rebuilt.height], ["VERTICAL", 300, 100]);
  assert.deepEqual([copy.layoutSizingHorizontal, copy.width, copy.height], ["FILL", 300, 40]);
  // Free-form reads fill as the parent's box: the child keeps its px and no mark is left parked.
  await edit("row", { layout: { mode: "none" } });
  assert.deepEqual([kid.layoutGrow, kid.layoutAlign, kid.width, kid.height], [0, "INHERIT", 300, 40]);
  // A mark parked under free-form by the UI must not come back to life when a direction returns.
  kid.layoutGrow = 1;
  await edit("row", { layout: { mode: "row" } });
  assert.deepEqual([kid.layoutGrow, kid.width], [0, 300]);
});

test("a layout-mode flip keeps the frame's own hug or fixed size on each literal axis", async () => {
  const out = await render({
    type: "FRAME",
    key: "box",
    width: "hug",
    height: 200,
    layout: { mode: "row" },
    children: [{ type: "RECTANGLE", width: 40, height: 40 }],
  });
  const box = await figma.getNodeByIdAsync(out.id);
  const own = () => [box.layoutSizingHorizontal, box.layoutSizingVertical, box.width, box.height];
  for (const mode of ["column", "grid", "row"] as const) {
    await edit("box", { layout: mode === "grid" ? { mode, gridTemplateColumns: "auto" } : { mode } });
    assert.deepEqual(own(), ["HUG", "FIXED", 40, 200], mode);
  }
  // Into free-form a hug becomes the px it shows; back out, every axis is fixed at that px.
  await edit("box", { layout: { mode: "none" } });
  assert.deepEqual([box.width, box.height], [40, 200]);
  await render({ type: "FRAME", key: "free", width: 300, height: 200, children: [{ type: "RECTANGLE", width: 40, height: 40 }] });
  const free = await figma.getNodeByIdAsync((await edit("free", { layout: { mode: "row" } })).id);
  assert.deepEqual([free.layoutSizingHorizontal, free.layoutSizingVertical, free.width, free.height], ["FIXED", "FIXED", 300, 200]);
});

test("a LINE's `width` is its length: it fills under a column, and nothing else sizes it", async () => {
  const out = await render({
    type: "FRAME",
    width: 100,
    height: 100,
    layout: { mode: "column", padding: 10 },
    children: [{ type: "LINE", key: "rule", width: 80 }],
  });
  const line = await figma.getNodeByIdAsync(specNode(out, "rule").id);
  await edit("rule", { width: "fill" });
  assert.equal(line.width, 80); // the column's content width
  assert.equal(line.height, 0);
  await edit("rule", { width: 40 });
  assert.equal(line.width, 40);
  await assert.rejects(edit("rule", { width: "hug" }), /"hug" and "N%" have no meaning on a line/);
  await assert.rejects(edit("rule", { width: "80" } as never), /width: .*expected a number, "Npx", "fill" or \{ variable \} — a bare number in a string other than 0 needs px/);
  await assert.rejects(edit("rule", { width: "50%" } as never), /width: .*expected a number, "Npx", "fill" or \{ variable \}/);
  // Out of the flow nothing supplies the length.
  await render({ type: "FRAME", width: 100, height: 100, children: [{ type: "LINE", key: "loose", width: 20 }] });
  await assert.rejects(edit("loose", { width: "fill" }), /a LINE fills only as an in-flow child of a row or column/);
  // A rotation composes after the fill, so the two together are the vertical divider Figma can't make.
  const rotated = /a rotated LINE cannot use width: "fill".*RECTANGLE 1px wide/s;
  await assert.rejects(
    render({ type: "FRAME", width: 100, height: 100, layout: { mode: "row" }, children: [{ type: "LINE", width: "fill", rotation: 90 }] }),
    rotated,
  );
  await assert.rejects(edit("rule", { rotation: 90, width: "fill" }), rotated);
  await edit("rule", { width: "fill" });
  await assert.rejects(edit("rule", { rotation: 90 }), rotated); // the fill is already live
  await edit("rule", { width: 40, rotation: 90 });
  await assert.rejects(edit("rule", { width: "fill" }), rotated); // the rotation is already live
  await edit("rule", { rotation: 0, width: "fill" });
  assert.equal(line.width, 80);
});

test("a TEXT size delta preloads the node's font before the mutating span", async () => {
  const out = await render({
    type: "FRAME",
    width: 300,
    height: 100,
    children: [{ type: "TEXT", text: "hello", key: "label" }],
  });
  const label = await figma.getNodeByIdAsync(specNode(out, "label").id);
  figma.fontLoads.length = 0;
  await inNextRun(() => edit("label", { width: 120 }));
  assert.deepEqual(figma.fontLoads, [{ family: "Inter", style: "Regular" }]);
  assert.equal(label.textAutoResize, "HEIGHT");
  assert.equal(label.width, 120);
  // A non-size delta on the same node loads nothing — the preload is for the resize handshake only.
  figma.fontLoads.length = 0;
  await inNextRun(() => edit("label", { opacity: 0.5 }));
  assert.deepEqual(figma.fontLoads, []);
});

test("a percent resolves against a hug-mode parent whose axis is realized from above (FILL) — no false cycle", async () => {
  // The inner row's height is hug-MODE (counterAxisSizingMode AUTO) but effectively FILL: its own
  // parent stretches it. The guard must read the EFFECTIVE sizing, not the internal axis mode.
  const out = await render({
    type: "FRAME",
    key: "outer",
    width: 300,
    height: 200,
    layout: { mode: "row" },
    children: [
      {
        type: "FRAME",
        key: "inner",
        width: 100,
        height: "fill",
        layout: { mode: "row" },
        children: [{ type: "RECTANGLE", key: "kid", width: 40, height: 40 }],
      },
    ],
  });
  const inner = await figma.getNodeByIdAsync(specNode(out, "inner").id);
  const kid = await figma.getNodeByIdAsync(specNode(out, "kid").id);
  await edit("kid", { height: "50%" });
  assert.equal(kid.height, inner.height / 2);
});

test("un-filling while going absolute clears the mark; a direction flip clears marks parked on absolute children", async () => {
  const out = await render({
    type: "FRAME",
    key: "row",
    width: 300,
    height: 100,
    layout: { mode: "row" },
    children: [
      { type: "RECTANGLE", key: "grow", width: "fill", height: 40 },
      { type: "RECTANGLE", key: "tall", width: 40, height: 40 },
    ],
  });
  const grow = await figma.getNodeByIdAsync(specNode(out, "grow").id);
  assert.equal(grow.layoutGrow, 1);
  // The delta both lifts the node out of flow AND replaces the filled width — the mark must not
  // survive parked on the absolute node, or position:"none" later resurrects the fill.
  await edit("grow", { left: 0, top: 0, width: 80 });
  assert.equal(grow.layoutGrow, 0);
  await edit("grow", { position: "none" });
  assert.equal(grow.layoutGrow, 0);
  // A mark parked by absolute ALONE is cleared when the container changes direction — rejoining
  // the flow later must not fill along an axis the mark never meant.
  const tall = await figma.getNodeByIdAsync(specNode(out, "tall").id);
  await edit("tall", { width: "fill" });
  assert.equal(tall.layoutGrow, 1);
  await edit("tall", { left: 0, top: 0 });
  assert.equal(tall.layoutGrow, 1); // parked, positioning is ABSOLUTE
  await edit("row", { layout: { mode: "column" } });
  assert.equal(tall.layoutGrow, 0);
});

test('a numeric TEXT height fixes the box (NONE + size) on create and edit; "hug" restores auto height', async () => {
  const out = await render({
    type: "FRAME",
    width: 300,
    height: 100,
    children: [
      { type: "TEXT", text: "fixed box", key: "box", width: 120, height: 48 },
      { type: "TEXT", text: "half", key: "half", width: 120, height: "50%" },
      { type: "TEXT", text: "hello", key: "label", width: 120 },
    ],
  });
  const box = await figma.getNodeByIdAsync(specNode(out, "box").id);
  assert.equal(box.textAutoResize, "NONE");
  assert.deepEqual([box.width, box.height], [120, 48]);
  const half = await figma.getNodeByIdAsync(specNode(out, "half").id);
  assert.equal(half.textAutoResize, "NONE");
  assert.deepEqual([half.width, half.height], [120, 50]);
  const label = await figma.getNodeByIdAsync(specNode(out, "label").id);
  assert.equal(label.textAutoResize, "HEIGHT");
  await edit("label", { height: 80 });
  assert.equal(label.textAutoResize, "NONE");
  assert.deepEqual([label.width, label.height], [120, 80]);
  // A width-only edit keeps the fixed box; "hug" hands the height back to the content.
  await edit("label", { width: 140 });
  assert.equal(label.textAutoResize, "NONE");
  assert.equal(label.height, 80);
  await edit("label", { height: "hug" });
  assert.equal(label.textAutoResize, "HEIGHT");
  assert.equal(label.width, 140);
});

test('height: "hug" on a TEXT is the un-fill: it lifts a flow fill and the height follows the content again', async () => {
  const out = await render({
    type: "FRAME",
    width: 300,
    height: 100,
    layout: { mode: "row" },
    children: [{ type: "TEXT", text: "hello", key: "label", height: "fill" }],
  });
  const label = await figma.getNodeByIdAsync(specNode(out, "label").id);
  assert.equal(label.layoutAlign, "STRETCH");
  label.textAutoResize = "NONE"; // what Figma does to a vertically filled text
  await edit("label", { height: "hug" });
  assert.equal(label.layoutAlign, "INHERIT");
  assert.equal(label.textAutoResize, "HEIGHT");
  // Already hugging: a no-op, not a rejection — a spread `get` result carries nothing that trips it.
  await edit("label", { height: "hug" });
  assert.equal(label.textAutoResize, "HEIGHT");
});

test("edit validates boldWeight through the same content compile as create", async () => {
  await render({
    type: "FRAME",
    width: 300,
    height: 100,
    children: [{ type: "TEXT", text: "hello", key: "label" }],
  });
  await assert.rejects(
    edit("label", { text: "**hi**", boldWeight: { weight: 700 } }),
    /boldWeight: must be a number/,
  );
});

test("a present-but-malformed structured value rejects the WHOLE delta — no partial apply", async () => {
  const node = await renderKeyedRowFrame();
  await assert.rejects(
    edit("card", { fill: "#ff0000", position: false } as never),
    /position\b.*must be "absolute" or "none"/,
  );
  await assert.rejects(
    edit("card", { fill: "#ff0000", layout: false } as never),
    /layout: must be an object/,
  );
  await assert.rejects(
    edit("card", { fill: "#ff0000", layout: { padding: [] } } as never),
    /layout\.padding: must be a number, a CSS box shorthand/,
  );
  await assert.rejects(
    edit("card", { fill: "#ff0000", constraints: [] } as never),
    /constraints\b.*must be an object/,
  );
  assert.deepEqual(node.fills[0].color, { r: 0, g: 0, b: 1 }); // the valid fill beside them never landed
});

test("container words on a frame that isn't (or won't be) row/column reject; naming mode legalizes", async () => {
  const out = await render({
    type: "FRAME",
    key: "wrap",
    width: 200,
    height: 200,
    children: [{ type: "FRAME", key: "free", width: 100, height: 100 }],
  });
  const free = await figma.getNodeByIdAsync(specNode(out, "free").id);
  await assert.rejects(edit("free", { layout: { gap: 24 } }), /need an auto-layout/);
  // Killing auto-layout and spacing it in the same breath is a contradiction — reject that too.
  const row = await renderKeyedRowFrame();
  await assert.rejects(
    edit("card", { layout: { mode: "none", gap: 24 } }),
    /leaves this frame free-form/,
  );
  assert.equal(row.layoutMode, "HORIZONTAL");
  await edit("free", { layout: { mode: "row", gap: 24 } });
  assert.equal(free.layoutMode, "HORIZONTAL");
  assert.equal(free.itemSpacing, 24);
});

test('LINE({ stroke: "none" }) constructs the explicit no-stroke — the same word edit speaks', async () => {
  const out = await render({
    type: "FRAME",
    width: 100,
    height: 100,
    children: [
      { type: "LINE", key: "bare", width: 80, stroke: "none" },
      { type: "LINE", key: "plain", width: 80 },
    ],
  });
  const bare = await figma.getNodeByIdAsync(specNode(out, "bare").id);
  assert.deepEqual(bare.strokes, []); // the clear is written over createLine's default black
  const plain = await figma.getNodeByIdAsync(specNode(out, "plain").id);
  assert.equal(plain.strokes.length, 1); // an OMITTED stroke keeps the live default — absence isn't removal
});

test("re-sizing an axis whose fill mark sits parked on an ABSOLUTE child still un-fills it", async () => {
  const out = await render({
    type: "FRAME",
    key: "row",
    width: 300,
    height: 100,
    layout: { mode: "row" },
    children: [{ type: "RECTANGLE", key: "grow", width: "fill", height: 40 }],
  });
  const grow = await figma.getNodeByIdAsync(specNode(out, "grow").id);
  await edit("grow", { left: 0, top: 0 });
  assert.equal(grow.layoutGrow, 1); // parked
  await edit("grow", { width: 80 }); // named fixed while absolute — the parked mark must go
  assert.equal(grow.layoutGrow, 0);
  // And the one-delta return-to-flow + resize: the new size governs, not the old fill.
  await edit("grow", { left: 0, top: 0 });
  await edit("row", { layout: { alignItems: "flex-start" } }); // unrelated container edit, marks stay
  await edit("grow", { position: "none", width: 60 });
  assert.equal(grow.layoutGrow, 0);
  assert.equal(grow.width, 60);
});

test('TEXT height:"fill" needs a flow to fill: free-form parent and absolute text reject', async () => {
  await render({
    type: "FRAME",
    key: "free",
    width: 200,
    height: 200,
    children: [{ type: "TEXT", text: "a", key: "t1" }],
  });
  await assert.rejects(edit("t1", { height: "fill" }), /fill its height as an in-flow child/);
  await render({
    type: "FRAME",
    key: "row",
    width: 200,
    height: 200,
    layout: { mode: "row" },
    children: [{ type: "TEXT", text: "b", key: "t2", left: 0, top: 0 }],
  });
  await assert.rejects(edit("t2", { height: "fill" }), /fill its height as an in-flow child/);
  // In flow under a row it's legal — the parent realizes it via STRETCH.
  const inRow = await render({
    type: "FRAME",
    key: "row2",
    width: 200,
    height: 200,
    layout: { mode: "row" },
    children: [{ type: "TEXT", text: "c", key: "t3" }],
  });
  const t3 = await figma.getNodeByIdAsync(specNode(inRow, "t3").id);
  await edit("t3", { height: "fill" });
  assert.equal(t3.layoutAlign, "STRETCH");
});

test("an unknown padding key rejects the whole delta instead of compiling to zero padding", async () => {
  const node = await renderKeyedRowFrame();
  await assert.rejects(
    edit("card", { fill: "#ff0000", layout: { padding: { wat: 12 } } } as never),
    /layout\.padding: unknown prop "wat"/,
  );
  assert.deepEqual(node.fills[0].color, { r: 0, g: 0, b: 1 });
});

test("a length edit takes over from a UI-authored fill: the grow mark clears and the length governs", async () => {
  const out = await render({
    type: "FRAME",
    key: "row",
    width: 300,
    height: 100,
    layout: { mode: "row" },
    children: [{ type: "LINE", key: "rule", width: 100 }],
  });
  const rule = await figma.getNodeByIdAsync(specNode(out, "rule").id);
  rule.layoutGrow = 1; // flcm can't author this on a line — a human did, in the Figma UI
  await edit("rule", { width: 80 });
  assert.equal(rule.layoutGrow, 0);
  assert.equal(rule.width, 80);
});

test("un-stretching the container reaches a mark parked on an ABSOLUTE child too", async () => {
  const out = await render({
    type: "FRAME",
    key: "row",
    width: 300,
    height: 120,
    layout: { mode: "row", alignItems: "stretch" },
    children: [{ type: "RECTANGLE", key: "a", width: 40 }],
  });
  const a = await figma.getNodeByIdAsync(specNode(out, "a").id);
  assert.equal(a.layoutAlign, "STRETCH");
  await edit("a", { left: 0, top: 0 });
  await edit("row", { layout: { alignItems: "flex-start" } });
  await edit("a", { position: "none" });
  assert.equal(a.layoutAlign, "INHERIT"); // no resurrected stretch the container no longer asks for
});

test("a Figma refusal mid-apply rolls back and the error is a pointer: identity + Figma's reason", async () => {
  const node = await renderKeyedRowFrame();
  Object.defineProperty(node, "fills", {
    set() {
      throw new Error("in set_fills: Expected an array of paints");
    },
  });
  await assert.rejects(edit("card", { fill: "#ff0000" }), (err: FlcmError) => {
    assert.equal(err.kind, "figma");
    assert.deepEqual(err.node, { type: "FRAME", name: node.name, id: node.id });
    assert.match(err.message, /^flcm\.edit: FRAME "[^"]+" \(id "\d+:\d+"\): Figma refused a change to this layer: "in set_fills/);
    assert.match(err.message, /Nothing from this call was kept/);
    return true;
  });
});

// ——— the TEXT words (text / textStyle / fill / boldWeight) ———

async function renderKeyedText(
  content: Parameters<typeof text>[0] = "hello",
  props: Parameters<typeof text>[1] = {},
) {
  const out = await render({
    type: "FRAME",
    width: 300,
    height: 100,
    children: [{ type: "TEXT", text: content, key: "label", ...props }],
  });
  return figma.getNodeByIdAsync(specNode(out, "label").id);
}

test("`content` with a plain string replaces the whole text, preloading the live font first", async () => {
  const node = await renderKeyedText("hello");
  figma.fontLoads.length = 0;
  await inNextRun(() => edit("label", { text: "goodbye" }));
  assert.equal(node.characters, "goodbye");
  // The reflow re-lays the existing font — loaded before the mutating span, like create's preload.
  assert.deepEqual(figma.fontLoads[0], { family: "Inter", style: "Regular" });
});

test("a fontSize/lineHeight nudge lands WITHOUT re-writing the base font — presence-gated, unlike create", async () => {
  const node = await renderKeyedText("hello", { textStyle: { fontWeight: "bold" } });
  assert.deepEqual(node.fontName, { family: "Inter", style: "Bold" });
  await edit("label", { textStyle: { fontSize: 24 } });
  assert.equal(node.fontSize, 24);
  // The hazard applyTextProps's presence gate exists for: an unenriched default-triple write here
  // would reset Bold to Regular.
  assert.deepEqual(node.fontName, { family: "Inter", style: "Bold" });
});

test("a weight-only delta enriches the rest of the triple from the LIVE font — the italic survives", async () => {
  const node = await renderKeyedText("hello", { textStyle: { fontStyle: "italic" } });
  assert.deepEqual(node.fontName, { family: "Inter", style: "Italic" });
  await edit("label", { textStyle: { fontWeight: "bold" } });
  // Without enrichment the resolve would key (default family, bold, upright) and land plain "Bold".
  assert.deepEqual(node.fontName, { family: "Inter", style: "Bold Italic" });
});

test("enrichment decodes a COMBINED live label: a family-anchor on Bold Italic keeps both axes", async () => {
  const node = await renderKeyedText("hello", {
    textStyle: { fontWeight: 700, fontStyle: "italic" },
  });
  assert.deepEqual(node.fontName, { family: "Inter", style: "Bold Italic" });
  await edit("label", { textStyle: { fontFamily: "Inter" } });
  // "Bold Italic" carries weight AND slant in one label — a naive weight lookup on the whole
  // string reads 400 and silently de-bolds (the liveFontWords regression).
  assert.deepEqual(node.fontName, { family: "Inter", style: "Bold Italic" });
});

test("a malformed fontWeight rejects the whole delta instead of silently resetting to regular", async () => {
  const node = await renderKeyedText("hello", { textStyle: { fontWeight: 700 } });
  await assert.rejects(
    edit("label", { textStyle: { fontWeight: true } } as never),
    /textStyle\.fontWeight: expected a number 1–1000, or a weight name/,
  );
  assert.deepEqual(node.fontName, { family: "Inter", style: "Bold" }); // the weight never saw the boolean
});

test("a partial font delta on a MIXED text rejects; anchoring fontFamily makes it a whole-node reset", async () => {
  const node = await renderKeyedText("plain **bold**");
  assert.equal(node.fontName, figma.mixed); // markdown bold made the ranges diverge
  await assert.rejects(edit("label", { textStyle: { fontWeight: 600 } }), /mixes fonts/);
  assert.equal(node.fontName, figma.mixed); // rejected before any write — still mixed
  await edit("label", { textStyle: { fontFamily: "Inter", fontWeight: 600 } });
  assert.deepEqual(node.fontName, { family: "Inter", style: "Semi Bold" }); // uniform again
});

test("`content` markdown compiles runs over the live base family, per-range fonts landing on the right slice", async () => {
  const node = await renderKeyedText("hello");
  await edit("label", { text: "plain **bold**" });
  assert.equal(node.characters, "plain bold");
  assert.deepEqual(node._rangeFonts, [
    { start: 6, end: 10, value: { family: "Inter", style: "Bold" } },
  ]);
  assert.equal(node.fontName, figma.mixed); // the edit's own runs made it mixed — live-faithful
});

test("a plain-string `content` on a MIXED text succeeds, preloading EVERY range font for the reflow", async () => {
  const node = await renderKeyedText("plain **bold**");
  figma.fontLoads.length = 0;
  await inNextRun(() => edit("label", { text: "flat" }));
  assert.equal(node.characters, "flat");
  // Verified live 2026-08-08: a whole-content replacement collapses the text to its LEADING
  // run's style (no positional carry-over of old range styling). Char 0 is unstyled here, so
  // the collapse lands on Regular; the leading-BOLD case is pinned by the next test.
  assert.deepEqual(node.fontName, { family: "Inter", style: "Regular" });
  assert.deepEqual(figma.fontLoads, [
    { family: "Inter", style: "Regular" },
    { family: "Inter", style: "Bold" },
  ]);
});

test("a content replacement collapses a MIXED text to its LEADING run's style — not the base", async () => {
  // The disambiguating live repro (2026-08-08): leading run BOLD, so base-style-wins and
  // leading-run-wins predict different results — live came back whole-node Bold. A mock falling
  // back to the base would pass the unstyled-first-char test above and diverge from Figma on
  // exactly the fact the mixed-font gates key on.
  const node = await renderKeyedText("**bold** plain tail");
  assert.equal(node.fontName, figma.mixed);
  await edit("label", { text: "0123456789 replacement" });
  assert.deepEqual(node.fontName, { family: "Inter", style: "Bold" });
});

test("a styled run in `content` on a MIXED text has no base family — rejects instead of landing in the default", async () => {
  await renderKeyedText("plain **bold**");
  await assert.rejects(
    edit("label", { text: ["a ", ["b", { fontWeight: "bold" }]] }),
    /no base family to resolve against/,
  );
});

test("`fill` is the TEXT's paint like every other node's; \"none\" clears it", async () => {
  const node = await renderKeyedText("hello", { fill: "#0000ff" });
  await edit("label", { fill: "#ff0000" });
  assert.deepEqual(node.fills[0].color, { r: 1, g: 0, b: 0 });
  await edit("label", { fill: "none" });
  assert.deepEqual(node.fills, []);
});

test('lineClamp needs a bounded width: hug rejects, a width in the same edit legalizes, "none" removes', async () => {
  const node = await renderKeyedText("a long line of words that would wrap");
  await assert.rejects(edit("label", { textStyle: { lineClamp: 2 } }), /bounded width/);
  await assert.rejects(edit("label", { textStyle: { lineClamp: 0 }, width: 120 }), /whole number/);
  await edit("label", { textStyle: { lineClamp: 2 }, width: 120 });
  assert.equal(node.textTruncation, "ENDING");
  assert.equal(node.maxLines, 2);
  // The width is now live-fixed, so a follow-up clamp needs no width word.
  await edit("label", { textStyle: { lineClamp: 3 } });
  assert.equal(node.maxLines, 3);
  await edit("label", { textStyle: { lineClamp: "none" } });
  assert.equal(node.maxLines, null);
  assert.equal(node.textTruncation, "DISABLED");
});

test("a Figma refusal on an instance child names the instance — and never auto-detaches", async () => {
  const component = figma.createComponent();
  component.name = "Card";
  const inner = figma.createRectangle();
  component.appendChild(inner);
  const inst = component.createInstance();
  figma.currentPage.appendChild(inst);
  const child = inst.children[0];
  Object.defineProperty(child, "fills", {
    set() {
      throw new Error("in set_fills: this property cannot be overridden on an instance sublayer");
    },
  });
  await assert.rejects(edit(child.id, { fill: "#ff0000" }), (err: Error) => {
    assert.match(err.message, /inside instance "Card"/);
    assert.match(err.message, /detach the instance with flcm\.detach/);
    return true;
  });
  assert.equal(inst.type, "INSTANCE");
});

test("a present-but-malformed textStyle rejects the WHOLE delta — the fill beside it never lands", async () => {
  const node = await renderKeyedText("hello");
  await assert.rejects(
    edit("label", { fill: "#ff0000", textStyle: false } as never),
    /must be an object/,
  );
  await assert.rejects(edit("label", { textStyle: { wat: 1 } } as never), /unknown prop "wat"/);
  assert.equal(node.fills[0].color.r, 0); // created black — the rejected recolor never landed
});

test('TEXT({ fill: "none" }) constructs the explicit no-fill — the same word edit speaks', async () => {
  const out = await render({
    type: "FRAME",
    width: 100,
    height: 100,
    children: [
      { type: "TEXT", text: "ghost", key: "ghost", fill: "none" },
      { type: "TEXT", text: "plain", key: "plain" },
    ],
  });
  const ghost = await figma.getNodeByIdAsync(specNode(out, "ghost").id);
  assert.deepEqual(ghost.fills, []); // the clear is written over createText's default black
  const plain = await figma.getNodeByIdAsync(specNode(out, "plain").id);
  assert.equal(plain.fills.length, 1); // an OMITTED color keeps the live default — absence isn't removal
});

test("`boldWeight` alone re-emphasizes nothing, so it rejects naming `text`; beside `text` it sets what `**` means", async () => {
  const node = await renderKeyedText("hello");
  await assert.rejects(edit("label", { boldWeight: 600 }), /names no `text`/);
  assert.equal(node.characters, "hello"); // refused whole — nothing landed
  await edit("label", { text: "hello **world**", boldWeight: 600 });
  assert.equal(node.characters, "hello world");
  assert.deepEqual(node._rangeFonts.at(-1), {
    start: 6,
    end: 11,
    value: { family: "Inter", style: "Semi Bold" },
  });
});

test('a run\'s color: "none" compiles to a real transparent range write, not a reject or a skip', async () => {
  const node = await renderKeyedText("hello");
  await edit("label", { text: [["ghost", { color: "none" }], " rest"] });
  assert.deepEqual(node._rangeFills, [{ start: 0, end: 5, value: [] }]);
});

test("racing your own edits: a queued edit's gates read the canvas AFTER the earlier edit applied", async () => {
  const node = await renderKeyedText("a long line of words that would wrap", { width: 160 });
  // The entry-time-staleness repro: under the old shape both edits validated against the
  // pre-race canvas (width still bounded), and the clamp landed on a hug-width text — the
  // unbounded no-op sequential order rejects. Preparation now serializes in invocation order.
  const [hug, clamp] = await Promise.allSettled([
    edit("label", { width: "hug" }),
    edit("label", { textStyle: { lineClamp: 2 } }),
  ]);
  assert.equal(hug.status, "fulfilled");
  assert.equal(clamp.status, "rejected");
  assert.match((clamp as PromiseRejectedResult).reason.message, /bounded width/);
  assert.equal(node.textAutoResize, "WIDTH_AND_HEIGHT");
  assert.equal(node.maxLines, null); // the stale clamp never landed
});

test('the clamp gate holds from BOTH sides: width:"hug" on a live-clamped text rejects; clearing in the same edit legalizes', async () => {
  const node = await renderKeyedText("a long line of words that would wrap", {
    width: 160,
    textStyle: { lineClamp: 2 },
  });
  assert.equal(node.maxLines, 2);
  // The sequential twin of the race test: clamp-then-hug must reject like hug-then-clamp does,
  // or the lock's "outcomes equal some sequential order" guarantee still admits the no-op state.
  await assert.rejects(edit("label", { width: "hug" }), /would unbound a clamped text/);
  assert.equal(node.maxLines, 2);
  await edit("label", { width: "hug", textStyle: { lineClamp: "none" } });
  assert.equal(node.maxLines, null);
  assert.equal(node.textTruncation, "DISABLED");
  assert.equal(node.textAutoResize, "WIDTH_AND_HEIGHT");
});

// ——— the phase rule: the delta that lands is compiled against the document at the seal ———

// The image fetch is the run's suspension point, and the user has the document open across it.
// Standing in for that user: the channel retypes the node's font before handing the bytes back.
function imageChannelThatRetypes(
  node: any,
  fontName: { family: string; style: string },
): () => void {
  const g = globalThis as { __flcmHost?: unknown };
  g.__flcmHost = { callStarted: () => 0, callSettled: () => {}, callServer: async (_capability: string, urls: string[]) => {
      node.fontName = fontName;
      return Object.fromEntries(urls.map((u) => [u, Buffer.from("bytes").toString("base64")]));
    },
    runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
  return () => {
    delete g.__flcmHost;
  };
}

test("a live fact that changed during the round trip: the delta lands on the FRESH state, or refuses with zero writes", async () => {
  const node = await renderKeyedText("hello", { textStyle: { fontWeight: "bold" } });
  // Bold → Regular while the bytes are in flight, Regular being a font this run already loaded. The
  // delta names no font identity, so the gate's compile against the retyped node is just as valid:
  // it lands, on the node as the user left it.
  let restore = imageChannelThatRetypes(node, { family: "Inter", style: "Regular" });
  try {
    await render({ type: "TEXT", text: "regular", left: 400 });
    await edit("label", {
      fill: image("https://cdn.example.com/a.jpg"),
      textStyle: { fontSize: 20 },
    });
  } finally {
    restore();
  }
  assert.deepEqual(node.fontName, { family: "Inter", style: "Regular" }); // the user's own retype stands
  assert.equal(node.fontSize, 20);
  // A retype to a family this run never loaded is different: a reflow would throw on it, and the
  // gate proves the prepare-time load covers the fresh compile before the seal — zero writes.
  const logBefore = [...figma.undoLog];
  restore = imageChannelThatRetypes(node, { family: "Roboto", style: "Regular" });
  try {
    await assert.rejects(
      edit("label", { fill: image("https://cdn.example.com/b.jpg"), textStyle: { fontSize: 24 } }),
      (err: FlcmError) => err.kind === "concurrent-edit" && err.node?.id === node.id && /\(its font became Roboto Regular\)/.test(err.message),
    );
  } finally {
    restore();
  }
  assert.equal(node.fontSize, 20);
  assert.deepEqual(figma.undoLog, logBefore); // refused in the gate: no seal, no stamp, no rollback
});
