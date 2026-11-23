import { describe, expect, it } from "vitest";
import {
  cssBoxSidesFromSnapshot,
  cssLineHeightFromSnapshot,
  CssValueError,
  parseCssBorderRadius,
  parseCssBoxShorthand,
  parseCssFontWeight,
  parseCssGap,
  parseCssGridPlacement,
  parseCssGridTemplate,
  parseCssLetterSpacing,
  parseCssLineHeight,
  parseCssPxInput,
  printCssBorderRadius,
  printCssBoxShorthand,
  printCssGap,
  printCssGridPlacement,
  printCssGridTemplate,
  printCssLetterSpacing,
  printCssLineHeight,
} from "../../src/css-values/index.js";

function refusal(read: () => unknown): CssValueError {
  try {
    read();
  } catch (error) {
    if (error instanceof CssValueError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("the length codec", () => {
  it("takes a px word as a number or Npx, and never coerces another unit or a bare number in text", () => {
    expect(["24px", "-4px", "0.5px", "0", "-0.0"].map(parseCssPxInput)).toEqual([
      24, -4, 0.5, 0, 0,
    ]);
    expect(parseCssPxInput(24)).toBe(24);
    for (const bad of ["8em", "50%", "12foo", "px", "", Infinity]) {
      expect(refusal(() => parseCssPxInput(bad)).expected, String(bad)).toMatch(
        /a number or "Npx"/,
      );
    }
    expect(refusal(() => parseCssPxInput("24")).expected).toMatch(/other than 0 needs px/);
  });

  it("fills a 1–4 value shorthand by CSS's rule and prints the shortest one back", () => {
    const shorthands = ["12px", "12px 16px", "12px 16px 8px", "12px 16px 8px 4px", "0px 48px"];
    for (const text of shorthands)
      expect(printCssBoxShorthand(parseCssBoxShorthand(text)), text).toBe(text);
    expect({ ...parseCssBoxShorthand("0 48px 8px") }).toEqual({
      top: 0,
      right: 48,
      bottom: 8,
      left: 48,
    });
    expect(
      printCssBoxShorthand(cssBoxSidesFromSnapshot({ top: 4, right: 4, bottom: 4, left: 4.001 })),
    ).toBe("4px");
    expect(refusal(() => parseCssBoxShorthand("1px 2px 3px 4px 5px")).offset).toBe(16);
    expect(refusal(() => parseCssBoxShorthand("12 48px")).expected).toMatch(/needs px/);
  });

  it("reads border-radius in Figma's corner order and refuses the elliptical form by name", () => {
    expect({ ...parseCssBorderRadius("8px 8px 0 0") }).toEqual({
      topLeft: 8,
      topRight: 8,
      bottomRight: 0,
      bottomLeft: 0,
    });
    expect({ ...parseCssBorderRadius(6) }).toEqual({
      topLeft: 6,
      topRight: 6,
      bottomRight: 6,
      bottomLeft: 6,
    });
    for (const text of ["8px", "8px 0px", "8px 8px 0px 0px", "8px 4px 2px"])
      expect(printCssBorderRadius(parseCssBorderRadius(text)), text).toBe(text);
    expect(refusal(() => parseCssBorderRadius("8px / 4px")).message).toMatch(/circular/);
  });

  it("reads a gap as one value for both axes or row then column", () => {
    expect({ ...parseCssGap("8px 16px") }).toEqual({ row: 8, column: 16 });
    expect({ ...parseCssGap(8) }).toEqual({ row: 8, column: 8 });
    for (const text of ["8px", "8px 16px", "0px 16px"])
      expect(printCssGap(parseCssGap(text)), text).toBe(text);
    expect(refusal(() => parseCssGap("1px 2px 3px")).offset).toBe(8);
  });

  it("reads line-height as CSS does in text, a JS number as px, and prints one spelling per form", () => {
    const reads: [unknown, string][] = [
      [24, "24px"],
      ["24px", "24px"],
      ["1.5", "1.5"],
      ["1.5em", "1.5"],
      ["150%", "1.5"],
      ["normal", "normal"],
      ["0", "0"],
      [0, "0px"],
    ];
    for (const [input, printed] of reads)
      expect(printCssLineHeight(parseCssLineHeight(input)), String(input)).toBe(printed);
    expect(refusal(() => parseCssLineHeight("auto")).expected).toMatch(/"normal"/);
    for (const bad of ["1.5rem", "12foo%", "-1", "1.5 em"])
      expect(() => parseCssLineHeight(bad), bad).toThrow(CssValueError);
  });

  it("reads a producer's line height in the unit the designer chose", () => {
    expect(
      cssLineHeightFromSnapshot({ lineHeightUnit: "INTRINSIC_%", lineHeightPx: 19 }, 16),
    ).toMatchObject({ kind: "normal" });
    const pct = cssLineHeightFromSnapshot(
      { lineHeightUnit: "FONT_SIZE_%", lineHeightPercentFontSize: 133.33, lineHeightPx: 21.33 },
      16,
    );
    expect(printCssLineHeight(pct!)).toBe("1.3333");
    const zero = cssLineHeightFromSnapshot({ lineHeightUnit: "PIXELS", lineHeightPx: 0 }, 16);
    expect(printCssLineHeight(zero!)).toBe("0px");
  });

  it("reads letter-spacing in px or relative to the font, and prints em to 4 places", () => {
    const reads: [unknown, string][] = [
      ["0.05em", "0.05em"],
      ["5%", "0.05em"],
      ["2px", "2px"],
      [1, "1px"],
      ["normal", "0px"],
      ["-0.0125em", "-0.0125em"],
    ];
    for (const [input, printed] of reads)
      expect(printCssLetterSpacing(parseCssLetterSpacing(input)), String(input)).toBe(printed);
    expect(() => parseCssLetterSpacing("1.5rem")).toThrow(CssValueError);
  });

  it("reads a font weight as a number, a number in text, or a weight name", () => {
    expect([700, "600", "bold", "Semi Bold", "extra-bold"].map(parseCssFontWeight)).toEqual([
      700, 600, 700, 600, 800,
    ]);
    for (const bad of ["heavyish", "bolder", 0, 1200, true])
      expect(() => parseCssFontWeight(bad), String(bad)).toThrow(CssValueError);
  });
});

describe("the grid codec", () => {
  it("expands repeat() and minmax(0, Nfr), takes a unitless 0, and prints one track per track", () => {
    const tracks = parseCssGridTemplate("repeat(2, minmax(0, 1fr)) 0 auto 80px");
    expect(printCssGridTemplate(tracks)).toBe("1fr 1fr 0px fit-content(100%) 80px");
    for (const text of ["80px 80px 80px", "1fr 2.5fr", "fit-content(100%) 1fr"])
      expect(printCssGridTemplate(parseCssGridTemplate(text)), text).toBe(text);
    const nested = "repeat(10000, repeat(10000, 1px))";
    for (const bad of ["0fr", "-10px", "minmax(10px, 1fr)", "repeat(0, 1fr)", nested, "1em", ""])
      expect(() => parseCssGridTemplate(bad), bad).toThrow(CssValueError);
  });

  it("reads a placement as a line from 1, a span, or both", () => {
    for (const text of ["2", "span 3", "2 / span 3"])
      expect(printCssGridPlacement(parseCssGridPlacement(text)), text).toBe(text);
    expect({ ...parseCssGridPlacement("2 / span 3") }).toEqual({ anchor: 1, span: 3 });
    for (const bad of ["0", "span 0", "2 / 4", "1.5", "-1"])
      expect(() => parseCssGridPlacement(bad), bad).toThrow(CssValueError);
  });
});
