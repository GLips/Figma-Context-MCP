/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// native-alias — the checks every Figma-native object pasted as an input alias meets (ADR 0015:
// accepted, never documented), whatever it stands for. Each alias is checked whole before anything
// is decoded, so a malformed one fails before any mutation and an attribute flcm can't write is
// refused by name rather than dropped.

import { FlcmError } from "./flcm-error.js";

export const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
export const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export const inUnit = (n: unknown): n is number => finite(n) && n >= 0 && n <= 1;

/** What a native alias is called in its refusals: "paint" or "effect". */
export type NativeAliasNoun = "paint" | "effect";

export function nativeRefusal(noun: NativeAliasNoun, path: string, what: string): FlcmError {
  return new FlcmError("authoring", "this Figma " + noun + " object can't be written: " + what + ".", { path });
}

/** Refuses every key outside `allowed`, naming them and what a `type` takes. */
export function refuseUnknownNativeKeys(noun: NativeAliasNoun, value: Record<string, unknown>, allowed: ReadonlySet<string>, type: string, path: string): void {
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) {
    throw nativeRefusal(noun, path, "flcm doesn't write its " + unknown.map((k) => JSON.stringify(k)).join(", ") + " (a " + type + " " + noun + " takes " + [...allowed].join(", ") + ")");
  }
}

export function refuseNonBooleanVisible(noun: NativeAliasNoun, value: Record<string, unknown>, path: string): void {
  if (value.visible !== undefined && typeof value.visible !== "boolean") throw nativeRefusal(noun, path + ".visible", "visible must be true or false");
}

/** Refuses any binding in `value.boundVariables`; Figma stamps an empty one on unbound objects. */
export function refuseBoundVariables(noun: NativeAliasNoun, value: Record<string, unknown>, path: string, what: string): void {
  const bound = value.boundVariables;
  if (bound !== undefined && !(isPlainObject(bound) && !Object.keys(bound).length)) throw nativeRefusal(noun, path + ".boundVariables", what);
}

export interface NativeRgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** A native colour, `{ r, g, b }` or `{ r, g, b, a }` of numbers 0–1; `alpha` makes `a` required. */
export function nativeColor(noun: NativeAliasNoun, color: unknown, path: string, alpha: boolean): NativeRgba {
  const shape = "color must be an { r, g, b" + (alpha ? ", a" : "") + " } object of numbers 0–1";
  if (!isPlainObject(color)) throw nativeRefusal(noun, path, shape + ", got " + JSON.stringify(color));
  const extra = Object.keys(color).filter((key) => !["r", "g", "b", "a"].includes(key));
  if (extra.length || ![color.r, color.g, color.b].every(inUnit) || (color.a !== undefined && !inUnit(color.a)) || (alpha && color.a === undefined)) {
    throw nativeRefusal(noun, path, shape + ", got " + JSON.stringify(color));
  }
  return { r: color.r as number, g: color.g as number, b: color.b as number, a: color.a === undefined ? 1 : (color.a as number) };
}
