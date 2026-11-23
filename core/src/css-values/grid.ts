import type { SnapshotGridTrack } from "../snapshot.js";
import { brandCssValue, type CssBranded } from "./brand.js";
import { CssValueError } from "./errors.js";
import { dispatchByKind, type KindHandlerTable } from "./handler-table.js";
import { parseCssComponentValues, type CssComponentValue } from "./lexer.js";
import { formatCssNumber } from "./number.js";

/**
 * The grid words: a track template (`gridTemplateColumns`) and a child's placement
 * (`gridColumn`). Only the subset Figma's grid can hold is read: a track is a fixed px size, a
 * flexible fraction, or one that hugs its content.
 */

export type CssGridTrack = CssBranded<"CssGridTrack", SnapshotGridTrack>;

const GRID_TRACK_FORMS = "Npx, Nfr, auto, fit-content(100%), repeat(N, tracks), or minmax(0, Nfr)";
// Each repeat() expands in place, so a template stays small enough to write natively.
const MAX_GRID_REPEAT = 10000;

function makeCssGridTrack(track: SnapshotGridTrack): CssGridTrack {
  return brandCssValue("CssGridTrack", track);
}

/** A producer's track, as the template printer takes it. */
export function cssGridTrackFromSnapshot(track: SnapshotGridTrack): CssGridTrack {
  return makeCssGridTrack(track);
}

function refuseTrack(text: string, value: CssComponentValue): CssValueError {
  return new CssValueError(text, value.offset, GRID_TRACK_FORMS);
}

const isZeroPx = (value: CssComponentValue | undefined) =>
  (value?.kind === "number" || (value?.kind === "dimension" && value.unit === "px")) &&
  value.value === 0;

function readFr(text: string, value: CssComponentValue | undefined, at: CssComponentValue): number {
  if (value?.kind === "dimension" && value.unit === "fr" && value.value > 0) return value.value;
  throw refuseTrack(text, value ?? at);
}

// A function's arguments split on their commas, each argument its own component values.
function argumentsOf(value: CssComponentValue & { kind: "function" }): CssComponentValue[][] {
  const args: CssComponentValue[][] = [[]];
  for (const arg of value.args) {
    if (arg.kind === "comma") args.push([]);
    else args[args.length - 1].push(arg);
  }
  return args;
}

// CSS refuses a repeat() inside a repeat(); refusing it here also keeps one count the only
// multiplier, so MAX_GRID_REPEAT bounds the expansion.
function readTracks(
  text: string,
  values: readonly CssComponentValue[],
  inRepeat = false,
): CssGridTrack[] {
  const tracks: CssGridTrack[] = [];
  for (const value of values) {
    if (value.kind === "ident" && value.keyword === "auto") {
      tracks.push(makeCssGridTrack({ kind: "hug" }));
    } else if (value.kind === "number" && value.value === 0) {
      tracks.push(makeCssGridTrack({ kind: "fixed", px: 0 }));
    } else if (value.kind === "dimension" && value.unit === "px" && value.value >= 0) {
      tracks.push(makeCssGridTrack({ kind: "fixed", px: value.value }));
    } else if (value.kind === "dimension" && value.unit === "fr") {
      tracks.push(makeCssGridTrack({ kind: "flex", fr: readFr(text, value, value) }));
    } else if (value.kind === "function" && inRepeat && value.name === "repeat") {
      throw new CssValueError(
        text,
        value.offset,
        "tracks inside repeat() without another repeat()",
      );
    } else if (value.kind === "function") {
      tracks.push(...readTrackFunction(text, value));
    } else {
      throw refuseTrack(text, value);
    }
  }
  return tracks;
}

function readTrackFunction(
  text: string,
  value: CssComponentValue & { kind: "function" },
): CssGridTrack[] {
  const args = argumentsOf(value);
  if (value.name === "fit-content") {
    const [[limit, ...rest]] = args;
    if (args.length === 1 && !rest.length && limit?.kind === "percentage" && limit.value === 100)
      return [makeCssGridTrack({ kind: "hug" })];
  } else if (value.name === "minmax") {
    const [[min, ...minRest] = [], [max, ...maxRest] = []] = args;
    if (args.length === 2 && !minRest.length && !maxRest.length && isZeroPx(min))
      return [makeCssGridTrack({ kind: "flex", fr: readFr(text, max, value) })];
  } else if (value.name === "repeat") {
    const [[count, ...countRest] = [], repeated = []] = args;
    if (
      args.length === 2 &&
      !countRest.length &&
      count?.kind === "number" &&
      Number.isSafeInteger(count.value)
    ) {
      if (count.value < 1 || count.value > MAX_GRID_REPEAT) {
        throw new CssValueError(
          text,
          count.offset,
          `a repeat() count from 1 to ${MAX_GRID_REPEAT}`,
        );
      }
      if (!repeated.length) throw refuseTrack(text, value);
      const tracks = readTracks(text, repeated, true);
      return Array.from({ length: count.value }, () => tracks).flat();
    }
  }
  throw refuseTrack(text, value);
}

/** A track template, expanded: every repeat() written out, as Figma stores the tracks. */
export function parseCssGridTemplate(text: unknown): CssGridTrack[] {
  if (typeof text !== "string")
    throw CssValueError.notText(text, 'a track template, e.g. "1fr 1fr"');
  const values = parseCssComponentValues(text);
  if (!values.length) throw new CssValueError(text, 0, GRID_TRACK_FORMS);
  return readTracks(text, values);
}

const GRID_TRACK_PRINTERS: KindHandlerTable<CssGridTrack, [], string> = {
  hug: () => "fit-content(100%)",
  fixed: ({ px }) => `${formatCssNumber(px)}px`,
  // 4 places: a fraction is a ratio between tracks, where 2 places would skew a third.
  flex: ({ fr }) => `${formatCssNumber(fr, 4)}fr`,
};

/** Tracks as a template, one per track: a read never folds them into repeat(). */
export function printCssGridTemplate(tracks: readonly CssGridTrack[]): string {
  return tracks.map((track) => dispatchByKind(GRID_TRACK_PRINTERS, track)).join(" ");
}

// ---- a child's placement ----

/** A grid child's line on one axis: an anchor track (0-based) or auto, and a span of 1 or more. */
export type CssGridPlacement = CssBranded<
  "CssGridPlacement",
  { readonly anchor?: number; readonly span: number }
>;

const GRID_PLACEMENT_FORMS = '"N", "span N", or "N / span N" (N from 1)';

const isLineNumber = (
  value: CssComponentValue | undefined,
): value is CssComponentValue & { kind: "number" } =>
  value?.kind === "number" && Number.isSafeInteger(value.value) && value.value >= 1;

/**
 * A `gridColumn` / `gridRow`: `N` (a line, from 1), `span N`, or `N / span N`. CSS's other line
 * forms (named lines, negative lines, an end line) have no Figma equivalent.
 */
export function parseCssGridPlacement(text: unknown): CssGridPlacement {
  if (typeof text !== "string") throw CssValueError.notText(text, GRID_PLACEMENT_FORMS);
  const values = parseCssComponentValues(text);
  const spanAt = (i: number) =>
    values[i]?.kind === "ident" && values[i].keyword === "span" && isLineNumber(values[i + 1]);
  const [first, second] = values;
  if (values.length === 1 && isLineNumber(first))
    return brandCssValue("CssGridPlacement", { anchor: first.value - 1, span: 1 });
  if (values.length === 2 && spanAt(0) && isLineNumber(second))
    return brandCssValue("CssGridPlacement", { span: second.value });
  const slash = values[1];
  if (
    values.length === 4 &&
    isLineNumber(first) &&
    slash.kind === "delim" &&
    slash.value === "/" &&
    spanAt(2)
  ) {
    const span = values[3];
    if (isLineNumber(span))
      return brandCssValue("CssGridPlacement", { anchor: first.value - 1, span: span.value });
  }
  throw new CssValueError(text, values[0]?.offset ?? 0, GRID_PLACEMENT_FORMS);
}

/** A producer's placement: an anchor track (0-based), absent for auto, and a span. */
export function cssGridPlacementFromSnapshot(placement: {
  readonly anchor?: number;
  readonly span: number;
}): CssGridPlacement {
  return brandCssValue("CssGridPlacement", placement);
}

/** A placement, printed: an anchored line with its span when wider than 1, or a bare span. */
export function printCssGridPlacement(placement: CssGridPlacement): string {
  const { anchor, span } = placement;
  if (anchor === undefined) return `span ${span}`;
  return span === 1 ? `${anchor + 1}` : `${anchor + 1} / span ${span}`;
}
