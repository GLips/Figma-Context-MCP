/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// paint-input — one author paint leaf into the paint currency. The CSS (colours, gradients, blend
// keywords) belongs to the core codec; this module only routes a leaf to it, and owns the leaves
// that are not CSS: variables, images, and Figma-native paint objects pasted as input aliases
// (ADR 0015: accepted, never documented).

import {
  CSS_GRADIENT_LEAF_KEYS, CSS_SOLID_LEAF_KEYS, cssBlendModeDeviation, cssBlendModeFromFigma, cssPaintFromNativeAlias, CssValueError, figmaBlendModeFromCss, parseCssBlendMode, parseCssPaint, parseCssPaintLeaf,
  type GradientType,
} from "@framelink/core";
import type { ImageScaleMode, ReadImageFill, VariableRef, WriteBlendMode, WriteBoundSolid, WriteHiddenPaint, WriteImageAdjustments, WriteImageFilters, WriteImageHash, WriteImageUrl, WritePaint } from "./ir.js";
import { isVariableInput, isStyleInput, compileVariableRef } from "./tokens.js";
import { rejectUnknownKeys } from "./validate.js";
import { NESTED_WORDS } from "./vocabulary.js";
import { FlcmError, locateFailure } from "./flcm-error.js";
import { decodeScenePaint, type ScenePaint } from "./node-to-snapshot.js";

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

/** A CSS mix-blend-mode keyword as the Figma enum, for a node's `blend` and an image paint's `blendMode`. */
export function parseFigmaBlendMode(input: unknown): WriteBlendMode {
  return figmaBlendModeFromCss(parseCssBlendMode(input));
}

// ---- one leaf ----

// Takes ONE leaf; `field` is its spec path. compilePaintWord owns the stack: it classifies and splits
// an array, so order is settled in two places only (compilePaintWord authors it,
// bridge.toFigmaPaintStack flips it for Figma).
export function parseFill(value: unknown, field: string): WritePaint {
  if (typeof value === "string") return parseCssPaint(value);
  if (!isPlainObject(value)) throw badFill(field, value);
  if (isNativePaint(value)) return nativePaint(value, field);
  if (isAuthoredImage(value)) return value;
  if (isImageFill(value)) return readImagePaint(value, field);
  if (isVariableInput(value)) return boundSolid(compileVariableRef(value, field, "COLOR"), 1);
  if (isStyleInput(value)) {
    throw new FlcmError("authoring", "a paint style is a node's whole fill or stroke — write it as the node's `fill: { style }` / `stroke: { style }` on its own, never as one layer of a stack, a run's color, or an imported SVG's paint.", { path: field });
  }
  if (value.type === "SOLID" && isVariableInput(value.color)) {
    rejectUnknownKeys(value, BOUND_SOLID_KEYS, field, { reference: "values" });
    const opacity = value.opacity ?? 1;
    if (typeof opacity !== "number" || !(opacity >= 0 && opacity <= 1)) throw new FlcmError("authoring", "must be a number 0–1 — got " + JSON.stringify(value.opacity) + ".", { path: field + ".opacity" });
    const ref = compileVariableRef(value.color, field + ".color", "COLOR");
    return boundSolid(ref, opacity, value.blendMode == null ? undefined : located(() => parseFigmaBlendMode(value.blendMode), field + ".blendMode"));
  }
  if (value.type === "SOLID") return cssPaintLeaf(value, SOLID_LEAF_KEYS, field);
  if (typeof value.type === "string" && value.type.startsWith("GRADIENT_")) return cssPaintLeaf(value, GRADIENT_LEAF_KEYS, field);
  throw badFill(field, value);
}

// The codec tags a refusal with the leaf field it came from, so the error names that field's path.
function cssPaintLeaf(leaf: Record<string, unknown>, keys: ReadonlySet<string>, field: string): WritePaint {
  rejectUnknownKeys(leaf, keys, field, { reference: "values" });
  try {
    return parseCssPaintLeaf(leaf);
  } catch (cause) {
    throw locateFailure(cause, { path: cause instanceof CssValueError && cause.field ? field + "." + cause.field : field });
  }
}

const SOLID_LEAF_KEYS: ReadonlySet<string> = new Set(CSS_SOLID_LEAF_KEYS);
const GRADIENT_LEAF_KEYS: ReadonlySet<string> = new Set(CSS_GRADIENT_LEAF_KEYS);
const BOUND_SOLID_KEYS: ReadonlySet<string> = new Set(["type", "color", "opacity", "blendMode"]);

function located<T>(parse: () => T, path: string): T {
  try {
    return parse();
  } catch (cause) { throw locateFailure(cause, { path }); }
}

// What flcm.image() returns. Its fields were checked there; only the shape is recognised here.
function isAuthoredImage(value: Record<string, unknown>): value is WriteImageUrl & Record<string, unknown> {
  return value.kind === "image" && typeof value.url === "string";
}

function boundSolid(colorVariable: VariableRef, opacity: number, blendMode?: WriteBlendMode): WriteBoundSolid {
  return { kind: "boundSolid", colorVariable, opacity, ...(blendMode ? { blendMode } : {}) };
}

function badFill(field: string, value: unknown): FlcmError {
  return new FlcmError("authoring", 'must be a CSS color or gradient string (linear-gradient(…), radial-gradient(…), conic-gradient(…)), a gradient leaf { type, gradient, blendMode? }, a blended solid { type: "SOLID", color, blendMode }, a color variable { variable }, a bound solid { type: "SOLID", color: { variable }, opacity?, blendMode? }, a read image fill, or flcm.image(…). Got ' + JSON.stringify(value) + ".", { path: field });
}

// ---- Image paint adjustments: the read's image-fill words, and flcm.image's matching options. ----
const IMAGE_FILTER_KEYS: ReadonlySet<string> = new Set(NESTED_WORDS.imageFilters);

// `where` is the input's path ("flcm.render.spec.fill[0]", "opts"). Out-of-range values fail here
// rather than at Figma's set_fills, whose error names neither the node nor the word.
export function parseImageAdjustments(
  o: { blendMode?: unknown; opacity?: unknown; rotation?: unknown; filters?: unknown },
  where: string,
): WriteImageAdjustments {
  const out: WriteImageAdjustments = {};
  if (o.blendMode != null) out.blendMode = located(() => parseFigmaBlendMode(o.blendMode), where + ".blendMode");
  if (o.opacity != null) out.opacity = unitInterval(o.opacity, where + ".opacity");
  if (o.rotation != null && o.rotation !== 0) {
    if (o.rotation !== 90 && o.rotation !== 180 && o.rotation !== 270) {
      throw new FlcmError("authoring", "must be 0, 90, 180 or 270 — Figma turns an image paint only in quarter turns. Got " + JSON.stringify(o.rotation) + ".", { path: where + ".rotation" });
    }
    out.rotation = o.rotation;
  }
  if (o.filters != null) out.filters = parseImageFilters(o.filters, where + ".filters");
  return out;
}

function unitInterval(value: unknown, path: string): number {
  if (typeof value !== "number" || !(value >= 0 && value <= 1)) {
    throw new FlcmError("authoring", "must be a number 0–1 — got " + JSON.stringify(value) + ".", { path });
  }
  return value;
}

function parseImageFilters(input: unknown, where: string): WriteImageFilters {
  rejectUnknownKeys(input, IMAGE_FILTER_KEYS, where, { noun: "filter", reference: "values" });
  const filters: Record<string, number> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value !== "number" || !(value >= -1 && value <= 1)) {
      throw new FlcmError("authoring", "must be a number -1–1 (0 is untouched) — got " + JSON.stringify(value) + ".", { path: where + "." + key });
    }
    filters[key] = value;
  }
  return filters;
}

// A read-form image fill (the read shape's SimplifiedImageFill: { type:'IMAGE', imageRef|gifRef,
// scaleMode }) names bytes ALREADY IN THE DOCUMENT, so in-plugin it needs no fetch and no url — the
// imageRef IS the paint's imageHash [verified: node-to-snapshot maps `ref: paint.imageHash`].
// `type:'IMAGE'` is the always-present discriminator; the ref itself can be missing (Figma returns a
// null imageRef for an asset that lives in a file you don't own), and THAT case still has nothing to
// point at.
function isImageFill(value: Record<string, unknown>): boolean {
  return value.type === "IMAGE" || typeof value.imageRef === "string" || typeof value.gifRef === "string";
}

// The read shape's scale-mode words → the plugin's. "STRETCH" is REST's spelling of the plugin's CROP
// (node-to-snapshot maps it on the way out), and it is the one mode that CANNOT come back: the crop is
// carried by the paint's imageTransform matrix, which the read shape never surfaces, so rebuilding it
// would silently un-crop the image. Refused by name below rather than reproduced wrong.
const READ_SCALE_MODES: Record<string, ImageScaleMode> = { FILL: "FILL", FIT: "FIT", TILE: "TILE" };

function readImagePaint(value: object, field: string): WriteImageHash {
  const o = value as ReadImageFill;
  // An animated GIF carries BOTH refs, and its `imageRef` points at the static snapshot frame — so the
  // one path that looks like it works is exactly the one that silently strips the animation.
  if (typeof o.gifRef === "string" && o.gifRef) {
    throw new FlcmError("authoring",
      "this is an animated GIF fill, and its `imageRef` is only the static snapshot frame — rebuilding from it would drop the animation. Duplicate the node with flcm.clone to keep the GIF.",
      { path: field },
    );
  }
  const hash = typeof o.imageRef === "string" && o.imageRef ? o.imageRef : undefined;
  if (!hash) {
    throw new FlcmError("figma",
      "this image fill has no imageRef — Figma reports a null ref for an asset that lives in a file you don't own, so there is nothing to point the new paint at (" +
        JSON.stringify(value) + "). Duplicate the node with flcm.clone instead, or author your own image with flcm.image(url).",
      { path: field },
    );
  }
  const scaleMode = ownEntry(READ_SCALE_MODES, String(o.scaleMode));
  if (!scaleMode) throw croppedImage(field, o.scaleMode);
  const paint: WriteImageHash = { kind: "image", hash, scaleMode, ...parseImageAdjustments(o, field) };
  if (scaleMode === "TILE" && typeof o.scalingFactor === "number") paint.scalingFactor = o.scalingFactor;
  return paint;
}

function croppedImage(field: string, scaleMode: unknown): FlcmError {
  return new FlcmError("authoring",
    "this is a cropped image fill (scaleMode " + JSON.stringify(scaleMode) + "). The crop lives in the paint's transform matrix, which flcm has no property to author, so rebuilding it would silently un-crop the image. Duplicate the node with flcm.clone to keep the crop.",
    { path: field },
  );
}

// A word table indexed by an AGENT-SUPPLIED string: a plain `table[key]` reaches Object.prototype.
function ownEntry<T>(table: Record<string, T>, key: string): T | undefined {
  return has(table, key) ? table[key] : undefined;
}

// ---- Figma-native paint objects (input-only aliases) ----

const NATIVE_GRADIENT_TYPES: ReadonlySet<string> = new Set(["GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR", "GRADIENT_DIAMOND"]);

/**
 * A paint written as Figma stores one: a SOLID whose color is an { r, g, b } object, a gradient
 * carrying its gradientTransform/gradientStops, or an IMAGE naming its imageHash. Every read-form
 * leaf differs: its color and gradient are CSS text, and its image names an imageRef.
 */
export function isNativePaint(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (value.type === "SOLID") return isPlainObject(value.color) && !isVariableInput(value.color);
  if (value.type === "IMAGE") return has(value, "imageHash");
  return NATIVE_GRADIENT_TYPES.has(String(value.type)) &&
    (has(value, "gradientTransform") || has(value, "gradientStops") || has(value, "gradientHandlePositions"));
}

const NATIVE_KEYS: Record<string, ReadonlySet<string>> = {
  SOLID: new Set(["type", "color", "opacity", "visible", "blendMode", "boundVariables"]),
  GRADIENT: new Set(["type", "gradientTransform", "gradientStops", "opacity", "visible", "blendMode", "boundVariables"]),
  IMAGE: new Set(["type", "imageHash", "scaleMode", "scalingFactor", "imageTransform", "rotation", "filters", "opacity", "visible", "blendMode"]),
};

function nativeRefusal(field: string, what: string): FlcmError {
  return new FlcmError("authoring", "this Figma paint object can't be written: " + what + ".", { path: field });
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const inUnit = (n: unknown): n is number => finite(n) && n >= 0 && n <= 1;

/**
 * Checked whole before anything is decoded, so a malformed paint fails before any mutation and a
 * native attribute flcm cannot write is refused by name rather than dropped.
 */
function nativePaint(value: Record<string, unknown>, field: string): WritePaint {
  const family = value.type === "SOLID" || value.type === "IMAGE" ? String(value.type) : "GRADIENT";
  const unknown = Object.keys(value).filter((key) => !NATIVE_KEYS[family].has(key));
  if (unknown.length) {
    throw nativeRefusal(field, "flcm doesn't write its " + unknown.map((k) => JSON.stringify(k)).join(", ") + " (a " + String(value.type) + " paint takes " + [...NATIVE_KEYS[family]].join(", ") + ")");
  }
  if (value.visible !== undefined && typeof value.visible !== "boolean") throw nativeRefusal(field + ".visible", "visible must be true or false");
  if (value.opacity !== undefined && !inUnit(value.opacity)) throw nativeRefusal(field + ".opacity", "opacity must be a number 0–1");
  const blendMode = nativeBlendMode(value.blendMode, field + ".blendMode");
  const paint = family === "SOLID" ? nativeSolid(value, field, blendMode) : family === "IMAGE" ? nativeImage(value, field, blendMode) : nativeGradient(value, field);
  return value.visible === false ? { kind: "hidden", paint } : paint;
}

type NativeWritePaint = WriteHiddenPaint["paint"];

// PASS_THROUGH and NORMAL are the default every paint blends with, so neither is carried.
function nativeBlendMode(blendMode: unknown, path: string): WriteBlendMode | undefined {
  if (blendMode === undefined || blendMode === "PASS_THROUGH") return undefined;
  if (typeof blendMode !== "string" || !cssBlendModeFromFigma(blendMode)) throw nativeRefusal(path, "blendMode must be a Figma BlendMode, got " + JSON.stringify(blendMode));
  const keyword = cssBlendModeDeviation(blendMode);
  return keyword && figmaBlendModeFromCss(keyword);
}

function nativeColor(color: unknown, path: string, alpha: boolean): { r: number; g: number; b: number; a: number } {
  if (!isPlainObject(color)) throw nativeRefusal(path, "color must be an { r, g, b" + (alpha ? ", a" : "") + " } object of numbers 0–1");
  const extra = Object.keys(color).filter((key) => !["r", "g", "b", "a"].includes(key));
  if (extra.length || ![color.r, color.g, color.b].every(inUnit) || (color.a !== undefined && !inUnit(color.a)) || (alpha && color.a === undefined)) {
    throw nativeRefusal(path, "color must be an { r, g, b" + (alpha ? ", a" : "") + " } object of numbers 0–1, got " + JSON.stringify(color));
  }
  return { r: color.r as number, g: color.g as number, b: color.b as number, a: color.a === undefined ? 1 : (color.a as number) };
}

function nativeSolid(value: Record<string, unknown>, field: string, blendMode: WriteBlendMode | undefined): NativeWritePaint {
  const color = nativeColor(value.color, field + ".color", false);
  // A REST solid carries alpha in its colour, a plugin solid on its opacity; both multiply.
  const opacity = (value.opacity === undefined ? 1 : (value.opacity as number)) * color.a;
  const bound = value.boundVariables;
  if (bound !== undefined && (!isPlainObject(bound) || Object.keys(bound).some((key) => key !== "color"))) {
    throw nativeRefusal(field + ".boundVariables", "a solid binds only its color");
  }
  const alias = isPlainObject(bound) ? bound.color : undefined;
  if (alias !== undefined) {
    if (!isPlainObject(alias) || alias.type !== "VARIABLE_ALIAS" || typeof alias.id !== "string" || !alias.id) {
      throw nativeRefusal(field + ".boundVariables.color", 'a color binding must be { type: "VARIABLE_ALIAS", id }');
    }
    return boundSolid(compileVariableRef({ variable: { id: alias.id } }, field + ".boundVariables.color", "COLOR"), opacity, blendMode);
  }
  const scene: ScenePaint = { type: "SOLID", color: { r: color.r, g: color.g, b: color.b }, opacity, ...(blendMode ? { blendMode } : {}) };
  return fromScene(scene);
}

function nativeTransform(transform: unknown, path: string): [[number, number, number], [number, number, number]] {
  const rows = Array.isArray(transform) ? transform : [];
  const ok = rows.length === 2 && rows.every((row) => Array.isArray(row) && row.length === 3 && row.every(finite));
  if (!ok) throw nativeRefusal(path, "gradientTransform must be [[a, b, tx], [c, d, ty]] of finite numbers, got " + JSON.stringify(transform));
  const [[a, b, tx], [c, d, ty]] = rows as number[][];
  if (Math.abs(a * d - b * c) <= 1e-12 * Math.max(1, Math.abs(a * d), Math.abs(b * c))) {
    throw nativeRefusal(path, "its gradientTransform is singular, so the gradient has no handles");
  }
  return [[a, b, tx], [c, d, ty]];
}

function nativeGradient(value: Record<string, unknown>, field: string): NativeWritePaint {
  if (value.boundVariables !== undefined && !(isPlainObject(value.boundVariables) && !Object.keys(value.boundVariables).length)) {
    throw nativeRefusal(field + ".boundVariables", "flcm doesn't bind a gradient's variables");
  }
  const gradientTransform = nativeTransform(value.gradientTransform, field + ".gradientTransform");
  const stops = value.gradientStops;
  if (!Array.isArray(stops) || !stops.length) throw nativeRefusal(field + ".gradientStops", "gradientStops must be a non-empty array of { position, color }");
  const gradientStops = stops.map((stop, i) => {
    const at = field + ".gradientStops[" + i + "]";
    if (!isPlainObject(stop) || Object.keys(stop).some((key) => key !== "position" && key !== "color" && key !== "boundVariables")) {
      throw nativeRefusal(at, "a stop is { position, color }");
    }
    if (stop.boundVariables !== undefined && !(isPlainObject(stop.boundVariables) && !Object.keys(stop.boundVariables).length)) {
      throw nativeRefusal(at + ".boundVariables", "flcm doesn't bind a gradient stop's color");
    }
    if (!inUnit(stop.position)) throw nativeRefusal(at + ".position", "a stop's position must be a number 0–1");
    return { position: stop.position, color: nativeColor(stop.color, at + ".color", true) };
  });
  const scene: ScenePaint = {
    type: value.type as GradientType,
    gradientTransform,
    gradientStops,
    ...(value.opacity !== undefined ? { opacity: value.opacity as number } : {}),
    ...(typeof value.blendMode === "string" ? { blendMode: value.blendMode } : {}),
  };
  return fromScene(scene);
}

// Through the read's own decoder, then the codec's handle check: a native gradient keeps its exact
// handles (box-free), so its transform converts straight back.
function fromScene(scene: ScenePaint): NativeWritePaint {
  const snapshot = decodeScenePaint(scene);
  if (!snapshot || snapshot.type === "IMAGE" || snapshot.type === "PATTERN") {
    throw new FlcmError("internal", "a native paint decoded to something other than a solid or gradient.");
  }
  return cssPaintFromNativeAlias(snapshot);
}

const NATIVE_SCALE_MODES: ReadonlySet<string> = new Set(["FILL", "FIT", "TILE"]);
const IDENTITY = [[1, 0, 0], [0, 1, 0]];

function nativeImage(value: Record<string, unknown>, field: string, blendMode: WriteBlendMode | undefined): NativeWritePaint {
  if (typeof value.imageHash !== "string" || !value.imageHash) throw nativeRefusal(field + ".imageHash", "imageHash must name an image in this file");
  if (value.scaleMode === "CROP") throw croppedImage(field, value.scaleMode);
  if (typeof value.scaleMode !== "string" || !NATIVE_SCALE_MODES.has(value.scaleMode)) {
    throw nativeRefusal(field + ".scaleMode", 'scaleMode must be "FILL", "FIT" or "TILE", got ' + JSON.stringify(value.scaleMode));
  }
  // Figma stamps an identity imageTransform on every image paint; only a crop's would carry meaning.
  if (value.imageTransform !== undefined && JSON.stringify(value.imageTransform) !== JSON.stringify(IDENTITY)) {
    throw croppedImage(field, value.scaleMode);
  }
  const scaleMode = value.scaleMode as ImageScaleMode;
  const adjustments = parseImageAdjustments({ opacity: value.opacity, rotation: value.rotation, filters: value.filters }, field);
  const paint: WriteImageHash = { kind: "image", hash: value.imageHash, scaleMode, ...adjustments, ...(blendMode ? { blendMode } : {}) };
  if (scaleMode === "TILE" && value.scalingFactor != null) {
    if (!finite(value.scalingFactor) || value.scalingFactor <= 0) throw nativeRefusal(field + ".scalingFactor", "scalingFactor must be a positive number");
    paint.scalingFactor = value.scalingFactor;
  }
  return paint;
}
