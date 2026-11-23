import { describe, expect, it } from "vitest";
import {
  cssTransitionFromSnapshot,
  CssValueError,
  parseCssTransition,
  printCssTransition,
} from "../../src/css-values/index.js";
import type { SnapshotEasing, SnapshotTransition } from "../../src/snapshot.js";

const EASINGS: SnapshotEasing[] = [
  ...(
    [
      "EASE_IN",
      "EASE_OUT",
      "EASE_IN_AND_OUT",
      "LINEAR",
      "EASE_IN_BACK",
      "EASE_OUT_BACK",
      "EASE_IN_AND_OUT_BACK",
      "GENTLE",
      "QUICK",
      "BOUNCY",
      "SLOW",
    ] as const
  ).map((type) => ({ type })),
  { type: "CUSTOM_CUBIC_BEZIER", bezier: { x1: 0.3, y1: 0, x2: 0.2, y2: 1.25 } },
  { type: "CUSTOM_SPRING", spring: { mass: 1, stiffness: 100, damping: 15, initialVelocity: 0 } },
];
const DIRECTIONS = ["LEFT", "RIGHT", "TOP", "BOTTOM"] as const;

function everyTransition(): SnapshotTransition[] {
  const all: SnapshotTransition[] = [];
  for (const easing of EASINGS) {
    for (const type of ["DISSOLVE", "SMART_ANIMATE", "SCROLL_ANIMATE"] as const)
      all.push({ type, durationMs: 300, easing });
    for (const type of ["MOVE_IN", "MOVE_OUT", "PUSH", "SLIDE_IN", "SLIDE_OUT"] as const)
      for (const direction of DIRECTIONS)
        for (const matchLayers of [false, true])
          all.push({ type, direction, matchLayers, durationMs: 250, easing });
  }
  return all;
}

function refusal(read: () => unknown): CssValueError {
  try {
    read();
  } catch (error) {
    if (error instanceof CssValueError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("the CSS transition codec", () => {
  it("reads back every transition it prints, unchanged", () => {
    for (const transition of everyTransition()) {
      const printed = printCssTransition(cssTransitionFromSnapshot(transition));
      expect({ printed, read: parseCssTransition(printed) }).toEqual({ printed, read: transition });
    }
  });

  it("names an incoming screen by the edge it comes from and an outgoing one by the edge it leaves by", () => {
    const easing: SnapshotEasing = { type: "EASE_OUT" };
    const print = (transition: SnapshotTransition) =>
      printCssTransition(cssTransitionFromSnapshot(transition));
    expect(
      print({ type: "PUSH", direction: "LEFT", matchLayers: false, durationMs: 300, easing }),
    ).toBe("push from-right 300ms ease-out");
    expect(
      print({ type: "MOVE_OUT", direction: "LEFT", matchLayers: true, durationMs: 300, easing }),
    ).toBe("move-out to-left match-layers 300ms ease-out");
    // Canonical, not lossless: whole ms and 3-place curve numbers.
    expect(
      printCssTransition(parseCssTransition("dissolve 300.4ms cubic-bezier(0.12345, 0, 0.2, 1)")),
    ).toBe("dissolve 300ms cubic-bezier(0.123, 0, 0.2, 1)");
    // A write takes the parts in any order after the kind, and seconds as CSS does.
    expect(parseCssTransition("move-in ease-in-out 0.25s from-bottom")).toEqual({
      type: "MOVE_IN",
      direction: "TOP",
      matchLayers: false,
      durationMs: 250,
      easing: { type: "EASE_IN_AND_OUT" },
    });
  });

  it("refuses a transition that leaves out what Figma needs, or names a part its kind has no use for", () => {
    expect(refusal(() => parseCssTransition("push from-right ease-out")).expected).toMatch(
      /a duration/,
    );
    expect(refusal(() => parseCssTransition("push 300ms ease-out")).expected).toMatch(
      /an edge for push/,
    );
    expect(refusal(() => parseCssTransition("dissolve from-left 300ms linear")).expected).toMatch(
      /no edge on dissolve/,
    );
    expect(refusal(() => parseCssTransition("push to-left 300ms linear")).expected).toMatch(
      /from-left: push names the edge its screen comes from/,
    );
    expect(refusal(() => parseCssTransition("fade 300ms linear")).expected).toMatch(
      /a transition kind/,
    );
    // Keywords never resolve through Object.prototype.
    expect(refusal(() => parseCssTransition("constructor 300ms linear")).expected).toMatch(
      /a transition kind/,
    );
    expect(refusal(() => parseCssTransition("dissolve 300ms toString")).expected).toMatch(
      /an easing/,
    );
    expect(
      refusal(() => parseCssTransition("dissolve 300ms cubic-bezier(-1, 0, 2, 1)")).expected,
    ).toMatch(/x1 and x2 from 0 to 1/);
    expect(
      refusal(() => parseCssTransition("dissolve 300ms spring(0, -1, -1, 0)")).expected,
    ).toMatch(/mass and stiffness above 0/);
    expect(refusal(() => parseCssTransition("dissolve 1e308s linear")).expected).toMatch(
      /a finite time/,
    );
  });
});
