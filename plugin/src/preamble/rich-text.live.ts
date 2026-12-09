/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { render } from "./structure.js";
import { get } from "./read.js";
import { chosenFont } from "./test-support/chosen-font.js";

// A text's runs of one field as Figma reports them: [start, end, value] for each.
const rangesOf = (node: any, field: string): [number, number, any][] =>
  node.getStyledTextSegments([field]).map((segment: any) => [segment.start, segment.end, segment[field]]);
const fontRangesOf = (node: any) => rangesOf(node, "fontName").map(([start, end, font]) => [start, end, chosenFont(font)]);
const hexOf = (paints: any) => {
  const { r, g, b } = paints[0].color;
  return "#" + [r, g, b].map((c: number) => Math.round(c * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
};

test("a plain string renders its content and base style", async () => {
  const out = await render({ type: "TEXT", text: "hello", textStyle: { fontSize: 14 } });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.characters, "hello");
  assert.equal(node.fontSize, 14);
});

test('an empty text reads back as text: "" — the write word, returned', async () => {
  const out = await render({ type: "FRAME", width: 100, height: 40, layout: { mode: "column" }, children: [{ type: "TEXT", text: "" }] });
  const read = (await get(out)).node;
  assert.equal(read.children[0].text, "");
  // The round trip is the point: re-authoring the read must rebuild the same empty node.
  const echoed = await render(JSON.parse(JSON.stringify(read, (key, value) => (key === "id" ? undefined : value))));
  assert.equal((await get(echoed)).node.children[0].text, "");
});

test("a runs array builds one node whose characters are the concatenation", async () => {
  const wn = {
    type: "TEXT",
    text: [
      ["@ridgeline", { color: "#6366F1", fontWeight: "semibold" }],
      " body copy ",
      ["more", { color: "#8E8E93" }],
    ],
    textStyle: { fontSize: 14 },
  };

  const out = await render(wn);
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.characters, "@ridgeline body copy more");
  assert.equal(node.fontSize, 14); // base props apply as the node default
});

test("runs apply per-range weight and fills over the right slices; unstyled runs touch nothing", async () => {
  const out = await render({
    type: "TEXT",
    text: [
      ["@ridgeline", { color: "#6366F1", fontWeight: "semibold" }], // 0..10 — weight + fill
      " body copy ", //                                                10..21 — inherits base
      ["more", { color: "#8E8E93" }], //                               21..25 — fill only
    ],
    textStyle: { fontSize: 14 },
  });
  const node = await figma.getNodeByIdAsync(out.id);

  // Only the weighted run takes another font — the family's Semi Bold; the rest keep the base.
  assert.deepEqual(fontRangesOf(node), [
    [0, 10, { family: "Inter", style: "Semi Bold" }],
    [10, 25, { family: "Inter", style: "Regular" }],
  ]);

  // Two runs carry a color over their exact slices; the middle run keeps the base fill.
  const fills = rangesOf(node, "fills");
  assert.deepEqual(fills.map(([start, end]) => [start, end]), [[0, 10], [10, 21], [21, 25]]);
  assert.deepEqual([hexOf(fills[0][2]), hexOf(fills[2][2])], ["#6366F1", "#8E8E93"]);
});

test("markdown in a plain string compiles to runs and renders per-range", async () => {
  const wn = {
    type: "TEXT",
    text: "Hi **bold** and *italic* and ~~struck~~ and [link](https://a.co)",
  };
  const out = await render(wn);
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.characters, "Hi bold and italic and struck and link");

  // Bold + italic each resolve a per-range font (weight snap / italic variant); strike does not.
  const fonts = rangesOf(node, "fontName");
  const bold = fonts.find(([, , font]) => font.style === "Bold")!;
  assert.deepEqual([bold[0], bold[1]], [3, 7]);
  const italic = fonts.find(([, , font]) => font.style === "Italic")!;
  assert.deepEqual([italic[0], italic[1]], [12, 18]);

  // Strike → a STRIKETHROUGH decoration range over exactly "struck".
  assert.deepEqual(rangesOf(node, "textDecoration").filter(([, , value]) => value !== "NONE"), [[23, 29, "STRIKETHROUGH"]]);

  // Link → a URL hyperlink range over exactly "link".
  // live-unverified: Figma keeps the URL exactly as set, with no trailing slash added.
  assert.deepEqual(rangesOf(node, "hyperlink").filter(([, , value]) => value !== null), [
    [34, 38, { type: "URL", value: "https://a.co" }],
  ]);
});

test("a whole-node italic base resolves the italic font and needs no per-range font", async () => {
  const out = await render({
    type: "TEXT",
    text: "all slanted",
    textStyle: { fontStyle: "italic" },
  });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual(chosenFont(node.fontName), { family: "Inter", style: "Italic" });
  assert.equal(rangesOf(node, "fontName").length, 1); // plain string, no runs
});

test("an italic run over an italic base with a weight override keeps the slant", async () => {
  // The run changes only weight; effective slant inherits the italic base, so the run's font is italic.
  const out = await render({
    type: "TEXT",
    text: [["heavy", { fontWeight: 700 }], " rest"],
    textStyle: { fontStyle: "italic" },
  });
  const node = await figma.getNodeByIdAsync(out.id);
  // live-unverified: the test file has Inter Bold Italic installed.
  assert.deepEqual(fontRangesOf(node)[0], [0, 5, { family: "Inter", style: "Bold Italic" }]);
});

test("a tuple StyleDelta can carry fontStyle/textDecoration/hyperlink directly", async () => {
  const out = await render({
    type: "TEXT",
    text: [["x", { fontStyle: "italic", textDecoration: "underline", hyperlink: "https://b.co" }]],
  });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(rangesOf(node, "fontName")[0][2].style, "Italic");
  assert.deepEqual(rangesOf(node, "textDecoration")[0], [0, 1, "UNDERLINE"]);
  assert.deepEqual(rangesOf(node, "hyperlink")[0][2], { type: "URL", value: "https://b.co" });
});

test("an explicit run fontWeight overrides the markdown bold weight", async () => {
  // `**` implies default bold; the tuple's explicit 500 wins (a non-canonical weight isn't lost).
  const out = await render({ type: "TEXT", text: [["**heavy**", { fontWeight: 500 }]] });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.characters, "heavy");
  assert.equal(rangesOf(node, "fontName")[0][2].style, "Medium");
});

test("escaped emphasis renders literally", async () => {
  const out = await render({ type: "TEXT", text: "price \\*\\* each" });
  assert.equal((await figma.getNodeByIdAsync(out.id)).characters, "price ** each");
});
