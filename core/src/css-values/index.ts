// The CSS-value codecs' public face. The brand constructors and the lexer stay behind it: only a
// codec in this directory reads CSS text or mints a branded value. Every printer takes a branded
// value: a producer mints one through its codec's `css*FromSnapshot`, never by hand. The one
// exception is `printCssPx`, whose value is a bare number with no shape to get wrong.
export { CssValueError } from "./errors.js";
export type { CssPxLength } from "./brand.js";
export {
  cssBoxSidesFromSnapshot,
  cssCornerRadiiFromSnapshot,
  cssGapFromSnapshot,
  cssLetterSpacingFromSnapshot,
  cssLineHeightFromSnapshot,
  parseCssBorderRadius,
  parseCssBoxShorthand,
  parseCssGap,
  parseCssLength,
  parseCssLengthInput,
  parseCssLetterSpacing,
  parseCssLineHeight,
  parseCssPxInput,
  printCssBorderRadius,
  printCssBoxShorthand,
  printCssGap,
  printCssLetterSpacing,
  printCssLineHeight,
  printCssPx,
} from "./lengths.js";
export type {
  CssBoxSides,
  CssCornerRadii,
  CssGap,
  CssLength,
  CssLengthKind,
  CssLetterSpacing,
  CssLineHeight,
} from "./lengths.js";
export { CSS_FONT_WEIGHT_NAMES, parseCssFontWeight, readCssFontWeightName } from "./font-weight.js";
export type { CssFontWeight } from "./font-weight.js";
export {
  cssGridPlacementFromSnapshot,
  cssGridTrackFromSnapshot,
  parseCssGridPlacement,
  parseCssGridTemplate,
  printCssGridPlacement,
  printCssGridTemplate,
} from "./grid.js";
export type { CssGridPlacement, CssGridTrack } from "./grid.js";
export { resolveNodeCssBox, UNIT_CSS_BOX } from "./box.js";
export type { CssBox } from "./box.js";
export { dispatchByKind } from "./handler-table.js";
export type { KindHandlerTable } from "./handler-table.js";
export { formatCssNumber, roundCssNumber } from "./number.js";
export { CSS_COLOR_FORMS, cssColorFromSnapshot, parseCssColor, printCssColor } from "./color.js";
export type { CssColor } from "./color.js";
export {
  cssBlendModeDeviation,
  cssBlendModeFromFigma,
  FIGMA_BLEND_MODE_BY_CSS_KEYWORD,
  figmaBlendModeFromCss,
  parseCssBlendMode,
} from "./blend.js";
export type { CssBlendMode, FigmaBlendModeName } from "./blend.js";
export { parseCssGradient, printCssGradient } from "./gradient.js";
export type {
  CssColorStop,
  CssConicGradientValue,
  CssGradient,
  CssLengthPercentage,
  CssLinearDirection,
  CssLinearGradientValue,
  CssPosition,
  CssRadialExtent,
  CssRadialGradientValue,
  CssRadialSize,
  CssStopPosition,
} from "./gradient.js";
export {
  areUsableGradientHandles,
  defaultGradientHandles,
  describeGradientHandlesAsCss,
  resolveCssGradientHandles,
} from "./gradient-geometry.js";
export type {
  GradientHandle,
  GradientHandleGeometry,
  GradientHandleStop,
  GradientType,
} from "./gradient-geometry.js";
export {
  CSS_GRADIENT_LEAF_KEYS,
  CSS_SOLID_LEAF_KEYS,
  cssPaintFromNativeAlias,
  cssPaintFromSnapshot,
  parseCssPaint,
  parseCssPaintLeaf,
  printCssPaint,
  resolveCssPaint,
} from "./paint.js";
export type {
  CssGradientPaintValue,
  CssHandleGradientPaintValue,
  CssPaint,
  CssPaintBlendMode,
  CssSolidPaintValue,
  PrintedCssGradientLeaf,
  PrintedCssPaint,
  PrintedCssSolidLeaf,
  ResolvedCssPaint,
} from "./paint.js";
export {
  CSS_EFFECTS_BAG_KEYS,
  cssEffectFromNativeAlias,
  cssEffectFromSnapshot,
  figmaNoiseTypeFromCss,
  parseCssEffectsBag,
  printCssEffectStack,
} from "./effects.js";
export type {
  CssEffect,
  CssEffectsInput,
  CssNoiseType,
  PrintedCssBeyondEffects,
  PrintedCssEffects,
  PrintedCssGlass,
  PrintedCssNoise,
  PrintedCssProgressiveBlur,
  PrintedCssStringEffects,
  PrintedCssTexture,
} from "./effects.js";
export { cssTransitionFromSnapshot, parseCssTransition, printCssTransition } from "./transition.js";
export type { CssTransition } from "./transition.js";
