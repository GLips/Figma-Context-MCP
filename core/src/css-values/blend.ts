import { CssValueError } from "./errors.js";

/**
 * CSS mix-blend-mode keyword → Figma BlendMode name, the one spelling node and paint blends share
 * in both directions. Figma's UI calls LINEAR_BURN/LINEAR_DODGE "Plus darker"/"Plus lighter",
 * CSS's own words. PASS_THROUGH (a group compositing as if absent) has no keyword and is absent.
 */
export const FIGMA_BLEND_MODE_BY_CSS_KEYWORD = {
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
} as const;

export type CssBlendMode = keyof typeof FIGMA_BLEND_MODE_BY_CSS_KEYWORD;
export type FigmaBlendModeName = (typeof FIGMA_BLEND_MODE_BY_CSS_KEYWORD)[CssBlendMode];

const CSS_KEYWORD_BY_FIGMA_BLEND_MODE: Readonly<Record<string, CssBlendMode>> = Object.fromEntries(
  Object.entries(FIGMA_BLEND_MODE_BY_CSS_KEYWORD).map(([css, figma]) => [figma, css]),
) as Record<string, CssBlendMode>;

const isCssBlendMode = (keyword: string): keyword is CssBlendMode =>
  Object.prototype.hasOwnProperty.call(FIGMA_BLEND_MODE_BY_CSS_KEYWORD, keyword);

/** An author's blend keyword, case-insensitive as CSS keywords are. */
export function parseCssBlendMode(text: unknown): CssBlendMode {
  const expected =
    "a CSS mix-blend-mode keyword: " +
    Object.keys(FIGMA_BLEND_MODE_BY_CSS_KEYWORD).join(", ") +
    " (Figma's pass-through has no CSS name)";
  if (typeof text !== "string") throw CssValueError.notText(text, expected);
  const keyword = text.trim().toLowerCase();
  if (!isCssBlendMode(keyword)) throw new CssValueError(text, 0, expected);
  return keyword;
}

/** A Figma BlendMode as its CSS keyword; PASS_THROUGH, absent and unknown names have none. */
export function cssBlendModeFromFigma(name: string | undefined): CssBlendMode | undefined {
  return name !== undefined &&
    Object.prototype.hasOwnProperty.call(CSS_KEYWORD_BY_FIGMA_BLEND_MODE, name)
    ? CSS_KEYWORD_BY_FIGMA_BLEND_MODE[name]
    : undefined;
}

/**
 * A Figma BlendMode as the keyword a print or write carries: only a deviation from the default,
 * so NORMAL, PASS_THROUGH, absent and unknown names are all undefined.
 */
export function cssBlendModeDeviation(
  name: string | undefined,
): Exclude<CssBlendMode, "normal"> | undefined {
  const keyword = cssBlendModeFromFigma(name);
  return keyword === "normal" ? undefined : keyword;
}

export function figmaBlendModeFromCss(keyword: CssBlendMode): FigmaBlendModeName {
  return FIGMA_BLEND_MODE_BY_CSS_KEYWORD[keyword];
}
