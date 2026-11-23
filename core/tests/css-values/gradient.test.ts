import { describe, expect, it } from "vitest";
import {
  CssValueError,
  describeGradientHandlesAsCss,
  parseCssColor,
  parseCssGradient,
  printCssGradient,
  resolveCssGradientHandles,
  type CssBox,
  type GradientHandleGeometry,
} from "../../src/css-values/index.js";
import { makeGradientHandleGeometry } from "../../src/css-values/gradient-geometry.js";

const resolve = (text: string, box: CssBox) =>
  resolveCssGradientHandles(parseCssGradient(text), box);
const roundTrip = (text: string, box: CssBox) =>
  printCssGradient(describeGradientHandlesAsCss(resolve(text, box), box));
const near = (point: { x: number; y: number }, x: number, y: number) => {
  expect(point.x).toBeCloseTo(x, 6);
  expect(point.y).toBeCloseTo(y, 6);
};

/** What Figma paints at normalized point n: the field per type, then straight-alpha stops. */
function paintedAt(g: GradientHandleGeometry, n: { x: number; y: number }): number[] {
  const [h0, h1, h2] = g.handles;
  const [ax, ay, bx, by] = [h1.x - h0.x, h1.y - h0.y, h2.x - h0.x, h2.y - h0.y];
  const det = ax * by - bx * ay;
  const [dx, dy] = [n.x - h0.x, n.y - h0.y];
  const a = (by * dx - bx * dy) / det;
  const b = (-ay * dx + ax * dy) / det;
  const t = {
    GRADIENT_LINEAR: a,
    GRADIENT_RADIAL: Math.hypot(a, b),
    GRADIENT_DIAMOND: Math.abs(a) + Math.abs(b),
    GRADIENT_ANGULAR: (((Math.atan2(b, a) / (2 * Math.PI)) % 1) + 1) % 1,
  }[g.type];
  const stops = g.stops;
  const channels = (i: number) => [
    stops[i].color.r,
    stops[i].color.g,
    stops[i].color.b,
    stops[i].color.a,
  ];
  if (t <= stops[0].position) return channels(0);
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i].position) {
      const f = (t - stops[i - 1].position) / (stops[i].position - stops[i - 1].position || 1);
      return channels(i - 1).map((c, k) => c + (channels(i)[k] - c) * f);
    }
  }
  return channels(stops.length - 1);
}

function expectSamePaintedField(a: GradientHandleGeometry, b: GradientHandleGeometry) {
  for (let x = 0.05; x < 1; x += 0.1) {
    for (let y = 0.05; y < 1; y += 0.1) {
      const [pa, pb] = [paintedAt(a, { x, y }), paintedAt(b, { x, y })];
      pa.forEach((c, k) => expect(pb[k], `${a.type} at ${x},${y}`).toBeCloseTo(c, 6));
    }
  }
}

const red = parseCssColor("red");
const blue = parseCssColor("blue");
const geometry = (type: GradientHandleGeometry["type"], handles: [number, number][]) =>
  makeGradientHandleGeometry(
    type,
    handles.map(([x, y]) => ({ x, y })),
    [
      { position: 0.2, color: red },
      { position: 0.9, color: blue },
    ],
  );

describe("CSS gradient geometry", () => {
  it("lays a linear angle on CSS's gradient line, not across the box's diagonal", () => {
    // 45deg on 400×100: L = 400·sin45 + 100·cos45 = 353.55 px, through the centre (200, 50).
    const g = resolve("linear-gradient(45deg, red, blue)", { width: 400, height: 100 });
    near(g.handles[0], 75 / 400, 175 / 100);
    near(g.handles[1], 325 / 400, -75 / 100);
    expect(g.stops.map((s) => s.position)).toEqual([0, 1]);
  });

  it("sizes a radial by CSS's farthest-corner default, so a glow is not a full-box disc", () => {
    // A 900×900 circle reaches 636.4 px, so a 70% stop lands at 445 px, inside the 450 px rim.
    const g = resolve("radial-gradient(circle, red 0%, blue 70%)", { width: 900, height: 900 });
    near(g.handles[1], 0.5 + 636.3961 / 900, 0.5);
    expect(
      roundTrip("radial-gradient(ellipse 50% 25% at 50% 50%, red 0%, blue 100%)", {
        width: 400,
        height: 200,
      }),
    ).toBe("radial-gradient(ellipse 50% 25% at 50% 50%, #FF0000 0%, #0000FF 100%)");
  });

  it("points a corner keyword so the 50% line joins the other two corners", () => {
    const box = { width: 200, height: 100 };
    // to top right on 2:1 is atan2(100, 200) = 26.57deg.
    expect(roundTrip("linear-gradient(to top right, red, blue)", box)).toBe(
      "linear-gradient(26.57deg, #FF0000 0%, #0000FF 100%)",
    );
    expect(roundTrip("linear-gradient(to left, red, blue)", box)).toBe(
      "linear-gradient(270deg, #FF0000 0%, #0000FF 100%)",
    );
  });

  it("fixes stops up as CSS does, and keeps stops outside the line exact", () => {
    const box = { width: 100, height: 100 };
    expect(roundTrip("linear-gradient(90deg, red 40%, white, black 20%, blue)", box)).toBe(
      "linear-gradient(90deg, #FF0000 40%, #FFFFFF 40%, #000000 40%, #0000FF 100%)",
    );
    expect(roundTrip("linear-gradient(90deg, red 10px 30px, blue)", box)).toBe(
      "linear-gradient(90deg, #FF0000 10%, #FF0000 30%, #0000FF 100%)",
    );
    // Off the line: the handles stretch instead of the stops clamping.
    expect(roundTrip("linear-gradient(90deg, red -25%, blue 150%)", box)).toBe(
      "linear-gradient(90deg, #FF0000 -25%, #0000FF 150%)",
    );
    // A radial cannot reach below its centre: the colour at 0 is cut in, and > 100% grows the radii.
    expect(
      roundTrip(
        "radial-gradient(ellipse 50% 50% at 50% 50%, red -100%, blue 100%, white 200%)",
        box,
      ),
    ).toBe("radial-gradient(ellipse 100% 100% at 50% 50%, #800080 0%, #0000FF 50%, #FFFFFF 100%)");
  });

  it("describes what it resolved: the canonical read strings come back byte for byte", () => {
    const box = { width: 400, height: 100 };
    for (const text of [
      "linear-gradient(45deg, #FF0000 0%, rgba(0, 0, 255, 0.5) 100%)",
      "linear-gradient(123.45deg, #FF0000 -12.5%, #0000FF 112%)",
      "radial-gradient(ellipse 30% 80% at 25% 75%, #FF0000 0%, #0000FF 100%)",
      "conic-gradient(from 90deg at 50% 50%, #FF0000 0%, #0000FF 100%)",
    ]) {
      expect(roundTrip(text, box), text).toBe(text);
    }
  });

  it("re-resolves a description to the same painted field, rotated radials and mirrored conics included", () => {
    const box = { width: 300, height: 120 };
    const cases = [
      geometry("GRADIENT_LINEAR", [
        [0.1, 0.2],
        [0.8, 0.7],
        [0.3, 0.9],
      ]),
      geometry("GRADIENT_RADIAL", [
        [0.5, 0.5],
        [0.5, 1],
        [0, 0.5],
      ]),
      geometry("GRADIENT_DIAMOND", [
        [0.4, 0.5],
        [0.9, 0.5],
        [0.4, 0.8],
      ]),
      geometry("GRADIENT_ANGULAR", [
        [0.5, 0.5],
        [0.5, 0.5 - 60 / 120],
        [0.5 + 60 / 300, 0.5],
      ]),
      // Mirrored: h2 turns the other way, which CSS spells as reversed stops.
      geometry("GRADIENT_ANGULAR", [
        [0.5, 0.5],
        [0.5, 0.5 - 60 / 120],
        [0.5 - 60 / 300, 0.5],
      ]),
    ];
    for (const g of cases) {
      const described = describeGradientHandlesAsCss(g, box);
      const again = resolveCssGradientHandles(described, box, g.type === "GRADIENT_DIAMOND");
      expectSamePaintedField(g, again);
    }
  });

  it("refuses what Figma cannot paint, by name", () => {
    expect(() => parseCssGradient("repeating-linear-gradient(red, blue)")).toThrow(
      /no Figma equivalent/,
    );
    expect(() => parseCssGradient("linear-gradient(red, 30%, blue)")).toThrow(/color hint/);
    expect(() => parseCssGradient("linear-gradient(in oklch, red, blue)")).toThrow(/interpolation/);
    expect(() => parseCssGradient("linear-gradient(red, bleu)")).toThrow(CssValueError);
    expect(() =>
      resolve("radial-gradient(closest-side at 0% 50%, red, blue)", { width: 100, height: 100 }),
    ).toThrow(/nonzero radius/);
  });
});
