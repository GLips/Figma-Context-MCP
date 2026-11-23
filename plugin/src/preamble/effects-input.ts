/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// effects-input — an author's `effects` into the effect currency. The CSS and the beyond-CSS objects
// belong to the core codec; this module only routes the bag to it, and owns Figma-native effect
// arrays pasted as input aliases (ADR 0015: accepted, never documented).

import { CSS_EFFECTS_BAG_KEYS, cssEffectFromNativeAlias, CssValueError, parseCssEffectsBag, type CssEffect } from "@framelink/core";
import type { WriteEffect } from "./ir.js";
import { decodeSceneEffects, type SceneEffect } from "./node-to-snapshot.js";
import { FlcmError, locateFailure } from "./flcm-error.js";
import { rejectUnknownKeys } from "./validate.js";

const EFFECTS_BAG_KEYS: ReadonlySet<string> = new Set(CSS_EFFECTS_BAG_KEYS);

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The codec tags a refusal with the field it came from, so the error names that field's path.
function located<T>(read: () => T, at: string): T {
  try {
    return read();
  } catch (cause) {
    throw locateFailure(cause, { path: cause instanceof CssValueError && cause.field ? at + "." + cause.field : at });
  }
}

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
  return located(() => parseCssEffectsBag(value, { text: nodeType === "TEXT" }), at);
}

// ---- Figma-native effect arrays (input-only aliases) ----

/** Every key each native effect may carry, and what each refuses beyond the codec's value checks. */
const SHADOW_KEYS = ["type", "color", "offset", "radius", "spread", "visible", "blendMode", "boundVariables"];
const NATIVE_KEYS: Readonly<Record<string, readonly string[]>> = {
  DROP_SHADOW: [...SHADOW_KEYS, "showShadowBehindNode"],
  INNER_SHADOW: SHADOW_KEYS,
  LAYER_BLUR: ["type", "radius", "visible", "blurType", "startRadius", "startOffset", "endOffset", "boundVariables"],
  BACKGROUND_BLUR: ["type", "radius", "visible", "blurType", "startRadius", "startOffset", "endOffset", "boundVariables"],
  GLASS: ["type", "visible", "lightIntensity", "lightAngle", "refraction", "depth", "dispersion", "radius", "boundVariables"],
  NOISE: ["type", "visible", "blendMode", "noiseType", "color", "noiseSize", "noiseSizeVector", "density", "secondaryColor", "opacity", "boundVariables"],
  TEXTURE: ["type", "visible", "noiseSize", "noiseSizeVector", "radius", "clipToShape", "boundVariables"],
};
// The objects decoding reads through: checked for shape here, their numbers by the codec.
const NATIVE_COLORS: Readonly<Record<string, readonly string[]>> = { DROP_SHADOW: ["color"], INNER_SHADOW: ["color"], NOISE: ["color", "secondaryColor"] };
const NATIVE_POINTS: Readonly<Record<string, readonly string[]>> = { DROP_SHADOW: ["offset"], INNER_SHADOW: ["offset"] };
const NOISE_TYPES: ReadonlySet<string> = new Set(["MONOTONE", "DUOTONE", "MULTITONE"]);

function nativeRefusal(path: string, what: string): FlcmError {
  return new FlcmError("authoring", "this Figma effect object can't be written: " + what + ".", { path });
}

const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

function requireObject(effect: Record<string, unknown>, key: string, at: string, shape: string): void {
  if (!isPlainObject(effect[key])) throw nativeRefusal(at + "." + key, key + " must be " + shape + ", got " + JSON.stringify(effect[key]));
}

/**
 * Figma's `effects` array, bottom first. Checked whole before anything is decoded, so a malformed
 * effect fails before any mutation and a native attribute flcm can't write is refused by name.
 */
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
  const unknown = Object.keys(effect).filter((key) => !NATIVE_KEYS[type].includes(key));
  if (unknown.length) {
    throw nativeRefusal(at, "flcm doesn't write its " + unknown.map((k) => JSON.stringify(k)).join(", ") + " (a " + type + " takes " + NATIVE_KEYS[type].join(", ") + ")");
  }
  if (effect.visible !== undefined && typeof effect.visible !== "boolean") throw nativeRefusal(at + ".visible", "visible must be true or false");
  if (effect.blendMode !== undefined && effect.blendMode !== "NORMAL") throw nativeRefusal(at + ".blendMode", "flcm writes an effect only in NORMAL blend, got " + JSON.stringify(effect.blendMode));
  if (effect.showShadowBehindNode !== undefined && effect.showShadowBehindNode !== false) throw nativeRefusal(at + ".showShadowBehindNode", "flcm can't show a shadow behind its node");
  if (effect.boundVariables !== undefined && !(isPlainObject(effect.boundVariables) && !Object.keys(effect.boundVariables).length)) {
    throw nativeRefusal(at + ".boundVariables", "an effect's own fields don't bind variables; bind a whole effect style with { style }");
  }
  for (const key of NATIVE_COLORS[type] ?? []) {
    if (key !== "secondaryColor" || effect.noiseType === "DUOTONE") requireObject(effect, key, at, "an { r, g, b, a } object of numbers 0–1");
  }
  for (const key of NATIVE_POINTS[type] ?? []) requireObject(effect, key, at, "an { x, y } object of numbers");
  if (type === "NOISE") checkNoise(effect, at);
  if (type === "LAYER_BLUR" || type === "BACKGROUND_BLUR") checkBlur(effect, at);
  const [decoded] = decodeSceneEffects([effect as unknown as SceneEffect]);
  const css: CssEffect = located(() => cssEffectFromNativeAlias(decoded), at);
  return effect.visible === false ? { kind: "hidden", effect: css } : css;
}

function checkNoise(effect: Record<string, unknown>, at: string): void {
  const { noiseType } = effect;
  if (typeof noiseType !== "string" || !NOISE_TYPES.has(noiseType)) throw nativeRefusal(at + ".noiseType", 'noiseType must be "MONOTONE", "DUOTONE" or "MULTITONE"');
  if (noiseType !== "DUOTONE" && effect.secondaryColor !== undefined) throw nativeRefusal(at + ".secondaryColor", "a " + noiseType + " noise has no secondaryColor");
  if (noiseType !== "MULTITONE" && effect.opacity !== undefined) throw nativeRefusal(at + ".opacity", "a " + noiseType + " noise has no opacity");
  if (noiseType === "MULTITONE" && effect.opacity === undefined) throw nativeRefusal(at + ".opacity", "a MULTITONE noise needs its opacity");
  // A uniform grain is the only one the read and the codec carry.
  const vector = effect.noiseSizeVector;
  if (vector !== undefined && !(isPlainObject(vector) && vector.x === effect.noiseSize && vector.y === effect.noiseSize)) {
    throw nativeRefusal(at + ".noiseSizeVector", "flcm writes only a uniform grain, its noiseSizeVector { x: noiseSize, y: noiseSize }");
  }
}

function checkBlur(effect: Record<string, unknown>, at: string): void {
  if (effect.blurType === "PROGRESSIVE") {
    for (const key of ["startOffset", "endOffset"]) requireObject(effect, key, at, "an { x, y } point in the node's 0–1 object space");
    return;
  }
  if (effect.blurType !== undefined && effect.blurType !== "NORMAL") throw nativeRefusal(at + ".blurType", 'blurType must be "NORMAL" or "PROGRESSIVE"');
  const stray = ["startRadius", "startOffset", "endOffset"].find((key) => effect[key] !== undefined);
  if (stray) throw nativeRefusal(at + "." + stray, "only a PROGRESSIVE blur has a " + stray);
}
