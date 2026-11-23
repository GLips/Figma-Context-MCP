import { brandCssValue, type CssBranded } from "./brand.js";
import { CssValueError } from "./errors.js";
import { parseCssComponentValues } from "./lexer.js";

/** A font weight, 1–1000 as CSS bounds it. A family snaps it to the nearest style it has. */
export type CssFontWeight = CssBranded<"CssFontWeight", number>;

// CSS names two weights (normal, bold); the rest are the style names type foundries and Figma use,
// which an author reaches for just as often. Names are compared lowercased with spaces and hyphens
// dropped, so "Semi Bold" and "semi-bold" are "semibold".
const CANONICAL_FONT_WEIGHTS = {
  thin: 100,
  extralight: 200,
  light: 300,
  normal: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900,
} as const;
type CanonicalFontWeightName = keyof typeof CANONICAL_FONT_WEIGHTS;

// Other foundries' names for the same weights, read but never documented as the spelling.
const FONT_WEIGHT_SYNONYMS: Readonly<Record<string, CanonicalFontWeightName>> = {
  hairline: "thin",
  ultralight: "extralight",
  regular: "normal",
  book: "normal",
  demibold: "semibold",
  ultrabold: "extrabold",
  heavy: "black",
};

/** The weight names the docs teach, lightest first. */
export const CSS_FONT_WEIGHT_NAMES = Object.keys(
  CANONICAL_FONT_WEIGHTS,
) as readonly CanonicalFontWeightName[];

const FONT_WEIGHT_BY_NAME: Readonly<Record<string, number>> = {
  ...CANONICAL_FONT_WEIGHTS,
  ...Object.fromEntries(
    Object.entries(FONT_WEIGHT_SYNONYMS).map(([name, canonical]) => [
      name,
      CANONICAL_FONT_WEIGHTS[canonical],
    ]),
  ),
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
