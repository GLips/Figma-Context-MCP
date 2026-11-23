import { CssValueError } from "./errors.js";
import type { CssComponentValue } from "./lexer.js";
import { formatCssNumber } from "./number.js";

/** A CSS <time> as ms: `300ms`, or `0.3s` as CSS also allows. Not a time: undefined. */
export function readCssTimeMs(text: string, value: CssComponentValue): number | undefined {
  if (value.kind !== "dimension" || (value.unit !== "ms" && value.unit !== "s")) return undefined;
  if (value.value < 0) throw new CssValueError(text, value.offset, "a time ≥ 0, such as 300ms");
  return value.unit === "s" ? value.value * 1000 : value.value;
}

/** ms as a CSS <time>, always in ms: whole milliseconds are the finest step a prototype shows. */
export function printCssTimeMs(ms: number): string {
  return formatCssNumber(ms, 0) + "ms";
}
