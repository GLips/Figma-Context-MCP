// The brand on codec output. Only this directory may import this module (eslint.config.js), so a
// branded value outside it came from a codec, and a writer typed to take one cannot be handed text
// someone parsed by hand. It is compile-time discipline, not runtime authenticity: `any` still
// assigns to it, and the lint bans the assertions that would forge one.
declare const cssValueBrand: unique symbol;
export type CssBranded<K extends string, T> = T & { readonly [cssValueBrand]: K };

/** A px length a codec read: a finite number of CSS pixels. */
export type CssPxLength = CssBranded<"CssPxLength", number>;

export function brandCssPxLength(px: number): CssPxLength {
  return px as CssPxLength;
}

/**
 * The one generic constructor, for the codecs in this directory. Each codec wraps it in a
 * constructor typed to its own value, so a call site never names the brand key.
 */
export function brandCssValue<K extends string, T>(_key: K, value: T): CssBranded<K, T> {
  return value as CssBranded<K, T>;
}
