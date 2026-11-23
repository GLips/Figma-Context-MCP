/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// text-measure — the one home for measuring how a text lays out beyond its box: the height its text
// needs at its current width, how many lines that is, and the width one line would need. Both the
// text-fit conditions (canvas-conditions.ts) and flcm.measure read it, and any later text-measuring
// feature should too.
//
// Figma has no API for a text's natural height, so it is read off a throwaway copy, never by a
// temporary switch on the real node: a switch fires a property change on a node the agent may also
// really have edited, and the change log can't tell the two apart. The copy has an identity nothing
// else owns, so the plugin excludes exactly its events from metering (document-changes.ts).
//
// The copy works on the NATIVE node, below scene access: it never enters the obligation ledger,
// scene-moved reporting or egress. clone() lands it on the current page, outside any auto-layout.

import { sceneFigma as figma, nativeSceneNode } from "./scene-access.js";
import { loadFontForRun } from "./fonts.js";
import { applyTextClamp } from "./bridge.js";
import { reportScratchNodeCreated, reportScratchNodeRemoved } from "./host.js";
import { liveSizingOf } from "./geometry-dependency.js";

const TOLERANCE = 0.01;

export interface TextLayoutMeasurement {
  /** The height the text needs at its current width, with no clamp and no fixed height. */
  naturalHeight: number;
  /** Whether a paragraph wraps at the current width. */
  wraps: boolean;
  /** Lines at the current width; absent where mixed sizes, line heights or spacing make a count a guess. */
  lines?: number;
  /** The width the widest paragraph needs on one line. */
  oneLineWidth: number;
}

// Figma's hard line breaks: a paragraph break and a line separator each start a line in a hugging text.
const lineBreaksIn = (characters: string): number => characters.split(/[\n\u2028]/).length;

// A count is natural height ÷ one line's height, which holds only when every line is the same height.
function linesAreUniform(text: TextNode): boolean {
  const segments = text.getStyledTextSegments(["fontSize", "lineHeight", "fontName", "paragraphSpacing", "listSpacing"]);
  const [first] = segments;
  if (!first) return true;
  const multiParagraph = lineBreaksIn(text.characters) > 1;
  // An "auto" line height comes from the font itself, so two fonts at one size can differ.
  const autoLineHeight = first.lineHeight.unit === "AUTO";
  return segments.every(segment =>
    segment.fontSize === first.fontSize && JSON.stringify(segment.lineHeight) === JSON.stringify(first.lineHeight) &&
    (!autoLineHeight || JSON.stringify(segment.fontName) === JSON.stringify(first.fontName)) &&
    (!multiParagraph || (segment.paragraphSpacing === 0 && segment.listSpacing === 0)));
}

/** Can a text this run measures need more height than its box shows? Not when its height follows its content and nothing clamps it. */
export function textCanOutgrowItsBox(text: TextNode): boolean {
  return liveSizingOf(text, "vertical") !== "hug" || text.textTruncation === "ENDING";
}

/**
 * Measure `view` on a scratch copy, or null where flcm can't make one (Dev Mode refuses the clone, or
 * a font this file can't load). Loads every font the text uses; the copy is removed in a `finally`, and only a copy
 * removed is reported to the host as excluded from metering, so one left behind still counts as a Write.
 */
export async function measureTextLayout(view: TextNode): Promise<TextLayoutMeasurement | null> {
  const text = nativeSceneNode(view) as TextNode;
  const fonts = text.characters.length ? text.getRangeAllFontNames(0, text.characters.length) : [text.fontName as FontName];
  try {
    await Promise.all(fonts.map(font => loadFontForRun(font)));
  } catch {
    return null;
  }
  const breaks = lineBreaksIn(text.characters);
  const uniform = linesAreUniform(text);
  let scratch: TextNode;
  try {
    scratch = text.clone();
  } catch {
    return null;
  }
  reportScratchNodeCreated(scratch.id);
  try {
    await carryVariableModes(text, scratch);
    applyTextClamp(scratch, "none");
    // From a fixed box, Figma keeps the width when the height starts to follow the text.
    scratch.textAutoResize = "HEIGHT";
    const naturalHeight = scratch.height;
    scratch.textAutoResize = "WIDTH_AND_HEIGHT";
    const oneLineWidth = scratch.width, unwrappedHeight = scratch.height;
    const lines = uniform ? Math.round(naturalHeight / (unwrappedHeight / breaks)) : undefined;
    return { naturalHeight, oneLineWidth, wraps: naturalHeight > unwrappedHeight + TOLERANCE, ...(lines === undefined ? {} : { lines }) };
  } finally {
    // A remove that throws skips the report: the copy is still there, so its events still meter.
    if (!scratch.removed) scratch.remove();
    reportScratchNodeRemoved(scratch.id);
  }
}

// The copy resolves variable modes from the page, not from the frames around the original: copy
// across every mode that differs, so variable-bound typography measures as it shows.
async function carryVariableModes(text: TextNode, scratch: TextNode): Promise<void> {
  const wanted = text.resolvedVariableModes, got = scratch.resolvedVariableModes;
  for (const [collectionId, modeId] of Object.entries(wanted)) {
    if (got[collectionId] === modeId) continue;
    const collection = await figma.variables.getVariableCollectionByIdAsync(collectionId);
    if (collection) scratch.setExplicitVariableModeForCollection(collection, modeId);
  }
}
