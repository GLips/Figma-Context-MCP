/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A gradient is placed relative to the box it paints, so it must be written once that box is final:
// after fill and hug sizes, an edit's own resize and an imported drawing's scale have settled. A 45deg
// line's handles depend on the box's proportions, so a gradient written on a box of other proportions
// reads back at another angle: each test reads the gradient back from Figma and expects the one authored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { specNode } from "../../harness/spec-node.js";
import { render, edit, get } from "./runtime.js";

const GRADIENT = "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)";
const READ_BACK = { type: "GRADIENT_LINEAR", gradient: GRADIENT };

test("a gradient on a fill-sized child, a hugging frame and a filling text run lands on their final boxes", async () => {
  const out = await render({
    type: "FRAME", width: 400, layout: { mode: "column", padding: 10 },
    children: [
      { type: "FRAME", key: "filled", name: "filled", width: "fill", height: 40, fill: GRADIENT },
      {
        type: "FRAME", key: "hugging", name: "hugging", fill: GRADIENT, layout: { mode: "row", padding: 12 },
        children: [{ type: "RECTANGLE", width: 120, height: 30 }],
      },
      { type: "TEXT", key: "text", name: "text", width: "fill", text: ["plain ", ["blended", { color: GRADIENT }]] },
    ],
  });
  const filled = await figma.getNodeByIdAsync(specNode(out, "filled").id) as any;
  const hugging = await figma.getNodeByIdAsync(specNode(out, "hugging").id) as any;
  assert.equal(filled.width, 380);
  assert.deepEqual([hugging.width, hugging.height], [144, 54]);
  assert.deepEqual((await get(filled.id)).node.fill, READ_BACK);
  assert.deepEqual((await get(hugging.id)).node.fill, READ_BACK);
  const text = (await get(specNode(out, "text").id)).node as any;
  assert.deepEqual(text.text, ["plain ", ["blended", { color: READ_BACK }]]);
});

test("an edit that resizes and repaints in one call paints the new size", async () => {
  await render({ type: "RECTANGLE", key: "bar", name: "bar", width: 40, height: 40, fill: "#000000" });
  await edit("bar", { width: 240, fill: GRADIENT });
  assert.deepEqual((await get("bar")).node.fill, READ_BACK);
});

test("imported art paints each vector against its own scaled box", async () => {
  const markup = '<svg viewBox="0 0 24 12"><path d="M0 0H24V12H0Z"/></svg>';
  const out = await render({ type: "VECTOR", svg: markup, width: 96, height: 96, fill: GRADIENT });
  const vectors: any[] = [];
  const collect = (node: any): void => {
    if (node.type === "VECTOR") vectors.push(node);
    for (const child of node.children ?? []) collect(child);
  };
  collect((await get(out.id)).node);
  assert.ok(vectors.length > 0, "the import made a vector");
  for (const vector of vectors) assert.deepEqual(vector.fill, READ_BACK, vector.name + " was painted before its box settled");
});
