/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// gradient-transform — the plugin's whole native <-> neutral gradient conversion, as one pair of
// inverses. Figma's gradientTransform maps normalized object space into gradient space, where each
// type's handles have fixed homes: core's defaultGradientHandles, the handles of an identity
// transform. A handle is its home pulled back through the inverse transform.

import { defaultGradientHandles, type GradientHandle, type GradientType } from "@framelink/core";
import { FlcmError } from "./flcm-error.js";

/** Figma's 2x3 gradientTransform: normalized object space → gradient space. */
export type GradientTransform = [[number, number, number], [number, number, number]];

type ReadonlyGradientTransform = readonly [readonly [number, number, number], readonly [number, number, number]];

/**
 * The handles a transform puts on the node, the snapshot's normalized gradient form. A singular
 * transform pulls nothing back; it reads as the homes themselves, which the read prints benignly.
 */
export function handlesFromTransform(type: GradientType, transform: ReadonlyGradientTransform): GradientHandle[] {
  const homes = defaultGradientHandles(type);
  const [[a, b, tx], [c, d, ty]] = transform;
  const det = a * d - b * c;
  if (det === 0) return [...homes];
  return homes.map(({ x, y }) => ({
    x: (d * (x - tx) - b * (y - ty)) / det,
    y: (-c * (x - tx) + a * (y - ty)) / det,
  }));
}

/**
 * The transform whose inverse pulls the type's homes back onto `handles`: T = Q·H⁻¹, the inverse of
 * handlesFromTransform. Handles that collapse onto a line have no transform, which an author
 * reaches only through a box the gradient cannot span.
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
  const homes = defaultGradientHandles(type);
  const row = (pick: (h: GradientHandle) => number): [number, number, number] =>
    [0, 1, 2].map((col) => homes.reduce((sum, home, k) => sum + pick(home) * inv[k][col], 0)) as [number, number, number];
  return [row((h) => h.x), row((h) => h.y)];
}
