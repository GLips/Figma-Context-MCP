/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { render, append } from "./structure.js";
import { component } from "./component.js";
import { get } from "./read.js";
import type { FrameProps } from "./schema.js";

createFigmaMock();

test("padding accepts numbers, CSS box shorthand and edge objects", async () => {
  const cases: [FrameProps["layout"]["padding"], number[]][] = [
    [24, [24, 24, 24, 24]],
    [{ x: 8, y: 16 }, [16, 8, 16, 8]],
    [{ top: 4, left: 2 }, [4, 0, 0, 2]],
    ["24px", [24, 24, 24, 24]],
    ["12px 16px", [12, 16, 12, 16]],
    ["1px 2px 3px", [1, 2, 3, 2]],
    ["1px 2px 3px 4px", [1, 2, 3, 4]],
    [{ x: "24px" }, [0, 24, 0, 24]],
  ];
  for (const [padding, expected] of cases) {
    const out = await render({ type: "FRAME", layout: { mode: "row", padding } });
    const node = await figma.getNodeByIdAsync(out.id);
    assert.deepEqual(
      [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft],
      expected,
    );
  }
  await assert.rejects(
    render({ type: "FRAME", layout: { padding: { x: "24em" } as never } }),
    { kind: "authoring", path: "flcm.render.spec.layout.padding.x", message: /must be a number or "Npx".*got "24em"/ },
  );
  await assert.rejects(
    render({ type: "FRAME", layout: { padding: [] as never } }),
    { kind: "authoring", path: "flcm.render.spec.layout.padding", message: /must be a number, a CSS box shorthand/ },
  );
});

test("strokeAlign accepts the read vocabulary and rejects unknown values", async () => {
  for (const [strokeAlign, expected] of [
    ["outside", "OUTSIDE"],
    ["center", "CENTER"],
    [undefined, "INSIDE"],
  ] as const) {
    const out = await render({ type: "RECTANGLE", stroke: "#000", strokeAlign });
    assert.equal((await figma.getNodeByIdAsync(out.id)).strokeAlign, expected);
  }
  await assert.rejects(
    render({ type: "RECTANGLE", strokeAlign: "outer" as never }),
    { kind: "authoring", path: "flcm.render.spec.strokeAlign", message: /must be "inside", "outside" or "center".*got "outer"/ },
  );
});

test("render rejects layout words the node cannot realize", async () => {
  await assert.rejects(
    render({ type: "TEXT", text: "hi", width: "hug", height: 80 }),
    /a TEXT that hugs its width also follows its content in height/,
  );
  await assert.doesNotReject(render({ type: "TEXT", text: "hi", height: "hug" }));
  await assert.rejects(render({ type: "RECTANGLE", width: "hug" }), /"hug" sizes to content/);
  await assert.rejects(render({ type: "FRAME", width: "hug" }), /"hug" sizes to content/);
  await assert.rejects(render({ type: "FRAME", layout: { gap: 12 } }), /need an auto-layout/);
  await assert.doesNotReject(
    render({ type: "FRAME", width: "hug", layout: { mode: "row", gap: 12 } }),
  );
  await assert.doesNotReject(render({ type: "TEXT", text: "hi", width: "hug" }));
});

test("pixel metrics work for dimensions and position; unsupported units reject", async () => {
  const out = await render({ type: "FRAME", width: "320px", height: 200, left: "16px", top: 8 });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual([node.width, node.height, node.x, node.y], [320, 200, 16, 8]);
  await assert.rejects(render({ type: "FRAME", width: "20em" }), { kind: "authoring", path: "flcm.render.spec.width", message: /must be a number, "Npx".*got "20em"/ });
  await assert.rejects(render({ type: "FRAME", left: "20vw" }), { kind: "authoring", path: "flcm.render.spec.left", message: /must be a number/ });
});

test("root position lands on the page; an in-flow child's explicit constraint is stored", async () => {
  const out = await render({
    type: "FRAME",
    width: 40,
    height: 40,
    left: 42,
    top: 17,
    layout: { mode: "row", gap: 4 },
    children: [{ type: "RECTANGLE", width: 10, height: 10, constraints: { x: "right" } }],
  });
  const root = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual([root.x, root.y], [42, 17]);
  assert.equal(root.children[0].constraints.horizontal, "MAX");
});

test("parent-relative sizes reject when the parent cannot resolve them", async () => {
  await assert.rejects(
    render({ type: "FRAME", width: "fill", layout: { mode: "row" } }),
    /node's parent is the page/,
  );
  await assert.rejects(
    render({
      type: "FRAME",
      width: 300,
      height: 200,
      children: [{ type: "TEXT", text: "t", height: "fill" }],
    }),
    /in-flow child of an auto-layout parent/,
  );
});

test("a read root's fill takes its designed size on a page and stays fill under a frame", async () => {
  const read = { type: "FRAME", width: "fill", designedWidth: "342px", height: 80, layout: { mode: "row" } } as never;
  const onPage = await figma.getNodeByIdAsync((await render(read)).id);
  assert.equal(onPage.width, 342);
  assert.equal(onPage.layoutSizingHorizontal, "FIXED");
  const row = await render({ type: "FRAME", width: 500, height: 100, layout: { mode: "row" } });
  const nested = await figma.getNodeByIdAsync((await append(row, read)).id);
  assert.equal(nested.layoutSizingHorizontal, "FILL");
  const promoted = await figma.getNodeByIdAsync((await component(read)).id);
  assert.equal(promoted.width, 342);
  // Moving the live node by id spreads its read, designedWidth included — an edit-shaped delta.
  const { node: liveRead } = (await get(nested.id)) as never as { node: Record<string, unknown> };
  const other = await render({ type: "FRAME", width: 300, height: 100, layout: { mode: "row" } });
  await append(other, liveRead as never);
  assert.equal(nested.parent.id, other.id);
});

test("mistyped scalar values reject before writing", async () => {
  await assert.rejects(
    render({ type: "RECTANGLE", opacity: "bad" as never }),
    { kind: "authoring", path: "flcm.render.spec.opacity", message: /must be a number — got "bad"/ },
  );
  await assert.rejects(
    render({ type: "LINE", rotation: "bad" as never }),
    { kind: "authoring", path: "flcm.render.spec.rotation", message: /must be a number/ },
  );
});

test("alignItems stretch stretches auto-sized children while preserving fixed sizes", async () => {
  const out = await render({
    type: "FRAME",
    layout: { mode: "row", alignItems: "stretch" },
    children: [{ type: "ELLIPSE" }, { type: "ELLIPSE", height: 50 }],
  });
  const root = await figma.getNodeByIdAsync(out.id);
  assert.equal(root.children[0].layoutAlign, "STRETCH");
  assert.notEqual(root.children[1].layoutAlign, "STRETCH");
});

test("alignment maps supported values and refuses unrealizable spacing", async () => {
  const out = await render({
    type: "FRAME",
    layout: { mode: "row", justifyContent: "space-between" },
  });
  assert.equal((await figma.getNodeByIdAsync(out.id)).primaryAxisAlignItems, "SPACE_BETWEEN");
  await assert.rejects(
    render({ type: "FRAME", layout: { mode: "row", justifyContent: "space-around" as never } }),
    { kind: "authoring", path: "flcm.render.spec.layout.justifyContent", message: /must be one of .*got "space-around"/ },
  );
  await assert.rejects(
    render({ type: "FRAME", layout: { mode: "row", justifyContent: "space-evenly" as never } }),
    /space-around\/space-evenly/,
  );
  await assert.rejects(
    render({ type: "FRAME", layout: { mode: "row", alignItems: "space-between" as never } }),
    { kind: "authoring", path: "flcm.render.spec.layout.alignItems", message: /must be one of/ },
  );
});

test("layout mode sets the native container mode and refuses missing grid templates", async () => {
  const column = await render({ type: "FRAME", layout: { mode: "column" } });
  const free = await render({ type: "FRAME" });
  assert.equal((await figma.getNodeByIdAsync(column.id)).layoutMode, "VERTICAL");
  assert.equal((await figma.getNodeByIdAsync(free.id)).layoutMode, "NONE");
  await assert.rejects(
    render({ type: "FRAME", layout: { mode: "grid" } }),
    { kind: "authoring", path: "flcm.render.spec", message: /a new grid needs layout\.gridTemplateColumns/ },
  );
});

test("text alignment maps supported values and refuses unknown ones", async () => {
  const out = await render({ type: "TEXT", text: "t", textStyle: { textAlign: "center" } });
  assert.equal((await figma.getNodeByIdAsync(out.id)).textAlignHorizontal, "CENTER");
  await assert.rejects(
    render({ type: "TEXT", text: "t", textStyle: { textAlign: "middle" as never } }),
    { kind: "authoring", path: "flcm.render.spec.textStyle.textAlign", message: /must be one of .*got "middle"/ },
  );
});

test("CSS blend modes apply to each node kind and reject unsupported values", async () => {
  const out = await render({
    type: "FRAME",
    mixBlendMode: "overlay",
    children: [
      { type: "ELLIPSE", mixBlendMode: "MULTIPLY" },
      { type: "TEXT", text: "hi", mixBlendMode: "soft-light" },
      { type: "FRAME", mixBlendMode: "screen" },
      { type: "FRAME", mixBlendMode: "plus-lighter" },
    ],
  });
  const root = await figma.getNodeByIdAsync(out.id);
  assert.equal(root.blendMode, "OVERLAY");
  assert.deepEqual(
    root.children.map((node) => node.blendMode),
    ["MULTIPLY", "SOFT_LIGHT", "SCREEN", "LINEAR_DODGE"],
  );
  await assert.rejects(
    render({ type: "FRAME", mixBlendMode: "pass-through" }),
    /a CSS mix-blend-mode keyword/,
  );
});

test("line clamps require a bounded width and a positive whole number", async () => {
  const out = await render({
    type: "FRAME",
    width: 400,
    layout: { mode: "column" },
    children: [
      { type: "TEXT", text: "A long title", textStyle: { lineClamp: 2 }, width: 200 },
      { type: "TEXT", text: "A long title", textStyle: { lineClamp: 1 }, width: "fill" },
      { type: "TEXT", text: "A long title", textStyle: { lineClamp: 3 }, width: "50%" },
    ],
  });
  const root = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual(
    root.children.map((node) => node.maxLines),
    [2, 1, 3],
  );
  assert.ok(root.children.every((node) => node.textTruncation === "ENDING"));
  await assert.rejects(
    render({ type: "TEXT", text: "t", textStyle: { lineClamp: 2 } }),
    /bounded width/,
  );
  await assert.rejects(
    render({ type: "TEXT", text: "t", textStyle: { lineClamp: 2 }, width: "hug" }),
    /bounded width/,
  );
  for (const lineClamp of [0, 1.5])
    await assert.rejects(
      render({ type: "TEXT", text: "t", textStyle: { lineClamp }, width: 200 }),
      /whole number/,
    );
});

test("frames do not clip by default; clip true opts in", async () => {
  const def = await figma.getNodeByIdAsync((await render({ type: "FRAME" })).id);
  const on = await figma.getNodeByIdAsync((await render({ type: "FRAME", clip: true })).id);
  const off = await figma.getNodeByIdAsync((await render({ type: "FRAME", clip: false })).id);
  assert.equal(def.clipsContent, false);
  assert.equal(on.clipsContent, true);
  assert.equal(off.clipsContent, false);
});
