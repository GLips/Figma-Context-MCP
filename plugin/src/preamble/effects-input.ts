/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// effects-input — an author's `effects` into the effect currency. The CSS and the beyond-CSS objects
// belong to the core codec; this module only routes the bag to it, and owns Figma-native effect
// arrays pasted as input aliases (ADR 0015: accepted, never documented).

import { CSS_EFFECTS_BAG_KEYS, cssEffectFromNativeAlias, parseCssEffectsBag, type CssEffect } from "@framelink/core";
import type { SnapshotEffect } from "@framelink/core/snapshot";
import type { WriteEffect } from "./ir.js";
import { FlcmError, locatedParse } from "./flcm-error.js";
import { rejectUnknownKeys } from "./validate.js";
import { has, isPlainObject, nativeColor, nativeRefusal as nativeAliasRefusal, refuseBoundVariables, refuseNonBooleanVisible, refuseUnknownNativeKeys } from "./native-alias.js";

const EFFECTS_BAG_KEYS: ReadonlySet<string> = new Set(CSS_EFFECTS_BAG_KEYS);


/**
 * The `effects` word: the bag a read prints, or a Figma `effects` array. "none" and `{ style }` are
 * the caller's. A text's drop shadows may come as textShadow; any other node refuses it.
 */
export function normalizeEffects(value: unknown, at: string, nodeType: string): WriteEffect[] {
  if (Array.isArray(value)) return nativeEffects(value, at);
  if (!isPlainObject(value)) {
    throw new FlcmError("authoring", 'must be an object like { boxShadow: "0px 4px 8px rgba(0, 0, 0, 0.25)" } or { glass: {} }, or "none" — got ' + JSON.stringify(value) + ".", { path: at });
  }
  rejectUnknownKeys(value, EFFECTS_BAG_KEYS, at, { reference: "values" });
  return locatedParse(() => parseCssEffectsBag(value, { text: nodeType === "TEXT" }), at);
}

// ---- Figma-native effect arrays (input-only aliases) ----

/** Every key each native effect may carry; the checks below refuse what flcm can't write. */
const SHADOW_KEYS = ["type", "color", "offset", "radius", "spread", "visible", "blendMode", "boundVariables"];
const BLUR_KEYS = ["type", "radius", "visible", "blurType", "startRadius", "startOffset", "endOffset", "boundVariables"];
const NATIVE_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  DROP_SHADOW: new Set([...SHADOW_KEYS, "showShadowBehindNode"]),
  INNER_SHADOW: new Set(SHADOW_KEYS),
  LAYER_BLUR: new Set(BLUR_KEYS),
  BACKGROUND_BLUR: new Set(BLUR_KEYS),
  GLASS: new Set(["type", "visible", "lightIntensity", "lightAngle", "refraction", "depth", "dispersion", "radius", "boundVariables"]),
  NOISE: new Set(["type", "visible", "blendMode", "noiseType", "color", "noiseSize", "noiseSizeVector", "density", "secondaryColor", "opacity", "boundVariables"]),
  TEXTURE: new Set(["type", "visible", "noiseSize", "noiseSizeVector", "radius", "clipToShape", "boundVariables"]),
};
// The objects decoding reads through: checked for shape here, their numbers by the codec. A noise's
// secondaryColor is optional here, as the codec decides which noise type needs it.
const NATIVE_COLORS: Readonly<Record<string, readonly string[]>> = { DROP_SHADOW: ["color"], INNER_SHADOW: ["color"], NOISE: ["color", "secondaryColor"] };
const NATIVE_POINTS: Readonly<Record<string, readonly string[]>> = { DROP_SHADOW: ["offset"], INNER_SHADOW: ["offset"] };

const nativeRefusal = (path: string, what: string) => nativeAliasRefusal("effect", path, what);

function requirePoint(effect: Record<string, unknown>, key: string, at: string, shape: string): void {
  if (!isPlainObject(effect[key])) throw nativeRefusal(at + "." + key, key + " must be " + shape + ", got " + JSON.stringify(effect[key]));
}

/** Figma's `effects` array, bottom first, checked whole before anything is written. */
function nativeEffects(effects: readonly unknown[], at: string): WriteEffect[] {
  const checked = effects.map((effect, i) => nativeEffect(effect, at + "[" + i + "]"));
  return checked.reverse();
}

function nativeEffect(input: unknown, at: string): WriteEffect {
  if (!isPlainObject(input) || typeof input.type !== "string" || !has(NATIVE_KEYS, input.type)) {
    throw new FlcmError("authoring", 'an effects array holds Figma effect objects; write effects as a bag like { boxShadow: "0px 4px 8px rgba(0, 0, 0, 0.25)" } — got ' + JSON.stringify(input) + ".", { path: at });
  }
  const effect = input;
  const type = input.type;
  refuseUnknownNativeKeys("effect", effect, NATIVE_KEYS[type], type, at);
  refuseNonBooleanVisible("effect", effect, at);
  if (effect.blendMode !== undefined && effect.blendMode !== "NORMAL") throw nativeRefusal(at + ".blendMode", "flcm writes an effect only in NORMAL blend, got " + JSON.stringify(effect.blendMode));
  if (effect.showShadowBehindNode !== undefined && effect.showShadowBehindNode !== false) throw nativeRefusal(at + ".showShadowBehindNode", "flcm can't show a shadow behind its node");
  refuseBoundVariables("effect", effect, at, "an effect's own fields don't bind variables; bind a whole effect style with { style }");
  for (const key of NATIVE_COLORS[type] ?? []) {
    if (key !== "secondaryColor" || effect[key] !== undefined) nativeColor("effect", effect[key], at + "." + key, true);
  }
  for (const key of NATIVE_POINTS[type] ?? []) requirePoint(effect, key, at, "an { x, y } object of numbers");
  if (type === "NOISE" || type === "TEXTURE") checkUniformGrain(effect, at);
  if (type === "LAYER_BLUR" || type === "BACKGROUND_BLUR") checkBlur(effect, at);
  // Undecoded on purpose: the codec refuses a field the effect's type ignores, which decoding drops.
  const css: CssEffect = locatedParse(() => cssEffectFromNativeAlias(effect as unknown as SnapshotEffect), at);
  return effect.visible === false ? { kind: "hidden", effect: css } : css;
}

// A noise's or texture's uniform grain is the only one the read and the codec carry.
function checkUniformGrain(effect: Record<string, unknown>, at: string): void {
  const vector = effect.noiseSizeVector;
  if (vector !== undefined && !(isPlainObject(vector) && vector.x === effect.noiseSize && vector.y === effect.noiseSize)) {
    throw nativeRefusal(at + ".noiseSizeVector", "flcm writes only a uniform grain, its noiseSizeVector { x: noiseSize, y: noiseSize }");
  }
}

function checkBlur(effect: Record<string, unknown>, at: string): void {
  if (effect.blurType === "PROGRESSIVE") {
    for (const key of ["startOffset", "endOffset"]) requirePoint(effect, key, at, "an { x, y } point in the node's 0–1 object space");
    return;
  }
  if (effect.blurType !== undefined && effect.blurType !== "NORMAL") throw nativeRefusal(at + ".blurType", 'blurType must be "NORMAL" or "PROGRESSIVE"');
  const stray = ["startRadius", "startOffset", "endOffset"].find((key) => effect[key] !== undefined);
  if (stray) throw nativeRefusal(at + "." + stray, "only a PROGRESSIVE blur has a " + stray);
}
