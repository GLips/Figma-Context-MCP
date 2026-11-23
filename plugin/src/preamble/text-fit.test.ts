/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { render, edit, measure } from "./runtime.js";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./warnings.js";

// The mock lays text out at 0.55em a character and 1.3em a line: at 12px and 100px wide, 15
// characters fit a line, and each line is 15.6px.
const THREE_LINES = "a long line of words that will wrap twice";

let figma: ReturnType<typeof createFigmaMock>;
beforeEach(() => {
  figma = createFigmaMock();
  warnings.discardFrom(EMPTY_WARNING_CHECKPOINT);
});

test("measure on a text says how many lines it runs to and, when it wraps, the width one line needs", async () => {
  const wrapping = await render({ type: "TEXT", text: THREE_LINES, width: 100 });
  const { height, ...box } = await measure(wrapping.id);
  assert.deepEqual(box, { x: 0, y: 0, width: 100, lines: 3, oneLineWidth: 270.6 });
  assert.equal(Math.round(height * 10) / 10, 46.8);
  const short = await render({ type: "TEXT", text: "Hi", left: 300 });
  const { lines, oneLineWidth } = await measure(short.id);
  assert.equal(lines, 1);
  assert.equal(oneLineWidth, undefined);
  // The copy it measured on is gone.
  assert.equal(figma.currentPage.children.length, 2);
});

test("a fixed-height text whose text runs past its bottom spills, until a later verb lets it grow", async () => {
  const label = await render({ type: "TEXT", text: THREE_LINES, width: 100, height: 20 });
  assert.deepEqual(warnings.summary(), [
    "[warn] " + label.id + ' "Text" spills out of its box: its text needs 46.8px at this width, but the box is 20px high, ' +
      'so the excess paints outside it. Set its height to "hug", make it taller, or shorten the text.',
  ]);
  await edit(label, { height: "hug" });
  assert.deepEqual(warnings.summary(), []);
});

test("a line clamp that hides text says the text is cut off; one that hides nothing says nothing", async () => {
  const clamped = await render({ type: "TEXT", text: THREE_LINES, width: 100, textStyle: { lineClamp: 2 } });
  assert.match(warnings.summary().join("\n"), new RegExp(clamped.id + ' ".*" is cut off: its text needs 46.8px at this width, and its lineClamp of 2 shows 31.2px'));
  await edit(clamped, { textStyle: { lineClamp: 3 } });
  assert.deepEqual(warnings.summary(), []);
});
