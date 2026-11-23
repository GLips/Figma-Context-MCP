/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// paint — the typed paint domain: build a WritePaint from numeric inputs and map it to a plugin Paint.
// No CSS strings live here (css.ts owns those). These compilers are the ONE home for the proven
// gradient-transform math, shared by two callers: the string parser (css.ts) and the gradient() sugar.
//
// THE GRADIENT-TRANSFORM MATH (grounded live; preserved from findings.md Round 2): Figma's plugin API
// takes a 2x3 gradientTransform, not an angle/handles. CSS linear angles use a different convention than
// the grounded matrix — CSS 0deg = "to top", 90deg = "to right", 180deg = "to bottom"; the matrix's own
// angle is 0 = left->right, 90 = top->bottom — so we feed it (cssAngle - 90). Verified by screenshot:
// 180deg renders top->bottom, 90deg left->right, radial centered correctly.

import { WritePaint, WriteGradient, WriteImage, GradientStop, GradientType, Rgba, Transform } from "./ir.js";
import { FlcmError } from "./flcm-error.js";

// A color (alpha included) -> SOLID paint, alpha mapped to the paint's opacity. A fully-transparent color
// becomes opacity 0, never the opaque-black bug a naive parse produces.
export function solid(color: Rgba): WritePaint {
  return { kind: "solid", color: { r: color.r, g: color.g, b: color.b }, opacity: color.a };
}

// CSS linear angle (deg) + stops -> linear gradient paint. The transform is derived here so the sugar and
// the string parser can never disagree on the matrix.
export function linearGradient(cssDeg: number, stops: GradientStop[]): WriteGradient {
  return { kind: "gradient", type: "GRADIENT_LINEAR", transform: linearTransform(cssDeg), stops };
}

// A radial/diamond gradient centered at (cx,cy) in CSS percent. `type` is read's circle->RADIAL,
// ellipse->DIAMOND mapping, decided by the caller.
export function radialGradient(type: GradientType, cx: number, cy: number, stops: GradientStop[]): WriteGradient {
  return { kind: "gradient", type, transform: radialTransform(cx, cy), stops };
}

// CSS linear angle -> 2x3 transform via the grounded matrix at (angle-90). See the module header.
function linearTransform(cssDeg: number): Transform {
  const r = ((cssDeg - 90) * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return [[c, s, (1 - c - s) / 2], [-s, c, (1 + s - c) / 2]];
}

// Centered radial transform (scale 0.5), translated so the CSS center (cx,cy %) lands at the gradient
// center: tx = 0.5*(1 - cx). At 50%/50% this is the grounded [[0.5,0,0.25],[0,0.5,0.25]].
function radialTransform(cxPct: number, cyPct: number): Transform {
  return [[0.5, 0, 0.5 * (1 - cxPct / 100)], [0, 0.5, 0.5 * (1 - cyPct / 100)]];
}

/** The box a paint lands on: its node's settled width and height (a text range's, its text node's). */
export interface PaintBox { readonly width: number; readonly height: number }

/** A paint's landing box, read off the live node it lands on. Read it only once the node's geometry has settled. */
export function paintBoxOf(node: { width: number; height: number }): PaintBox {
  return { width: node.width, height: node.height };
}

// WritePaint -> the plugin's Paint. The bridge routes every fill/stroke through here; it is the single
// typed->plugin boundary for paint, so the one unavoidable plugin-typings cast lives here, not at call sites.
// Every caller hands it the box the paint lands on, so a gradient's geometry can be resolved against
// that box. Today's transforms are already fractions of the box, so they pass through unchanged.
export function toFigmaPaint(paint: WritePaint, _box: PaintBox): Paint {
  const blend = paint.blendMode ? { blendMode: paint.blendMode } : {};
  if (paint.kind === "solid") {
    return { type: "SOLID", color: paint.color, opacity: paint.opacity, ...blend };
  }
  if (paint.kind === "image") {
    // An image paint needs raster bytes + figma.createImage — a figma.* call, so it resolves in the bridge.
    // paintOf is the SOLE WritePaint→Paint funnel there and routes every image paint to its own resolver, so a
    // pure image paint never reaches this figma-free path; this narrows the union and fails loud if that ever
    // breaks (e.g. a new paint consumer bypasses paintOf).
    throw new FlcmError("internal", "an image paint was about to be written before its image was loaded.");
  }
  return {
    type: paint.type,
    gradientTransform: paint.transform,
    gradientStops: paint.stops.map((s) => ({ position: s.position, color: s.color })),
    ...blend,
  } as GradientPaint;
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
