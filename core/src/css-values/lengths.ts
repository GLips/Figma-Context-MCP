import { brandCssPxLength, brandCssValue, type CssBranded, type CssPxLength } from "./brand.js";
import { CssValueError } from "./errors.js";
import { dispatchByKind, type KindHandlerTable } from "./handler-table.js";
import { parseCssComponentValues, type CssComponentValue } from "./lexer.js";
import { formatCssNumber } from "./number.js";

/**
 * Every length an flcm word takes, read and printed. One grammar: a CSS length in the units the
 * word allows, a unitless 0 wherever px is allowed (the one length CSS lets an author write without
 * a unit), and, for a word that takes a JS value rather than only text, a bare JS number meaning px.
 * Nothing is coerced: `8em` where only px is meaningful is refused, never read as 8px.
 */

/** A single length as written, before any box or font size gives it pixels. */
type CssLengthValue =
  | { readonly kind: "px"; readonly value: number }
  | { readonly kind: "em"; readonly value: number }
  | { readonly kind: "percent"; readonly value: number };
export type CssLengthKind = CssLengthValue["kind"];
export type CssLength<K extends CssLengthKind = CssLengthKind> = CssBranded<
  "CssLength",
  Extract<CssLengthValue, { readonly kind: K }>
>;

const LENGTH_FORM: Readonly<Record<CssLengthKind, string>> = {
  px: '"Npx"',
  em: '"Nem"',
  percent: '"N%"',
};

function lengthForms(
  kinds: readonly CssLengthKind[],
  jsNumber: boolean,
  extraForms: readonly string[] = [],
): string {
  const forms = [
    ...(jsNumber ? ["a number"] : []),
    ...kinds.map((kind) => LENGTH_FORM[kind]),
    ...extraForms,
  ];
  return forms.length > 1
    ? `${forms.slice(0, -1).join(", ")} or ${forms[forms.length - 1]}`
    : forms[0];
}

function makeCssLength(kind: CssLengthKind, value: number): CssLength {
  return brandCssValue("CssLength", { kind, value });
}

// A bare number inside text other than 0 is the commonest slip ("12" for "12px"), so its refusal
// says what it needs rather than only listing forms.
function refuseLength(
  text: string,
  value: CssComponentValue,
  kinds: readonly CssLengthKind[],
  jsNumber: boolean,
  extraForms: readonly string[] = [],
): CssValueError {
  const forms = lengthForms(kinds, jsNumber, extraForms);
  const hint =
    value.kind === "number" && kinds.includes("px")
      ? " — a bare number in a string other than 0 needs px"
      : "";
  return new CssValueError(text, value.offset, forms + hint);
}

// The one place a length narrows to the kinds asked for: each branch checks its kind is one.
function readCssLength<K extends CssLengthKind>(
  text: string,
  value: CssComponentValue,
  kinds: readonly K[],
  jsNumber = false,
  extraForms: readonly string[] = [],
): CssLength<K> {
  const allowed: readonly CssLengthKind[] = kinds;
  const read = (): CssLength | undefined => {
    if (value.kind === "dimension" && (value.unit === "px" || value.unit === "em"))
      return allowed.includes(value.unit) ? makeCssLength(value.unit, value.value) : undefined;
    if (value.kind === "percentage" && allowed.includes("percent"))
      return makeCssLength("percent", value.value);
    if (value.kind === "number" && value.value === 0 && allowed.includes("px"))
      return makeCssLength("px", 0);
    return undefined;
  };
  const length = read();
  if (!length) throw refuseLength(text, value, kinds, jsNumber, extraForms);
  return length as CssLength<K>;
}

function onlyValue(text: string, expected: string): CssComponentValue {
  const values = parseCssComponentValues(text);
  if (values.length !== 1) throw new CssValueError(text, values[1]?.offset ?? 0, expected);
  return values[0];
}

/** One length, alone, in one of `kinds`. */
export function parseCssLength<K extends CssLengthKind>(
  text: unknown,
  kinds: readonly K[],
): CssLength<K> {
  const forms = lengthForms(kinds, false);
  if (typeof text !== "string") throw CssValueError.notText(text, forms);
  return readCssLength(text, onlyValue(text, forms), kinds);
}

/**
 * A length word's value as an author writes it: a JS number is px, as every flcm number is, and
 * text is one CSS length in `kinds`. A word that also takes keywords (`"fill"`, a variable) checks
 * them first and names them in `extraForms`, so a refusal lists everything the word takes.
 */
export function parseCssLengthInput<K extends CssLengthKind>(
  value: unknown,
  kinds: readonly K[],
  extraForms: readonly string[] = [],
): CssLength<K | "px"> {
  if (typeof value === "number" && Number.isFinite(value))
    return makeCssLength("px", value) as CssLength<"px">;
  const forms = lengthForms(kinds, true, extraForms);
  if (typeof value !== "string") throw CssValueError.notText(value, forms);
  return readCssLength<K | "px">(value, onlyValue(value, forms), kinds, true, extraForms);
}

/** A px word's value: a number, or one `Npx` (or unitless 0) in text. */
export function parseCssPxInput(value: unknown): CssPxLength {
  return brandCssPxLength(parseCssLengthInput(value, ["px"]).value);
}

/** A px length, printed: `24px`, `0.5px`, `0px`. */
export function printCssPx(px: number): string {
  return `${formatCssNumber(px)}px`;
}

// ---- 1–4 value shorthands: padding, a per-side border width, border-radius ----

/** Four sides, top first and clockwise, as CSS's box shorthands order them. */
interface CssSides<T> {
  readonly top: T;
  readonly right: T;
  readonly bottom: T;
  readonly left: T;
}
export type CssBoxSides = CssBranded<"CssBoxSides", CssSides<CssPxLength>>;

/** Four corners, clockwise from the top-left: border-radius's order, and Figma's. */
interface CssCorners<T> {
  readonly topLeft: T;
  readonly topRight: T;
  readonly bottomRight: T;
  readonly bottomLeft: T;
}
export type CssCornerRadii = CssBranded<"CssCornerRadii", CssCorners<CssPxLength>>;

const SHORTHAND_FORMS = '1–4 px lengths, e.g. "12px" or "12px 16px"';

// CSS's fill-in rule for every 1–4 value shorthand: a missing right copies top, bottom copies top,
// left copies right.
function readFourPx(text: string, expected: string): CssSides<CssPxLength> {
  const values = parseCssComponentValues(text);
  if (!values.length || values.length > 4)
    throw new CssValueError(text, values[4]?.offset ?? 0, expected);
  const [top, right = top, bottom = top, left = right] = values.map((value) =>
    brandCssPxLength(readCssLength(text, value, ["px"]).value),
  );
  return { top, right, bottom, left };
}

/** A box shorthand (`padding`, a per-side `strokeWidth`): 1–4 px lengths in CSS order. */
export function parseCssBoxShorthand(text: unknown): CssBoxSides {
  if (typeof text !== "string") throw CssValueError.notText(text, SHORTHAND_FORMS);
  return brandCssValue("CssBoxSides", readFourPx(text, SHORTHAND_FORMS));
}

/**
 * A `border-radius`: a JS number for every corner, or 1–4 px lengths in CSS order. The elliptical
 * `h / v` form is refused by name: Figma corners are circular, with no vertical radius to carry it.
 */
export function parseCssBorderRadius(value: unknown): CssCornerRadii {
  const forms = 'a number, "Npx", or 1–4 px lengths, e.g. "8px 8px 0px 0px"';
  if (typeof value === "number" && Number.isFinite(value)) {
    const r = brandCssPxLength(value);
    return brandCssValue("CssCornerRadii", {
      topLeft: r,
      topRight: r,
      bottomRight: r,
      bottomLeft: r,
    });
  }
  if (typeof value !== "string") throw CssValueError.notText(value, forms);
  const slash = parseCssComponentValues(value).find((v) => v.kind === "delim" && v.value === "/");
  if (slash) {
    throw new CssValueError(
      value,
      slash.offset,
      "one radius per corner",
      `got ${JSON.stringify(value)} — Figma corners are circular, so the elliptical "horizontal / vertical" border-radius form has no equivalent. Give one radius per corner.`,
    );
  }
  const sides = readFourPx(value, forms);
  return brandCssValue("CssCornerRadii", {
    topLeft: sides.top,
    topRight: sides.right,
    bottomRight: sides.bottom,
    bottomLeft: sides.left,
  });
}

/** A producer's four px sides, as the box shorthand printer takes them. */
export function cssBoxSidesFromSnapshot(sides: CssSides<number>): CssBoxSides {
  const { top, right, bottom, left } = sides;
  return brandCssValue("CssBoxSides", {
    top: brandCssPxLength(top),
    right: brandCssPxLength(right),
    bottom: brandCssPxLength(bottom),
    left: brandCssPxLength(left),
  });
}

/** A producer's four px corner radii, as the border-radius printer takes them. */
export function cssCornerRadiiFromSnapshot(corners: CssCorners<number>): CssCornerRadii {
  const { topLeft, topRight, bottomRight, bottomLeft } = corners;
  return brandCssValue("CssCornerRadii", {
    topLeft: brandCssPxLength(topLeft),
    topRight: brandCssPxLength(topRight),
    bottomRight: brandCssPxLength(bottomRight),
    bottomLeft: brandCssPxLength(bottomLeft),
  });
}

/**
 * Four sides as the shortest CSS shorthand that means them: one value when all agree, then two,
 * then three. Each side rounds first, so sides that differ only below print precision collapse.
 */
export function printCssBoxShorthand(sides: CssBoxSides): string {
  const [top, right, bottom, left] = [sides.top, sides.right, sides.bottom, sides.left].map(
    printCssPx,
  );
  if (left !== right) return `${top} ${right} ${bottom} ${left}`;
  if (bottom !== top) return `${top} ${right} ${bottom}`;
  if (right !== top) return `${top} ${right}`;
  return top;
}

/** Four corners as border-radius's shortest shorthand, by the box shorthand's rule. */
export function printCssBorderRadius(corners: CssCornerRadii): string {
  return printCssBoxShorthand(
    brandCssValue("CssBoxSides", {
      top: corners.topLeft,
      right: corners.topRight,
      bottom: corners.bottomRight,
      left: corners.bottomLeft,
    }),
  );
}

// ---- gap ----

/** A gap: CSS's `row-gap column-gap`, one px value meaning both. */
export type CssGap = CssBranded<
  "CssGap",
  { readonly row: CssPxLength; readonly column: CssPxLength }
>;

/** A `gap`: a number, or one or two px lengths (`row column`). */
export function parseCssGap(value: unknown): CssGap {
  const forms = 'a number, "Npx", or "row-gap column-gap" in px';
  if (typeof value === "number" && Number.isFinite(value)) {
    const px = brandCssPxLength(value);
    return brandCssValue("CssGap", { row: px, column: px });
  }
  if (typeof value !== "string") throw CssValueError.notText(value, forms);
  const values = parseCssComponentValues(value);
  if (!values.length || values.length > 2)
    throw new CssValueError(value, values[2]?.offset ?? 0, forms);
  const [row, column = row] = values.map((v) =>
    brandCssPxLength(readCssLength(value, v, ["px"]).value),
  );
  return brandCssValue("CssGap", { row, column });
}

/** A producer's row and column gaps in px, as the gap printer takes them. */
export function cssGapFromSnapshot(row: number, column: number): CssGap {
  return brandCssValue("CssGap", { row: brandCssPxLength(row), column: brandCssPxLength(column) });
}

/** A gap, printed: one value when both axes agree at print precision. */
export function printCssGap(gap: CssGap): string {
  const row = printCssPx(gap.row);
  const column = printCssPx(gap.column);
  return row === column ? row : `${row} ${column}`;
}

// ---- line-height ----

type CssLineHeightValue =
  | { readonly kind: "normal" }
  | { readonly kind: "px"; readonly px: number }
  /** CSS's unitless number: a multiple of the font size. Figma's PERCENT is 100× it. */
  | { readonly kind: "multiplier"; readonly multiplier: number };
export type CssLineHeight = CssBranded<"CssLineHeight", CssLineHeightValue>;

const LINE_HEIGHT_FORMS = 'a number (px), "Npx", a multiplier like "1.5", "Nem", "N%" or "normal"';

function makeCssLineHeight(value: CssLineHeightValue): CssLineHeight {
  return brandCssValue("CssLineHeight", value);
}

/**
 * A `lineHeight`. Text means what CSS means by it: `"1.5"`, `"1.5em"` and `"150%"` are one
 * multiplier of the font size, `"24px"` is px, `"normal"` the font's own. A JS number is px, as
 * every flcm number is, which is NOT what CSS's unitless number means; that is why `1.5` and
 * `"1.5"` differ. Negative values are refused, as CSS refuses them.
 */
export function parseCssLineHeight(value: unknown): CssLineHeight {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0)
    return makeCssLineHeight({ kind: "px", px: value });
  if (typeof value !== "string") throw CssValueError.notText(value, LINE_HEIGHT_FORMS);
  const token = onlyValue(value, LINE_HEIGHT_FORMS);
  if (token.kind === "ident" && token.keyword === "normal")
    return makeCssLineHeight({ kind: "normal" });
  if (token.kind === "ident" && token.keyword === "auto") {
    throw new CssValueError(
      value,
      token.offset,
      '"normal", the CSS spelling of the font\'s own line height',
    );
  }
  if (
    (token.kind === "number" || token.kind === "dimension" || token.kind === "percentage") &&
    token.value < 0
  )
    throw new CssValueError(value, token.offset, "a line height of 0 or more");
  if (token.kind === "number")
    return makeCssLineHeight({ kind: "multiplier", multiplier: token.value });
  const length = readCssLength(value, token, ["px", "em", "percent"]);
  return dispatchByKind(LINE_HEIGHT_FROM_LENGTH, length);
}

const LINE_HEIGHT_FROM_LENGTH: KindHandlerTable<
  CssLength<"px" | "em" | "percent">,
  [],
  CssLineHeight
> = {
  px: ({ value }) => makeCssLineHeight({ kind: "px", px: value }),
  em: ({ value }) => makeCssLineHeight({ kind: "multiplier", multiplier: value }),
  percent: ({ value }) => makeCssLineHeight({ kind: "multiplier", multiplier: value / 100 }),
};

const LINE_HEIGHT_PRINTERS: KindHandlerTable<CssLineHeight, [], string> = {
  normal: () => "normal",
  px: ({ px }) => printCssPx(px),
  // 4 places: Figma keeps a percent to 0.01, which is 0.0001 of a multiplier.
  multiplier: ({ multiplier }) => formatCssNumber(multiplier, 4),
};

/** A line height in its one printed spelling: `"normal"`, `"24px"`, or a multiplier like `"1.5"`. */
export function printCssLineHeight(lineHeight: CssLineHeight): string {
  return dispatchByKind(LINE_HEIGHT_PRINTERS, lineHeight);
}

/**
 * A producer's line height. `PIXELS` and `FONT_SIZE_%` keep the unit the designer chose;
 * `INTRINSIC_%` is the font's own (normal), whatever px it happens to compute to. A source with
 * no unit (older REST) falls back to its computed px over the font size, as a multiplier.
 */
export function cssLineHeightFromSnapshot(
  source: {
    readonly lineHeightUnit?: string;
    readonly lineHeightPx?: number;
    readonly lineHeightPercentFontSize?: number;
  },
  fontSize: number | undefined,
): CssLineHeight | undefined {
  const { lineHeightUnit, lineHeightPx, lineHeightPercentFontSize } = source;
  if (lineHeightUnit === "INTRINSIC_%") return makeCssLineHeight({ kind: "normal" });
  if (lineHeightUnit === "PIXELS" && lineHeightPx !== undefined)
    return makeCssLineHeight({ kind: "px", px: lineHeightPx });
  if (lineHeightUnit === "FONT_SIZE_%" && lineHeightPercentFontSize !== undefined)
    return makeCssLineHeight({ kind: "multiplier", multiplier: lineHeightPercentFontSize / 100 });
  if (lineHeightPx && fontSize)
    return makeCssLineHeight({ kind: "multiplier", multiplier: lineHeightPx / fontSize });
  return undefined;
}

// ---- letter-spacing ----

type CssLetterSpacingValue =
  | { readonly kind: "px"; readonly px: number }
  /** A fraction of the font size. Figma's PERCENT is 100× it. */
  | { readonly kind: "em"; readonly em: number };
export type CssLetterSpacing = CssBranded<"CssLetterSpacing", CssLetterSpacingValue>;

const LETTER_SPACING_FORMS = 'a number (px), "Npx", "Nem", "N%" or "normal"';

function makeCssLetterSpacing(value: CssLetterSpacingValue): CssLetterSpacing {
  return brandCssValue("CssLetterSpacing", value);
}

/** A `letterSpacing`: a JS number or `Npx` is px; `Nem`, and `N%` of the font size, are em. */
export function parseCssLetterSpacing(value: unknown): CssLetterSpacing {
  if (typeof value === "number" && Number.isFinite(value))
    return makeCssLetterSpacing({ kind: "px", px: value });
  if (typeof value !== "string") throw CssValueError.notText(value, LETTER_SPACING_FORMS);
  const token = onlyValue(value, LETTER_SPACING_FORMS);
  if (token.kind === "ident" && token.keyword === "normal")
    return makeCssLetterSpacing({ kind: "px", px: 0 });
  const length = readCssLength(value, token, ["px", "em", "percent"], true);
  return dispatchByKind(LETTER_SPACING_FROM_LENGTH, length);
}

const LETTER_SPACING_FROM_LENGTH: KindHandlerTable<
  CssLength<"px" | "em" | "percent">,
  [],
  CssLetterSpacing
> = {
  px: ({ value }) => makeCssLetterSpacing({ kind: "px", px: value }),
  em: ({ value }) => makeCssLetterSpacing({ kind: "em", em: value }),
  percent: ({ value }) => makeCssLetterSpacing({ kind: "em", em: value / 100 }),
};

const LETTER_SPACING_PRINTERS: KindHandlerTable<CssLetterSpacing, [], string> = {
  px: ({ px }) => printCssPx(px),
  // 4 places: tracking is O(0.01em), where 2 places would visibly shift it.
  em: ({ em }) => `${formatCssNumber(em, 4)}em`,
};

/** A letter spacing in its printed spelling: em when relative to the font, else px. */
export function printCssLetterSpacing(letterSpacing: CssLetterSpacing): string {
  return dispatchByKind(LETTER_SPACING_PRINTERS, letterSpacing);
}

/**
 * A producer's letter spacing (px) as the read prints it: a fraction of the font size, so it
 * pastes into CSS and scales with the size beside it.
 */
export function cssLetterSpacingFromSnapshot(px: number, fontSize: number): CssLetterSpacing {
  return makeCssLetterSpacing({ kind: "em", em: px / fontSize });
}
