import type { SnapshotTokenRef } from "./snapshot.js";

/**
 * Token references — the read/write vocabulary's one spelling for "this value is a design token".
 *
 * A reference stands wherever the literal it replaces can: a paint layer or a whole paint slot,
 * a numeric layout or size word, a text style word, the effects slot, or the text style as a
 * whole. Two keys, never one: a variable binds one field, a style binds a whole slot, and Figma
 * binds them through different calls.
 *
 * The identity is the token's NAME, portable across files, narrowed only as far as binding needs:
 *   - `"color/bg"` when the producer vouches that the name alone binds this same token;
 *   - `{ name, collection }` when the name binds it only within its collection (variables only);
 *   - `{ name, collection?, id }` when neither picks it out, the id a hint a write tries first;
 *   - the bare id, when the producer can't name the token at all (REST never names variables).
 */
export type TokenIdentity = string | { name: string; collection?: string; id?: string };

/**
 * A read carries `value`, the literal the token resolves to in the read's ordinary spelling, since
 * REST can't name variables and an agent generating code needs the hex. Writes bind by identity and
 * ignore it. A listing's paste-in reference has no value.
 */
export interface VariableReference<V = string | number> {
  variable: TokenIdentity;
  value?: V;
}

export interface StyleReference<V = unknown> {
  style: TokenIdentity;
  value?: V;
}

export type TokenReference = VariableReference | StyleReference;

export function variableReference<V extends string | number>(
  ref: SnapshotTokenRef,
  value?: V,
): VariableReference<V> {
  return withValue({ variable: tokenIdentity(ref) }, value);
}

export function styleReference<V>(ref: SnapshotTokenRef, value?: V): StyleReference<V> {
  return withValue({ style: tokenIdentity(ref) }, value);
}

// `value` always follows the identity key, so the wire bytes (and goldens) keep one order. Hashing
// doesn't depend on it: every hash goes through `stableStringify`, which sorts keys.
function withValue<T extends object, V>(reference: T, value: V | undefined): T & { value?: V } {
  return value === undefined ? reference : { ...reference, value };
}

// Key order is fixed (name, collection, id) so a reference's wire bytes match whichever producer
// built it. Hashing sorts keys itself (`stableStringify`); this order is for byte-stable goldens.
function tokenIdentity(ref: SnapshotTokenRef): TokenIdentity {
  const { name, collection } = ref;
  if (name === undefined) return ref.id;
  if (ref.bindsBy === "name") return name;
  if (ref.bindsBy === "collection" && collection !== undefined) return { name, collection };
  return collection === undefined ? { name, id: ref.id } : { name, collection, id: ref.id };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A read-shaped variable reference: a `variable` key and at most its `value`. Write inputs are looser; see the plugin. */
export function isVariableReference(value: unknown): value is VariableReference {
  return (
    isPlainObject(value) &&
    "variable" in value &&
    Object.keys(value).every((key) => key === "variable" || key === "value")
  );
}

export function isStyleReference(value: unknown): value is StyleReference {
  return isPlainObject(value) && "style" in value;
}
