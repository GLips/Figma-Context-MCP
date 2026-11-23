import type {
  SnapshotEasing,
  SnapshotTransition,
  SnapshotTransitionDirection,
} from "../snapshot.js";
import { brandCssValue, type CssBranded } from "./brand.js";
import { CSS_EASING_EXPECTED, printCssEasing, readCssEasing } from "./easing.js";
import { CssValueError } from "./errors.js";
import { parseCssComponentValues } from "./lexer.js";
import { printCssTimeMs, readCssTimeMs } from "./time.js";

/**
 * A prototype transition as one shorthand in CSS `transition`'s style:
 *
 *   <kind> <edge>? match-layers? <time> <easing>
 *
 * `push from-right 300ms ease-out`, `smart-animate 500ms gentle`. The time and easing are CSS's
 * own; the kind, the edge and Figma's springs are flcm's. A read prints the parts in that order; a
 * write takes them in any order after the kind, and needs the time and easing: Figma's defaults for
 * them are nothing an author can be expected to know.
 *
 * The printed form is canonical, not lossless: whole ms and curve numbers to 3 places, the finest
 * steps a prototype shows. A finer value parses, and prints rounded to that.
 */
export type CssTransition = CssBranded<"CssTransition", SnapshotTransition>;

const makeCssTransition = (value: SnapshotTransition): CssTransition =>
  brandCssValue("CssTransition", value);

type SimpleKind = Extract<SnapshotTransition, { direction?: never }>["type"];
type DirectionalKind = Exclude<SnapshotTransition["type"], SimpleKind>;

const KIND_KEYWORD: Readonly<Record<SnapshotTransition["type"], string>> = {
  DISSOLVE: "dissolve",
  SMART_ANIMATE: "smart-animate",
  SCROLL_ANIMATE: "scroll-animate",
  MOVE_IN: "move-in",
  MOVE_OUT: "move-out",
  PUSH: "push",
  SLIDE_IN: "slide-in",
  SLIDE_OUT: "slide-out",
};
// Maps, so an author's word is never looked up on Object.prototype (`constructor`, `toString`).
const KIND_BY_KEYWORD: ReadonlyMap<string, SnapshotTransition["type"]> = new Map(
  Object.entries(KIND_KEYWORD).map(([type, keyword]) => [
    keyword,
    type as SnapshotTransition["type"],
  ]),
);

const DIRECTIONAL: ReadonlySet<string> = new Set<DirectionalKind>([
  "MOVE_IN",
  "MOVE_OUT",
  "PUSH",
  "SLIDE_IN",
  "SLIDE_OUT",
]);
const isDirectional = (type: SnapshotTransition["type"]): type is DirectionalKind =>
  DIRECTIONAL.has(type);

/**
 * Figma's direction is the way the moving screen travels (LEFT: it moves leftward). So an incoming
 * screen is named by the edge it comes from (PUSH LEFT is `from-right`), and an outgoing one by the
 * edge it leaves through (MOVE_OUT LEFT is `to-left`). Present mode confirms PUSH LEFT and MOVE_IN TOP (scripts/probes/flow.ts).
 */
const OUTGOING: ReadonlySet<string> = new Set<DirectionalKind>(["MOVE_OUT", "SLIDE_OUT"]);
const EDGE: Readonly<Record<SnapshotTransitionDirection, string>> = {
  LEFT: "left",
  RIGHT: "right",
  TOP: "top",
  BOTTOM: "bottom",
};
const OPPOSITE: Readonly<Record<SnapshotTransitionDirection, SnapshotTransitionDirection>> = {
  LEFT: "RIGHT",
  RIGHT: "LEFT",
  TOP: "BOTTOM",
  BOTTOM: "TOP",
};
const DIRECTION_BY_EDGE: ReadonlyMap<string, SnapshotTransitionDirection> = new Map(
  Object.entries(EDGE).map(([direction, edge]) => [edge, direction as SnapshotTransitionDirection]),
);

function edgeWord(type: DirectionalKind, direction: SnapshotTransitionDirection): string {
  return OUTGOING.has(type) ? "to-" + EDGE[direction] : "from-" + EDGE[OPPOSITE[direction]];
}

const MATCH_LAYERS = "match-layers";

/** A producer's transition, trusted as decoded. */
export function cssTransitionFromSnapshot(transition: SnapshotTransition): CssTransition {
  return makeCssTransition(transition);
}

export function printCssTransition(transition: CssTransition): string {
  const words = [KIND_KEYWORD[transition.type]];
  if ("direction" in transition) {
    words.push(edgeWord(transition.type, transition.direction));
    if (transition.matchLayers) words.push(MATCH_LAYERS);
  }
  words.push(printCssTimeMs(transition.durationMs), printCssEasing(transition.easing));
  return words.join(" ");
}

const KINDS_EXPECTED = `a transition kind: ${Object.values(KIND_KEYWORD).join(", ")}`;

/** An author's transition shorthand, every part checked against its kind. */
export function parseCssTransition(text: unknown): CssTransition {
  const expectedWhole = `a transition such as "push from-right 300ms ease-out"`;
  if (typeof text !== "string") throw CssValueError.notText(text, expectedWhole);
  const [first, ...rest] = parseCssComponentValues(text);
  if (!first) throw new CssValueError(text, 0, expectedWhole);
  const type = first.kind === "ident" ? KIND_BY_KEYWORD.get(first.keyword) : undefined;
  if (!type) throw new CssValueError(text, first.offset, KINDS_EXPECTED);
  const kind = KIND_KEYWORD[type];
  const directional = isDirectional(type);
  const edgePrefix = OUTGOING.has(type) ? "to-" : "from-";

  let direction: SnapshotTransitionDirection | undefined;
  let matchLayers = false;
  let durationMs: number | undefined;
  let easing: SnapshotEasing | undefined;
  const once = (taken: boolean, offset: number, what: string) => {
    if (taken) throw new CssValueError(text, offset, `one ${what}, not two`);
  };
  for (const value of rest) {
    const time = readCssTimeMs(text, value);
    if (time !== undefined) {
      once(durationMs !== undefined, value.offset, "duration");
      durationMs = time;
      continue;
    }
    const curve = readCssEasing(text, value);
    if (curve) {
      once(easing !== undefined, value.offset, "easing");
      easing = curve;
      continue;
    }
    const keyword = value.kind === "ident" ? value.keyword : undefined;
    if (keyword === MATCH_LAYERS) {
      if (!directional)
        throw new CssValueError(
          text,
          value.offset,
          `no match-layers on ${kind}: only move-in, move-out, push, slide-in and slide-out take it`,
        );
      once(matchLayers, value.offset, MATCH_LAYERS);
      matchLayers = true;
      continue;
    }
    const edge = keyword?.match(/^(from|to)-(left|right|top|bottom)$/);
    if (edge) {
      if (!directional)
        throw new CssValueError(text, value.offset, `no edge on ${kind}: it moves no screen`);
      if (edge[1] + "-" !== edgePrefix)
        throw new CssValueError(
          text,
          value.offset,
          `${edgePrefix}${edge[2]}: ${kind} names the edge its screen ${edgePrefix === "to-" ? "leaves by" : "comes from"}`,
        );
      once(direction !== undefined, value.offset, "edge");
      const named = DIRECTION_BY_EDGE.get(edge[2])!;
      direction = edgePrefix === "to-" ? named : OPPOSITE[named];
      continue;
    }
    throw new CssValueError(
      text,
      value.offset,
      `a duration such as 300ms, ${CSS_EASING_EXPECTED}` +
        (directional ? `, an edge such as ${edgePrefix}left, or match-layers` : ""),
    );
  }

  const end = text.length;
  if (directional && !direction)
    throw new CssValueError(text, end, `an edge for ${kind}, such as ${edgePrefix}right`);
  if (durationMs === undefined) throw new CssValueError(text, end, "a duration, such as 300ms");
  if (!easing) throw new CssValueError(text, end, CSS_EASING_EXPECTED);
  return makeCssTransition(
    directional
      ? { type, direction: direction!, matchLayers, durationMs, easing }
      : { type: type as SimpleKind, durationMs, easing },
  );
}
