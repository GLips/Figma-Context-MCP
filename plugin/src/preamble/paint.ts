/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// paint — the codec's neutral paints as Figma native paints. Core owns what CSS means (the gradient
// line, radial extents, conic sweep) and hands back Figma's handle form; this module owns only the
// last step, handles to the 2x3 gradientTransform, and the native paint shapes.

import {
  dispatchByKind, figmaBlendModeFromCss, resolveCssPaint,
  type CssBlendMode, type CssBox, type CssPaint, type GradientHandle, type GradientType, type KindHandlerTable,
} from "@framelink/core";
import type { WriteBoundSolid, WriteImage } from "./ir.js";
import { FlcmError } from "./flcm-error.js";

/** The box a paint lands on: its node's settled width and height (a text range's, its text node's). */
export type PaintBox = CssBox;

/** A paint's landing box, read off the live node it lands on. Read it only once the node's geometry has settled. */
export function paintBoxOf(node: { width: number; height: number }): PaintBox {
  return { width: node.width, height: node.height };
}

/** Figma's 2x3 gradientTransform: normalized object space → gradient space. */
export type GradientTransform = [[number, number, number], [number, number, number]];

// Where the transform sends each handle: Figma's canonical handle homes (node-to-snapshot's probes).
const LINEAR_HOMES: readonly GradientHandle[] = [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }];
const CENTRED_HOMES: readonly GradientHandle[] = [{ x: 0.5, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0.5, y: 1 }];

/**
 * The transform whose inverse pulls the type's homes back onto `handles`: T = Q·H⁻¹, the exact
 * inverse of node-to-snapshot's handlesFromTransform. Handles that collapse onto a line have no
 * transform, which an author reaches only through a box the gradient cannot span.
 */
export function gradientTransformFromHandles(type: GradientType, handles: readonly [GradientHandle, GradientHandle, GradientHandle]): GradientTransform {
  const [h0, h1, h2] = handles;
  // H = [[h0x h1x h2x], [h0y h1y h2y], [1 1 1]]; its inverse by cofactors.
  const det = h0.x * (h1.y - h2.y) - h1.x * (h0.y - h2.y) + h2.x * (h0.y - h1.y);
  const scale = Math.max(1, ...handles.map((h) => Math.abs(h.x) + Math.abs(h.y))) ** 2;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12 * scale) {
    throw new FlcmError("authoring", "this gradient collapses onto a line on this box, so Figma has no transform for it. Give the node a size in both directions, or use a different gradient.");
  }
  const inv = [
    [(h1.y - h2.y) / det, (h2.x - h1.x) / det, (h1.x * h2.y - h2.x * h1.y) / det],
    [(h2.y - h0.y) / det, (h0.x - h2.x) / det, (h2.x * h0.y - h0.x * h2.y) / det],
    [(h0.y - h1.y) / det, (h1.x - h0.x) / det, (h0.x * h1.y - h1.x * h0.y) / det],
  ];
  const homes = type === "GRADIENT_LINEAR" ? LINEAR_HOMES : CENTRED_HOMES;
  const row = (pick: (h: GradientHandle) => number): [number, number, number] =>
    [0, 1, 2].map((col) => homes.reduce((sum, home, k) => sum + pick(home) * inv[k][col], 0)) as [number, number, number];
  return [row((h) => h.x), row((h) => h.y)];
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

// An image paint's adjustments as plugin ImagePaint fields — shared by both image sources the bridge
// resolves (fetched bytes and an existing hash). Absent fields stay absent so Figma keeps its defaults.
export function imagePaintAdjustments(paint: WriteImage): Partial<ImagePaint> {
  return {
    ...(paint.blendMode ? { blendMode: paint.blendMode } : {}),
    ...(paint.opacity != null ? { opacity: paint.opacity } : {}),
    ...(paint.rotation != null ? { rotation: paint.rotation } : {}),
    ...(paint.filters ? { filters: paint.filters } : {}),
  };
}
