/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * The compile-time proof behind `SCENE_FIELDS_BY_TYPE`: for every node type in
 * `@figma/plugin-typings`, the fields listed are exactly the snapshot's fields that type's
 * interface declares. A typings upgrade that adds or drops a field on a type, or a hand edit to
 * the table, fails the plugin typecheck and names the type. Nothing imports this file; it exists
 * to be type-checked, here where the plugin ambients are in scope.
 */
import type { SCENE_FIELDS_BY_TYPE, SceneFieldName } from "./scene-fields.js";

type Table = typeof SCENE_FIELDS_BY_TYPE;
type NodeOfType<T extends NodeType> = Extract<BaseNode, { type: T }>;
type Declared<T extends NodeType> = Extract<SceneFieldName, keyof NodeOfType<T>>;
type Listed<T extends NodeType> = T extends keyof Table ? Table[T][number] : never;

/** The types whose list differs from their interface, in either direction. */
type MismatchedTypes = {
  [T in NodeType]: [Listed<T>] extends [Declared<T>]
    ? [Declared<T>] extends [Listed<T>]
      ? never
      : { type: T; missing: Exclude<Declared<T>, Listed<T>> }
    : { type: T; undeclared: Exclude<Listed<T>, Declared<T>> };
}[NodeType];
/** Table keys that aren't node types at all. */
type UnknownTypes = Exclude<keyof Table, NodeType>;

const tableMatchesTypings: [MismatchedTypes, UnknownTypes] extends [never, never]
  ? true
  : { mismatched: MismatchedTypes; unknown: UnknownTypes } = true;
void tableMatchesTypings;
