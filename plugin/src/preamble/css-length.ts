/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Kept free of imports: grid-tracks.ts reads it too, and the root typecheck follows that file into
// here without the Figma typings the rest of the preamble needs.
export const UNITLESS_ZERO = /^-?0(\.0+)?$/;
// CSS units are case-insensitive, and a number may open with its dot (".5px").
const PX_LENGTH = /^(-?(?:\d+(?:\.\d+)?|\.\d+))px$/i;

// The one answer to "is this CSS token a px length?", for every parser that reads one: a strict `Npx`,
// or a unitless zero, the one length CSS lets an author write without a unit ("0 48px"). Any other bare
// number is not a length (undefined), and NOT parseFloat's leniency either, which would silently
// coerce out-of-subset metrics to wrong pixels ("8em"->8, "50%"->50, "12foo"->12).
export function cssPxLength(token: string): number | undefined {
  if (UNITLESS_ZERO.test(token)) return 0;
  const m = PX_LENGTH.exec(token);
  return m ? parseFloat(m[1]) : undefined;
}
