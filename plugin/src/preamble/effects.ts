/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// effects — the codec's neutral effects as Figma native effects. Core owns what CSS means (blur()'s
// factor, which shadow is which); this module owns only the native effect shapes.

import { dispatchByKind, figmaNoiseTypeFromCss, type CssEffect, type KindHandlerTable } from "@framelink/core";
import type { WriteEffect } from "./ir.js";

type Shadow = Extract<CssEffect, { kind: "dropShadow" | "innerShadow" }>;

// A shadow's blend is always NORMAL: the read can't print another, so a write never makes one.
const shadow = (type: "DROP_SHADOW" | "INNER_SHADOW", { x, y, blur, spread, color }: Shadow): Effect => ({
  type, color: { r: color.r, g: color.g, b: color.b, a: color.a }, offset: { x, y }, radius: blur, spread, visible: true, blendMode: "NORMAL",
});

// Noise carries no blendMode: the 1.130.0 typings list one, but the running runtime refuses the key
// (`set_effects … Unrecognized key(s): 'blendMode'`) [verified live]. A plain blur carries no
// blurType, as every flcm blur has been written.
const FIGMA_EFFECT_WRITERS: KindHandlerTable<WriteEffect, [], Effect> = {
  dropShadow: (effect) => shadow("DROP_SHADOW", effect),
  innerShadow: (effect) => shadow("INNER_SHADOW", effect),
  layerBlur: ({ figmaRadius }) => ({ type: "LAYER_BLUR", radius: figmaRadius, visible: true }) as Effect,
  backgroundBlur: ({ figmaRadius }) => ({ type: "BACKGROUND_BLUR", radius: figmaRadius, visible: true }) as Effect,
  glass: ({ lightIntensity, lightAngle, refraction, depth, dispersion, radius }) =>
    ({ type: "GLASS", lightIntensity, lightAngle, refraction, depth, dispersion, radius, visible: true }) as Effect,
  noise: ({ color, noiseSize, density, variant }) =>
    ({
      type: "NOISE", noiseType: figmaNoiseTypeFromCss(variant.type), color: { r: color.r, g: color.g, b: color.b, a: color.a }, noiseSize, density,
      ...(variant.type === "duotone" ? { secondaryColor: { r: variant.secondaryColor.r, g: variant.secondaryColor.g, b: variant.secondaryColor.b, a: variant.secondaryColor.a } } : {}),
      ...(variant.type === "multitone" ? { opacity: variant.opacity } : {}),
      visible: true,
    }) as Effect,
  texture: ({ noiseSize, radius, clipToShape }) => ({ type: "TEXTURE", noiseSize, radius, clipToShape, visible: true }) as Effect,
  progressiveLayerBlur: (effect) => progressive("LAYER_BLUR", effect),
  progressiveBackgroundBlur: (effect) => progressive("BACKGROUND_BLUR", effect),
  hidden: ({ effect }) => ({ ...toFigmaEffect(effect), visible: false }),
};

function progressive(type: "LAYER_BLUR" | "BACKGROUND_BLUR", effect: Extract<CssEffect, { kind: "progressiveLayerBlur" | "progressiveBackgroundBlur" }>): Effect {
  const { startRadius, endRadius, startOffset, endOffset } = effect;
  return { type, blurType: "PROGRESSIVE", radius: endRadius, startRadius, startOffset: { ...startOffset }, endOffset: { ...endOffset }, visible: true };
}

function toFigmaEffect(effect: WriteEffect): Effect {
  return dispatchByKind(FIGMA_EFFECT_WRITERS, effect);
}

/**
 * A top-first stack (CSS order, as `get` reads) as Figma stores it, bottom first. Live, only
 * same-kind order renders (stacked shadows); cross-kind order is panel-only.
 */
export function toFigmaEffects(effects: readonly WriteEffect[]): Effect[] {
  return effects.map(toFigmaEffect).reverse();
}
