import type { SnapshotGradientPaint, SnapshotSolidPaint } from "../snapshot.js";
import { cssBlendModeDeviation, parseCssBlendMode, type CssBlendMode } from "./blend.js";
import type { CssBox } from "./box.js";
import { brandCssValue, type CssBranded } from "./brand.js";
import {
  cssColorFromSnapshot,
  makeCssColor,
  printCssColor,
  readCssColor,
  type CssColor,
} from "./color.js";
import { CssValueError } from "./errors.js";
import {
  isCssGradientFunction,
  printCssGradient,
  readCssGradient,
  type CssGradient,
} from "./gradient.js";
import {
  areUsableGradientHandles,
  defaultGradientHandles,
  describeGradientHandlesAsCss,
  makeGradientHandleGeometry,
  resolveCssGradientHandles,
  type GradientHandleGeometry,
  type GradientType,
} from "./gradient-geometry.js";
import { dispatchByKind, type KindHandlerTable } from "./handler-table.js";
import { parseCssComponentValues } from "./lexer.js";

/** A paint's blend, only ever a deviation: normal is the default every paint omits. */
export type CssPaintBlendMode = Exclude<CssBlendMode, "normal">;

/** A solid. A paint's own opacity is folded into the colour's alpha. */
export interface CssSolidPaintValue {
  readonly kind: "solid";
  readonly color: CssColor;
  readonly blendMode?: CssPaintBlendMode;
}

/**
 * A gradient as CSS wrote it, which means nothing until it meets a box. `diamond` is set only by a
 * `{ type: "GRADIENT_DIAMOND", gradient: "radial-gradient(…)" }` leaf; CSS itself has no diamond.
 */
export interface CssGradientPaintValue {
  readonly kind: "cssGradient";
  readonly gradient: CssGradient;
  readonly diamond: boolean;
  readonly blendMode?: CssPaintBlendMode;
}

/**
 * A gradient in Figma's box-free handle form: one read from a node, a native alias, or a CSS
 * gradient resolved against its box. `opacity` is the paint's own, kept apart from the stops.
 */
export interface CssHandleGradientPaintValue {
  readonly kind: "handleGradient";
  readonly geometry: GradientHandleGeometry;
  readonly opacity: number;
  readonly blendMode?: CssPaintBlendMode;
}

export type CssPaint = CssBranded<
  "CssPaint",
  CssSolidPaintValue | CssGradientPaintValue | CssHandleGradientPaintValue
>;

/** A paint a Figma writer can take as it is: nothing left to resolve against a box. */
export type ResolvedCssPaint = Extract<CssPaint, { kind: "solid" | "handleGradient" }>;

/**
 * A solid that blends with its backdrop, so it can't be a bare color string. A normal-blend solid
 * is always the bare string.
 */
export interface PrintedCssSolidLeaf {
  type: "SOLID";
  color: string;
  blendMode: CssPaintBlendMode;
}

/** A gradient layer: its CSS, and the Figma type that keeps a diamond a diamond. */
export interface PrintedCssGradientLeaf {
  type: GradientType;
  gradient: string;
  /** CSS blend keyword (background-blend-mode); absent means normal. */
  blendMode?: CssPaintBlendMode;
}

/** A paint as the read prints it: a bare colour, a blended solid, or a gradient leaf. */
export type PrintedCssPaint = string | PrintedCssSolidLeaf | PrintedCssGradientLeaf;

// Records, not arrays, so a field added to a leaf fails to compile here until it is listed.
const SOLID_LEAF_FIELDS: Readonly<Record<keyof PrintedCssSolidLeaf, true>> = {
  type: true,
  color: true,
  blendMode: true,
};
const GRADIENT_LEAF_FIELDS: Readonly<Record<keyof PrintedCssGradientLeaf, true>> = {
  type: true,
  gradient: true,
  blendMode: true,
};

/** Every key parseCssPaintLeaf reads on each leaf, for the caller that refuses the rest. */
export const CSS_SOLID_LEAF_KEYS: readonly string[] = Object.keys(SOLID_LEAF_FIELDS);
export const CSS_GRADIENT_LEAF_KEYS: readonly string[] = Object.keys(GRADIENT_LEAF_FIELDS);

const makeCssPaint = (
  value: CssSolidPaintValue | CssGradientPaintValue | CssHandleGradientPaintValue,
): CssPaint => brandCssValue("CssPaint", value);

const makeHandleGradientPaint = (
  value: CssHandleGradientPaintValue,
): Extract<CssPaint, { kind: "handleGradient" }> => brandCssValue("CssPaint", value);

const withBlend = (blendMode: CssPaintBlendMode | undefined) => (blendMode ? { blendMode } : {});
const nonNormal = (blendMode: CssBlendMode) => (blendMode === "normal" ? undefined : blendMode);

// ---- parse ----

/** A paint string: a colour, or a linear/radial/conic gradient. */
export function parseCssPaint(text: unknown): CssPaint {
  if (typeof text !== "string") throw CssValueError.notText(text, "a CSS color or gradient");
  const values = parseCssComponentValues(text);
  if (values.length !== 1) {
    throw new CssValueError(text, values[1]?.offset ?? 0, "one CSS color or gradient");
  }
  const [value] = values;
  if (isCssGradientFunction(value)) {
    return makeCssPaint({
      kind: "cssGradient",
      gradient: readCssGradient(text, value),
      diamond: false,
    });
  }
  return makeCssPaint({ kind: "solid", color: readCssColor(text, value) });
}

/** Which CSS function each gradient leaf type takes. */
const CSS_FUNCTION_BY_GRADIENT_TYPE: Readonly<Record<GradientType, CssGradient["kind"]>> = {
  GRADIENT_LINEAR: "linear",
  GRADIENT_RADIAL: "radial",
  GRADIENT_DIAMOND: "radial",
  GRADIENT_ANGULAR: "conic",
};

const isGradientType = (type: unknown): type is GradientType =>
  typeof type === "string" &&
  Object.prototype.hasOwnProperty.call(CSS_FUNCTION_BY_GRADIENT_TYPE, type);

/**
 * A paint leaf as the read prints one: `{ type: "SOLID", color, blendMode? }` or
 * `{ type: "GRADIENT_*", gradient, blendMode? }`. The type must agree with the gradient's function
 * (a diamond takes radial-gradient). Unknown keys are the caller's to refuse.
 */
export function parseCssPaintLeaf(leaf: {
  readonly type?: unknown;
  readonly color?: unknown;
  readonly gradient?: unknown;
  readonly blendMode?: unknown;
}): CssPaint {
  const blend = withBlend(
    leaf.blendMode === undefined
      ? undefined
      : CssValueError.inField("blendMode", () => nonNormal(parseCssBlendMode(leaf.blendMode))),
  );
  if (leaf.type === "SOLID") {
    return CssValueError.inField("color", () => {
      const paint = parseCssPaint(leaf.color);
      if (paint.kind !== "solid") throw new CssValueError(String(leaf.color), 0, "a CSS color");
      return makeCssPaint({ ...paint, ...blend });
    });
  }
  if (!isGradientType(leaf.type)) {
    const error = CssValueError.notText(
      leaf.type,
      'a paint leaf type: "SOLID", "GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR" or "GRADIENT_DIAMOND"',
    );
    error.field = "type";
    throw error;
  }
  const type = leaf.type;
  return CssValueError.inField("gradient", () => {
    const paint = parseCssPaint(leaf.gradient);
    const want = CSS_FUNCTION_BY_GRADIENT_TYPE[type];
    if (paint.kind !== "cssGradient" || paint.gradient.kind !== want) {
      throw new CssValueError(String(leaf.gradient), 0, `a ${want}-gradient(…) for a ${type} leaf`);
    }
    return makeCssPaint({ ...paint, diamond: type === "GRADIENT_DIAMOND", ...blend });
  });
}

// ---- from a snapshot (a read, or a native alias the plugin decoded) ----

type SnapshotStop = SnapshotGradientPaint["stops"][number];

function cssPaintFromSnapshotWith(
  paint: SnapshotSolidPaint | SnapshotGradientPaint,
  geometry: (paint: SnapshotGradientPaint) => GradientHandleGeometry,
): CssPaint {
  const blend = withBlend(cssBlendModeDeviation(paint.blendMode));
  if (paint.type === "SOLID") {
    return makeCssPaint({
      kind: "solid",
      color: cssColorFromSnapshot(paint.color, paint.opacity ?? 1),
      ...blend,
    });
  }
  return makeHandleGradientPaint({
    kind: "handleGradient",
    geometry: geometry(paint),
    opacity: paint.opacity ?? 1,
    ...blend,
  });
}

const handleStops = (stops: readonly SnapshotStop[]) =>
  stops.map((stop) => ({ position: stop.position, color: cssColorFromSnapshot(stop.color) }));

/**
 * What a node holds, for the read to print. It never refuses: collapsed handles print as the type's
 * default geometry, stops at non-finite positions drop (a gradient left with none prints one
 * transparent stop), and a blend with no keyword (PASS_THROUGH) is the default the print omits.
 */
export function cssPaintFromSnapshot(paint: SnapshotSolidPaint | SnapshotGradientPaint): CssPaint {
  return cssPaintFromSnapshotWith(paint, (gradient) => {
    const finiteStops = gradient.stops.filter((s) => Number.isFinite(s.position));
    const stops = finiteStops.length
      ? handleStops(finiteStops).map((s) => ({
          ...s,
          position: Math.min(1, Math.max(0, s.position)),
        }))
      : [{ position: 0, color: makeCssColor(0, 0, 0, 0) }];
    // A node's own gradient with collapsed handles still prints; its true field is undefined.
    const handles = areUsableGradientHandles(gradient.handles)
      ? gradient.handles
      : defaultGradientHandles(gradient.type);
    return makeGradientHandleGeometry(gradient.type, handles, stops);
  });
}

/**
 * A Figma-native paint an author pasted, which the plugin has already checked attribute by
 * attribute. The codec refuses only what it alone can judge: handles with no gradient transform.
 */
export function cssPaintFromNativeAlias(
  paint: SnapshotSolidPaint | SnapshotGradientPaint,
): CssPaint {
  return cssPaintFromSnapshotWith(paint, (gradient) =>
    makeGradientHandleGeometry(gradient.type, gradient.handles, handleStops(gradient.stops)),
  );
}

// ---- resolve and print ----

const CSS_PAINT_RESOLVERS: KindHandlerTable<CssPaint, [CssBox], ResolvedCssPaint> = {
  solid: (paint) => paint,
  handleGradient: (paint) => paint,
  cssGradient: (paint, box) =>
    makeHandleGradientPaint({
      kind: "handleGradient",
      geometry: resolveCssGradientHandles(paint.gradient, box, paint.diamond),
      opacity: 1,
      ...withBlend(paint.blendMode),
    }),
};

/** A paint against the box it lands on: CSS gradient geometry becomes Figma handles. */
export function resolveCssPaint(paint: CssPaint, box: CssBox): ResolvedCssPaint {
  return dispatchByKind(CSS_PAINT_RESOLVERS, paint, box);
}

const GRADIENT_TYPE_BY_CSS_KIND: Readonly<Record<CssGradient["kind"], GradientType>> = {
  linear: "GRADIENT_LINEAR",
  radial: "GRADIENT_RADIAL",
  conic: "GRADIENT_ANGULAR",
};

const CSS_PAINT_PRINTERS: KindHandlerTable<CssPaint, [CssBox], PrintedCssPaint> = {
  solid: ({ color, blendMode }) =>
    blendMode ? { type: "SOLID", color: printCssColor(color), blendMode } : printCssColor(color),
  cssGradient: ({ gradient, diamond, blendMode }) => ({
    type: diamond ? "GRADIENT_DIAMOND" : GRADIENT_TYPE_BY_CSS_KIND[gradient.kind],
    gradient: printCssGradient(gradient),
    ...withBlend(blendMode),
  }),
  handleGradient: ({ geometry, opacity, blendMode }, box) => {
    // The paint's opacity multiplies into each stop's alpha: CSS has no paint opacity.
    const folded = makeGradientHandleGeometry(
      geometry.type,
      geometry.handles,
      geometry.stops.map(({ position, color }) => ({
        position,
        color: makeCssColor(color.r, color.g, color.b, color.a * opacity),
      })),
    );
    return {
      type: geometry.type,
      gradient: printCssGradient(describeGradientHandlesAsCss(folded, box)),
      ...withBlend(blendMode),
    };
  },
};

/**
 * A paint as the read spells it, against the box it lies on. A paint with no node behind it (a paint
 * style, a variable) prints against UNIT_CSS_BOX, where its geometry genuinely lives.
 */
export function printCssPaint(paint: CssPaint, box: CssBox): PrintedCssPaint {
  return dispatchByKind(CSS_PAINT_PRINTERS, paint, box);
}
