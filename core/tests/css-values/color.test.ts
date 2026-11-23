import { describe, expect, it } from "vitest";
import { CssValueError, parseCssColor, printCssColor } from "../../src/css-values/index.js";
import { NAMED_CSS_COLORS } from "../../src/css-values/named-colors.js";

const printed = (text: unknown) => printCssColor(parseCssColor(text));

describe("the CSS colour codec", () => {
  it("reads every CSS notation it accepts, names included, to one spelling", () => {
    expect(Object.keys(NAMED_CSS_COLORS)).toHaveLength(148);
    const cases: [string, string][] = [
      ["RebeccaPurple", "#663399"],
      ["transparent", "rgba(0, 0, 0, 0)"],
      ["#abc", "#AABBCC"],
      ["#0000ff80", "rgba(0, 0, 255, 0.502)"],
      ["rgb(255, 0, 0)", "#FF0000"],
      ["rgba(0,0,0,.25)", "rgba(0, 0, 0, 0.25)"],
      ["rgb(100% 50% 0 / 50%)", "rgba(255, 128, 0, 0.5)"],
      ["rgb(300 -5 none)", "#FF0000"],
      ["hsl(120deg 100% 25%)", "#008000"],
      ["hsla(0.5turn, 100%, 50%, 1)", "#00FFFF"],
      ["hwb(0 0% 0%)", "#FF0000"],
      ["hwb(0 60% 60%)", "#808080"],
      ["oklch(62.8% 0.2577 29.23)", "#FF0000"],
      ["oklab(1 0 0)", "#FFFFFF"],
    ];
    for (const [text, want] of cases) expect(printed(text), text).toBe(want);
  });

  it("gamut-maps an out-of-sRGB oklch by reducing chroma, not by clipping its hue away", () => {
    // Tailwind v4's green-500 lies outside sRGB.
    const color = parseCssColor("oklch(72.3% 0.219 149.579)");
    expect(color.g).toBeGreaterThan(0.75);
    expect(color.r).toBeLessThan(0.15);
    expect(color.b).toBeLessThan(0.45);
  });

  it("refuses what Figma cannot hold, naming the accepted forms", () => {
    expect(() => parseCssColor(undefined)).toThrow("expected a CSS color, got undefined.");
    for (const text of [
      "currentColor",
      "inherit",
      "Canvas",
      "lab(50% 0 0)",
      "color(srgb 1 0 0)",
      "redd",
    ]) {
      expect(() => parseCssColor(text), text).toThrow(CssValueError);
      expect(() => parseCssColor(text), text).toThrow(
        /#hex, rgb\(\), hsl\(\), hwb\(\), oklch\(\) or oklab\(\)/,
      );
    }
    expect(() => parseCssColor("#12345")).toThrow(/#rrggbb/);
    expect(() => parseCssColor("hwb(0, 0%, 0%)")).toThrow(/hwb\(a b c \/ alpha\)/);
  });
});
