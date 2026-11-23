/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// css — THE string boundary. This is the ONLY module that knows CSS string syntax exists. Authors write
// CSS-shaped leaves (a #hex/rgba() color, a "linear-gradient(...)" string, a "32px"/"-0.02em" metric)
// and a future `get` result is a SimplifiedNode of CSS strings; every one is parsed HERE, exactly once,
// into the typed currency (ir.ts). Nothing above this file touches a string leaf — the sugar (compile-*.ts, value-sugar.ts)
// calls these to normalize author input, the bridge never imports this module at all.
//
// Each parser FAILS LOUD outside its documented subset rather than emitting silently-wrong pixels —
// fidelity is the whole risk of accepting CSS-shaped input, so the edges are strict.

import {
  WritePaint, WriteImageHash, ImageScaleMode, GradientType, GradientStop, Rgba,
  WriteEffect, WriteLineHeight, WriteLetterSpacing, Edges, CornerRadii,
  FillLeaf, WriteCssEffects, WriteBlendMode,
  ReadImageFill, WriteImageAdjustments, WriteImageFilters, WriteSolid, VariableRef,
} from "./ir.js";
import { isVariableInput, isStyleInput, compileVariableRef } from "./tokens.js";
import { rejectUnknownKeys } from "./validate.js";
import { NESTED_WORDS } from "./vocabulary.js";
import { solid, linearGradient, radialGradient } from "./paint.js";
import { shadow, layerBlurFromCssPx, backgroundBlurFromCssPx } from "./effects.js";
import { FlcmError, locateFailure } from "./flcm-error.js";
import { parseCssPxLength } from "@framelink/core";

// FillInput / WriteGradientFill / WriteCssEffects moved to ir.ts (the figma-free type hub) so the schema
// module can source them without importing this module's parsers. parseFill/parseCssEffects below still
// own the runtime normalization of all three input shapes into the typed currency.

// ---- Colors ----
// #hex (read emits these when alpha is 1) or rgba() (whenever alpha < 1). Alpha rides on the parsed
// Rgba.a and the paint layer maps it to a solid's opacity.
function parseHex(input: string): Rgba {
  let h = input.trim().replace(/^#/, "");
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + "ff";
  else if (h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
  else if (h.length === 6) h = h + "ff";
  else if (h.length !== 8) throw new FlcmError("authoring", 'bad hex color "' + input + '": use #rgb, #rrggbb, #rgba, or #rrggbbaa.');
  if (!/^[0-9a-fA-F]{8}$/.test(h)) throw new FlcmError("authoring", 'bad hex color "' + input + '": contains non-hex characters.');
  return {
    r: parseInt(h.slice(0, 2), 16) / 255,
    g: parseInt(h.slice(2, 4), 16) / 255,
    b: parseInt(h.slice(4, 6), 16) / 255,
    a: parseInt(h.slice(6, 8), 16) / 255,
  };
}

// rgb()/rgba(): channels 0-255, optional alpha 0-1. Comma OR whitespace/slash separators are both legal
// CSS (`rgb(255 0 0 / 0.5)`). Percent channels are outside the documented subset and throw.
function parseRgb(input: string): Rgba {
  const inner = input.slice(input.indexOf("(") + 1, input.lastIndexOf(")"));
  const parts = inner.split(/[\s,\/]+/).filter((p) => p.length);
  if (parts.length < 3 || parts.length > 4) throw new FlcmError("authoring", 'bad color "' + input + '": rgb()/rgba() needs 3 channels and an optional alpha.');
  if (parts.some((p) => p.indexOf("%") !== -1)) throw new FlcmError("authoring", 'bad color "' + input + '": percent channels are outside the supported subset — use 0-255 numbers.');
  const ch = parts.slice(0, 3).map((p) => {
    const n = Number(p);
    if (!isFinite(n) || n < 0 || n > 255) throw new FlcmError("authoring", 'bad color "' + input + '": channel "' + p + '" must be 0-255.');
    return n / 255;
  });
  const a = parts.length === 4 ? Number(parts[3]) : 1;
  if (!isFinite(a) || a < 0 || a > 1) throw new FlcmError("authoring", 'bad color "' + input + '": alpha must be 0-1.');
  return { r: ch[0], g: ch[1], b: ch[2], a };
}

// The one entry every author color string flows through: #hex (any length) or rgb()/rgba().
export function parseColor(input: string): Rgba {
  const s = String(input).trim();
  return s.indexOf("rgb") === 0 ? parseRgb(s) : parseHex(s);
}

// ---- Fills (color string | gradient string | read-form { type, gradient }) -> WritePaint ----
// Takes ONE leaf; `field` is its spec path. compilePaintWord owns the stack: it splits an array into leaves and calls this
// per entry, so a parser that also un-nested would have to own paint ORDER too — and order is settled
// in exactly two places (compilePaintWord authors it, bridge.toFigmaPaintStack flips it for Figma).
export function parseFill(value: FillLeaf, field: string): WritePaint {
  if (value && typeof value === "object") {
    if ("kind" in value) return value; // already a typed WritePaint (what flcm.gradient() returns)
    if (isImageFill(value)) return readImagePaint(value, field);
    if (isVariableInput(value)) return boundSolid(compileVariableRef(value, field, "COLOR"), 1);
    if (isStyleInput(value)) {
      throw new FlcmError("authoring", "a paint style is a node's whole fill or stroke — write it as the node's `fill: { style }` / `stroke: { style }` on its own, never as one layer of a stack, a run's color, or an imported SVG's paint.", { path: field });
    }
    const leaf = value as { type?: unknown; color?: unknown; gradient?: unknown; blendMode?: unknown; opacity?: unknown };
    if (leaf.type === "SOLID" && typeof leaf.color === "string") {
      return withPaintBlend(solid(parseColor(leaf.color)), leaf.blendMode);
    }
    if (leaf.type === "SOLID" && isVariableInput(leaf.color)) {
      rejectUnknownKeys(leaf, BOUND_SOLID_KEYS, field, { reference: "values" });
      const opacity = leaf.opacity ?? 1;
      if (typeof opacity !== "number" || !(opacity >= 0 && opacity <= 1)) throw new FlcmError("authoring", "must be a number 0–1 — got " + JSON.stringify(leaf.opacity) + ".", { path: field + ".opacity" });
      return withPaintBlend(boundSolid(compileVariableRef(leaf.color, field + ".color", "COLOR"), opacity), leaf.blendMode);
    }
    if (typeof leaf.gradient === "string" && typeof leaf.type === "string" && leaf.type.indexOf("GRADIENT_") === 0) {
      return withPaintBlend(parseGradientString(leaf.gradient), leaf.blendMode);
    }
    throw badFill(field, value);
  }
  if (typeof value !== "string") throw badFill(field, value);
  const css = value.trim();
  return /^[a-z-]+-gradient\s*\(/i.test(css) ? parseGradientString(css) : solid(parseColor(css));
}

const BOUND_SOLID_KEYS: ReadonlySet<string> = new Set(["type", "color", "opacity", "blendMode"]);

// The color is a placeholder: the bridge binds the variable over it, and the bind writes the variable's value.
function boundSolid(colorVariable: VariableRef, opacity: number): WriteSolid {
  return { kind: "solid", color: { r: 0, g: 0, b: 0 }, opacity, colorVariable };
}

function badFill(field: string, value: unknown): FlcmError {
  return new FlcmError("authoring", 'must be a color string, a gradient string (linear-gradient(...) / radial-gradient(...)), a gradient leaf { type, gradient, blendMode? }, a blended solid { type: "SOLID", color, blendMode }, a color variable { variable }, or a bound solid { type: "SOLID", color: { variable }, opacity?, blendMode? }. Got ' + JSON.stringify(value) + ".", { path: field });
}

// A read-form leaf's optional `blendMode` (a CSS keyword) onto its parsed solid/gradient.
function withPaintBlend(paint: WritePaint, blendMode: unknown): WritePaint {
  return blendMode == null ? paint : { ...paint, blendMode: parseBlendMode(String(blendMode)) };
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
  if (o.blendMode != null) {
    try {
      out.blendMode = parseBlendMode(String(o.blendMode));
    } catch (cause) { throw locateFailure(cause, { path: where + ".blendMode" }); }
  }
  if (o.opacity != null) {
    if (typeof o.opacity !== "number" || !(o.opacity >= 0 && o.opacity <= 1)) {
      throw new FlcmError("authoring", "must be a number 0–1 — got " + JSON.stringify(o.opacity) + ".", { path: where + ".opacity" });
    }
    out.opacity = o.opacity;
  }
  if (o.rotation != null && o.rotation !== 0) {
    if (o.rotation !== 90 && o.rotation !== 180 && o.rotation !== 270) {
      throw new FlcmError("authoring", "must be 0, 90, 180 or 270 — Figma turns an image paint only in quarter turns. Got " + JSON.stringify(o.rotation) + ".", { path: where + ".rotation" });
    }
    out.rotation = o.rotation;
  }
  if (o.filters != null) out.filters = parseImageFilters(o.filters, where + ".filters");
  return out;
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
// imageRef IS the paint's imageHash [verified: node-to-snapshot maps `ref: paint.imageHash`]. It is
// distinct from an AUTHORED image, which arrives as a typed WriteImage ({ kind:'image', url }) and
// returns early above via the `"kind" in value` path, never reaching here. `type:'IMAGE'` is the
// always-present discriminator; the ref itself can be missing (Figma returns a null imageRef for an
// asset that lives in a file you don't own), and THAT case still has nothing to point at.
function isImageFill(value: object): boolean {
  const o = value as Record<string, unknown>;
  return o.type === "IMAGE" || typeof o.imageRef === "string" || typeof o.gifRef === "string";
}

// The read shape's scale-mode words → the plugin's. "STRETCH" is REST's spelling of the plugin's CROP
// (node-to-snapshot maps it on the way out), and it is the one mode that CANNOT come back: the crop is
// carried by the paint's imageTransform matrix, which the read shape never surfaces, so rebuilding it
// would silently un-crop the image. Refused by name below rather than reproduced wrong.
const READ_SCALE_MODES: Record<string, ImageScaleMode> = { FILL: "FILL", FIT: "FIT", TILE: "TILE" };

function readImagePaint(value: object, field: string): WriteImageHash {
  const o = value as ReadImageFill;
  // An animated GIF carries BOTH refs, and its `imageRef` points at the static snapshot frame — so the
  // one path that looks like it works is exactly the one that silently strips the animation. There is no
  // hash to point a new paint at (the GIF's own bytes live behind gifRef, which is not an image hash).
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
  if (!scaleMode) {
    throw new FlcmError("authoring",
      'this is a cropped image fill (scaleMode "' + String(o.scaleMode) + '"). The crop lives in the paint\'s transform matrix, which flcm has no property to author, so rebuilding it would silently un-crop the image. Duplicate the node with flcm.clone to keep the crop.',
      { path: field },
    );
  }
  const paint: WriteImageHash = { kind: "image", hash, scaleMode, ...parseImageAdjustments(o, field) };
  if (scaleMode === "TILE" && typeof o.scalingFactor === "number") paint.scalingFactor = o.scalingFactor;
  return paint;
}

// Both word tables below are indexed by an AGENT-SUPPLIED string, and a plain `table[key]` reaches
// Object.prototype — `blendMode: "compiler"` would resolve to a function and sail through the
// unknown-word reject. Own-property only.
function ownEntry<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

// ---- Blend mode (CSS mix-blend-mode name -> Figma BlendMode), for a node's mixBlendMode and a paint's
// blendMode alike. Only the CSS-named modes are reachable: Figma's PASS_THROUGH has no spelling. Its
// LINEAR_BURN/LINEAR_DODGE are what its UI calls "Plus darker"/"Plus lighter" — CSS's words.
// Case-insensitive (CSS keywords are). An unknown name FAILS LOUD, naming the supported set. ----
const BLEND_MODES: Record<string, WriteBlendMode> = {
  normal: "NORMAL",
  darken: "DARKEN",
  multiply: "MULTIPLY",
  "plus-darker": "LINEAR_BURN",
  "color-burn": "COLOR_BURN",
  lighten: "LIGHTEN",
  screen: "SCREEN",
  "plus-lighter": "LINEAR_DODGE",
  "color-dodge": "COLOR_DODGE",
  overlay: "OVERLAY",
  "soft-light": "SOFT_LIGHT",
  "hard-light": "HARD_LIGHT",
  difference: "DIFFERENCE",
  exclusion: "EXCLUSION",
  hue: "HUE",
  saturation: "SATURATION",
  color: "COLOR",
  luminosity: "LUMINOSITY",
};

export function parseBlendMode(input: string): WriteBlendMode {
  const mode = ownEntry(BLEND_MODES, String(input).trim().toLowerCase());
  if (!mode) {
    throw new FlcmError("authoring", 'unsupported blend "' + input + '" — use one of these CSS mix-blend-mode names: ' + Object.keys(BLEND_MODES).join(", ") + ". (Figma's pass-through has no CSS name and isn't offered.)");
  }
  return mode;
}

// ---- Gradient strings -> WritePaint. Dispatch by CSS gradient function; conic is absent on purpose (it
// maps to GRADIENT_ANGULAR, outside the supported subset) and falls through to the loud error. ----
const GRADIENTS: Record<string, (stops: string[], raw: string) => WritePaint> = {
  "linear-gradient": parseLinearGradient,
  "radial-gradient": parseRadialGradient,
};

function parseGradientString(css: string): WritePaint {
  const { name, args } = cssFn(css.trim());
  const parse = GRADIENTS[name];
  if (!parse) {
    const why = name === "conic-gradient"
      ? "angular/conic gradients are outside the supported subset"
      : "unsupported gradient '" + name + "'";
    throw badGradient(css, why + " — use linear-gradient or radial-gradient");
  }
  return parse(args, css);
}

// Split a CSS function call into its name and top-level comma args (commas inside rgba()/stops protected).
function cssFn(s: string): { name: string; args: string[] } {
  const open = s.indexOf("(");
  if (open < 0 || s[s.length - 1] !== ")") throw badGradient(s, "expected a CSS function like linear-gradient(...)");
  const args = splitTopLevel(s.slice(open + 1, s.length - 1), ",").map((p) => p.trim()).filter((p) => p.length);
  return { name: s.slice(0, open).trim().toLowerCase(), args };
}

// A unitless zero alone: parseCssPxLength also takes "0px", which this gradient subset does not.
const isUnitlessZero = (token: string) => /^-?0(\.0+)?$/.test(token);

const SIDE_ANGLE: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };

function parseLinearGradient(args: string[], raw: string): WritePaint {
  const head = args[0] || "";
  let angle = 180; // CSS default = "to bottom"
  let stops = args;
  // A unitless zero angle is a CSS legacy case browsers still honour in linear-gradient: 0deg.
  if (/^[-\d.]+deg$/i.test(head) || isUnitlessZero(head)) { angle = parseFloat(head); stops = args.slice(1); }
  else if (/^to\s+/i.test(head)) { angle = sideAngle(head, raw); stops = args.slice(1); }
  else if (/(grad|rad|turn)$/i.test(head)) throw badGradient(raw, "only deg angles are supported (got '" + head + "')");
  return linearGradient(angle, parseStops(stops, raw));
}

// A head opening with a shape, a center, an extent keyword or a size is geometry, not a stop. Extents and
// sizes are listed so they reach the head's own refusal instead of failing as an unparseable color.
const RADIAL_HEAD_START = /^(circle|ellipse|at|closest-|farthest-|[\d.]+[a-z%])/i;
// The whole supported head, anchored at both ends: anything it can't consume is refused rather than
// dropped, since Figma has no extent or explicit radius to carry it.
const RADIAL_HEAD = /^(circle|ellipse)?\s*(?:at\s+([\d.]+)%\s+([\d.]+)%)?$/i;

function parseRadialGradient(args: string[], raw: string): WritePaint {
  const head = args[0] || "";
  if (!RADIAL_HEAD_START.test(head)) return radialGradient("GRADIENT_RADIAL", 50, 50, parseStops(args, raw));
  const m = head.match(RADIAL_HEAD);
  if (!m) {
    throw badGradient(raw, "the radial head supports only `circle` or `ellipse` and an optional `at X% Y%` center (got '" + head + "'); sizes and extent keywords such as closest-side have no Figma equivalent");
  }
  const type: GradientType = /ellipse/i.test(m[1] || "") ? "GRADIENT_DIAMOND" : "GRADIENT_RADIAL"; // read's circle/ellipse mapping
  const x = m[2] != null ? parseFloat(m[2]) : 50;
  const y = m[3] != null ? parseFloat(m[3]) : 50;
  return radialGradient(type, x, y, parseStops(args.slice(1), raw));
}

function sideAngle(token: string, raw: string): number {
  const side = token.replace(/^to\s+/i, "").trim().toLowerCase();
  if (SIDE_ANGLE[side] == null) throw badGradient(raw, "only `to top|right|bottom|left` are supported (got '" + token + "')");
  return SIDE_ANGLE[side];
}

// `<color> [<pos>]` stops. Position is the trailing whitespace-separated `N%` token, or a unitless
// `0`, since a stop position is a <length-percentage> and CSS spells 0% that way too. The color may
// itself contain spaces, e.g. `rgba(0, 0, 0, 0.5)`. Missing positions get an even spread. Stop alpha
// rides on the stop color.
function parseStops(stops: string[], raw: string): GradientStop[] {
  if (!stops.length) throw badGradient(raw, "needs at least one color stop");
  const n = stops.length;
  return stops.map((part, i) => {
    const m = part.match(/\s+(\S+)$/);
    const percentPos = m && /^([\d.]+)%$/.exec(m[1]);
    const position = percentPos ? parseFloat(percentPos[1]) / 100 : m && isUnitlessZero(m[1]) ? 0 : undefined;
    const color = position !== undefined ? part.slice(0, part.length - m![0].length).trim() : part;
    return { position: position ?? evenSpread(i, n), color: parseColor(color) };
  });
}

// Default stop position when none is given: 0 for a lone stop, else an even 0..1 spread.
function evenSpread(i: number, n: number): number {
  return n > 1 ? i / (n - 1) : 0;
}

function badGradient(s: string, why: string): FlcmError {
  return new FlcmError("authoring", 'cannot parse gradient "' + s + '" — ' + why + ".");
}

// ---- CSS effect strings (WriteCssEffects) -> WriteEffect[] ----
// boxShadow/textShadow decode as shadows; filter/backdropFilter as blurs with their Figma blur kind.
const EFFECT_FIELDS: { field: keyof WriteCssEffects; decode: (css: string) => WriteEffect[] }[] = [
  { field: "boxShadow", decode: parseShadows },
  { field: "textShadow", decode: parseShadows },
  { field: "filter", decode: (css) => parseBlurs(css, layerBlurFromCssPx) },
  { field: "backdropFilter", decode: (css) => parseBlurs(css, backgroundBlurFromCssPx) },
];

export function parseCssEffects(fx: WriteCssEffects): WriteEffect[] {
  const out: WriteEffect[] = [];
  for (const { field, decode } of EFFECT_FIELDS) {
    const css = fx[field];
    if (css) out.push(...decode(css));
  }
  return out;
}

// box-shadow: `[inset] <x>px <y>px <blur>px [<spread>px] <color>`, comma-separated for many.
function parseShadows(css: string): WriteEffect[] {
  return splitTopLevel(css, ",").map((part) => parseShadow(part.trim()));
}

function parseShadow(s: string): WriteEffect {
  // Whitespace tokens at paren depth 0, so an rgba() color stays one token. Lengths lead; whatever
  // remains after the leading `Npx` run is the color.
  const tokens = splitTopLevel(s, " ").map((t) => t.trim()).filter((t) => t.length);
  const inner = tokens[0] === "inset";
  if (inner) tokens.shift();
  const lengths: number[] = [];
  // A unitless non-zero number is not a length, so it falls through to the color and fails there by
  // name rather than being read as px.
  for (let px = parseCssPxLength(tokens[0] ?? ""); px !== undefined; px = parseCssPxLength(tokens[0] ?? "")) {
    lengths.push(px);
    tokens.shift();
  }
  if (lengths.length < 2) throw badEffect(s, "box-shadow needs at least <x>px <y>px");
  // No color token -> CSS `currentColor`, which we can't resolve here. Reject rather than silently
  // substitute a translucent black (a silent-wrong divergence per ADR-0003) — name the fix in the error.
  if (!tokens.length) throw badEffect(s, 'box-shadow needs an explicit color — CSS `currentColor` is not available here (e.g. "0px 4px 8px rgba(0,0,0,0.25)")');
  const color = parseColor(tokens.join(" "));
  return shadow({
    inner,
    color,
    x: lengths[0],
    y: lengths[1],
    radius: lengths.length > 2 ? lengths[2] : 0, // 1:1 with the Figma radius
    spread: lengths.length > 3 ? lengths[3] : 0,
  });
}

// filter / backdrop-filter: one or more `blur(Npx)`. The build() compiler applies the ×2 CSS->Figma
// factor (see effects.ts), so it is NOT applied here. Any other function (drop-shadow(), …) throws.
function parseBlurs(css: string, build: (cssPx: number) => WriteEffect): WriteEffect[] {
  const fns = splitTopLevel(css.trim(), " ").map((t) => t.trim()).filter((t) => t.length);
  if (!fns.length) throw badEffect(css, "expected blur(Npx)");
  return fns.map((fn) => {
    const radius = parseCssPxLength(/^blur\((.*)\)$/i.exec(fn)?.[1].trim() ?? "");
    if (radius === undefined || radius < 0) throw badEffect(css, "only blur(Npx) is supported (got '" + fn + "')");
    return build(radius);
  });
}

function badEffect(s: string, why: string): FlcmError {
  return new FlcmError("authoring", 'cannot parse effect "' + s + '" — ' + why + ".");
}

// ---- Scalar metric coercions (author may pass a number or a CSS string) ----

// A px-or-number leaf -> number. A metric outside the subset fails loud, naming the value.
export function length(v: number | string): number {
  if (typeof v === "number") return v;
  const px = parseCssPxLength(String(v).trim());
  if (px === undefined) throw new FlcmError("authoring", 'expected a number or "Npx" (e.g. 24 or "24px"), got ' + JSON.stringify(v) + " — em/%/rem are not coerced, and a bare number other than 0 needs px.");
  return px;
}

// Each part of a shorthand rides `length`, which doesn't know the word it reads, so its refusal is
// located here.
function lengthsAt(parts: string[], field: string): number[] {
  try {
    return parts.map((p) => length(p));
  } catch (cause) { throw locateFailure(cause, { path: field }); }
}

// A CSS 1–4 value box shorthand ("12px" | "12px 16px" | "12px 16px 8px" | "12px 16px 8px 4px") -> typed
// Edges, following CSS's own fill-in rules. The READ shape spells padding and a per-side strokeWidth this
// way (one string, per core/utils generateCSSShorthand), so this decode is what lets both re-author.
// Each value rides `length`, so a
// non-px unit fails loud there rather than coercing to wrong pixels.
export function boxShorthand(value: string, field: string): Edges {
  const parts = String(value).trim().split(/\s+/).filter((p) => p.length);
  if (!parts.length || parts.length > 4) {
    throw new FlcmError("authoring", 'must be a CSS box shorthand of 1–4 values (e.g. "12px" or "12px 16px") — got ' + JSON.stringify(value) + ".", { path: field });
  }
  const n = lengthsAt(parts, field);
  const top = n[0];
  const right = n.length > 1 ? n[1] : top;
  return { top, right, bottom: n.length > 2 ? n[2] : top, left: n.length > 3 ? n[3] : right };
}

// A CSS `border-radius` leaf (a number, "Npx", or a 1–4 value shorthand) -> the four corners, following
// CSS's own fill-in rules: 1 = every corner; 2 = TL/BR then TR/BL; 3 = TL, TR/BL, BR; 4 = TL, TR, BR, BL,
// clockwise from the top-left. That 4-value order IS Figma's per-corner order, so the mapping is
// positional. The READ shape spells a mixed-corner node exactly this way ("8px 8px 0px 0px", per
// simplify.ts's rectangleCornerRadii branch), so this decode is what lets a `get` result re-author.
// Each value rides `length`, so a non-px unit fails loud there rather than coercing to wrong pixels.
export function cornerRadii(value: number | string, field: string): CornerRadii {
  if (typeof value === "number") return { topLeft: value, topRight: value, bottomRight: value, bottomLeft: value };
  const raw = String(value).trim();
  // Negative space: Figma corners are circular — there is no vertical corner radius to carry the
  // second half of an elliptical `x / y` shorthand, so it rejects instead of silently dropping it.
  if (raw.indexOf("/") !== -1) {
    throw new FlcmError("authoring",
      "got " + JSON.stringify(value) +
        ' — Figma corners are circular, so the elliptical "horizontal / vertical" border-radius form has no equivalent. Give one radius per corner.',
      { path: field },
    );
  }
  const parts = raw.split(/\s+/).filter((p) => p.length);
  if (!parts.length || parts.length > 4) {
    throw new FlcmError("authoring",
      'must be a number, "Npx", or a CSS border-radius shorthand of 1–4 values (e.g. "8px 8px 0px 0px") — got ' +
        JSON.stringify(value) + ".",
      { path: field },
    );
  }
  const n = lengthsAt(parts, field);
  const topLeft = n[0];
  const topRight = n.length > 1 ? n[1] : topLeft;
  return { topLeft, topRight, bottomRight: n.length > 2 ? n[2] : topLeft, bottomLeft: n.length > 3 ? n[3] : topRight };
}

// A "N%" size/position leaf. Percent has no CSS→Figma string parse (it resolves against the parent at
// render, not here at the boundary), so this is just the strict reader: `isPercent` branches a percent
// string from a number/`"fill"`/`"hug"` in the sugar, and `percent` extracts its numeric value. Strict
// like `length` — a bare number, `"50 %"`, or `"50%%"` is not a percent — so a typo fails loud upstream
// rather than resolving to a wrong fraction.
const PERCENT_RE = /^(-?\d+(\.\d+)?)%$/;
export function isPercent(v: unknown): v is string {
  return typeof v === "string" && PERCENT_RE.test(v.trim());
}
export function percent(v: string): number {
  const m = PERCENT_RE.exec(String(v).trim());
  if (!m) throw new FlcmError("authoring", 'expected a percent like "50%", got ' + JSON.stringify(v) + ".");
  return parseFloat(m[1]);
}

// A strict "<number><unit>" reader for the font-relative metrics. Rejects parseFloat's leniency that
// would otherwise pass "1.5rem" as 1.5em, "5 0%" as 50%, or "12foo%" as 12 — each a silent-wrong metric.
function unitValue(s: string, unit: "em" | "%", what: string): number {
  const m = new RegExp("^(-?\\d+(\\.\\d+)?)" + unit + "$").exec(s);
  if (!m) throw new FlcmError("authoring", "bad " + what + " " + JSON.stringify(s) + ' — expected e.g. "1.5em" or "150%".');
  return parseFloat(m[1]);
}

// lineHeight CSS leaf -> the plugin's LineHeight. Read emits "24px" (PIXELS), "1.5em" (-> PERCENT), or
// omits it (AUTO). A bare number is taken as px. Out-of-subset units throw rather than zeroing the metric.
export function lineHeight(v: number | string): WriteLineHeight {
  if (typeof v === "number") return { value: v, unit: "PIXELS" };
  const s = String(v).trim().toLowerCase();
  if (s === "" || s === "auto" || s === "normal") return { unit: "AUTO" };
  if (s.slice(-2) === "em") return { value: unitValue(s, "em", "lineHeight") * 100, unit: "PERCENT" };
  if (s.slice(-1) === "%") return { value: unitValue(s, "%", "lineHeight"), unit: "PERCENT" };
  return { value: length(s), unit: "PIXELS" };
}

// letterSpacing CSS leaf -> the plugin's LetterSpacing. Read emits a font-size-relative "0.05em"
// (-> PERCENT, em*100); "2px" and bare numbers are PIXELS.
export function letterSpacing(v: number | string): WriteLetterSpacing {
  if (typeof v === "number") return { value: v, unit: "PIXELS" };
  const s = String(v).trim().toLowerCase();
  if (s.slice(-2) === "em") return { value: unitValue(s, "em", "letterSpacing") * 100, unit: "PERCENT" };
  if (s.slice(-1) === "%") return { value: unitValue(s, "%", "letterSpacing"), unit: "PERCENT" };
  return { value: length(s), unit: "PIXELS" };
}

// Split a CSS list on a separator at PAREN DEPTH 0, so commas inside rgba()/gradient stops don't split a
// shadow list or a stop list mid-color.
function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let buf = "";
  for (const ch of input) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === sep && depth === 0) { out.push(buf); buf = ""; continue; }
    buf += ch;
  }
  if (buf.trim().length) out.push(buf);
  return out;
}
