import type { SnapshotEasing } from "../snapshot.js";
import { CssValueError } from "./errors.js";
import type { CssComponentValue } from "./lexer.js";
import { formatCssNumber } from "./number.js";

type NamedEasing = Exclude<SnapshotEasing["type"], "CUSTOM_CUBIC_BEZIER" | "CUSTOM_SPRING">;

/**
 * Each named curve's keyword. CSS has the first four; Figma's back curves and springs have no CSS
 * spelling, so they take their own name in CSS's style (`ease-in-out-back`, like `ease-in-out`).
 */
const EASING_KEYWORD: Readonly<Record<NamedEasing, string>> = {
  EASE_IN: "ease-in",
  EASE_OUT: "ease-out",
  EASE_IN_AND_OUT: "ease-in-out",
  LINEAR: "linear",
  EASE_IN_BACK: "ease-in-back",
  EASE_OUT_BACK: "ease-out-back",
  EASE_IN_AND_OUT_BACK: "ease-in-out-back",
  GENTLE: "gentle",
  QUICK: "quick",
  BOUNCY: "bouncy",
  SLOW: "slow",
};
// A Map, so an author's word is never looked up on Object.prototype (`constructor`, `toString`).
const EASING_BY_KEYWORD: ReadonlyMap<string, NamedEasing> = new Map(
  Object.entries(EASING_KEYWORD).map(([type, keyword]) => [keyword, type as NamedEasing]),
);

const BEZIER_ARGS = ["x1", "y1", "x2", "y2"] as const;
const SPRING_ARGS = ["mass", "stiffness", "damping", "initialVelocity"] as const;

export const CSS_EASING_EXPECTED =
  `an easing: ${Object.values(EASING_KEYWORD).join(", ")}, ` +
  `cubic-bezier(${BEZIER_ARGS.join(", ")}) or spring(${SPRING_ARGS.join(", ")})`;

// Curve numbers keep 3 places: a bezier handle or spring constant finer than that draws the same.
const curve = (value: number) => formatCssNumber(value, 3);

export function printCssEasing(easing: SnapshotEasing): string {
  switch (easing.type) {
    case "CUSTOM_CUBIC_BEZIER":
      return `cubic-bezier(${BEZIER_ARGS.map((key) => curve(easing.bezier[key])).join(", ")})`;
    case "CUSTOM_SPRING":
      return `spring(${SPRING_ARGS.map((key) => curve(easing.spring[key])).join(", ")})`;
    default:
      return EASING_KEYWORD[easing.type];
  }
}

/** One component value as an easing; anything that is not one is undefined, for an any-order read. */
export function readCssEasing(text: string, value: CssComponentValue): SnapshotEasing | undefined {
  if (value.kind === "ident") {
    const type = EASING_BY_KEYWORD.get(value.keyword);
    return type ? { type } : undefined;
  }
  if (value.kind !== "function") return undefined;
  if (value.name === "cubic-bezier") {
    const [x1, y1, x2, y2] = readNumberArgs(text, value, BEZIER_ARGS);
    // css-easing-1: x is time, so it stays in [0, 1]; y may overshoot.
    if (![x1, x2].every((x) => x >= 0 && x <= 1))
      throw new CssValueError(
        text,
        value.offset,
        "cubic-bezier(x1, y1, x2, y2) with x1 and x2 from 0 to 1",
      );
    return { type: "CUSTOM_CUBIC_BEZIER", bezier: { x1, y1, x2, y2 } };
  }
  if (value.name === "spring") {
    const [mass, stiffness, damping, initialVelocity] = readNumberArgs(text, value, SPRING_ARGS);
    if (!(mass > 0 && stiffness > 0 && damping >= 0))
      throw new CssValueError(
        text,
        value.offset,
        "spring(mass, stiffness, damping, initialVelocity) with mass and stiffness above 0 and damping 0 or more",
      );
    return { type: "CUSTOM_SPRING", spring: { mass, stiffness, damping, initialVelocity } };
  }
  return undefined;
}

function readNumberArgs(
  text: string,
  fn: Extract<CssComponentValue, { kind: "function" }>,
  names: readonly string[],
): number[] {
  const expected = `${fn.name}(${names.join(", ")}): ${names.length} numbers separated by commas`;
  const numbers: number[] = [];
  fn.args.forEach((arg, index) => {
    const wantsNumber = index % 2 === 0;
    const ok = wantsNumber ? arg.kind === "number" : arg.kind === "comma";
    if (!ok) throw new CssValueError(text, arg.offset, expected);
    if (arg.kind === "number") numbers.push(arg.value);
  });
  if (numbers.length !== names.length || fn.args.length !== names.length * 2 - 1)
    throw new CssValueError(text, fn.offset, expected);
  return numbers;
}
