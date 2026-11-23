// CSS gradient geometry <-> Figma's handle form. A box is w×h px, origin top-left, y down; a
// normalized point is (X/w, Y/h). A CSS angle θ points up at 0deg and turns clockwise: direction
// d = (sin θ, −cos θ). Figma's handles are where its gradient transform sends three probes: linear
// (0,.5) (1,.5) (0,1), the others (.5,.5) (1,.5) (.5,1). So t runs h0→h1 along a linear, a radial
// or diamond reaches t=1 at h1 and h2, and an angular starts at h1 and turns toward h2.

import { UNIT_CSS_BOX, type CssBox } from "./box.js";
import { brandCssValue, type CssBranded } from "./brand.js";
import { makeCssColor, type CssColor } from "./color.js";
import { CssValueError } from "./errors.js";
import {
  makeCssGradient,
  printCssGradient,
  type CssColorStop,
  type CssGradient,
  type CssLengthPercentage,
  type CssLinearDirection,
  type CssPosition,
  type CssRadialSize,
  type CssRadialGradientValue,
  type CssStopPosition,
} from "./gradient.js";
import { dispatchByKind, type KindHandlerTable } from "./handler-table.js";

export type GradientType =
  | "GRADIENT_LINEAR"
  | "GRADIENT_RADIAL"
  | "GRADIENT_ANGULAR"
  | "GRADIENT_DIAMOND";

export interface GradientHandle {
  readonly x: number;
  readonly y: number;
}

export interface GradientHandleStop {
  readonly position: number;
  readonly color: CssColor;
}

/**
 * A gradient in Figma's box-free handle form. Handles are normalized but not bounded to 0..1 (a
 * glow's rim lies outside the box); they are finite and span a plane. Stops sit in 0..1, sorted.
 */
export type GradientHandleGeometry = CssBranded<
  "GradientHandleGeometry",
  {
    readonly type: GradientType;
    readonly handles: readonly [GradientHandle, GradientHandle, GradientHandle];
    readonly stops: readonly GradientHandleStop[];
  }
>;

/**
 * The handle form, validated: three finite handles that span a plane, and stops at finite
 * positions in 0..1 (sorted here, stably). Refuses anything else, since a native alias is input.
 */
export function makeGradientHandleGeometry(
  type: GradientType,
  handles: readonly GradientHandle[],
  stops: readonly GradientHandleStop[],
): GradientHandleGeometry {
  const shown = () => JSON.stringify({ type, handles, stops: stops.map((s) => s.position) });
  if (!areUsableGradientHandles(handles)) {
    throw new CssValueError(
      shown(),
      0,
      "three gradient handles, each a finite {x, y}, that do not collapse onto a line",
    );
  }
  if (
    !stops.length ||
    !stops.every((s) => finite(s.position) && s.position >= 0 && s.position <= 1)
  ) {
    throw new CssValueError(shown(), 0, "at least one gradient stop, each at a position 0..1");
  }
  const sorted = stops
    .map((stop, i) => ({ stop, i }))
    .sort((a, b) => a.stop.position - b.stop.position || a.i - b.i)
    .map(({ stop }) => stop);
  return brandCssValue("GradientHandleGeometry", {
    type,
    handles: [handles[0], handles[1], handles[2]],
    stops: sorted,
  });
}

/** Figma's default handles for each type: an identity gradient transform. */
export function defaultGradientHandles(
  type: GradientType,
): readonly [GradientHandle, GradientHandle, GradientHandle] {
  return type === "GRADIENT_LINEAR"
    ? [
        { x: 0, y: 0.5 },
        { x: 1, y: 0.5 },
        { x: 0, y: 1 },
      ]
    : [
        { x: 0.5, y: 0.5 },
        { x: 1, y: 0.5 },
        { x: 0.5, y: 1 },
      ];
}

const finite = (n: unknown) => typeof n === "number" && Number.isFinite(n);

/** Three finite handles that span a plane: the only handles a gradient transform can come from. */
export function areUsableGradientHandles(handles: readonly GradientHandle[]): boolean {
  if (handles.length !== 3 || !handles.every((h) => finite(h?.x) && finite(h?.y))) return false;
  const [h0, h1, h2] = handles;
  const u = { x: h1.x - h0.x, y: h1.y - h0.y };
  const v = { x: h2.x - h0.x, y: h2.y - h0.y };
  const scale = Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y);
  return scale > 0 && Math.abs(u.x * v.y - u.y * v.x) > 1e-9 * scale;
}

/** A box with no area (a LINE's height is 0) resolves and describes in the unit box. */
function usableBox(box: CssBox): CssBox {
  const ok = (n: number) => Number.isFinite(n) && n > 0;
  return ok(box.width) && ok(box.height) ? box : UNIT_CSS_BOX;
}

// ---- stops ----

type Stop = { position: number; color: CssColor };

/**
 * CSS Images color-stop fixup: an unpositioned first stop is 0 and last is 1, each position is
 * clamped up to the largest before it, and runs of unpositioned stops spread evenly between their
 * neighbours. A stop with two positions is two stops.
 */
function fixUpStops(
  stops: readonly CssColorStop[],
  toFraction: (position: CssStopPosition) => number,
): Stop[] {
  const expanded = stops.flatMap(({ color, positions }) =>
    positions.length
      ? positions.map((p): { color: CssColor; position?: number } => ({
          color,
          position: toFraction(p),
        }))
      : [{ color }],
  );
  if (expanded[0].position === undefined) expanded[0].position = 0;
  const last = expanded[expanded.length - 1];
  if (last.position === undefined) last.position = expanded.length === 1 ? 0 : 1;
  let max = -Infinity;
  for (const stop of expanded) {
    if (stop.position !== undefined) max = stop.position = Math.max(stop.position, max);
  }
  for (let i = 0; i < expanded.length; i++) {
    if (expanded[i].position !== undefined) continue;
    const before = expanded[i - 1].position!;
    let j = i;
    while (expanded[j].position === undefined) j++;
    const after = expanded[j].position!;
    for (let k = i; k < j; k++) {
      expanded[k].position = before + ((after - before) * (k - i + 1)) / (j - i + 1);
    }
  }
  return expanded.map(({ color, position }) => ({ color, position: position! }));
}

/** The colour CSS paints at `t` between two stops: premultiplied interpolation in sRGB. */
function mix(a: Stop, b: Stop, t: number): CssColor {
  const span = b.position - a.position;
  const f = span === 0 ? 1 : (t - a.position) / span;
  const alpha = a.color.a + (b.color.a - a.color.a) * f;
  const channel = (ca: number, cb: number) =>
    alpha === 0 ? 0 : (ca * a.color.a + (cb * b.color.a - ca * a.color.a) * f) / alpha;
  return makeCssColor(
    channel(a.color.r, b.color.r),
    channel(a.color.g, b.color.g),
    channel(a.color.b, b.color.b),
    alpha,
  );
}

/** Drops what lies outside [lo, hi], adding the colour CSS paints at each cut. Exact. */
function clipStops(stops: Stop[], lo: number, hi: number): Stop[] {
  const out: Stop[] = [];
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    const prev = stops[i - 1];
    if (prev && prev.position < lo && stop.position > lo)
      out.push({ position: lo, color: mix(prev, stop, lo) });
    if (stop.position >= lo && stop.position <= hi) out.push(stop);
    if (prev && prev.position < hi && stop.position > hi)
      out.push({ position: hi, color: mix(prev, stop, hi) });
  }
  if (!out.length) {
    // Every stop lies on one side: the whole range paints the nearest end colour.
    const end = stops[0].position > hi ? stops[0] : stops[stops.length - 1];
    return [{ position: lo, color: end.color }];
  }
  return out;
}

// ---- resolve: CSS + box -> handles ----

const resolveLp = (lp: CssLengthPercentage, side: number) => (lp.percent / 100) * side + lp.px;
const resolvePosition = (p: CssPosition, box: CssBox) => ({
  x: resolveLp(p.x, box.width),
  y: resolveLp(p.y, box.height),
});
const toNormalized = (p: { x: number; y: number }, box: CssBox): GradientHandle => ({
  x: p.x / box.width,
  y: p.y / box.height,
});
const radians = (deg: number) => (deg * Math.PI) / 180;

/** CSS's gradient-line length for angle θ on a w×h box. */
function cssGradientLineLength(deg: number, box: CssBox): number {
  return (
    Math.abs(box.width * Math.sin(radians(deg))) + Math.abs(box.height * Math.cos(radians(deg)))
  );
}

/** `to <side>` as a CSS angle, keyed by `x,y`. A corner depends on the box, so it is computed. */
const SIDE_DEGREES: Readonly<Record<string, number>> = {
  "0,-1": 0,
  "1,0": 90,
  "0,1": 180,
  "-1,0": 270,
};

const LINEAR_DIRECTION_DEGREES: KindHandlerTable<CssLinearDirection, [CssBox], number> = {
  angle: (direction) => direction.deg,
  toward: ({ x, y }, { width: w, height: h }) =>
    // `to <corner>`: the 50% line joins the other two corners, so d ∝ (x·h, y·w) in px.
    x !== 0 && y !== 0 ? (Math.atan2(x * h, -y * w) * 180) / Math.PI : SIDE_DEGREES[`${x},${y}`],
};

const CSS_GRADIENT_RESOLVERS: KindHandlerTable<
  CssGradient,
  [CssBox, boolean],
  GradientHandleGeometry
> = {
  linear: (gradient, box) => {
    const { width: w, height: h } = box;
    const deg: number = dispatchByKind(LINEAR_DIRECTION_DEGREES, gradient.direction, box);
    const theta = radians(deg);
    const d = { x: Math.sin(theta), y: -Math.cos(theta) };
    const length = cssGradientLineLength(deg, box);
    let stops = fixUpStops(gradient.stops, (p) =>
      p.unit === "percent" ? p.value / 100 : p.value / length,
    );
    const a = Math.min(0, stops[0].position);
    const b = Math.max(1, stops[stops.length - 1].position);
    stops = stops.map((s) => ({ color: s.color, position: (s.position - a) / (b - a) }));
    const start = { x: w / 2 - (length / 2) * d.x, y: h / 2 - (length / 2) * d.y };
    const point = (f: number) => ({ x: start.x + f * length * d.x, y: start.y + f * length * d.y });
    const h0 = toNormalized(point(a), box);
    const h1 = toNormalized(point(b), box);
    // h2 runs along the iso-line, so it holds t at h0's value; half a unit keeps it nondegenerate.
    const e = { x: Math.cos(theta) / w, y: Math.sin(theta) / h };
    const eLength = Math.hypot(e.x, e.y);
    const h2 = { x: h0.x + (0.5 * e.x) / eLength, y: h0.y + (0.5 * e.y) / eLength };
    return makeGradientHandleGeometry("GRADIENT_LINEAR", [h0, h1, h2], stops);
  },
  radial: (gradient, box, diamond) => {
    const c = resolvePosition(gradient.center, box);
    const [rx0, ry0]: [number, number] = dispatchByKind(
      RADIAL_SIZE_RADII,
      gradient.size,
      c,
      box,
      gradient.shape,
    );
    if (!(rx0 > 0 && ry0 > 0)) {
      throw new CssValueError(
        printCssGradient(gradient),
        0,
        `a radial gradient with a nonzero radius on this ${box.width}×${box.height} box`,
      );
    }
    let stops = fixUpStops(gradient.stops, (p) =>
      p.unit === "percent" ? p.value / 100 : p.value / rx0,
    );
    const end = stops[stops.length - 1].position;
    stops = clipStops(stops, 0, Math.max(end, 0));
    const scale = Math.max(1, end);
    stops = stops.map((s) => ({ color: s.color, position: s.position / scale }));
    const [rx, ry] = [rx0 * scale, ry0 * scale];
    return makeGradientHandleGeometry(
      diamond ? "GRADIENT_DIAMOND" : "GRADIENT_RADIAL",
      [
        toNormalized(c, box),
        toNormalized({ x: c.x + rx, y: c.y }, box),
        toNormalized({ x: c.x, y: c.y + ry }, box),
      ],
      stops,
    );
  },
  conic: (gradient, box) => {
    const c = resolvePosition(gradient.center, box);
    const stops = clipStops(
      fixUpStops(gradient.stops, (p) => (p.unit === "deg" ? p.value / 360 : p.value / 100)),
      0,
      1,
    );
    // Equal, perpendicular px handles sweep uniformly in px, as CSS does.
    const r = Math.min(box.width, box.height) / 2;
    const a = radians(gradient.fromDeg);
    const h1 = { x: c.x + r * Math.sin(a), y: c.y - r * Math.cos(a) };
    const h2 = { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
    return makeGradientHandleGeometry(
      "GRADIENT_ANGULAR",
      [toNormalized(c, box), toNormalized(h1, box), toNormalized(h2, box)],
      stops,
    );
  },
};

type Point = { x: number; y: number };

/** A radial's (Rx, Ry) in px, per CSS Images 3 §3.2 ending-shape sizing. */
const RADIAL_SIZE_RADII: KindHandlerTable<
  CssRadialSize,
  [Point, CssBox, CssRadialGradientValue["shape"]],
  [number, number]
> = {
  circleRadius: (size) => [size.radiusPx, size.radiusPx],
  ellipseRadii: (size, _c, box) => [resolveLp(size.rx, box.width), resolveLp(size.ry, box.height)],
  extent: ({ extent }, c, box, shape) => {
    const sideX = [Math.abs(c.x), Math.abs(box.width - c.x)];
    const sideY = [Math.abs(c.y), Math.abs(box.height - c.y)];
    const corners = sideX.flatMap((dx) => sideY.map((dy) => ({ dx, dy, d: Math.hypot(dx, dy) })));
    const closest = extent.startsWith("closest");
    const pick = (values: number[]) => (closest ? Math.min(...values) : Math.max(...values));
    if (extent.endsWith("side")) {
      return shape === "circle"
        ? [pick([...sideX, ...sideY]), pick([...sideX, ...sideY])]
        : [pick(sideX), pick(sideY)];
    }
    const corner = corners.reduce((best, k) =>
      (closest ? k.d < best.d : k.d > best.d) ? k : best,
    );
    if (shape === "circle") return [corner.d, corner.d];
    // The ellipse keeps the closest-/farthest-side aspect ratio and passes through the corner.
    const [sx, sy] = [pick(sideX), pick(sideY)];
    if (sx === 0 || sy === 0) return [0, 0];
    const ratio = sx / sy;
    const ry = Math.sqrt((corner.dx / ratio) ** 2 + corner.dy ** 2);
    return [ratio * ry, ry];
  },
};

/**
 * A CSS gradient on a px box as Figma handles. A diamond (only a radial can be one) takes the
 * radial's handles; its leaf type carries the rhombus contour. Refuses a radial whose radius is zero
 * on this box, since Figma has no handle form for it.
 */
export function resolveCssGradientHandles(
  gradient: CssGradient,
  box: CssBox,
  diamond = false,
): GradientHandleGeometry {
  return dispatchByKind(CSS_GRADIENT_RESOLVERS, gradient, usableBox(box), diamond);
}

// ---- describe: handles + box -> CSS ----

const percentOf = (n: number): CssLengthPercentage => ({ percent: n * 100, px: 0 });
const percentStops = (stops: readonly Stop[]): CssColorStop[] =>
  stops.map(({ color, position }) => ({
    color,
    positions: [{ unit: "percent", value: position * 100 }],
  }));
const degrees = (rad: number) => ((((rad * 180) / Math.PI) % 360) + 360) % 360;

type Describer = (geometry: GradientHandleGeometry, box: CssBox) => CssGradient;

const GRADIENT_HANDLE_DESCRIBERS: Readonly<Record<GradientType, Describer>> = {
  GRADIENT_LINEAR: describeLinear,
  GRADIENT_RADIAL: (geometry, box) => describeEllipse(geometry, box, radialRadiiFromHandles),
  GRADIENT_DIAMOND: (geometry, box) => describeEllipse(geometry, box, diamondRadiiFromHandles),
  GRADIENT_ANGULAR: describeConic,
};

/**
 * Figma handles on a px box as the CSS that paints them. Exact for every linear, for a radial whose
 * field is axis-aligned (even with rotated handles), for an axis-aligned diamond, and for an angular
 * with equal perpendicular px handles (mirrored ones reverse the stops). The lossy cases print a
 * documented approximation: a rotated radial or diamond loses its rotation (radii |u|, |v|), and a
 * squashed angular keeps only its start angle. A diamond prints as the radial ellipse a browser
 * would draw; its leaf type keeps it a diamond.
 */
export function describeGradientHandlesAsCss(
  geometry: GradientHandleGeometry,
  box: CssBox,
): CssGradient {
  return GRADIENT_HANDLE_DESCRIBERS[geometry.type](geometry, usableBox(box));
}

function describeLinear(geometry: GradientHandleGeometry, box: CssBox): CssGradient {
  const [h0, h1, h2] = geometry.handles;
  const { width: w, height: h } = box;
  // t(n) = row₀(A⁻¹)·(n − h0), with A = [h1−h0 | h2−h0] in normalized units.
  const [ax, ay, bx, by] = [h1.x - h0.x, h1.y - h0.y, h2.x - h0.x, h2.y - h0.y];
  const det = ax * by - bx * ay;
  const row = { x: by / det, y: -bx / det };
  const g = { x: row.x / w, y: row.y / h };
  const theta = Math.atan2(g.x, -g.y);
  const deg = degrees(theta);
  const k = Math.hypot(g.x, g.y) * cssGradientLineLength(deg, box);
  const tCenter = row.x * (0.5 - h0.x) + row.y * (0.5 - h0.y);
  const stops = geometry.stops.map((s) => ({
    color: s.color,
    position: (s.position - tCenter) / k + 0.5,
  }));
  return makeCssGradient({
    kind: "linear",
    direction: { kind: "angle", deg },
    stops: percentStops(stops),
  });
}

type Vec = { x: number; y: number };
const ALIGNED = 1e-6;

/** A radial's field is |B⁻¹(p − c)|, axis-aligned exactly when B·Bᵀ is diagonal. */
function radialRadiiFromHandles(u: Vec, v: Vec): [number, number] {
  const m00 = u.x * u.x + v.x * v.x;
  const m11 = u.y * u.y + v.y * v.y;
  const m01 = u.x * u.y + v.x * v.y;
  if (Math.abs(m01) <= ALIGNED * Math.sqrt(m00 * m11)) return [Math.sqrt(m00), Math.sqrt(m11)];
  return [Math.hypot(u.x, u.y), Math.hypot(v.x, v.y)];
}

/** A diamond's L1 field is axis-aligned only when its handles are (up to a swap). */
function diamondRadiiFromHandles(u: Vec, v: Vec): [number, number] {
  const along = (a: number, b: number) => Math.abs(b) <= ALIGNED * Math.hypot(a, b);
  if (along(u.x, u.y) && along(v.y, v.x)) return [Math.abs(u.x), Math.abs(v.y)];
  if (along(u.y, u.x) && along(v.x, v.y)) return [Math.abs(v.x), Math.abs(u.y)];
  return [Math.hypot(u.x, u.y), Math.hypot(v.x, v.y)];
}

function describeEllipse(
  geometry: GradientHandleGeometry,
  box: CssBox,
  radii: (u: Vec, v: Vec) => [number, number],
): CssGradient {
  const [c, h1, h2] = geometry.handles;
  const { width: w, height: h } = box;
  const u = { x: (h1.x - c.x) * w, y: (h1.y - c.y) * h };
  const v = { x: (h2.x - c.x) * w, y: (h2.y - c.y) * h };
  const [rx, ry] = radii(u, v);
  return makeCssGradient({
    kind: "radial",
    shape: "ellipse",
    size: { kind: "ellipseRadii", rx: percentOf(rx / w), ry: percentOf(ry / h) },
    center: { x: percentOf(c.x), y: percentOf(c.y) },
    stops: percentStops(geometry.stops),
  });
}

function describeConic(geometry: GradientHandleGeometry, box: CssBox): CssGradient {
  const [c, h1, h2] = geometry.handles;
  const { width: w, height: h } = box;
  const u = { x: (h1.x - c.x) * w, y: (h1.y - c.y) * h };
  const v = { x: (h2.x - c.x) * w, y: (h2.y - c.y) * h };
  // det < 0: Figma sweeps counter-clockwise on screen, which CSS spells as reversed stops.
  const mirrored = u.x * v.y - u.y * v.x < 0;
  const stops = mirrored
    ? [...geometry.stops].reverse().map((s) => ({ color: s.color, position: 1 - s.position }))
    : geometry.stops;
  return makeCssGradient({
    kind: "conic",
    fromDeg: degrees(Math.atan2(u.x, -u.y)),
    center: { x: percentOf(c.x), y: percentOf(c.y) },
    stops: percentStops(stops),
  });
}
