import { brandCssValue, type CssBranded } from "./brand.js";
import { CssValueError } from "./errors.js";
import { parseCssComponentValues, type CssComponentValue } from "./lexer.js";
import { NAMED_CSS_COLORS } from "./named-colors.js";
import { formatCssNumber } from "./number.js";

/**
 * A colour as Figma stores it: sRGB channels 0..1 and straight (not premultiplied) alpha 0..1.
 * Every notation the codec reads lands here, so oklch()/oklab() are gamut-mapped on the way in.
 */
export type CssColor = CssBranded<
  "CssColor",
  { readonly r: number; readonly g: number; readonly b: number; readonly a: number }
>;

/** What every colour refusal names as the accepted forms. */
export const CSS_COLOR_FORMS =
  "a CSS color: a color name, #hex, rgb(), hsl(), hwb(), oklch() or oklab()";

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);

/** The codec's one colour constructor. Out-of-range channels clamp, as CSS computes them. */
export function makeCssColor(r: number, g: number, b: number, a = 1): CssColor {
  return brandCssValue("CssColor", { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: clamp01(a) });
}

/** One colour, alone, as an author wrote it. */
export function parseCssColor(text: unknown): CssColor {
  if (typeof text !== "string") throw CssValueError.notText(text, "a CSS color");
  const values = parseCssComponentValues(text);
  if (values.length !== 1) {
    throw new CssValueError(text, values.length ? values[1].offset : 0, CSS_COLOR_FORMS);
  }
  return readCssColor(text, values[0]);
}

// A read prints a colour per paint, tens of thousands on a big page: a table spares each channel
// its string building.
const HEX_BYTES = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(16).padStart(2, "0").toUpperCase(),
);

/**
 * The colour printing has one spelling everywhere: `#RRGGBB` when opaque, `rgba(R, G, B, A)`
 * otherwise. Channels are 8-bit, alpha 3 decimals; a name is never printed.
 */
export function printCssColor(color: CssColor): string {
  const r = Math.round(color.r * 255);
  const g = Math.round(color.g * 255);
  const b = Math.round(color.b * 255);
  const alpha = formatCssNumber(color.a, 3);
  if (alpha === "1") return "#" + HEX_BYTES[r] + HEX_BYTES[g] + HEX_BYTES[b];
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * A producer's (or a native alias's) RGBA as a codec colour, with a paint's opacity folded into
 * its alpha. Validated, since a native alias is author input: every channel a finite number.
 */
export function cssColorFromSnapshot(
  color: { readonly r: unknown; readonly g: unknown; readonly b: unknown; readonly a?: unknown },
  opacity = 1,
): CssColor {
  const channel = (value: unknown, name: string) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw CssValueError.notText(value, `a number 0..1 for the color's ${name}`);
    }
    return value;
  };
  const a = color.a === undefined ? 1 : channel(color.a, "a");
  return makeCssColor(
    channel(color.r, "r"),
    channel(color.g, "g"),
    channel(color.b, "b"),
    a * channel(opacity, "opacity"),
  );
}

// ---- reading one component value ----

const CSS_WIDE_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const SYSTEM_COLORS = new Set([
  "accentcolor",
  "accentcolortext",
  "activetext",
  "buttonborder",
  "buttonface",
  "buttontext",
  "canvas",
  "canvastext",
  "field",
  "fieldtext",
  "graytext",
  "highlight",
  "highlighttext",
  "linktext",
  "mark",
  "marktext",
  "selecteditem",
  "selecteditemtext",
  "visitedtext",
]);
const REFUSED_COLOR_FUNCTIONS: Readonly<Record<string, string>> = {
  lab: "lab() is not supported",
  lch: "lch() is not supported",
  color: "color() is not supported",
  "color-mix": "color-mix() is not supported",
  "light-dark": "light-dark() is not supported",
  "device-cmyk": "device-cmyk() is not supported",
};

/** The colour one component value spells, for codecs that read colours inside larger values. */
export function readCssColor(text: string, value: CssComponentValue): CssColor {
  if (value.kind === "ident") return readColorKeyword(text, value);
  if (value.kind === "hash") return readHexColor(text, value);
  if (value.kind === "function") {
    if (Object.prototype.hasOwnProperty.call(COLOR_FUNCTIONS, value.name)) {
      return COLOR_FUNCTIONS[value.name](text, value);
    }
    const refusal = Object.prototype.hasOwnProperty.call(REFUSED_COLOR_FUNCTIONS, value.name)
      ? REFUSED_COLOR_FUNCTIONS[value.name] + "; use "
      : "";
    throw new CssValueError(text, value.offset, refusal + CSS_COLOR_FORMS);
  }
  throw new CssValueError(text, value.offset, CSS_COLOR_FORMS);
}

/** Whether a component value is shaped like a colour (it may still fail to read as one). */
export function looksLikeCssColor(value: CssComponentValue): boolean {
  return value.kind === "ident" || value.kind === "hash" || value.kind === "function";
}

function readColorKeyword(
  text: string,
  value: Extract<CssComponentValue, { kind: "ident" }>,
): CssColor {
  const name = value.keyword;
  if (name === "transparent") return makeCssColor(0, 0, 0, 0);
  if (Object.prototype.hasOwnProperty.call(NAMED_CSS_COLORS, name)) {
    return hexToColor(NAMED_CSS_COLORS[name]);
  }
  const why =
    name === "currentcolor"
      ? "currentColor has no meaning in Figma; use "
      : CSS_WIDE_KEYWORDS.has(name)
        ? `the CSS-wide keyword ${value.value} has nothing to inherit from here; use `
        : SYSTEM_COLORS.has(name)
          ? `the system color ${value.value} is not supported; use `
          : `"${value.value}" is not a color name; use `;
  throw new CssValueError(text, value.offset, why + CSS_COLOR_FORMS);
}

function readHexColor(text: string, value: Extract<CssComponentValue, { kind: "hash" }>): CssColor {
  const hex = value.value;
  const digits = [...hex].every((c) => "0123456789abcdefABCDEF".includes(c));
  if (!digits || ![3, 4, 6, 8].includes(hex.length)) {
    throw new CssValueError(text, value.offset, "#rgb, #rgba, #rrggbb or #rrggbbaa");
  }
  const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
  return hexToColor(full);
}

function hexToColor(hex: string): CssColor {
  const byte = (i: number) => Number("0x" + hex.slice(i, i + 2)) / 255;
  return makeCssColor(byte(0), byte(2), byte(4), hex.length === 8 ? byte(6) : 1);
}

// ---- colour functions ----

type ColorFunction = Extract<CssComponentValue, { kind: "function" }>;
type Channel = CssComponentValue | "none";

/**
 * A colour function's channels and alpha, in either CSS syntax: legacy (`rgb(1, 2, 3, .5)`, commas,
 * no `none`) or modern (`rgb(1 2 3 / 50%)`). Each function says which it allows.
 */
function readColorChannels(
  text: string,
  fn: ColorFunction,
  legacyAllowed: boolean,
): { channels: [Channel, Channel, Channel]; alpha: Channel | undefined } {
  const shape = legacyAllowed
    ? `${fn.name}(a b c / alpha) or ${fn.name}(a, b, c, alpha)`
    : `${fn.name}(a b c / alpha)`;
  const fail = (offset: number): never => {
    throw new CssValueError(text, offset, shape);
  };
  const args = fn.args;
  const end = fn.offset + fn.name.length + 1;
  const asChannel = (value: CssComponentValue): Channel =>
    value.kind === "ident" && value.keyword === "none" ? "none" : value;
  if (args.some((value) => value.kind === "comma")) {
    if (!legacyAllowed) fail(args.find((value) => value.kind === "comma")!.offset);
    const parts: CssComponentValue[] = [];
    for (let i = 0; i < args.length; i++) {
      const value = args[i];
      if (i % 2 === 1) {
        if (value.kind !== "comma") fail(value.offset);
        continue;
      }
      if (value.kind === "comma" || (value.kind === "ident" && value.keyword === "none")) {
        fail(value.offset);
      }
      parts.push(value);
    }
    if (args.length % 2 === 0 || parts.length < 3 || parts.length > 4) {
      fail(args.length ? args[args.length - 1].offset : end);
    }
    return { channels: [parts[0], parts[1], parts[2]], alpha: parts[3] };
  }
  const slash = args.findIndex((value) => value.kind === "delim" && value.value === "/");
  const channels = slash === -1 ? args : args.slice(0, slash);
  if (channels.length !== 3) fail(channels[3]?.offset ?? args[slash]?.offset ?? end);
  if (slash !== -1 && args.length !== slash + 2)
    fail(args[slash + 2]?.offset ?? args[slash].offset);
  return {
    channels: [asChannel(channels[0]), asChannel(channels[1]), asChannel(channels[2])],
    alpha: slash === -1 ? undefined : asChannel(args[slash + 1]),
  };
}

/** A number, or a percentage scaled so 100% is `percentScale`; `none` is 0. */
function readNumberOrPercent(
  text: string,
  channel: Channel,
  percentScale: number,
  expected: string,
): number {
  if (channel === "none") return 0;
  if (channel.kind === "number") return channel.value;
  if (channel.kind === "percentage") return (channel.value / 100) * percentScale;
  throw new CssValueError(text, channel.offset, expected);
}

const HUE_UNIT_DEGREES: Readonly<Record<string, number>> = {
  deg: 1,
  grad: 0.9,
  rad: 180 / Math.PI,
  turn: 360,
};

/** An angle in degrees: a number, or deg/grad/rad/turn. Shared with the gradient codec. */
export function readCssAngleDegrees(value: CssComponentValue): number | undefined {
  if (value.kind === "number") return value.value;
  if (
    value.kind === "dimension" &&
    Object.prototype.hasOwnProperty.call(HUE_UNIT_DEGREES, value.unit)
  ) {
    return value.value * HUE_UNIT_DEGREES[value.unit];
  }
  return undefined;
}

function readHue(text: string, channel: Channel): number {
  if (channel === "none") return 0;
  const degrees = readCssAngleDegrees(channel);
  if (degrees === undefined)
    throw new CssValueError(text, channel.offset, "a hue: a number or an angle");
  return ((degrees % 360) + 360) % 360;
}

function readAlpha(text: string, alpha: Channel | undefined): number {
  return alpha === undefined
    ? 1
    : readNumberOrPercent(text, alpha, 1, "an alpha: a number 0..1 or a percentage");
}

function hslToRgb(hue: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

const COLOR_FUNCTIONS: Readonly<Record<string, (text: string, fn: ColorFunction) => CssColor>> = {
  rgb: readRgb,
  rgba: readRgb,
  hsl: readHsl,
  hsla: readHsl,
  hwb(text, fn) {
    const { channels, alpha } = readColorChannels(text, fn, false);
    const hue = readHue(text, channels[0]);
    const percent = "a percentage";
    const w = clamp01(readNumberOrPercent(text, channels[1], 100, percent) / 100);
    const b = clamp01(readNumberOrPercent(text, channels[2], 100, percent) / 100);
    if (w + b >= 1) {
      const gray = w / (w + b);
      return makeCssColor(gray, gray, gray, readAlpha(text, alpha));
    }
    const [r, g, bl] = hslToRgb(hue, 1, 0.5).map((c) => c * (1 - w - b) + w);
    return makeCssColor(r, g, bl, readAlpha(text, alpha));
  },
  oklab(text, fn) {
    const { channels, alpha } = readColorChannels(text, fn, false);
    const expected = "a number or a percentage";
    const l = readNumberOrPercent(text, channels[0], 1, expected);
    const a = readNumberOrPercent(text, channels[1], 0.4, expected);
    const b = readNumberOrPercent(text, channels[2], 0.4, expected);
    const c = Math.hypot(a, b);
    const h = (Math.atan2(b, a) * 180) / Math.PI;
    return gamutMapOklchToSrgb(l, c, h, readAlpha(text, alpha));
  },
  oklch(text, fn) {
    const { channels, alpha } = readColorChannels(text, fn, false);
    const expected = "a number or a percentage";
    const l = readNumberOrPercent(text, channels[0], 1, expected);
    const c = Math.max(0, readNumberOrPercent(text, channels[1], 0.4, expected));
    return gamutMapOklchToSrgb(l, c, readHue(text, channels[2]), readAlpha(text, alpha));
  },
};

function readRgb(text: string, fn: ColorFunction): CssColor {
  const { channels, alpha } = readColorChannels(text, fn, true);
  const [r, g, b] = channels.map((channel) =>
    readNumberOrPercent(text, channel, 255, "a channel: a number 0..255 or a percentage"),
  );
  return makeCssColor(r / 255, g / 255, b / 255, readAlpha(text, alpha));
}

function readHsl(text: string, fn: ColorFunction): CssColor {
  const { channels, alpha } = readColorChannels(text, fn, true);
  const hue = readHue(text, channels[0]);
  const percent = "a percentage";
  const s = clamp01(readNumberOrPercent(text, channels[1], 100, percent) / 100);
  const l = clamp01(readNumberOrPercent(text, channels[2], 100, percent) / 100);
  const [r, g, b] = hslToRgb(hue, s, l);
  return makeCssColor(r, g, b, readAlpha(text, alpha));
}

// ---- Oklab/Oklch into sRGB, by the CSS Color 4 gamut-mapping algorithm ----

type Triple = [number, number, number];

function oklabToLinearSrgb([l, a, b]: Triple): Triple {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

function linearSrgbToOklab([r, g, b]: Triple): Triple {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const encodeSrgb = (c: number) => {
  const abs = Math.abs(c);
  const encoded = abs <= 0.0031308 ? 12.92 * abs : 1.055 * abs ** (1 / 2.4) - 0.055;
  return Math.sign(c) * encoded;
};
const decodeSrgb = (c: number) => {
  const abs = Math.abs(c);
  return Math.sign(c) * (abs <= 0.04045 ? abs / 12.92 : ((abs + 0.055) / 1.055) ** 2.4);
};

const oklchToOklab = (l: number, c: number, h: number): Triple => {
  const rad = (h * Math.PI) / 180;
  return [l, c * Math.cos(rad), c * Math.sin(rad)];
};
const oklchToSrgb = (l: number, c: number, h: number): Triple =>
  oklabToLinearSrgb(oklchToOklab(l, c, h)).map(encodeSrgb) as Triple;

const GAMUT_EPSILON = 1e-6;
const inSrgbGamut = (rgb: Triple) =>
  rgb.every((c) => c >= -GAMUT_EPSILON && c <= 1 + GAMUT_EPSILON);
const clipSrgb = (rgb: Triple) => rgb.map(clamp01) as Triple;
const deltaEOK = (a: Triple, b: Triple) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const srgbToOklab = (rgb: Triple) => linearSrgbToOklab(rgb.map(decodeSrgb) as Triple);

/**
 * CSS Color 4 §13.2: reduce chroma by binary search until the clipped colour is within a just
 * noticeable difference (deltaEOK 0.02) of the unclipped one.
 */
function gamutMapOklchToSrgb(l: number, c: number, h: number, alpha: number): CssColor {
  const done = ([r, g, b]: Triple) => makeCssColor(r, g, b, alpha);
  if (l >= 1) return done([1, 1, 1]);
  if (l <= 0) return done([0, 0, 0]);
  const origin = oklchToSrgb(l, c, h);
  if (inSrgbGamut(origin)) return done(origin);
  const JND = 0.02;
  const EPSILON = 0.0001;
  let clipped = clipSrgb(origin);
  if (deltaEOK(srgbToOklab(clipped), oklchToOklab(l, c, h)) < JND) return done(clipped);
  let min = 0;
  let max = c;
  let minInGamut = true;
  while (max - min > EPSILON) {
    const chroma = (min + max) / 2;
    const current = oklchToSrgb(l, chroma, h);
    if (minInGamut && inSrgbGamut(current)) {
      min = chroma;
      continue;
    }
    clipped = clipSrgb(current);
    const error = deltaEOK(srgbToOklab(clipped), oklchToOklab(l, chroma, h));
    if (error < JND) {
      if (JND - error < EPSILON) return done(clipped);
      minInGamut = false;
      min = chroma;
    } else {
      max = chroma;
    }
  }
  return done(clipped);
}
