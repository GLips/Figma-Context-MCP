// Conversions over a union are tables keyed by its `kind`, so adding a member fails to compile at
// every table that lacks it, where a switch would fall through to a default.

type IsUnion<T, Whole = T> = T extends Whole ? ([Whole] extends [T] ? false : true) : never;
type MemberWithoutOneLiteralKind<U> = U extends { readonly kind: infer K }
  ? string extends K
    ? U
    : true extends IsUnion<K>
      ? U
      : never
  : never;

/**
 * One handler per member of `U`, each given exactly its member. A member whose `kind` is itself a
 * union (`"radial" | "diamond"`) would get a handler typed `never`, so such a union is refused: give
 * each member one literal kind and share the payload type instead.
 */
export type KindHandlerTable<U extends { readonly kind: string }, A extends unknown[], R> = [
  MemberWithoutOneLiteralKind<U>,
] extends [never]
  ? { readonly [K in U["kind"]]: (value: Extract<U, { readonly kind: K }>, ...args: A) => R }
  : { readonly "every member needs exactly one literal kind": MemberWithoutOneLiteralKind<U> };

export function dispatchByKind<U extends { readonly kind: string }, A extends unknown[], R>(
  table: KindHandlerTable<U, A, R>,
  value: U,
  ...args: A
): R {
  // The table type pairs each kind with its member's handler; indexing by a runtime kind loses
  // that pairing, so this is the one place it is asserted.
  const handler = (table as unknown as Record<string, (value: U, ...args: A) => R>)[value.kind];
  return handler(value, ...args);
}
