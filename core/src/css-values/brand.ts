// The brand on codec output. Only this directory may import this module (eslint.config.js), so a
// branded value outside it came from a codec, and a writer typed to take one cannot be handed text
// someone parsed by hand. It is compile-time discipline, not runtime authenticity: `any` still
// assigns to it, and the lint bans the assertions that would forge one.
declare const cssValueBrand: unique symbol;
type CssBranded<K extends string, T> = T & { readonly [cssValueBrand]: K };

/** A px length a codec read: a finite number of CSS pixels. */
export type CssPxLength = CssBranded<"CssPxLength", number>;

export function brandCssPxLength(px: number): CssPxLength {
  return px as CssPxLength;
}
