import { CssValueError } from "./errors.js";
import type { CssComponentValue } from "./lexer.js";
import { formatCssNumber } from "./number.js";

/** A CSS <time> as ms: `300ms`, or `0.3s` as CSS also allows. Not a time: undefined. */
export function readCssTimeMs(text: string, value: CssComponentValue): number | undefined {
  if (value.kind !== "dimension" || (value.unit !== "ms" && value.unit !== "s")) return undefined;
  const ms = value.unit === "s" ? value.value * 1000 : value.value;
  // Checked after the unit: a finite count of seconds can still overflow to Infinity ms.
  if (!(ms >= 0 && Number.isFinite(ms)))
    throw new CssValueError(text, value.offset, "a finite time ≥ 0, such as 300ms");
  return ms;
}

/** ms as a CSS <time>, always in ms: whole milliseconds are the finest step a prototype shows. */
export function printCssTimeMs(ms: number): string {
  return formatCssNumber(ms, 0) + "ms";
}
