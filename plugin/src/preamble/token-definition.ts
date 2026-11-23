/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// token-definition — the shape check of flcm.defineDesignTokens' input, pure and document-blind: the
// listing's own entries (designTokens() pastes in whole), plus the words that change what exists. A
// value's spelling depends on its token's type, which an update may leave to the live token, so values
// stay raw here and are compiled once define-design-tokens.ts knows the type.
//
// Negative space: library tokens are never edited (Figma refuses), so an entry the listing marks
// `remote` is skipped rather than refused, letting a whole `designTokens({ used: true })` paste in.
import { FlcmError } from "./flcm-error.js";
import { isStyleInput, isVariableInput, tokenIdentity } from "./tokens.js";
import { rejectUnknownKeys } from "./validate.js";
import { keySet } from "./vocabulary.js";
import type { DesignTokenCodeSyntax, DesignTokenStyle, DesignTokenVariable } from "./ir.js";

export type DefinedVariableType = DesignTokenVariable["type"];
export type DefinedStyleType = DesignTokenStyle["type"];

export interface CollectionDefinition {
  at: string;
  name: string;
  rename?: string;
  /** The modes it must have; missing ones are added after the rest. */
  modes?: string[];
  renameModes: [from: string, to: string][];
  removeModes: string[];
}

/** A variable's values: one for every mode, or some modes' own. Each value is raw until its type is known. */
export type DefinedValues = { every: unknown } | { byMode: [mode: string, value: unknown][] };

export interface VariableDefinition {
  at: string;
  name: string;
  collection: string;
  type?: DefinedVariableType;
  values?: DefinedValues;
  scopes?: VariableScope[];
  codeSyntax?: DesignTokenCodeSyntax;
  description?: string;
  rename?: string;
}

export interface StyleDefinition {
  at: string;
  name: string;
  /** The read's hint, picking one of several local styles that share the name. */
  id?: string;
  type?: DefinedStyleType;
  value?: unknown;
  description?: string;
  rename?: string;
}

export type TokenRemoval =
  | { at: string; kind: "variable"; name: string; collection?: string }
  | { at: string; kind: "style"; name: string; id?: string }
  | { at: string; kind: "collection"; name: string };

export interface TokenDefinition {
  collections: CollectionDefinition[];
  variables: VariableDefinition[];
  styles: StyleDefinition[];
  remove: TokenRemoval[];
  /** Library entries left as they are, by where they sat in the input. */
  skippedRemote: string[];
}

const VERB = "flcm.defineDesignTokens";
// `used` and `libraries` are a listing's read-only counts: accepted so a whole listing pastes in.
const TOP_KEYS = keySet(["collections", "variables", "styles", "remove", "used", "libraries"]);
const COLLECTION_KEYS = keySet(["name", "modes", "rename", "renameModes", "removeModes"]);
// `library` and `remote` are read-only, like a reference's `value`.
const VARIABLE_KEYS = keySet(["reference", "collection", "type", "values", "scopes", "codeSyntax", "description", "rename", "library", "remote"]);
const STYLE_KEYS = keySet(["reference", "type", "value", "description", "rename", "remote"]);
const VARIABLE_TYPES: ReadonlySet<string> = new Set(["COLOR", "FLOAT", "STRING", "BOOLEAN"] satisfies DefinedVariableType[]);
const STYLE_TYPES: ReadonlySet<string> = new Set(["PAINT", "EFFECT", "TEXT"] satisfies DefinedStyleType[]);
const CODE_PLATFORMS: ReadonlySet<string> = new Set(["WEB", "ANDROID", "iOS"] satisfies CodePlatform[]);
type CodePlatform = keyof DesignTokenCodeSyntax;

// Figma's own table of which scopes each type may carry; it refuses the rest at write time.
const SCOPES_BY_TYPE: Record<DefinedVariableType, readonly VariableScope[]> = {
  COLOR: ["ALL_SCOPES", "ALL_FILLS", "FRAME_FILL", "SHAPE_FILL", "TEXT_FILL", "STROKE_COLOR", "EFFECT_COLOR"],
  FLOAT: ["ALL_SCOPES", "TEXT_CONTENT", "CORNER_RADIUS", "WIDTH_HEIGHT", "GAP", "STROKE_FLOAT", "OPACITY", "EFFECT_FLOAT",
    "FONT_WEIGHT", "FONT_SIZE", "LINE_HEIGHT", "LETTER_SPACING", "PARAGRAPH_SPACING", "PARAGRAPH_INDENT"],
  STRING: ["ALL_SCOPES", "TEXT_CONTENT", "FONT_FAMILY", "FONT_STYLE"],
  BOOLEAN: ["ALL_SCOPES"],
};
const ALL_FILL_SCOPES: ReadonlySet<string> = new Set(["FRAME_FILL", "SHAPE_FILL", "TEXT_FILL"]);

const refuse = (problem: string, path: string) => new FlcmError("authoring", problem, { path });
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function text(value: unknown, path: string, what: string): string {
  if (typeof value !== "string" || !value.trim()) throw refuse("must be " + what + " — got " + JSON.stringify(value) + ".", path);
  return value;
}

function list<T>(value: unknown, path: string, item: (v: unknown, at: string) => T): T[] {
  if (!Array.isArray(value)) throw refuse("must be an array — got " + JSON.stringify(value) + ".", path);
  return value.map((v, i) => item(v, path + "[" + i + "]"));
}

function entry(value: unknown, path: string, keys: ReadonlySet<string>, owner: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw refuse("must be an object — got " + JSON.stringify(value) + ".", path);
  rejectUnknownKeys(value, keys, path, { noun: "field", owner, reference: "values" });
  return value;
}

export function parseTokenDefinition(input: unknown): TokenDefinition {
  if (!isPlainObject(input)) {
    throw refuse("takes an object like { collections, variables, styles, remove } — the shape designTokens() lists, which pastes in whole. Got " + JSON.stringify(input) + ".", VERB);
  }
  rejectUnknownKeys(input, TOP_KEYS, VERB, { noun: "key", owner: VERB, reference: "values" });
  const skippedRemote: string[] = [];
  const at = (key: string) => VERB + "." + key;
  const collections = input.collections === undefined ? [] : list(input.collections, at("collections"), parseCollection);
  const variables = input.variables === undefined ? [] : list(input.variables, at("variables"), (v, path) => {
    const parsed = parseVariable(v, path);
    if (!parsed) skippedRemote.push(path);
    return parsed;
  }).filter((v): v is VariableDefinition => !!v);
  const styles = input.styles === undefined ? [] : list(input.styles, at("styles"), (v, path) => {
    const parsed = parseStyle(v, path);
    if (!parsed) skippedRemote.push(path);
    return parsed;
  }).filter((s): s is StyleDefinition => !!s);
  const remove = input.remove === undefined ? [] : list(input.remove, at("remove"), parseRemoval);
  refuseRepeats(collections.map((c) => [c.name, c.at]), "collection");
  refuseRepeats(variables.map((v) => [v.collection + "\u0000" + v.name, v.at]), "variable");
  refuseRepeats(styles.map((s) => [(s.type ?? "") + "\u0000" + s.name, s.at]), "style");
  return { collections, variables, styles, remove, skippedRemote };
}

// The same token twice in one call would be written twice with no one winner: state it once.
function refuseRepeats(keys: [string, string][], noun: string): void {
  const seen = new Map<string, string>();
  for (const [key, path] of keys) {
    const first = seen.get(key);
    if (first) throw refuse("names the same " + noun + " as " + first + ". Define each " + noun + " once per call.", path);
    seen.set(key, path);
  }
}

function parseCollection(value: unknown, path: string): CollectionDefinition {
  const raw = entry(value, path, COLLECTION_KEYS, "a collection");
  const out: CollectionDefinition = { at: path, name: text(raw.name, path + ".name", "the collection's name"), renameModes: [], removeModes: [] };
  if (raw.rename !== undefined) out.rename = text(raw.rename, path + ".rename", "the collection's new name");
  if (raw.modes !== undefined) {
    out.modes = list(raw.modes, path + ".modes", (m, at) => text(m, at, "a mode name"));
    if (!out.modes.length) throw refuse("must name at least one mode, or be left out.", path + ".modes");
    refuseRepeats(out.modes.map((m, i) => [m, path + ".modes[" + i + "]"]), "mode");
  }
  if (raw.renameModes !== undefined) {
    if (!isPlainObject(raw.renameModes)) throw refuse("must be an object of { oldName: newName } — got " + JSON.stringify(raw.renameModes) + ".", path + ".renameModes");
    out.renameModes = Object.entries(raw.renameModes).map(([from, to]) => [from, text(to, path + ".renameModes." + from, "the mode's new name")]);
  }
  if (raw.removeModes !== undefined) out.removeModes = list(raw.removeModes, path + ".removeModes", (m, at) => text(m, at, "a mode name"));
  return out;
}

function parseVariable(value: unknown, path: string): VariableDefinition | null {
  const raw = entry(value, path, VARIABLE_KEYS, "a variable entry");
  if (raw.remote === true) return null;
  if (!isVariableInput(raw.reference)) {
    throw refuse('must be the variable\'s reference, { variable: "name" } as designTokens() lists it — got ' + JSON.stringify(raw.reference) + ".", path + ".reference");
  }
  rejectUnknownKeys(raw.reference, keySet(["variable", "value"]), path + ".reference", { noun: "field", owner: "a variable reference", reference: "values" });
  const identity = tokenIdentity(raw.reference.variable, "variable", path + ".reference.variable");
  if (identity.name === undefined) {
    throw refuse("names the variable by id, which means nothing in another file. Name it: { variable: \"color/bg\" }.", path + ".reference.variable");
  }
  const collection = raw.collection === undefined ? identity.collection : text(raw.collection, path + ".collection", "the collection's name");
  if (collection === undefined) throw refuse("names no collection. Give the entry's collection, as designTokens() lists it.", path);
  if (identity.collection !== undefined && identity.collection !== collection) {
    throw refuse("the reference is in collection " + JSON.stringify(identity.collection) + " but the entry's collection is " + JSON.stringify(collection) + ". State one.", path + ".collection");
  }
  const out: VariableDefinition = { at: path, name: identity.name, collection };
  if (raw.type !== undefined) {
    if (!VARIABLE_TYPES.has(raw.type as string)) throw refuse("must be one of " + [...VARIABLE_TYPES].join(", ") + " — got " + JSON.stringify(raw.type) + ".", path + ".type");
    out.type = raw.type as DefinedVariableType;
  }
  if (raw.values !== undefined) out.values = parseValues(raw.values);
  if (raw.scopes !== undefined) out.scopes = list(raw.scopes, path + ".scopes", (s, at) => text(s, at, "a scope") as VariableScope);
  if (raw.codeSyntax !== undefined) out.codeSyntax = parseCodeSyntax(raw.codeSyntax, path + ".codeSyntax");
  if (raw.description !== undefined) out.description = description(raw.description, path + ".description");
  if (raw.rename !== undefined) out.rename = text(raw.rename, path + ".rename", "the variable's new name");
  return out;
}

// A map of modes, unless it is itself one value: an alias is the one value that is an object.
function parseValues(raw: unknown): DefinedValues {
  if (isPlainObject(raw) && !isVariableInput(raw)) return { byMode: Object.entries(raw) };
  return { every: raw };
}

function parseCodeSyntax(raw: unknown, path: string): DesignTokenCodeSyntax {
  if (!isPlainObject(raw)) throw refuse('must be an object like { WEB: "var(--bg)" } — got ' + JSON.stringify(raw) + ".", path);
  rejectUnknownKeys(raw, CODE_PLATFORMS, path, { noun: "platform", owner: "codeSyntax", reference: "values" });
  const out: DesignTokenCodeSyntax = {};
  for (const [platform, name] of Object.entries(raw)) out[platform as CodePlatform] = text(name, path + "." + platform, "the variable's name on that platform");
  return out;
}

function description(raw: unknown, path: string): string {
  if (typeof raw !== "string") throw refuse("must be a string — got " + JSON.stringify(raw) + ".", path);
  return raw;
}

function parseStyle(value: unknown, path: string): StyleDefinition | null {
  const raw = entry(value, path, STYLE_KEYS, "a style entry");
  if (raw.remote === true) return null;
  if (!isStyleInput(raw.reference)) {
    throw refuse('must be the style\'s reference, { style: "name" } as designTokens() lists it — got ' + JSON.stringify(raw.reference) + ".", path + ".reference");
  }
  rejectUnknownKeys(raw.reference, keySet(["style", "value"]), path + ".reference", { noun: "field", owner: "a style reference", reference: "values" });
  const identity = tokenIdentity(raw.reference.style, "style", path + ".reference.style");
  if (identity.name === undefined) {
    throw refuse("names the style by id, which means nothing in another file. Name it: { style: \"Heading/H1\" }.", path + ".reference.style");
  }
  const out: StyleDefinition = { at: path, name: identity.name };
  if (identity.id !== undefined) out.id = identity.id;
  if (raw.type !== undefined) {
    if (!STYLE_TYPES.has(raw.type as string)) throw refuse("must be one of " + [...STYLE_TYPES].join(", ") + " — got " + JSON.stringify(raw.type) + ".", path + ".type");
    out.type = raw.type as DefinedStyleType;
  }
  if (raw.value !== undefined) out.value = raw.value;
  if (raw.description !== undefined) out.description = description(raw.description, path + ".description");
  if (raw.rename !== undefined) out.rename = text(raw.rename, path + ".rename", "the style's new name");
  return out;
}

function parseRemoval(value: unknown, path: string): TokenRemoval {
  if (isVariableInput(value)) {
    rejectUnknownKeys(value, keySet(["variable", "value"]), path, { noun: "field", owner: "a variable reference", reference: "values" });
    const identity = tokenIdentity(value.variable, "variable", path + ".variable");
    if (identity.name === undefined) throw refuse("names the variable by id. Name it, as designTokens() lists it.", path);
    return { at: path, kind: "variable", name: identity.name, ...(identity.collection !== undefined ? { collection: identity.collection } : {}) };
  }
  if (isStyleInput(value)) {
    rejectUnknownKeys(value, keySet(["style", "value"]), path, { noun: "field", owner: "a style reference", reference: "values" });
    const identity = tokenIdentity(value.style, "style", path + ".style");
    if (identity.name === undefined) throw refuse("names the style by id. Name it, as designTokens() lists it.", path);
    return { at: path, kind: "style", name: identity.name, ...(identity.id !== undefined ? { id: identity.id } : {}) };
  }
  if (isPlainObject(value) && Object.keys(value).length === 1 && "collection" in value) {
    return { at: path, kind: "collection", name: text(value.collection, path + ".collection", "the collection's name") };
  }
  throw refuse('must be a token reference ({ variable }, { style }) or { collection: "name" } — got ' + JSON.stringify(value) + ".", path);
}

/** Refuse scopes Figma would refuse for this type, before any write. */
export function checkScopes(scopes: readonly VariableScope[], type: DefinedVariableType, path: string): void {
  const allowed = SCOPES_BY_TYPE[type];
  const wrong = scopes.filter((s) => !allowed.includes(s));
  if (wrong.length) throw refuse("a " + type + " variable can't be scoped to " + wrong.join(", ") + ". Its scopes are " + allowed.join(", ") + ".", path);
  if (scopes.includes("ALL_SCOPES") && scopes.length > 1) throw refuse("ALL_SCOPES already covers every scope, so it stands alone.", path);
  if (scopes.includes("ALL_FILLS") && scopes.some((s) => ALL_FILL_SCOPES.has(s))) throw refuse("ALL_FILLS already covers FRAME_FILL, SHAPE_FILL and TEXT_FILL, so it stands without them.", path);
}

