/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// css — the CSS this preamble still reads by hand: effect strings (shadows, blurs) and lengths, each
// until its core codec lands (fig-188 S2 effects, S3 lengths). Colours, gradients and blend keywords
// are the core codec's (paint-input.ts routes to it). Each parser FAILS LOUD outside its documented
// subset rather than emitting silently-wrong pixels.

import { WriteEffect, WriteLineHeight, WriteLetterSpacing, Edges, CornerRadii, WriteCssEffects } from "./ir.js";
import { shadow, layerBlurFromCssPx, backgroundBlurFromCssPx } from "./effects.js";
import { FlcmError, locateFailure } from "./flcm-error.js";
import { parseCssColor, parseCssPxLength } from "@framelink/core";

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
  const color = parseCssColor(tokens.join(" "));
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
