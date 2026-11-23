import { describe, expect, it } from "vitest";
import {
  cssEffectFromNativeAlias,
  cssEffectFromSnapshot,
  CssValueError,
  parseCssEffectsBag,
  printCssEffectStack,
  type CssEffectsInput,
} from "../../src/css-values/index.js";
import type { SnapshotEffect } from "../../src/snapshot.js";

const frame = { text: false };
const text = { text: true };
const reprint = (bag: unknown, on = frame) => printCssEffectStack(parseCssEffectsBag(bag, on), on);
const read = (effects: SnapshotEffect[], on = frame) =>
  printCssEffectStack(effects.map(cssEffectFromSnapshot), on);

function refusal(read: () => unknown): CssValueError {
  try {
    read();
  } catch (error) {
    if (error instanceof CssValueError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("the CSS effects codec", () => {
  it("reads a shadow's inset, lengths and colour in any order, and prints them canonically", () => {
    const canonical = {
      boxShadow: "inset 0px 4px 8px rgba(0, 0, 0, 0.25), 1px 2px 3px -1px #FF0000",
    };
    expect(reprint({ boxShadow: "rgba(0,0,0,.25) inset 0 4px 8px, red 1px 2px 3px -1px" })).toEqual(
      canonical,
    );
    expect(reprint(canonical)).toEqual(canonical);
  });

  it("prints a text's drop shadows as a three-length textShadow and its inner shadows in boxShadow", () => {
    const shadow = { x: 0, y: 2, radius: 4, color: { r: 0, g: 0, b: 0, a: 0.5 } };
    const printed = read(
      [
        {
          type: "DROP_SHADOW",
          offset: { x: shadow.x, y: shadow.y },
          radius: 4,
          spread: 3,
          color: shadow.color,
        },
        { type: "INNER_SHADOW", offset: { x: 0, y: 1 }, radius: 2, spread: 1, color: shadow.color },
      ],
      text,
    );
    expect(printed).toEqual({
      boxShadow: "inset 0px 1px 2px 1px rgba(0, 0, 0, 0.5)",
      textShadow: "0px 2px 4px rgba(0, 0, 0, 0.5)",
    });
    expect(reprint(printed, text)).toEqual(printed);
  });

  it("halves Figma's blur radius into CSS blur() and doubles it back, and prints no zero blur", () => {
    expect(
      read([
        { type: "LAYER_BLUR", radius: 32 },
        { type: "BACKGROUND_BLUR", radius: 0 },
      ]),
    ).toEqual({
      filter: "blur(16px)",
    });
    const [blur] = parseCssEffectsBag({ backdropFilter: "blur(8px)" }, frame);
    expect(blur).toMatchObject({ kind: "backgroundBlur", figmaRadius: 16 });
  });

  it("refuses what CSS or Figma can't draw, naming the field", () => {
    const cases: [unknown, typeof frame, string, RegExp][] = [
      [{ boxShadow: "0px 4px 8px" }, frame, "boxShadow", /explicit shadow color/],
      [{ boxShadow: "0px 4px -8px red" }, frame, "boxShadow", /blur ≥ 0/],
      [{ boxShadow: "0px 4px 8px 1px 2px red" }, frame, "boxShadow", /at most 4 lengths/],
      [{ textShadow: "0px 4px 8px red" }, frame, "textShadow", /not a TEXT/],
      [{ textShadow: "inset 0px 4px red" }, text, "textShadow", /no inset/],
      [{ filter: "drop-shadow(0 4px 8px red)" }, frame, "filter", /boxShadow/],
      [{ backdropFilter: "brightness(2)" }, frame, "backdropFilter", /no other filter/],
      [{ glass: { depth: 0.5 } }, frame, "glass.depth", /≥ 1/],
      [{ glass: { shine: 1 } }, frame, "glass.shine", /glass's fields/],
      [{ noise: { secondaryColor: "red" } }, frame, "noise.secondaryColor", /only a duotone/],
      [{ noise: { type: "duotone", opacity: 0.5 } }, frame, "noise.opacity", /only a multitone/],
      [{ noise: { density: 2 } }, frame, "noise.density", /0–1/],
      [
        { progressiveBlur: { endOffset: { x: 1 } } },
        frame,
        "progressiveBlur.endOffset",
        /\{ x, y \}/,
      ],
    ];
    for (const [bag, on, field, message] of cases) {
      const error = refusal(() => parseCssEffectsBag(bag, on));
      expect([error.field, error.message], JSON.stringify(bag)).toEqual([
        field,
        expect.stringMatching(message),
      ]);
    }
  });

  it("fills a beyond-CSS effect's gaps with defaults, its type deciding its extra field", () => {
    expect(
      reprint({
        glass: {},
        noise: { type: "duotone" },
        texture: { radius: 2 },
        progressiveBlur: {},
      }),
    ).toEqual({
      glass: {
        lightIntensity: 0.5,
        lightAngle: 130,
        refraction: 0.25,
        depth: 12,
        dispersion: 0.08,
        radius: 4,
      },
      noise: {
        type: "duotone",
        color: "rgba(0, 0, 0, 0.4)",
        noiseSize: 1,
        density: 0.2,
        secondaryColor: "rgba(255, 255, 255, 0.4)",
      },
      texture: { noiseSize: 3, radius: 2, clipToShape: true },
      progressiveBlur: {
        startRadius: 0,
        endRadius: 20,
        startOffset: { x: 0, y: 0 },
        endOffset: { x: 0, y: 1 },
      },
    });
  });

  it("reads a progressive blur as its own object, never as a halved CSS blur", () => {
    const progressive = {
      blurType: "PROGRESSIVE",
      radius: 30,
      startRadius: 4,
      startOffset: { x: 0, y: 0 },
      endOffset: { x: 1, y: 0 },
    } as const;
    expect(
      read([
        { type: "BACKGROUND_BLUR", ...progressive },
        { type: "LAYER_BLUR", ...progressive },
      ]),
    ).toEqual({
      progressiveBlur: {
        startRadius: 4,
        endRadius: 30,
        startOffset: { x: 0, y: 0 },
        endOffset: { x: 1, y: 0 },
      },
      progressiveBackgroundBlur: {
        startRadius: 4,
        endRadius: 30,
        startOffset: { x: 0, y: 0 },
        endOffset: { x: 1, y: 0 },
      },
    });
  });

  it("reads a noise without the field its type ignores, so the print is a noise a write takes", () => {
    const printed = read([
      {
        type: "NOISE",
        noiseType: "DUOTONE",
        color: { r: 1, g: 1, b: 1, a: 1 },
        secondaryColor: { r: 0, g: 0, b: 0, a: 1 },
        opacity: 0.5,
        noiseSize: 2,
        density: 0.3,
      },
    ]);
    expect(printed.noise).toEqual({
      type: "duotone",
      color: "#FFFFFF",
      secondaryColor: "#000000",
      noiseSize: 2,
      density: 0.3,
    });
    expect(reprint(printed)).toEqual(printed);
  });

  // Live Figma holds effect fields as float32; a read of glass {} must print the defaults as
  // written, or the written-value check refuses its own write.
  it("prints a float32-stored glass as the values written", () => {
    const f = Math.fround;
    const stored = {
      type: "GLASS",
      lightIntensity: f(0.5),
      lightAngle: f(130),
      refraction: f(0.25),
      depth: f(12),
      dispersion: f(0.08),
      radius: f(4),
    } as const;
    expect(read([stored]).glass).toEqual(reprint({ glass: {} }).glass);
    expect(read([stored]).glass?.dispersion).toBe(0.08);
  });

  it("checks a pasted native effect's values as it checks a written one", () => {
    const glass = {
      type: "GLASS",
      lightIntensity: 2,
      lightAngle: 0,
      refraction: 0,
      depth: 1,
      dispersion: 0,
      radius: 0,
    } as const;
    expect(refusal(() => cssEffectFromNativeAlias(glass)).field).toBe("lightIntensity");
    expect(
      printCssEffectStack([cssEffectFromNativeAlias({ ...glass, lightIntensity: 1 })], frame).glass
        ?.lightIntensity,
    ).toBe(1);
  });
});

describe("the noise input type", () => {
  it("types secondaryColor and opacity only beside the noise type they belong to", () => {
    const accepted: CssEffectsInput["noise"][] = [
      {},
      { type: "duotone", secondaryColor: "red" },
      { type: "multitone", opacity: 0.3 },
    ];
    // @ts-expect-error: a noise with no type is monotone, which has no secondaryColor
    const noType: CssEffectsInput["noise"] = { secondaryColor: "red" };
    // @ts-expect-error: only a multitone noise has an opacity
    const duotone: CssEffectsInput["noise"] = { type: "duotone", opacity: 0.3 };
    expect(accepted.length + [noType, duotone].length).toBe(5);
  });
});
