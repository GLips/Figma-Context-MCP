import type { Node as FigmaDocumentNode, Paint, TypeStyle } from "@figma/rest-api-spec";
import type {
  SnapshotText,
  SnapshotTextRun,
  SnapshotTextStyle,
  SnapshotTextVariableField,
  SnapshotTextVariables,
} from "@framelink/core/snapshot";
import {
  decodePaints,
  restVariableRef,
  type RestDropReporter,
  type RestVariableAlias,
} from "./paint.js";
import { stableStringify } from "@framelink/core";

/**
 * REST text decode — the adapter half that resolves a TEXT node's wire override
 * tables (`characterStyleOverrides` + `styleOverrideTable`) into a plan-neutral
 * `SnapshotText`: per-line runs, each with its style delta against the base.
 * The wire tables never reach the core (Invariant 2); the core only classifies +
 * renders these runs.
 *
 * The run algorithm (splitLines → computeRunsForLine → computeDelta → merge) is
 * behavior-critical and gated byte-for-byte by the goldens: change it only with
 * a matching goldens diff, never as a casual cleanup.
 */

/** Internal run carrying the raw wire delta; converted to SnapshotTextRun on emit. */
type Run = {
  text: string;
  delta: Partial<TypeStyle>;
};

/**
 * Fields ignored by the delta computation. These are either book-keeping
 * (semanticWeight, semanticItalic, isOverrideOverTextStyle) that don't affect
 * visual output, or fields we explicitly don't carry into the simplified
 * representation (fontPostScriptName). `boundVariables` is diffed field by
 * field in bindingDelta instead, so bindings the snapshot drops (fontStyle)
 * never split a run.
 */
const IGNORED_TYPE_STYLE_FIELDS = new Set([
  "semanticWeight",
  "semanticItalic",
  "isOverrideOverTextStyle",
  "fontPostScriptName",
  "boundVariables",
]);

/** The TypeStyle bindings the snapshot carries; fontStyle has no vocabulary word to bind. */
const TEXT_VARIABLE_FIELDS: ReadonlyArray<SnapshotTextVariableField> = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "paragraphSpacing",
  "paragraphIndent",
];

function decodeTextVariables(
  wire: Partial<Record<string, RestVariableAlias>> | undefined,
): SnapshotTextVariables | undefined {
  if (!wire) return undefined;
  const out: SnapshotTextVariables = {};
  for (const field of TEXT_VARIABLE_FIELDS) {
    const ref = restVariableRef(wire[field]);
    if (ref) out[field] = ref;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Whole-node text bindings. Live REST (2026-10-10) reports a field bound across the whole text on
 * the NODE's `boundVariables` — an array of the distinct aliases — and leaves the base TypeStyle's
 * own `boundVariables` empty. The aliases no override entry claims are the base's; exactly one is
 * its binding. Negative space: a base alias that a run entry repeats is indistinguishable from a
 * run-only one, so it reads as the run's.
 */
function nodeLevelTextVariables(
  node: FigmaDocumentNode,
  overrideTable: Record<string, TypeStyle>,
): Partial<Record<string, RestVariableAlias>> | undefined {
  const wire = (node as { boundVariables?: Partial<Record<string, RestVariableAlias[]>> })
    .boundVariables;
  if (!wire) return undefined;
  const out: Partial<Record<string, RestVariableAlias>> = {};
  for (const field of TEXT_VARIABLE_FIELDS) {
    const aliases = wire[field];
    if (!Array.isArray(aliases)) continue;
    const unclaimed = aliases.filter(
      (alias) =>
        !Object.values(overrideTable).some(
          (entry) => entry.boundVariables?.[field]?.id === alias.id,
        ),
    );
    if (unclaimed.length === 1) out[field] = unclaimed[0];
  }
  return Object.keys(out).length ? out : undefined;
}

export function decodeText(
  node: FigmaDocumentNode,
  onDrop: RestDropReporter,
): SnapshotText | undefined {
  if (node.type !== "TEXT") return undefined;

  const text = node as unknown as {
    characters?: string;
    style?: TypeStyle;
    characterStyleOverrides?: number[];
    styleOverrideTable?: Record<string, TypeStyle>;
    lineTypes?: Array<"NONE" | "ORDERED" | "UNORDERED">;
    lineIndentations?: number[];
  };

  const characters = text.characters ?? "";
  const lineTypes = Array.isArray(text.lineTypes) ? text.lineTypes : [];
  const lineIndentations = Array.isArray(text.lineIndentations) ? text.lineIndentations : [];
  const wireBase = text.style;

  // No base style → the delta pipeline can't run; the core emits the characters
  // as plain escaped text. Emit an empty style so the core takes that path.
  // (Real Figma TEXT nodes always have `style` per the API spec.)
  if (!wireBase) {
    return { characters, style: {}, lines: [], lineTypes, lineIndentations };
  }

  const overrides = text.characterStyleOverrides ?? [];
  const overrideTable = (text.styleOverrideTable ?? {}) as Record<string, TypeStyle>;
  // Runs diff against the base WITH its node-level bindings, so a run repeating one carries no delta.
  const nodeBindings = nodeLevelTextVariables(node, overrideTable);
  const baseStyle: TypeStyle = nodeBindings
    ? { ...wireBase, boundVariables: { ...nodeBindings, ...wireBase.boundVariables } }
    : wireBase;
  const style = decodeTextStyle(baseStyle, onDrop);

  // Split into code points so a surrogate pair stays with its run.
  const codePoints = Array.from(characters);
  const lines = splitLines(codePoints, overrides).map((line) =>
    computeRunsForLine(line.codePoints, line.overrides, overrideTable, baseStyle).map((run) =>
      toSnapshotRun(run, onDrop),
    ),
  );

  return { characters, style, lines, lineTypes, lineIndentations };
}

/** Convert a raw run into the emitted snapshot run — decoding delta fills. */
function toSnapshotRun(run: Run, onDrop: RestDropReporter): SnapshotTextRun {
  return { text: run.text, delta: decodeTextStyle(run.delta, onDrop) };
}

/**
 * Decode a wire style bag to `SnapshotTextStyle`, field by field against the
 * declared contract — deliberately NOT a spread — so undeclared raw REST fields
 * cannot ride through at runtime (the same value-clean seam as
 * restNodeToSnapshot). `fills` is decoded (Paint → SnapshotPaint) so the core
 * never touches REST paints; everything else carries raw values (numeric
 * weights/sizes, enum tags) — CSS conversion is the core's job (Invariant 5).
 * Keys the wire didn't send are omitted (not set to undefined) because the
 * core's run classifier iterates a delta's present keys.
 */
function decodeTextStyle(style: Partial<TypeStyle>, onDrop: RestDropReporter): SnapshotTextStyle {
  const out: SnapshotTextStyle = {};
  if (style.fontFamily !== undefined) out.fontFamily = style.fontFamily;
  if (style.fontStyle !== undefined) out.fontStyle = style.fontStyle;
  if (style.fontWeight !== undefined) out.fontWeight = style.fontWeight;
  if (style.fontSize !== undefined) out.fontSize = style.fontSize;
  if (style.lineHeightPx !== undefined) out.lineHeightPx = style.lineHeightPx;
  if (style.lineHeightUnit !== undefined) out.lineHeightUnit = style.lineHeightUnit;
  if (style.lineHeightPercent !== undefined) out.lineHeightPercent = style.lineHeightPercent;
  if (style.lineHeightPercentFontSize !== undefined) {
    out.lineHeightPercentFontSize = style.lineHeightPercentFontSize;
  }
  if (style.letterSpacing !== undefined) out.letterSpacing = style.letterSpacing;
  if (style.textCase !== undefined) out.textCase = style.textCase;
  if (style.textAlignHorizontal !== undefined) out.textAlignHorizontal = style.textAlignHorizontal;
  if (style.textAlignVertical !== undefined) out.textAlignVertical = style.textAlignVertical;
  if (style.textTruncation !== undefined) out.textTruncation = style.textTruncation;
  if (style.maxLines !== undefined) out.maxLines = style.maxLines;
  if (style.italic !== undefined) out.italic = style.italic;
  if (style.textDecoration !== undefined) out.textDecoration = style.textDecoration;
  if (style.hyperlink != null) out.hyperlink = style.hyperlink;
  if (style.opentypeFlags !== undefined) out.opentypeFlags = style.opentypeFlags;
  if (style.paragraphSpacing !== undefined) out.paragraphSpacing = style.paragraphSpacing;
  if (style.paragraphIndent !== undefined) out.paragraphIndent = style.paragraphIndent;
  if (style.listSpacing !== undefined) out.listSpacing = style.listSpacing;
  const fills = (style as { fills?: Paint[] }).fills;
  if (fills) out.fills = decodePaints(fills, onDrop);
  const boundVariables = decodeTextVariables(style.boundVariables);
  if (boundVariables) out.boundVariables = boundVariables;
  return out;
}

/**
 * Split characters into lines at `\n` / `\u2029` (paragraph separator — the
 * Figma API allows both). Each line carries its slice of the overrides
 * array. The newline character itself is discarded along with its override.
 *
 * The returned line count matches what Figma's `lineTypes` /
 * `lineIndentations` arrays expect: a trailing newline produces an empty
 * final line.
 */
function splitLines(
  codePoints: string[],
  overrides: number[],
): Array<{ codePoints: string[]; overrides: number[] }> {
  const lines: Array<{ codePoints: string[]; overrides: number[] }> = [];
  let lineStart = 0;
  for (let i = 0; i <= codePoints.length; i++) {
    const ch = i < codePoints.length ? codePoints[i] : null;
    if (ch === "\n" || ch === "\u2029" || ch === null) {
      lines.push({
        codePoints: codePoints.slice(lineStart, i),
        overrides: overrides.slice(lineStart, i),
      });
      lineStart = i + 1;
    }
  }
  return lines;
}

/**
 * Compute the merged run list for a single line — split by override
 * boundaries, diff each range against the base style, merge adjacent runs
 * with equal deltas.
 *
 * Kept separate so the list-aware caller can run the run pipeline once per line
 * without duplicating the merge logic, and so the trailing-zero handling
 * (`overrides[i] ?? 0`) operates on the caller's per-line slice of the overrides
 * array rather than the whole.
 */
function computeRunsForLine(
  codePoints: string[],
  overrides: number[],
  overrideTable: Record<string, TypeStyle>,
  baseStyle: TypeStyle,
): Run[] {
  if (codePoints.length === 0) return [];

  const rawRuns: Run[] = [];
  let runStart = 0;
  for (let i = 0; i <= codePoints.length; i++) {
    // Trailing entries of characterStyleOverrides can be omitted, in which
    // case they implicitly mean override ID 0 (base style). Past-end sentinel
    // is -1 so we always close the final run on the last iteration.
    const currentId = i < codePoints.length ? (overrides[i] ?? 0) : -1;
    const startId = runStart < codePoints.length ? (overrides[runStart] ?? 0) : 0;
    if ((i === codePoints.length || currentId !== startId) && i > runStart) {
      rawRuns.push({
        text: codePoints.slice(runStart, i).join(""),
        delta: computeDelta(startId, overrideTable, baseStyle),
      });
      runStart = i;
    }
  }

  const runs: Run[] = [];
  for (const run of rawRuns) {
    const prev = runs[runs.length - 1];
    if (prev && deltasEqual(prev.delta, run.delta)) {
      prev.text += run.text;
    } else {
      runs.push({ ...run });
    }
  }
  return runs;
}

/**
 * Compute the delta for an override ID against the base style.
 *
 * Returns only the properties that differ from the base. Override ID 0 and
 * missing entries both mean "no delta". We filter out no-op overrides — e.g.
 * a leftover `fontWeight: 400` in the override table when the base is already
 * 400 — because they would otherwise produce empty style refs.
 */
function computeDelta(
  overrideId: number,
  overrideTable: Record<string, TypeStyle>,
  baseStyle: TypeStyle,
): Partial<TypeStyle> {
  if (overrideId === 0) return {};
  const override = overrideTable[String(overrideId)];
  if (!override) return {};

  const delta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(override)) {
    if (IGNORED_TYPE_STYLE_FIELDS.has(key)) continue;
    if (value === undefined) continue;
    const baseValue = (baseStyle as Record<string, unknown>)[key];
    if (JSON.stringify(baseValue) === JSON.stringify(value)) continue;
    delta[key] = value;
  }
  const bindings = bindingDelta(override.boundVariables, baseStyle.boundVariables);
  if (bindings) delta.boundVariables = bindings;
  return delta as Partial<TypeStyle>;
}

/** The run's carried bindings that differ from the base's, by variable id. */
function bindingDelta(
  run: Partial<Record<string, RestVariableAlias>> | undefined,
  base: Partial<Record<string, RestVariableAlias>> | undefined,
): Partial<Record<string, RestVariableAlias>> | undefined {
  if (!run) return undefined;
  const out: Partial<Record<string, RestVariableAlias>> = {};
  for (const field of TEXT_VARIABLE_FIELDS) {
    const alias = run[field];
    if (alias && alias.id !== base?.[field]?.id) out[field] = alias;
  }
  return Object.keys(out).length ? out : undefined;
}

function deltasEqual(a: Partial<TypeStyle>, b: Partial<TypeStyle>): boolean {
  return stableStringify(a) === stableStringify(b);
}
