import type {
  NodeSnapshot,
  SnapshotImageFilters,
  SnapshotImagePaint,
  SnapshotPaint,
} from "../snapshot.js";
import type { SimplifiedNode } from "../types.js";
import { isVisible, pixelRound } from "../utils.js";
import { printCssPx } from "../css-values/index.js";
import { nonZeroBoxShorthand } from "./layout/common.js";
import { styleReference, variableReference, type VariableReference } from "../tokens.js";
import { bindParts, type BoundSides } from "./bound-values.js";

import { flattenSolidFills } from "./style/solid-stack.js";
import {
  translateScaleMode,
  handleImageTransform,
  isIdentityTransform,
  parsePatternPaint,
} from "./style/image.js";
import type { SimplifiedImageFill } from "./style/image.js";
import {
  cssBlendModeDeviation,
  cssColorFromSnapshot,
  cssPaintFromSnapshot,
  printCssColor,
  printCssPaint,
  resolveNodeCssBox,
  UNIT_CSS_BOX,
  type CssBlendMode,
  type CssBox,
  type PrintedCssGradientLeaf,
  type PrintedCssSolidLeaf,
} from "../css-values/index.js";

export type { SimplifiedImageFill, SimplifiedPatternFill } from "./style/image.js";

import type { SimplifiedPatternFill } from "./style/image.js";

/** A gradient layer, as the paint codec prints one. */
export type SimplifiedGradientFill = PrintedCssGradientLeaf;

/** A blended solid, as the paint codec prints one; a normal-blend solid is a bare color string. */
export type SimplifiedSolidFill = PrintedCssSolidLeaf;

/**
 * A variable-bound solid that can't be a bare reference: it carries a paint opacity or a blend the
 * variable doesn't. Bound solids never fold with other layers (see flattenSolidFills).
 */
export type SimplifiedBoundSolidFill = {
  type: "SOLID";
  color: VariableReference<string>;
  opacity?: number;
  blendMode?: CssBlendMode;
};

/**
 * One paint layer. A variable-bound solid at full opacity and normal blend is its bare
 * `{ variable }` reference. A paint STYLE is never a layer — it replaces the whole slot (see
 * SimplifiedNode.fill).
 */
export type SimplifiedFill =
  | VariableReference<string>
  | SimplifiedBoundSolidFill
  | SimplifiedSolidFill
  | SimplifiedImageFill
  | SimplifiedGradientFill
  | SimplifiedPatternFill
  | string;

/** A paint's blend as a deviation-only spread: present only when it isn't normal. */
function paintBlend(mode: string | undefined): { blendMode?: CssBlendMode } {
  const keyword = cssBlendModeDeviation(mode);
  return keyword ? { blendMode: keyword } : {};
}

const IMAGE_FILTER_KEYS = [
  "exposure",
  "contrast",
  "saturation",
  "temperature",
  "tint",
  "highlights",
  "shadows",
] as const;

type ImageAdjustments = Pick<SimplifiedImageFill, "opacity" | "rotation" | "filters">;

/**
 * An image paint's opacity/rotation/filters, each only when it deviates from Figma's
 * default. Rounded like every emitted number: the plugin reports float32 (0.4 reads
 * 0.4000000059604645), and the rounded value is what an agent pastes back.
 */
function imageAdjustments(raw: SnapshotImagePaint): ImageAdjustments {
  const out: ImageAdjustments = {};
  if (raw.opacity !== undefined && pixelRound(raw.opacity) !== 1)
    out.opacity = pixelRound(raw.opacity);
  if (raw.rotation) out.rotation = raw.rotation;
  const filters: SnapshotImageFilters = {};
  for (const key of IMAGE_FILTER_KEYS) {
    const value = raw.filters?.[key];
    if (value !== undefined && pixelRound(value) !== 0) filters[key] = pixelRound(value);
  }
  if (Object.keys(filters).length) out.filters = filters;
  return out;
}

/** Stroke geometry: what sits beside the stroke paint, even under a paint style (which covers only the paint). */
export type StrokeGeometry = {
  /**
   * CSS metric string: "1px", or per-side shorthand "1px 2px 3px 4px". Once a side is bound: one
   * variable on all four sides is its reference, otherwise per side.
   */
  strokeWidth?: string | VariableReference<number> | BoundSides;
  strokeDashes?: number[];
  /** "inside" is the omitted default — it matches the CSS border an LLM writes. */
  strokeAlign?: "outside" | "center";
};

export function buildStrokeGeometry(n: NodeSnapshot): StrokeGeometry {
  const strokes: StrokeGeometry = {};
  if (typeof n.strokeWeight === "number" && n.strokeWeight > 0) {
    strokes.strokeWidth = printCssPx(n.strokeWeight);
  }

  if (n.strokeDashes && n.strokeDashes.length) {
    strokes.strokeDashes = n.strokeDashes;
  }

  if (n.strokeAlign === "OUTSIDE") strokes.strokeAlign = "outside";
  // CENTER is every LINE's default (createLine seeds it), and LINE's write vocabulary has no
  // strokeAlign word, so emitting it there made every read line refuse to round-trip.
  if (n.strokeAlign === "CENTER" && n.type !== "LINE") strokes.strokeAlign = "center";

  if (n.individualStrokeWeights) {
    const sides = n.individualStrokeWeights;
    strokes.strokeWidth = nonZeroBoxShorthand(sides);
  }

  const weight = n.strokeWeight ?? 0;
  const weights = n.individualStrokeWeights ?? {
    top: weight,
    right: weight,
    bottom: weight,
    left: weight,
  };
  const bound = n.boundVariables;
  const boundWidth = bindParts([
    ["top", weights.top, bound?.strokeTopWeight],
    ["right", weights.right, bound?.strokeRightWeight],
    ["bottom", weights.bottom, bound?.strokeBottomWeight],
    ["left", weights.left, bound?.strokeLeftWeight],
  ]);
  if (boundWidth) strokes.strokeWidth = boundWidth;

  return strokes;
}

/**
 * Fold a paint stack into the ONE value a slot carries. Invisible paints drop;
 * an all-solid stack flattens to the single resolved color a viewer sees,
 * removing the layer-order ambiguity that misleads LLM consumers; a mixed stack
 * (gradient/image/pattern, or a non-normal blend) can't be folded and stays an
 * array, reversed into CSS top-first order. A lone paint unwraps to a scalar, so
 * only a genuinely stacked paint costs the array. The same fold serves a node's
 * `fill`/`stroke` and a text run's `color`.
 */
export function foldPaintStack(
  raw: SnapshotPaint[] | undefined,
  box: CssBox,
  hasChildren: boolean = false,
): SimplifiedFill | SimplifiedFill[] | undefined {
  if (!raw || !raw.length) return undefined;
  const paints = raw.filter(isVisible);
  const flattened = flattenSolidFills(paints);
  if (flattened !== null) return flattened;
  const parsed = paints.map((p) => parsePaint(p, box, hasChildren)).reverse();
  if (parsed.length === 0) return undefined;
  return parsed.length === 1 ? parsed[0] : parsed;
}

/**
 * The literal a paint style resolves to, as the slot would spell it unstyled. A variable live
 * Figma reports under the style's own paint is dropped: the value is the color, not another reference.
 * A style has no box of its own, so its gradients print against UNIT_CSS_BOX.
 */
export function paintStyleValue(
  raw: SnapshotPaint[] | undefined,
  hasChildren: boolean,
  fold: boolean,
): SimplifiedFill | SimplifiedFill[] | undefined {
  const literal = raw?.map((paint) =>
    paint.type === "SOLID" && paint.colorVariable ? { ...paint, colorVariable: undefined } : paint,
  );
  return fold
    ? foldPaintStack(literal, UNIT_CSS_BOX, hasChildren)
    : paintLayers(literal, UNIT_CSS_BOX, hasChildren);
}

/** Every visible layer, unfolded, in CSS top-first order; a lone layer unwraps to a scalar. */
function paintLayers(
  raw: SnapshotPaint[] | undefined,
  box: CssBox,
  hasChildren: boolean,
): SimplifiedFill | SimplifiedFill[] | undefined {
  const parsed = (raw ?? [])
    .filter(isVisible)
    .map((paint) => parsePaint(paint, box, hasChildren))
    .reverse();
  if (parsed.length === 0) return undefined;
  return parsed.length === 1 ? parsed[0] : parsed;
}

/**
 * The one paint-slot policy, for `fill` and `stroke` alike. A paint style names the whole slot, so
 * it wins over the layers — and over any paint variable under it, which live Figma reports for the
 * style's own paint. `fold` is the only difference between the two reads: the runtime keeps every
 * layer, so a re-authored stack is lossless; the wire folds a solid stack into the one color a
 * viewer sees.
 *
 * An empty slot is absent, except on the one node each slot defines: a TEXT is nothing without its
 * fill and a LINE nothing without its stroke, and the write side keeps Figma's default black when
 * the word is absent, so the no-paint state is spelled with the removal word "none".
 */
export function paintSlot(
  node: NodeSnapshot,
  slot: "fill" | "stroke",
  // Asked rather than read off `node`: after simplify a snapshot's children live in its read context.
  { fold, hasChildren }: { fold: boolean; hasChildren: boolean },
): NonNullable<SimplifiedNode["fill"]> | undefined {
  const box = resolveNodeCssBox(node);
  const paints = slot === "fill" ? node.fills : node.strokes;
  const style = node.styles?.[slot];
  const value = style
    ? styleReference(style, paintStyleValue(paints, hasChildren, fold))
    : fold
      ? foldPaintStack(paints, box, hasChildren)
      : paintLayers(paints, box, hasChildren);
  if (value !== undefined) return value;
  return node.type === (slot === "fill" ? "TEXT" : "LINE") ? "none" : undefined;
}

/**
 * Convert a Figma paint (solid, image, gradient) to a SimplifiedFill
 * @param raw - The Figma paint to convert
 * @param box - The px box its gradient geometry is described against
 * @param hasChildren - Whether the node has children (determines CSS properties)
 * @returns The converted SimplifiedFill
 */
export function parsePaint(
  raw: SnapshotPaint,
  box: CssBox,
  hasChildren: boolean = false,
): SimplifiedFill {
  if (raw.type === "IMAGE") {
    // The adapter omits `ref` for IMAGE paints whose asset lives in another file
    // (e.g. pasted from a file you don't own) — Figma returns a null imageRef there.
    // Omit the output field in that case so the LLM doesn't pass a null/"null"
    // through to download_figma_images — the downloader falls back to rendering
    // the containing node by nodeId.
    const baseImageFill: SimplifiedImageFill = {
      type: "IMAGE",
      ...(raw.ref ? { imageRef: raw.ref } : {}),
      ...(raw.gifRef ? { gifRef: raw.gifRef } : {}),
      ...(raw.videoRef ? { videoRef: raw.videoRef } : {}),
      scaleMode: raw.scaleMode,
      scalingFactor: raw.scalingFactor,
      ...paintBlend(raw.blendMode),
      ...imageAdjustments(raw),
    };

    // Get CSS properties and processing metadata from scale mode
    // TILE mode always needs to be treated as background image (can't tile an <img> tag)
    const isBackground = hasChildren || baseImageFill.scaleMode === "TILE";
    const { css, processing } = translateScaleMode(
      baseImageFill.scaleMode,
      isBackground,
      raw.scalingFactor,
    );

    // Combine scale mode processing with transform processing if needed
    // Transform processing (cropping) takes precedence over scale mode processing
    let finalProcessing = processing;
    // An identity crop is a STRETCH whose frame already matches the image — nothing to cut.
    if (raw.crop && !isIdentityTransform(raw.crop)) {
      const transformProcessing = handleImageTransform(raw.crop);
      finalProcessing = {
        ...processing,
        ...transformProcessing,
        // Keep requiresImageDimensions from scale mode (needed for TILE)
        requiresImageDimensions:
          processing.requiresImageDimensions || transformProcessing.requiresImageDimensions,
      };
    }

    return {
      ...baseImageFill,
      ...css,
      imageDownloadArguments: finalProcessing,
    };
  } else if (raw.type === "PATTERN") {
    return parsePatternPaint(raw);
  } else if (raw.type === "SOLID" && raw.colorVariable) {
    // The variable carries the color's own alpha; only the paint's opacity and blend ride beside it.
    const color = variableReference(
      raw.colorVariable,
      printCssColor(cssColorFromSnapshot(raw.color)),
    );
    const opacity = pixelRound(raw.opacity ?? 1);
    const { blendMode } = paintBlend(raw.blendMode);
    if (opacity === 1 && !blendMode) return color;
    return {
      type: "SOLID",
      color,
      ...(opacity !== 1 ? { opacity } : {}),
      ...(blendMode ? { blendMode } : {}),
    };
  }
  return printCssPaint(cssPaintFromSnapshot(raw), box);
}
