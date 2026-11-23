/**
 * The one precision rule for a number a read emits, in a CSS string or as a bare px number:
 * at most `places` decimals, and never `-0` (the same pixel, but a deep-equal would tell them
 * apart). Lengths use 2 places, alpha 3, font-relative multipliers and em 4.
 */
export function roundCssNumber(value: number, places = 2): number {
  const scale = 10 ** places;
  const rounded = Math.round(value * scale) / scale;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** roundCssNumber, printed: trailing zeros trimmed. */
export function formatCssNumber(value: number, places = 2): string {
  return String(roundCssNumber(value, places));
}
