import { brandCssPxLength, type CssPxLength } from "./brand.js";
import { readCssComponentValues } from "./lexer.js";
import { CssValueError } from "./errors.js";

/**
 * The one answer to "is this text a px length?": `Npx` in any case and any CSS number spelling, or
 * a unitless zero, the one length CSS lets an author write without a unit ("0 48px"). Anything else
 * is undefined, so a caller probing tokens can fall through to the next reading and word its own
 * refusal. In particular a bare number other than 0 is not a length, and `8em`/`50%` are not
 * coerced to pixels.
 */
export function parseCssPxLength(text: string): CssPxLength | undefined {
  const values = readCssComponentValues(text);
  if (values instanceof CssValueError || values.length !== 1) return undefined;
  const [value] = values;
  if (value.kind === "number" && value.value === 0) return brandCssPxLength(0);
  if (value.kind === "dimension" && value.unit === "px") return brandCssPxLength(value.value);
  return undefined;
}
