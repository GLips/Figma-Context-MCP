import { describe, expect, it } from "vitest";
import {
  cssPaintFromNativeAlias,
  cssPaintFromSnapshot,
  parseCssPaint,
  parseCssPaintLeaf,
  printCssPaint,
  resolveCssPaint,
  UNIT_CSS_BOX,
} from "../../src/css-values/index.js";
import type { SnapshotGradientPaint } from "../../src/snapshot.js";

const box = { width: 200, height: 100 };

const linear = (opacity?: number): SnapshotGradientPaint => ({
  type: "GRADIENT_LINEAR",
  ...(opacity === undefined ? {} : { opacity }),
  handles: [
    { x: 0.5, y: 0 },
    { x: 0.5, y: 1 },
    { x: 1, y: 0 },
  ],
  stops: [
    { position: 0, color: { r: 0, g: 0, b: 0, a: 0.4 } },
    { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
  ],
});

describe("the CSS paint codec", () => {
  it("folds a read gradient's paint opacity into its stop alphas", () => {
    expect(printCssPaint(cssPaintFromSnapshot(linear(0.5)), box)).toEqual({
      type: "GRADIENT_LINEAR",
      gradient: "linear-gradient(180deg, rgba(0, 0, 0, 0.2) 0%, rgba(0, 0, 0, 0.5) 100%)",
    });
    expect(printCssPaint(cssPaintFromSnapshot(linear()), box)).toEqual({
      type: "GRADIENT_LINEAR",
      gradient: "linear-gradient(180deg, rgba(0, 0, 0, 0.4) 0%, #000000 100%)",
    });
  });

  it("keeps a diamond a diamond through its radial-gradient leaf, and refuses a leaf whose type disagrees", () => {
    const leaf = {
      type: "GRADIENT_DIAMOND",
      gradient: "radial-gradient(ellipse 50% 25% at 50% 50%, #FF0000 0%, #0000FF 100%)",
      blendMode: "multiply",
    };
    const resolved = resolveCssPaint(parseCssPaintLeaf(leaf), { width: 400, height: 200 });
    expect(resolved.kind === "handleGradient" && resolved.geometry.type).toBe("GRADIENT_DIAMOND");
    expect(printCssPaint(resolved, { width: 400, height: 200 })).toEqual(leaf);
    expect(() => parseCssPaintLeaf({ ...leaf, type: "GRADIENT_LINEAR" })).toThrow(
      /linear-gradient/,
    );
    expect(() => parseCssPaint("radial-gradient(red, blue) red")).toThrow(
      /one CSS color or gradient/,
    );
  });

  it("folds a native solid's opacity into its alpha, and refuses only a pasted gradient with no transform", () => {
    const solid = { type: "SOLID", color: { r: 1, g: 0, b: 0, a: 0.5 }, opacity: 0.5 } as const;
    expect(printCssPaint(cssPaintFromSnapshot(solid), UNIT_CSS_BOX)).toBe("rgba(255, 0, 0, 0.25)");
    const collapsed = {
      ...linear(),
      handles: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
    };
    expect(() => cssPaintFromNativeAlias(collapsed)).toThrow(/collapse/);
    // A read never refuses what a node holds: collapsed handles print as the type's default.
    expect(printCssPaint(cssPaintFromSnapshot(collapsed), box)).toMatchObject({
      gradient: expect.stringMatching(/^linear-gradient\(90deg/),
    });
    // Nor a gradient with no stop at a finite position.
    const stopless = { ...linear(), stops: [{ position: NaN, color: { r: 0, g: 0, b: 0, a: 1 } }] };
    expect(printCssPaint(cssPaintFromSnapshot(stopless), box)).toMatchObject({
      gradient: "linear-gradient(180deg, rgba(0, 0, 0, 0) 0%)",
    });
  });
});
