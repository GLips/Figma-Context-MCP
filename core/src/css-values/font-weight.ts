import { brandCssValue, type CssBranded } from "./brand.js";
import { CssValueError } from "./errors.js";
import { parseCssComponentValues } from "./lexer.js";

/** A font weight, 1–1000 as CSS bounds it. A family snaps it to the nearest style it has. */
export type CssFontWeight = CssBranded<"CssFontWeight", number>;

// CSS names two weights (normal, bold); the rest are the style names type foundries and Figma use,
// which an author reaches for just as often. Keys are compared lowercased with spaces and hyphens
// dropped, so "Semi Bold" and "semi-bold" are "semibold".
const FONT_WEIGHT_BY_NAME: Readonly<Record<string, number>> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  normal: 400,
  regular: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
};

const FONT_WEIGHT_FORMS = 'a number 1–1000, or a weight name ("bold", "semibold", …)';

const nameKey = (name: string) => name.toLowerCase().replace(/[\s-]/g, "");

function makeCssFontWeight(weight: number): CssFontWeight {
  return brandCssValue("CssFontWeight", weight);
}

/** The weight a name means, or undefined for a name that is not a weight (a Figma style's "Italic"). */
export function readCssFontWeightName(name: string): CssFontWeight | undefined {
  const weight = FONT_WEIGHT_BY_NAME[nameKey(name)];
  return weight === undefined ? undefined : makeCssFontWeight(weight);
}

/** A `fontWeight`: a number, a number in text ("600"), or a weight name. */
export function parseCssFontWeight(value: unknown): CssFontWeight {
  if (typeof value === "number") {
    if (Number.isFinite(value) && value >= 1 && value <= 1000) return makeCssFontWeight(value);
    throw CssValueError.notText(value, FONT_WEIGHT_FORMS);
  }
  if (typeof value !== "string") throw CssValueError.notText(value, FONT_WEIGHT_FORMS);
  const named = readCssFontWeightName(value);
  if (named !== undefined) return named;
  const values = parseCssComponentValues(value);
  const [only] = values;
  if (values.length === 1 && only.kind === "number" && only.value >= 1 && only.value <= 1000)
    return makeCssFontWeight(only.value);
  throw new CssValueError(value, values[0]?.offset ?? 0, FONT_WEIGHT_FORMS);
}
