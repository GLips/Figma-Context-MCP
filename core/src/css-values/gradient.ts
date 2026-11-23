import { brandCssValue, type CssBranded } from "./brand.js";
import {
  CSS_COLOR_FORMS,
  looksLikeCssColor,
  printCssColor,
  readCssAngleDegrees,
  readCssColor,
  type CssColor,
} from "./color.js";
import { CssValueError } from "./errors.js";
import { dispatchByKind, type KindHandlerTable } from "./handler-table.js";
import { parseCssComponentValues, type CssComponentValue } from "./lexer.js";
import { formatCssNumber } from "./number.js";

/**
 * A length-percentage as `P% + Npx`. A parse yields a pure percent, a pure px length, or (from a
 * `right 10px` position offset) `100% - 10px`.
 */
export interface CssLengthPercentage {
  readonly percent: number;
  readonly px: number;
}

/** A stop position as written: `%` or px along a linear/radial ray, `%` or degrees around a conic. */
export interface CssStopPosition {
  readonly unit: "percent" | "px" | "deg";
  readonly value: number;
}

/** A stop with none, one or two positions (`red 10% 20%` is two stops of one colour). */
export interface CssColorStop {
  readonly color: CssColor;
  readonly positions: readonly CssStopPosition[];
}

/** A `<position>` with its keywords resolved: left/top 0%, center 50%, right/bottom 100%. */
export interface CssPosition {
  readonly x: CssLengthPercentage;
  readonly y: CssLengthPercentage;
}

export type CssRadialExtent =
  | "closest-side"
  | "farthest-side"
  | "closest-corner"
  | "farthest-corner";

export type CssRadialSize =
  | { readonly kind: "extent"; readonly extent: CssRadialExtent }
  | { readonly kind: "circleRadius"; readonly radiusPx: number }
  | {
      readonly kind: "ellipseRadii";
      readonly rx: CssLengthPercentage;
      readonly ry: CssLengthPercentage;
    };

export type CssLinearDirection =
  | { readonly kind: "angle"; readonly deg: number }
  /** `to <side-or-corner>`: x is -1 left, 1 right; y is -1 top, 1 bottom; 0 names neither. */
  | { readonly kind: "toward"; readonly x: -1 | 0 | 1; readonly y: -1 | 0 | 1 };

export interface CssLinearGradientValue {
  readonly kind: "linear";
  readonly direction: CssLinearDirection;
  readonly stops: readonly CssColorStop[];
}

export interface CssRadialGradientValue {
  readonly kind: "radial";
  readonly shape: "circle" | "ellipse";
  readonly size: CssRadialSize;
  readonly center: CssPosition;
  readonly stops: readonly CssColorStop[];
}

export interface CssConicGradientValue {
  readonly kind: "conic";
  readonly fromDeg: number;
  readonly center: CssPosition;
  readonly stops: readonly CssColorStop[];
}

/** A CSS gradient as written, box-free: its geometry means something only against a box. */
export type CssGradient = CssBranded<
  "CssGradient",
  CssLinearGradientValue | CssRadialGradientValue | CssConicGradientValue
>;

export function makeCssGradient(
  value: CssLinearGradientValue | CssRadialGradientValue | CssConicGradientValue,
): CssGradient {
  return brandCssValue("CssGradient", value);
}

const CENTER: CssPosition = { x: { percent: 50, px: 0 }, y: { percent: 50, px: 0 } };

// ---- parse ----

type FunctionValue = Extract<CssComponentValue, { kind: "function" }>;
type Group = readonly CssComponentValue[];

/** The gradient functions the codec reads, keyed by CSS function name. */
const CSS_GRADIENT_FUNCTIONS: Readonly<
  Record<string, (text: string, groups: readonly Group[]) => CssGradient>
> = {
  "linear-gradient": readLinear,
  "radial-gradient": readRadial,
  "conic-gradient": readConic,
};

const GRADIENT_FORMS = "linear-gradient(), radial-gradient() or conic-gradient()";

/** Whether one component value is a gradient function call, so a paint reader can route it. */
export function isCssGradientFunction(value: CssComponentValue): value is FunctionValue {
  return value.kind === "function" && value.name.endsWith("-gradient");
}

export function parseCssGradient(text: unknown): CssGradient {
  if (typeof text !== "string") throw CssValueError.notText(text, "a CSS gradient");
  const values = parseCssComponentValues(text);
  if (values.length !== 1 || values[0].kind !== "function") {
    throw new CssValueError(text, values[1]?.offset ?? 0, GRADIENT_FORMS);
  }
  return readCssGradient(text, values[0]);
}

export function readCssGradient(text: string, fn: FunctionValue): CssGradient {
  if (!Object.prototype.hasOwnProperty.call(CSS_GRADIENT_FUNCTIONS, fn.name)) {
    const why = fn.name.startsWith("repeating-")
      ? `${fn.name}() has no Figma equivalent; use `
      : "";
    throw new CssValueError(text, fn.offset, why + GRADIENT_FORMS);
  }
  const groups: CssComponentValue[][] = [[]];
  for (const value of fn.args) {
    if (value.kind === "comma") groups.push([]);
    else groups[groups.length - 1].push(value);
  }
  const empty = groups.findIndex((group) => group.length === 0);
  if (empty !== -1) {
    const comma = fn.args.filter((value) => value.kind === "comma")[Math.max(0, empty - 1)];
    throw new CssValueError(text, comma?.offset ?? fn.offset, "a color stop");
  }
  return CSS_GRADIENT_FUNCTIONS[fn.name](text, groups);
}

const isKeyword = (value: CssComponentValue | undefined, ...keywords: string[]) =>
  value?.kind === "ident" && keywords.includes(value.keyword);

function refuseInterpolationMethod(text: string, group: Group): void {
  const inValue = group.find((value) => isKeyword(value, "in"));
  if (inValue) {
    throw new CssValueError(
      text,
      inValue.offset,
      "no color interpolation method (Figma interpolates every gradient in sRGB)",
    );
  }
}

function readStops(
  text: string,
  groups: readonly Group[],
  readPosition: (value: CssComponentValue) => CssStopPosition | undefined,
  positionForm: string,
): CssColorStop[] {
  if (!groups.length) throw new CssValueError(text, text.length, "at least one color stop");
  return groups.map((group) => {
    const [first, ...rest] = group;
    if (!looksLikeCssColor(first)) {
      const hint = group.length === 1 && readPosition(first) !== undefined;
      throw new CssValueError(
        text,
        first.offset,
        hint
          ? "a color stop; a color hint (a lone position between stops) is not supported, since Figma interpolates linearly"
          : "a color stop starting with " + CSS_COLOR_FORMS,
      );
    }
    const color = readCssColor(text, first);
    if (rest.length > 2)
      throw new CssValueError(text, rest[2].offset, "at most two stop positions");
    const positions = rest.map((value) => {
      const position = readPosition(value);
      if (position === undefined) throw new CssValueError(text, value.offset, positionForm);
      return position;
    });
    return { color, positions };
  });
}

/** `%`, px or a unitless 0, the stop positions a linear or radial gradient takes. */
function readLengthStop(value: CssComponentValue): CssStopPosition | undefined {
  const lp = readLengthPercentage(value);
  if (!lp) return undefined;
  return lp.px === 0 ? { unit: "percent", value: lp.percent } : { unit: "px", value: lp.px };
}

function readLengthPercentage(
  value: CssComponentValue | undefined,
): CssLengthPercentage | undefined {
  if (value?.kind === "percentage") return { percent: value.value, px: 0 };
  if (value?.kind === "dimension" && value.unit === "px") return { percent: 0, px: value.value };
  if (value?.kind === "number" && value.value === 0) return { percent: 0, px: 0 };
  return undefined;
}

/** A CSS `<angle>`, or the unitless 0 CSS still takes for one. */
function readAngle(value: CssComponentValue | undefined): number | undefined {
  if (value?.kind === "number") return value.value === 0 ? 0 : undefined;
  return value ? readCssAngleDegrees(value) : undefined;
}

const SIDES: Readonly<Record<string, { x: -1 | 0 | 1; y: -1 | 0 | 1 }>> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

function readLinear(text: string, groups: readonly Group[]): CssGradient {
  const [head] = groups;
  refuseInterpolationMethod(text, head);
  let direction: CssLinearDirection = { kind: "toward", x: 0, y: 1 };
  let stopGroups = groups;
  const angle = readAngle(head[0]);
  if (angle !== undefined) {
    if (head.length > 1) throw new CssValueError(text, head[1].offset, "a comma after the angle");
    direction = { kind: "angle", deg: angle };
    stopGroups = groups.slice(1);
  } else if (isKeyword(head[0], "to")) {
    let x: -1 | 0 | 1 = 0;
    let y: -1 | 0 | 1 = 0;
    const sides = head.slice(1);
    if (!sides.length || sides.length > 2) {
      throw new CssValueError(text, sides[2]?.offset ?? head[0].offset, "to <side> or to <corner>");
    }
    for (const side of sides) {
      const toward =
        side.kind === "ident" && Object.prototype.hasOwnProperty.call(SIDES, side.keyword)
          ? SIDES[side.keyword]
          : undefined;
      if (!toward || (toward.x && x) || (toward.y && y)) {
        throw new CssValueError(text, side.offset, "top, right, bottom or left, one per axis");
      }
      x = toward.x || x;
      y = toward.y || y;
    }
    direction = { kind: "toward", x, y };
    stopGroups = groups.slice(1);
  } else if (head[0].kind === "dimension") {
    throw new CssValueError(text, head[0].offset, "an angle in deg, grad, rad or turn");
  }
  const stops = readStops(text, stopGroups, readLengthStop, "a stop position in % or px");
  return makeCssGradient({ kind: "linear", direction, stops });
}

const EXTENTS = new Set<string>([
  "closest-side",
  "farthest-side",
  "closest-corner",
  "farthest-corner",
]);
const RADIAL_HEAD_WORDS = new Set<string>(["circle", "ellipse", "at", "in", ...EXTENTS]);

function startsRadialHead(value: CssComponentValue): boolean {
  if (value.kind === "ident") return RADIAL_HEAD_WORDS.has(value.keyword);
  return value.kind === "dimension" || value.kind === "percentage" || value.kind === "number";
}

function readRadial(text: string, groups: readonly Group[]): CssGradient {
  const [head] = groups;
  const hasHead = startsRadialHead(head[0]);
  let shape: "circle" | "ellipse" | undefined;
  let size: CssRadialSize | undefined;
  let center = CENTER;
  if (hasHead) {
    refuseInterpolationMethod(text, head);
    const at = head.findIndex((value) => isKeyword(value, "at"));
    const shapeAndSize = at === -1 ? head : head.slice(0, at);
    if (at !== -1) center = readPosition(text, head.slice(at + 1), head[at]);
    const lengths: { lp: CssLengthPercentage; value: CssComponentValue }[] = [];
    for (const value of shapeAndSize) {
      const lp = readLengthPercentage(value);
      if (isKeyword(value, "circle", "ellipse") && !shape) {
        shape = isKeyword(value, "circle") ? "circle" : "ellipse";
      } else if (value.kind === "ident" && EXTENTS.has(value.keyword) && !size && !lengths.length) {
        size = { kind: "extent", extent: value.keyword as CssRadialExtent };
      } else if (lp && !size && lengths.length < 2) {
        if (lp.percent < 0 || lp.px < 0) {
          throw new CssValueError(text, value.offset, "a radius that is not negative");
        }
        lengths.push({ lp, value });
      } else {
        throw new CssValueError(
          text,
          value.offset,
          "[circle | ellipse] [<extent> | <radius> | <rx> <ry>] [at <position>]",
        );
      }
    }
    if (lengths.length === 1) {
      const [{ lp, value }] = lengths;
      if (shape === "ellipse") {
        throw new CssValueError(text, value.offset, "two radii for an ellipse");
      }
      if (lp.percent !== 0) {
        throw new CssValueError(text, value.offset, "a circle radius in px (CSS takes no % here)");
      }
      shape = "circle";
      size = { kind: "circleRadius", radiusPx: lp.px };
    } else if (lengths.length === 2) {
      if (shape === "circle") {
        throw new CssValueError(text, lengths[1].value.offset, "one px radius for a circle");
      }
      shape = "ellipse";
      size = { kind: "ellipseRadii", rx: lengths[0].lp, ry: lengths[1].lp };
    }
  }
  const stops = readStops(
    text,
    hasHead ? groups.slice(1) : groups,
    readLengthStop,
    "a stop position in % or px",
  );
  return makeCssGradient({
    kind: "radial",
    shape: shape ?? "ellipse",
    size: size ?? { kind: "extent", extent: "farthest-corner" },
    center,
    stops,
  });
}

function readConic(text: string, groups: readonly Group[]): CssGradient {
  const [head] = groups;
  const hasHead = isKeyword(head[0], "from", "at", "in");
  let fromDeg = 0;
  let center = CENTER;
  if (hasHead) {
    refuseInterpolationMethod(text, head);
    let i = 0;
    if (isKeyword(head[0], "from")) {
      const angle = readAngle(head[1]);
      if (angle === undefined) {
        throw new CssValueError(text, head[1]?.offset ?? head[0].offset, "an angle after from");
      }
      fromDeg = angle;
      i = 2;
    }
    if (i < head.length) {
      if (!isKeyword(head[i], "at")) {
        throw new CssValueError(text, head[i].offset, "[from <angle>] [at <position>]");
      }
      center = readPosition(text, head.slice(i + 1), head[i]);
    }
  }
  const readConicStop = (value: CssComponentValue): CssStopPosition | undefined => {
    if (value.kind === "percentage") return { unit: "percent", value: value.value };
    const angle = readAngle(value);
    return angle === undefined ? undefined : { unit: "deg", value: angle };
  };
  const stops = readStops(
    text,
    hasHead ? groups.slice(1) : groups,
    readConicStop,
    "a stop position in % or an angle",
  );
  return makeCssGradient({ kind: "conic", fromDeg, center, stops });
}

const POSITION_KEYWORDS: Readonly<Record<string, { axis: "x" | "y" | "either"; percent: number }>> =
  {
    left: { axis: "x", percent: 0 },
    right: { axis: "x", percent: 100 },
    top: { axis: "y", percent: 0 },
    bottom: { axis: "y", percent: 100 },
    center: { axis: "either", percent: 50 },
  };

const POSITION_FORMS =
  "a position: one or two of left/center/right/top/bottom or a length, or four values like `right 10px top 20%`";

function readPosition(text: string, values: Group, at: CssComponentValue): CssPosition {
  const fail = (offset: number): never => {
    throw new CssValueError(text, offset, POSITION_FORMS);
  };
  const keyword = (value: CssComponentValue) =>
    value.kind === "ident" && Object.prototype.hasOwnProperty.call(POSITION_KEYWORDS, value.keyword)
      ? POSITION_KEYWORDS[value.keyword]
      : undefined;
  const pure = (percent: number): CssLengthPercentage => ({ percent, px: 0 });
  if (values.length === 1) {
    const [value] = values;
    const k = keyword(value);
    if (k)
      return k.axis === "y"
        ? { x: pure(50), y: pure(k.percent) }
        : { x: pure(k.percent), y: pure(50) };
    const lp = readLengthPercentage(value) ?? fail(value.offset);
    return { x: lp, y: pure(50) };
  }
  if (values.length === 2) {
    const [a, b] = values;
    const [ka, kb] = [keyword(a), keyword(b)];
    if (ka && kb) {
      if (ka.axis === "y" || kb.axis === "x") {
        if (ka.axis === "x" || kb.axis === "y") fail(b.offset);
        return { x: pure(kb.percent), y: pure(ka.percent) };
      }
      return { x: pure(ka.percent), y: pure(kb.percent) };
    }
    const x = ka ? (ka.axis === "y" ? fail(a.offset) : pure(ka.percent)) : readLengthPercentage(a);
    const y = kb ? (kb.axis === "x" ? fail(b.offset) : pure(kb.percent)) : readLengthPercentage(b);
    return { x: x ?? fail(a.offset), y: y ?? fail(b.offset) };
  }
  if (values.length === 4) {
    const edge = (side: CssComponentValue, offset: CssComponentValue) => {
      const k = keyword(side);
      const lp = readLengthPercentage(offset);
      if (!k || k.axis === "either" || !lp) return fail(k ? offset.offset : side.offset);
      return {
        axis: k.axis,
        lp: k.percent === 0 ? lp : { percent: 100 - lp.percent, px: -lp.px },
      };
    };
    const first = edge(values[0], values[1]);
    const second = edge(values[2], values[3]);
    if (first.axis === second.axis) fail(values[2].offset);
    return first.axis === "x" ? { x: first.lp, y: second.lp } : { x: second.lp, y: first.lp };
  }
  return fail(values[0]?.offset ?? at.offset);
}

// ---- print ----

const pct = (n: number) => `${formatCssNumber(n)}%`;
const px = (n: number) => `${formatCssNumber(n)}px`;

function printLengthPercentage(lp: CssLengthPercentage): string {
  return lp.px === 0
    ? pct(lp.percent)
    : lp.percent === 0
      ? px(lp.px)
      : `calc(${pct(lp.percent)} + ${px(lp.px)})`;
}

/** A position, in the 4-value form only when an axis is offset from its far edge. */
function printPosition({ x, y }: CssPosition): string {
  const mixed = (lp: CssLengthPercentage) => lp.px !== 0 && lp.percent !== 0;
  if (!mixed(x) && !mixed(y)) return `${printLengthPercentage(x)} ${printLengthPercentage(y)}`;
  const edge = (lp: CssLengthPercentage, near: string, far: string) =>
    mixed(lp) && lp.percent === 100
      ? `${far} ${px(-lp.px)}`
      : `${near} ${printLengthPercentage(lp)}`;
  return `${edge(x, "left", "right")} ${edge(y, "top", "bottom")}`;
}

const STOP_UNIT_PRINTERS: Readonly<Record<CssStopPosition["unit"], (n: number) => string>> = {
  percent: pct,
  px,
  deg: (n) => `${formatCssNumber(n)}deg`,
};

function printStops(stops: readonly CssColorStop[]): string {
  return stops
    .map(({ color, positions }) =>
      [printCssColor(color), ...positions.map((p) => STOP_UNIT_PRINTERS[p.unit](p.value))].join(
        " ",
      ),
    )
    .join(", ");
}

const RADIAL_SIZE_PRINTERS: KindHandlerTable<CssRadialSize, [], string> = {
  extent: (size) => size.extent,
  circleRadius: (size) => px(size.radiusPx),
  ellipseRadii: (size) => `${printLengthPercentage(size.rx)} ${printLengthPercentage(size.ry)}`,
};

const LINEAR_DIRECTION_PRINTERS: KindHandlerTable<CssLinearDirection, [], string> = {
  angle: (direction) => `${formatCssNumber(direction.deg)}deg`,
  toward: ({ x, y }) =>
    ["to", y === -1 ? "top" : y === 1 ? "bottom" : "", x === -1 ? "left" : x === 1 ? "right" : ""]
      .filter(Boolean)
      .join(" "),
};

const CSS_GRADIENT_PRINTERS: KindHandlerTable<CssGradient, [], string> = {
  linear: ({ direction, stops }) =>
    `linear-gradient(${dispatchByKind(LINEAR_DIRECTION_PRINTERS, direction)}, ${printStops(stops)})`,
  radial: ({ shape, size, center, stops }) =>
    `radial-gradient(${shape} ${dispatchByKind(RADIAL_SIZE_PRINTERS, size)} at ${printPosition(center)}, ${printStops(stops)})`,
  conic: ({ fromDeg, center, stops }) =>
    `conic-gradient(from ${formatCssNumber(fromDeg)}deg at ${printPosition(center)}, ${printStops(stops)})`,
};

/** A gradient's one canonical spelling: every part of its head written out. */
export function printCssGradient(gradient: CssGradient): string {
  return dispatchByKind(CSS_GRADIENT_PRINTERS, gradient);
}
