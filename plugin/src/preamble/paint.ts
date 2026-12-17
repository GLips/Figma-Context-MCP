/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// paint — the codec's neutral paints as Figma native paints. Core owns what CSS means (the gradient
// line, radial extents, conic sweep) and hands back Figma's handle form; this module owns only the
// last step, handles to the 2x3 gradientTransform, and the native paint shapes.

import {
  dispatchByKind, figmaBlendModeFromCss, resolveCssPaint,
  type CssBlendMode, type CssBox, type CssPaint, type KindHandlerTable,
} from "@framelink/core";
import type { WriteBoundSolid, WriteImageAdjustments } from "./ir.js";
import { gradientTransformFromHandles } from "./gradient-transform.js";

/** The box a paint lands on: its node's settled width and height (a text range's, its text node's). */
export type PaintBox = CssBox;

/** A paint's landing box, read off the live node it lands on. Read it only once the node's geometry has settled. */
export function paintBoxOf(node: { width: number; height: number }): PaintBox {
  return { width: node.width, height: node.height };
}

const nativeBlend = (blendMode: CssBlendMode | undefined) => (blendMode ? { blendMode: figmaBlendModeFromCss(blendMode) } : {});

/** A paint a Figma writer takes without the bridge's help: no image bytes, no hidden wrapper. */
export type FigmaPaintSource = CssPaint | WriteBoundSolid;

/** A bound solid before its bind: the colour is a placeholder the variable's value replaces. */
export function boundSolidPlaceholder(paint: Pick<WriteBoundSolid, "opacity" | "blendMode">): SolidPaint {
  return { type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: paint.opacity, ...(paint.blendMode ? { blendMode: paint.blendMode } : {}) };
}

const FIGMA_PAINT_WRITERS: KindHandlerTable<FigmaPaintSource, [PaintBox], Paint> = {
  solid: ({ color, blendMode }) => ({ type: "SOLID", color: { r: color.r, g: color.g, b: color.b }, opacity: color.a, ...nativeBlend(blendMode) }),
  cssGradient: (paint, box) => toFigmaPaint(resolveCssPaint(paint, box), box),
  handleGradient: ({ geometry, opacity, blendMode }) => ({
    type: geometry.type,
    gradientTransform: gradientTransformFromHandles(geometry.type, geometry.handles),
    gradientStops: geometry.stops.map(({ position, color }) => ({ position, color: { r: color.r, g: color.g, b: color.b, a: color.a } })),
    ...(opacity !== 1 ? { opacity } : {}),
    ...nativeBlend(blendMode),
  }),
  boundSolid: (paint) => boundSolidPlaceholder(paint),
};

/**
 * A paint as Figma stores it on a node of `box`: a CSS gradient resolves against that box here, so
 * call it only once the box is final. A bound solid comes back unbound, for the bridge to bind.
 */
export function toFigmaPaint(paint: FigmaPaintSource, box: PaintBox): Paint {
  return dispatchByKind(FIGMA_PAINT_WRITERS, paint, box);
}

// An image or video paint's adjustments as plugin paint fields — the two take the same ones, from
// either image source the bridge resolves (uploaded bytes and an existing hash). Absent fields stay
// absent so Figma keeps its defaults.
export function imagePaintAdjustments(paint: WriteImageAdjustments): Pick<ImagePaint, "blendMode" | "opacity" | "rotation" | "filters"> {
  return {
    ...(paint.blendMode ? { blendMode: paint.blendMode } : {}),
    ...(paint.opacity != null ? { opacity: paint.opacity } : {}),
    ...(paint.rotation != null ? { rotation: paint.rotation } : {}),
    ...(paint.filters ? { filters: paint.filters } : {}),
  };
}
