/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, edit, measure } from "./runtime.js";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./warnings.js";

// At Figma's default 12px and 100px wide, this runs to three lines or more.
const THREE_LINES = "a long line of words that will wrap twice";

beforeEach(() => {
  warnings.discardFrom(EMPTY_WARNING_CHECKPOINT);
});

test("measure on a text says how many lines it runs to and, when it wraps, the width one line needs", async () => {
  const wrapping = await render({ type: "TEXT", text: THREE_LINES, width: 100 });
  const { height, lines, oneLineWidth, ...box } = await measure(wrapping.id);
  assert.deepEqual(box, { x: 0, y: 0, width: 100 });
  assert.equal(height, (await figma.getNodeByIdAsync(wrapping.id) as any).height);
  assert.ok(lines! >= 3, `lines: ${lines}`);
  assert.ok(oneLineWidth! > 2 * 100, `oneLineWidth: ${oneLineWidth}`);
  const short = await render({ type: "TEXT", text: "Hi", left: 300 });
  const shortBox = await measure(short.id);
  assert.equal(shortBox.lines, 1);
  assert.equal(shortBox.oneLineWidth, undefined);
  // The copy it measured on is gone.
  assert.equal(figma.currentPage.children.length, 2);
});

test("a fixed-height text whose text runs past its bottom spills, until a later verb lets it grow", async () => {
  const label = await render({ type: "TEXT", text: THREE_LINES, width: 100, height: 20 });
  const summary = warnings.summary();
  assert.equal(summary.length, 1);
  assert.match(summary[0], new RegExp(
    "^\\[warn\\] " + label.id + " " + JSON.stringify(THREE_LINES) + ' spills out of its box: its text needs [\\d.]+px at this width, but the box is 20px high, ' +
      'so the excess paints outside it\\. Set its height to "hug", make it taller, or shorten the text\\.$',
  ));
  await edit(label, { height: "hug" });
  assert.deepEqual(warnings.summary(), []);
});

test("a line clamp that hides text says the text is cut off; one that hides nothing says nothing", async () => {
  const clamped = await render({ type: "TEXT", text: THREE_LINES, width: 100, textStyle: { lineClamp: 2 } });
  assert.match(warnings.summary().join("\n"), new RegExp(clamped.id + ' ".*" is cut off: its text needs [\\d.]+px at this width, and its lineClamp of 2 shows [\\d.]+px'));
  // A clamp at the text's own line count, read off an unclamped twin, hides nothing.
  const twin = await render({ type: "TEXT", text: THREE_LINES, width: 100, left: 300 });
  const { lines } = await measure(twin.id);
  await edit(clamped, { textStyle: { lineClamp: lines } });
  assert.deepEqual(warnings.summary(), []);
});
