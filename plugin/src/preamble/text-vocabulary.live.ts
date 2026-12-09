/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The text words that closed the read↔write seam (Phase 5.1): casing, vertical alignment, paragraph
// metrics and whole-node links were readable but not authorable, so a `get` result could not be spread
// back into an edit or rebuilt through the compilers. Two concerns pinned here — that each word actually LANDS
// (through the one applier create and edit share), and that the read shape's non-authorable leaves get
// their stated disposition (derived → dropped, unwritable → loud) instead of an "unknown prop".
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "./structure.js";
import { edit } from "./edit.js";

test("the base text words land on the node — casing, vertical align, paragraph metrics, whole-node link", async () => {
  const out = await render({
    type: "TEXT",
    text: "terms and conditions",
    textStyle: {
      textTransform: "uppercase",
      textAlignVertical: "center",
      paragraphSpacing: 12,
      paragraphIndent: "8px",
      listSpacing: 4,
      hyperlink: "https://example.com/terms",
    },
  });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.textCase, "UPPER");
  assert.equal(node.textAlignVertical, "CENTER");
  assert.equal(node.paragraphSpacing, 12);
  assert.equal(node.paragraphIndent, 8); // "8px" rides the same length() parse every metric does
  assert.equal(node.listSpacing, 4);
  // A whole-node link is a RANGE write over every character, not a node property.
  assert.deepEqual(node.getRangeHyperlink(0, "terms and conditions".length), { type: "URL", value: "https://example.com/terms" });
});

test("textTransform and fontVariant are two CSS words for ONE Figma slot", async () => {
  // Both spellings reach textCase, so the pair can't both be honored — refuse rather than let the
  // later key silently win.
  await assert.rejects(
    render({
      type: "TEXT",
      text: "x",
      textStyle: { textTransform: "uppercase", fontVariant: "small-caps" },
    }),
    /textStyle: textTransform and fontVariant are two CSS properties for Figma's one text-case setting/,
  );
  // Figma refuses small caps on a font without them, Inter among them; Roboto has them.
  const smallCaps = await render({
    type: "TEXT",
    text: "x",
    textStyle: { fontFamily: "Roboto", fontVariant: "all-small-caps" },
  });
  assert.equal((await figma.getNodeByIdAsync(smallCaps.id)).textCase, "SMALL_CAPS_FORCED");
  // "none" is the shared clearing word — it restores ORIGINAL casing, small-caps included.
  const cleared = await render({ type: "TEXT", text: "x", textStyle: { textTransform: "none" } });
  assert.equal((await figma.getNodeByIdAsync(cleared.id)).textCase, "ORIGINAL");
});

test("a run delta carries casing and paragraph metrics over its own slice", async () => {
  const out = await render({
    type: "TEXT",
    text: ["plain ", ["SHOUT", { textTransform: "uppercase", paragraphSpacing: 20 }]],
  });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.getRangeTextCase(6, 11), "UPPER");
  assert.equal(node.getRangeTextCase(0, 6), "ORIGINAL");
  assert.equal(node.getRangeParagraphSpacing(6, 11), 20);
});

test("edit rides the same compile — a live node takes the new words too", async () => {
  const out = await render({ type: "TEXT", text: "hi", key: "label" });
  await edit("label", { textStyle: { textTransform: "capitalize", paragraphIndent: 6 } });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.textCase, "TITLE");
  assert.equal(node.paragraphIndent, 6);
});

test("a read textStyle renders derived font identity and refuses unwritable fields by name", async () => {
  // The Goal case: `{ ...node.textStyle, fontSize: 18 }`. fontVariantName ("Italic") IS
  // fontWeight + fontStyle restated in Figma's own label, so it drops rather than blocking the spread.
  const out = await render({
    type: "TEXT",
    text: "x",
    textStyle: {
      fontVariantName: "Italic",
      fontWeight: 400,
      fontStyle: "italic",
      fontSize: 18,
    } as never,
  });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.equal(node.fontName.style, "Italic");
  assert.equal(node.fontSize, 18);
  // opentypeFlags is real state with no setter anywhere in the plugin API — named, with the reason.
  await assert.rejects(
    render({ type: "TEXT", text: "x", textStyle: { opentypeFlags: { LNUM: 1 } } as never }),
    /textStyle\.opentypeFlags: flcm can't write this — OpenType features are read-only to a plugin/,
  );
  // A genuinely unknown key still fails loud: tolerating the read leaves didn't open the closed set.
  await assert.rejects(
    render({ type: "TEXT", text: "x", textStyle: { fontVariantname: "Bold" } as never }),
    /unknown prop "fontVariantname"/,
  );
});

test("a hyperlink takes the author string or the read form; a NODE link has no authored form", async () => {
  const out = await render({
    type: "TEXT",
    text: "docs",
    textStyle: { hyperlink: { type: "URL", url: "https://x.co" } },
  });
  const node = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual(node.getRangeHyperlink(0, "docs".length), { type: "URL", value: "https://x.co" });
  await assert.rejects(
    render({
      type: "TEXT",
      text: "x",
      textStyle: { hyperlink: { type: "NODE", nodeID: "1:2" } } as never,
    }),
    /NODE hyperlink .* Figma has no way for a plugin to author one/s,
  );
});

test("a font the file can't honour still renders, and the handle says what it became", async () => {
  // No file has this family, and Inter's weights step by 100, so both words below must diverge.
  const out = await render({ type: "TEXT", text: "Hi", textStyle: { fontFamily: "Flcm Absent Sans", fontWeight: 680 } });
  assert.deepEqual(
    // Property divergences only: the root may also land on an earlier test's root.
    (out.warnings ?? []).filter((w) => w.prop !== undefined).map((w) => [w.prop, w.authored, w.realized]),
    [
      ["textStyle.fontFamily", "Flcm Absent Sans", "Inter"],
      ["textStyle.fontWeight", 680, "Bold"],
    ],
  );

  const exact = await render({ type: "TEXT", text: "Hi", left: 900, textStyle: { fontFamily: "Inter", fontWeight: "bold" } });
  assert.equal(exact.warnings, undefined, "a font the file has is no divergence");
});
