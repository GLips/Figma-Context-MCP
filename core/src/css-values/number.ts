/**
 * The one rule for printing a number in a CSS value: at most `places` decimals, trailing zeros
 * trimmed, and never `-0`. Angles and percents use 2 places, alpha 3.
 */
export function formatCssNumber(value: number, places = 2): string {
  const scale = 10 ** places;
  const rounded = Math.round(value * scale) / scale;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}
