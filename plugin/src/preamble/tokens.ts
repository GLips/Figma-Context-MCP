/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// tokens — design tokens (variables and shared styles) as WRITE input, in three parts that run in the
// pipeline's three phases:
//
//   compile  pure. `{ variable }` / `{ style }` author input becomes a TokenRef that records which token
//            was named (a name, narrowed by a collection, with an id hint; or an id alone) and what kind
//            the word needs. A read's `{ variable: { name, collection, id } }` and an author's
//            `{ variable: "color/primary" }` meet one shape here.
//   prepare  async. resolveTokenRefs looks every ref up — by its id hint if that is in this file, else by
//            name (within its collection, if given) among the file's local tokens, else among the tokens
//            the current page already uses and the enabled libraries — and refuses an unknown,
//            ambiguous or wrong-kind token before any write.
//   apply    sync. The binders below write a ref onto a live node from what prepare resolved, keyed by
//            CONTENT (tokenKey) because edit compiles its delta twice and the gate's refs are new objects.
//
// Negative space: creating variables or styles is not here. Listing what exists is design-tokens.ts,
// which shares scanUsedTokens below.
import { sceneFigma as figma } from "./scene-access.js";
import { FlcmError } from "./flcm-error.js";
import { isTokenRef } from "./ir.js";
import { closestWords, rejectUnknownKeys } from "./validate.js";
import { resolveVariableModeRef, collectionNameBinds, type CollectionReach, type ResolvedVariableMode } from "./variable-modes.js";
import type { VariableRef, StyleRef, TokenRef, Bindable, VariableModeRef } from "./ir.js";

// ---- compile ----

type VariableType = VariableRef["resolvedType"];
type StyleType = StyleRef["styleType"];

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Author input naming a variable: any plain object carrying a `variable` key. */
export function isVariableInput(value: unknown): value is { variable: unknown } {
  return isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, "variable");
}

/** Author input naming a style: any plain object carrying a `style` key. */
export function isStyleInput(value: unknown): value is { style: unknown } {
  return isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, "style");
}

// Figma's own id grammars. A string that matches one is an id; anything else is a name. A token is
// named by its plugin id (`VariableID:…`, `S:…`) or its key — the 40-hex form a library publishes it
// under, which is also a style's id in a read — and no token name is either in practice.
const VARIABLE_ID = /^VariableID:/;
const STYLE_ID = /^S:/;
const TOKEN_KEY = /^[0-9a-f]{40}$/i;

/** Whether a string names a token by Figma's id or key grammar rather than by name. */
export function isTokenId(raw: string, token: "variable" | "style"): boolean {
  return (token === "variable" ? VARIABLE_ID : STYLE_ID).test(raw) || TOKEN_KEY.test(raw);
}

interface TokenIdentityParts { id?: string; name?: string; collection?: string }

// A style has no collection: Figma keeps styles in one flat namespace per file.
const IDENTITY_KEYS = { variable: ["name", "collection", "id"], style: ["name", "id"] } as const;

export function tokenIdentity(raw: unknown, token: "variable" | "style", word: string): TokenIdentityParts {
  const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  if (text(raw)) return isTokenId(raw, token) ? { id: raw } : { name: raw };
  if (isPlainObject(raw)) {
    const keys: readonly string[] = IDENTITY_KEYS[token];
    const extra = Object.keys(raw).filter((k) => !keys.includes(k));
    const { name, collection, id } = raw;
    if (!extra.length && text(name) && (collection === undefined || text(collection)) && (id === undefined || text(id))) {
      const out: TokenIdentityParts = { name };
      if (collection !== undefined) out.collection = collection as string;
      if (id !== undefined) out.id = id as string;
      return out;
    }
  }
  throw new FlcmError(
    "authoring",
    "`" + token + "` names a " + token + " by its name, or by its id where a read gave no name — got " + JSON.stringify(raw) +
      (token === "variable"
        ? '. Write "color/primary", { name, collection } where two collections share the name, or paste the read\'s { name, collection, id }.'
        : '. Write "Heading/H1", or paste the read\'s { name, id }.'),
    { path: word },
  );
}

// `value` is the literal a read's variable resolved to: accepted so a read pastes back, then ignored.
const VARIABLE_REF_KEYS: ReadonlySet<string> = new Set(["variable", "value"]);

/**
 * Compile a `{ variable }` input standing in for `word`. A read's `value` (the literal the variable
 * resolved to) is accepted and ignored, so a read pastes back as the binding it was.
 */
export function compileVariableRef(input: { variable: unknown }, word: string, resolvedType: VariableType): VariableRef {
  rejectUnknownKeys(input, VARIABLE_REF_KEYS, word, {
    noun: "field", owner: "a variable reference", reference: "values",
    hint: resolvedType === "COLOR" ? 'For a bound solid with its own opacity or blend, write { type: "SOLID", color: { variable }, opacity, blendMode }.' : undefined,
  });
  return { token: "variable", ...tokenIdentity(input.variable, "variable", word), word, resolvedType };
}

/** Compile the value under a `style` key (the slot's `{ style }`, or textStyle's `style` word). */
export function compileStyleRef(raw: unknown, word: string, styleType: StyleType): StyleRef {
  return { token: "style", ...tokenIdentity(raw, "style", word), word, styleType };
}

/**
 * A numeric-or-literal word that a variable may stand in for: the variable's ref, or the literal the
 * word's own parser produces. A `{ style }` here is refused by name — a style names a whole paint,
 * effect or text slot, never one number.
 */
export function compileBindable<T>(value: unknown, word: string, resolvedType: VariableType, literal: (v: never) => T): Bindable<T> {
  if (isVariableInput(value)) return compileVariableRef(value, word, resolvedType);
  if (isStyleInput(value)) {
    throw new FlcmError("authoring", "a style names a whole paint, effect or text slot, so it can't stand for one value. Bind a variable ({ variable }) or give the literal.", { path: word });
  }
  return literal(value as never);
}

/** Refuse a token input where none can bind, naming the word and why (the contract's negative space). */
export function refuseTokenInput(value: unknown, word: string, why: string): void {
  if (isVariableInput(value) || isStyleInput(value)) throw new FlcmError("authoring", why + ". Give the literal value.", { path: word });
}

// ---- prepare ----

/** Content identity: what was named and what it must be. Two refs with one key resolve once. */
export function tokenKey(ref: TokenRef): string {
  if (ref.token === "variableMode") return ref.token + "|" + ref.collection + "|" + (ref.mode ?? "");
  const kind = ref.token === "variable" ? ref.resolvedType : ref.styleType;
  const collection = ref.token === "variable" ? ref.collection ?? "" : "";
  return ref.token + "|" + kind + "|" + (ref.id ?? "") + "|" + (ref.name ?? "") + "|" + collection;
}

export interface ResolvedVariable {
  variable: Variable;
  /** The default mode's value, aliases followed — what a node shows unless a mode overrides it. */
  literal: VariableValue;
  /** Every mode's value, aliases followed. Font words load each of these, since a mode switch re-fonts the node. */
  values: VariableValue[];
}

export interface ResolvedTokens {
  variables: ReadonlyMap<string, ResolvedVariable>;
  styles: ReadonlyMap<string, BaseStyle>;
  modes: ReadonlyMap<string, ResolvedVariableMode>;
}

export const NO_TOKENS: ResolvedTokens = { variables: new Map(), styles: new Map(), modes: new Map() };

export function mergeResolvedTokens(...all: readonly ResolvedTokens[]): ResolvedTokens {
  const variables = new Map<string, ResolvedVariable>();
  const styles = new Map<string, BaseStyle>();
  const modes = new Map<string, ResolvedVariableMode>();
  for (const t of all) {
    t.variables.forEach((v, k) => variables.set(k, v));
    t.styles.forEach((s, k) => styles.set(k, s));
    t.modes.forEach((m, k) => modes.set(k, m));
  }
  return { variables, styles, modes };
}

// Keys whose values are raw author input or live-tree bookkeeping, never compiled IR — a raw
// `{ variable }` there is compiled (and walked) wherever it actually lands.
const UNCOMPILED_KEYS = new Set(["source", "authoring", "overrides", "slots", "componentProperties", "component"]);

/**
 * Every TokenRef in compiled IR — a structural walk rather than a list of paint and text sites, so a
 * new bindable word is covered the day it compiles to a ref, with no second list to keep in step.
 */
export function collectTokenRefs(roots: readonly unknown[]): TokenRef[] {
  const out: TokenRef[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (isTokenRef(value)) { out.push(value); return; }
    if (Array.isArray(value)) { value.forEach(visit); return; }
    for (const [key, child] of Object.entries(value)) if (!UNCOMPILED_KEYS.has(key)) visit(child);
  };
  roots.forEach(visit);
  return out;
}

const STYLE_TYPE_NOUN: Record<StyleType, string> = { PAINT: "color", EFFECT: "effect", TEXT: "text" };
const LIST_CAP = 5;

function capped(items: readonly string[]): string {
  const shown = items.slice(0, LIST_CAP).join("; ");
  return items.length > LIST_CAP ? shown + "; and " + (items.length - LIST_CAP) + " more" : shown;
}

/**
 * Resolve every ref before the seal. Unknown, ambiguous and wrong-kind tokens throw here, naming the
 * word and listing candidates, so a bad name costs zero writes. Lookups are deduped by tokenKey, and each
 * tier of a name's reach loads at most once (TokenLookups).
 */
export async function resolveTokenRefs(refs: readonly TokenRef[]): Promise<ResolvedTokens> {
  if (!refs.length) return NO_TOKENS;
  const variables = new Map<string, ResolvedVariable>();
  const styles = new Map<string, BaseStyle>();
  const modes = new Map<string, ResolvedVariableMode>();
  const lookups = new TokenLookups();
  for (const ref of refs) {
    const key = tokenKey(ref);
    if (variables.has(key) || styles.has(key) || modes.has(key)) continue;
    if (ref.token === "variable") {
      const variable = await lookups.variable(ref);
      variables.set(key, await describeVariable(variable));
    } else if (ref.token === "style") {
      styles.set(key, await lookups.style(ref));
    } else {
      modes.set(key, await resolveVariableModeRef(ref, lookups.collectionReach()));
    }
  }
  return { variables, styles, modes };
}

/** A variable a name could mean. A library one is known by key until a write imports it. */
interface VariableCandidate {
  name: string;
  collection: string;
  key: string;
  resolvedType: Variable["resolvedType"];
  variable?: Variable;
  /** Where it lives, for an ambiguity error: collection and id, or library and collection. */
  describe(): Promise<string>;
}

/**
 * Which token a name binds, shared by writes and reads: the file's local tokens first; when none has
 * that name, the tokens the current page uses and (variables only) the enabled libraries' together.
 * A local token never loses to a farther one; any two candidates past it are ambiguous. A variable's
 * collection, when given, narrows every tier before the tiers are weighed.
 *
 * A read drops the id only when the name binds from ANY page (variableBinding, nameBindsStyle): a
 * unique local token, or a library variable unique among enabled libraries with no local namesake —
 * by name alone, or else by name within its collection. A token reached only through what a page uses
 * keeps its id, since another page can use a different token of that name. Library styles have no
 * tier — Figma gives plugins no list of them — so they always keep theirs.
 *
 * Each tier loads lazily, once per instance; the library listing once per run (enabledLibraryListing).
 */
export class TokenLookups {
  private localVariables?: Promise<Variable[]>;
  private localStyles?: Promise<BaseStyle[]>;
  private pageUsed?: Promise<{ variables: Variable[]; styles: BaseStyle[] }>;
  private libraryCandidates?: Promise<VariableCandidate[]>;
  private localCandidateList?: Promise<VariableCandidate[]>;
  private localCollections?: Promise<VariableCollection[]>;
  private collections = new Map<string, Promise<VariableCollection | null>>();

  async variable(ref: VariableRef): Promise<Variable> {
    if (ref.id !== undefined) {
      const byId = VARIABLE_ID.test(ref.id)
        ? await figma.variables.getVariableByIdAsync(ref.id)
        : await figma.variables.importVariableByKeyAsync(ref.id).catch(() => null);
      if (byId) return this.checkVariableKind(byId, ref);
      if (ref.name === undefined) throw new FlcmError("authoring", "no variable has the id " + JSON.stringify(ref.id) + " in this file — it may be deleted, or from a library this file hasn't enabled. Name it instead.", { path: ref.word });
    }
    const name = ref.name!;
    const named = await this.variablesNamed(name, ref.collection);
    const fitting = named.filter((v) => v.resolvedType === ref.resolvedType);
    if (fitting.length === 1) return fitting[0].variable ?? figma.variables.importVariableByKeyAsync(fitting[0].key);
    if (fitting.length > 1) {
      const sameCollection = new Set(fitting.map((v) => v.collection)).size < fitting.length;
      throw new FlcmError(
        "authoring",
        fitting.length + " " + ref.resolvedType + " variables are named " + JSON.stringify(name) +
          (sameCollection ? " — name one by its id: " : " — name one as { name, collection }: ") +
          capped(await Promise.all(fitting.map((v) => v.describe()))) + ".",
        { path: ref.word },
      );
    }
    const where = ref.collection === undefined ? "" : " in a collection named " + JSON.stringify(ref.collection);
    if (named.length) throw new FlcmError("authoring", "the variable " + JSON.stringify(name) + where + " is " + named[0].resolvedType + ", and this property needs a " + ref.resolvedType + " variable. Name one of that type, or give the literal.", { path: ref.word });
    const elsewhere = ref.collection === undefined ? [] : await this.variablesNamed(name);
    if (elsewhere.length) {
      throw new FlcmError("authoring", "no variable named " + JSON.stringify(name) + where + "; it is in " + capped(await Promise.all(elsewhere.map((v) => v.describe()))) + ". Name that collection, or drop collection.", { path: ref.word });
    }
    const all = [...(await this.localVars()), ...(await this.page()).variables].filter((v) => v.resolvedType === ref.resolvedType);
    const near = closestWords(name, all.map((v) => v.name));
    throw new FlcmError(
      "authoring",
      "no " + ref.resolvedType + " variable is named " + JSON.stringify(name) + where + " in this file's variables, on this page or in its enabled libraries" +
        (ref.id !== undefined ? " (and its id " + JSON.stringify(ref.id) + " is gone)" : "") +
        (near.length ? ". Nearest: " + capped(near.map((n) => JSON.stringify(n))) : ". Call flcm.designTokens() to list the variables you can bind") + ".",
      { path: ref.word },
    );
  }

  async style(ref: StyleRef): Promise<BaseStyle> {
    if (ref.id !== undefined) {
      const byId = STYLE_ID.test(ref.id) ? await figma.getStyleByIdAsync(ref.id) : await this.styleByKey(ref.id);
      if (byId) return this.checkStyleKind(byId, ref);
      if (ref.name === undefined) throw new FlcmError("authoring", "no style has the id " + JSON.stringify(ref.id) + " in this file — it may be deleted, or from a library this file hasn't enabled. Name it instead.", { path: ref.word });
    }
    const name = ref.name!;
    const named = await this.stylesNamed(name);
    const fitting = named.filter((s) => s.type === ref.styleType);
    if (fitting.length === 1) return fitting[0];
    if (fitting.length > 1) {
      throw new FlcmError(
        "authoring",
        fitting.length + " " + STYLE_TYPE_NOUN[ref.styleType] + " styles are named " + JSON.stringify(name) + " — name one by id: " +
          capped(fitting.map((s) => JSON.stringify(s.name) + " (id " + s.key + ")")) + ".",
        { path: ref.word },
      );
    }
    if (named.length) throw this.wrongStyleKind(named[0], ref);
    const all = [...(await this.local()), ...(await this.page()).styles].filter((s) => s.type === ref.styleType);
    const near = closestWords(name, all.map((s) => s.name));
    throw new FlcmError(
      "authoring",
      "no " + STYLE_TYPE_NOUN[ref.styleType] + " style is named " + JSON.stringify(name) + " in this file's styles or on this page" +
        (ref.id !== undefined ? " (and its id " + JSON.stringify(ref.id) + " is gone)" : "") +
        (near.length ? ". Nearest: " + capped(near.map((n) => JSON.stringify(n))) : ". Call flcm.designTokens() to list the styles you can link") + ".",
      { path: ref.word },
    );
  }

  /**
   * What writing this variable back needs to bind it, whichever page is current: its name alone, its
   * name within its collection, or neither (the read keeps the id). The read's cue to drop the id.
   */
  async variableBinding(variable: Variable): Promise<"name" | "collection" | undefined> {
    const binds = async (collection?: string) => {
      const reach = async (tier: () => Promise<VariableCandidate[]>) =>
        (await tier()).filter((v) => v.name === variable.name && (collection === undefined || v.collection === collection));
      const local = await reach(() => this.localCandidates());
      const fitting = (local.length ? local : await reach(() => this.library())).filter((v) => v.resolvedType === variable.resolvedType);
      return fitting.length === 1 && fitting[0].key === variable.key;
    };
    if (await binds()) return "name";
    return (await binds(await this.collectionName(variable))) ? "collection" : undefined;
  }

  /** The name of a variable's collection, or its id when Figma can't hand the collection back. */
  async collectionName(variable: Variable): Promise<string> {
    const id = variable.variableCollectionId;
    let collection = this.collections.get(id);
    if (!collection) this.collections.set(id, collection = figma.variables.getVariableCollectionByIdAsync(id));
    return (await collection)?.name ?? id;
  }

  /** The tiers a collection name reaches (variable-modes.ts), each loaded once per instance. */
  collectionReach(): CollectionReach {
    return {
      local: () => (this.localCollections ??= figma.variables.getLocalVariableCollectionsAsync()),
      library: () => enabledLibraryListing(),
    };
  }

  /** Whether writing this collection's name alone finds it again, whichever page is current. */
  nameBindsCollection(collection: VariableCollection): Promise<boolean> {
    return collectionNameBinds(collection, this.collectionReach());
  }

  /** Whether writing this style's name alone binds this style, whichever page is current. */
  async nameBindsStyle(style: BaseStyle): Promise<boolean> {
    const fitting = (await this.local()).filter((s) => s.name === style.name && s.type === style.type);
    return fitting.length === 1 && fitting[0].id === style.id;
  }

  /** The file's own variables, listed once per instance. */
  fileVariables(): Promise<Variable[]> {
    return this.localVars();
  }

  /** The file's own paint, effect and text styles, listed once per instance. */
  fileStyles(): Promise<BaseStyle[]> {
    return this.local();
  }

  /**
   * Tokens past the local tier that a bare name reaches today, described for a warning: once a local
   * token takes the name, that name binds the local one instead.
   */
  async farNamesakes(token: "variable" | "style", name: string): Promise<string[]> {
    if (token === "style") return (await this.page()).styles.filter((s) => s.remote && s.name === name).map((s) => JSON.stringify(s.name) + " (library style, key " + s.key + ")");
    const page = (await Promise.all((await this.page()).variables.filter((v) => v.remote && v.name === name).map((v) => this.candidate(v))));
    const library = (await this.library()).filter((v) => v.name === name && !page.some((p) => p.key === v.key));
    return Promise.all([...page, ...library].map((v) => v.describe()));
  }

  private async variablesNamed(name: string, collection?: string): Promise<VariableCandidate[]> {
    const fits = (v: VariableCandidate) => v.name === name && (collection === undefined || v.collection === collection);
    const local = (await this.localCandidates()).filter(fits);
    if (local.length) return local;
    // A used library variable is usually in an enabled library too: one token, by key, not two.
    const page = (await Promise.all((await this.page()).variables.map((v) => this.candidate(v)))).filter(fits);
    const library = (await this.library()).filter((v) => fits(v) && !page.some((p) => p.key === v.key));
    return [...page, ...library];
  }

  private localCandidates(): Promise<VariableCandidate[]> {
    this.localCandidateList ??= this.localVars().then((vars) => Promise.all(vars.map((v) => this.candidate(v))));
    return this.localCandidateList;
  }

  private async stylesNamed(name: string): Promise<BaseStyle[]> {
    const local = (await this.local()).filter((s) => s.name === name);
    return local.length ? local : (await this.page()).styles.filter((s) => s.name === name);
  }

  private async candidate(v: Variable): Promise<VariableCandidate> {
    const collection = await this.collectionName(v);
    return {
      name: v.name, collection, key: v.key, resolvedType: v.resolvedType, variable: v,
      describe: async () => JSON.stringify(v.name) + " (collection " + JSON.stringify(collection) + ", id " + v.id + ")",
    };
  }

  private library(): Promise<VariableCandidate[]> {
    this.libraryCandidates ??= enabledLibraryListing().then((listing) => listing.flatMap(({ collection, variables }) => (variables ?? []).map((v) => ({
      name: v.name, collection: collection.name, key: v.key, resolvedType: v.resolvedType,
      describe: async () => JSON.stringify(v.name) + " (library " + JSON.stringify(collection.libraryName) + ", collection " + JSON.stringify(collection.name) + ", key " + v.key + ")",
    }))));
    return this.libraryCandidates;
  }

  // The read's style id is the style's key, the one id REST and the plugin share (a plugin id is
  // file-local). Local and page-used styles answer first; importing is how a library style is reached.
  private async styleByKey(key: string): Promise<BaseStyle | null> {
    const known = [...(await this.local()), ...(await this.page()).styles].find((s) => s.key === key);
    if (known) return known;
    return figma.importStyleByKeyAsync(key).catch(() => null);
  }

  private localVars(): Promise<Variable[]> {
    this.localVariables ??= figma.variables.getLocalVariablesAsync();
    return this.localVariables;
  }

  private local(): Promise<BaseStyle[]> {
    this.localStyles ??= Promise.all([
      figma.getLocalPaintStylesAsync(), figma.getLocalEffectStylesAsync(), figma.getLocalTextStylesAsync(),
    ]).then((lists) => ([] as BaseStyle[]).concat(...lists));
    return this.localStyles;
  }

  private checkVariableKind(v: Variable, ref: VariableRef): Variable {
    if (v.resolvedType !== ref.resolvedType) throw this.wrongVariableKind(v, ref);
    return v;
  }

  private wrongVariableKind(v: Variable, ref: VariableRef): FlcmError {
    return new FlcmError(
      "authoring",
      "the variable " + JSON.stringify(v.name) + " (id " + v.id + ") is " + v.resolvedType + ", and this property needs a " + ref.resolvedType + " variable. Name one of that type, or give the literal.",
      { path: ref.word },
    );
  }

  private checkStyleKind(s: BaseStyle, ref: StyleRef): BaseStyle {
    if (s.type !== ref.styleType) throw this.wrongStyleKind(s, ref);
    return s;
  }

  private wrongStyleKind(s: BaseStyle, ref: StyleRef): FlcmError {
    return new FlcmError(
      "authoring",
      "the style " + JSON.stringify(s.name) + " (id " + s.key + ") is a " + s.type + " style, and this property needs a " + ref.styleType + " style. Name one of that type.",
      { path: ref.word },
    );
  }

  private page(): Promise<{ variables: Variable[]; styles: BaseStyle[] }> {
    this.pageUsed ??= scanUsedTokens([figma.currentPage]);
    return this.pageUsed;
  }
}

/** One enabled library collection and its variables, or null for one the user can't open. */
export interface LibraryCollectionListing { collection: LibraryVariableCollection; variables: LibraryVariable[] | null }

// Keyed by the teamLibrary object, so a test's fresh mock lists afresh. Live, the preamble is evaluated
// anew for every run, so this lasts one run: short enough that the enabled set can't change under it.
const libraryListings = new WeakMap<object, Promise<LibraryCollectionListing[]>>();

/** Every enabled library collection's variables, listed once per run — it rides the network. */
export function enabledLibraryListing(): Promise<LibraryCollectionListing[]> {
  const teamLibrary = figma.teamLibrary;
  let listing = libraryListings.get(teamLibrary);
  if (!listing) {
    listing = (async () => {
      const collections = await teamLibrary.getAvailableLibraryVariableCollectionsAsync();
      const lists = await Promise.all(collections.map((c) => teamLibrary.getVariablesInLibraryCollectionAsync(c.key).catch(() => null)));
      return collections.map((collection, i) => ({ collection, variables: lists[i] }));
    })();
    libraryListings.set(teamLibrary, listing);
  }
  return listing;
}

// Grid styles are left out: nothing flcm writes binds one, and every field read here is a host call,
// which across a large file is most of the scan's cost.
const STYLE_ID_FIELDS = ["fillStyleId", "strokeStyleId", "effectStyleId"] as const;
const TEXT_STYLE_ID_FIELDS = [...STYLE_ID_FIELDS, "textStyleId"] as const;

/**
 * The tokens these pages' nodes are bound to: every alias under `boundVariables`, which already lists
 * the bindings of a node's paints (`fills`, `strokes`) and effects beside its own fields, plus each
 * style slot's id. Nothing else is read per node: on a 61k-node file each extra field costs seconds.
 * The pages must already be loaded — the current page always is.
 */
export async function scanUsedTokens(pages: readonly PageNode[]): Promise<{ variables: Variable[]; styles: BaseStyle[] }> {
  const variableIds = new Set<string>();
  const styleIds = new Set<string>();
  const collectAliases = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(collectAliases); return; }
    if (!isPlainObject(value)) return;
    if (value.type === "VARIABLE_ALIAS" && typeof value.id === "string") { variableIds.add(value.id); return; }
    Object.values(value).forEach(collectAliases);
  };
  for (const node of pages.flatMap((page) => page.findAll()) as any[]) {
    collectAliases(node.boundVariables);
    const text = node.type === "TEXT";
    let mixed = false;
    for (const field of text ? TEXT_STYLE_ID_FIELDS : STYLE_ID_FIELDS) {
      const id = node[field];
      if (typeof id === "string" && id) styleIds.add(id);
      else if (typeof id === "symbol") mixed = true;
    }
    // Text whose ranges disagree reads figma.mixed; its ranges hold the tokens.
    if (text && (mixed || typeof node.fills === "symbol")) {
      for (const segment of node.getStyledTextSegments(["textStyleId", "fillStyleId", "fills", "boundVariables"])) {
        for (const id of [segment.textStyleId, segment.fillStyleId]) if (id) styleIds.add(id);
        collectAliases(segment.boundVariables);
        for (const paint of segment.fills) collectAliases(paint.boundVariables);
      }
    }
  }
  const variables = (await Promise.all([...variableIds].map((id) => figma.variables.getVariableByIdAsync(id)))).filter((v): v is Variable => !!v);
  const styles = (await Promise.all([...styleIds].map((id) => figma.getStyleByIdAsync(id)))).filter((s): s is BaseStyle => !!s);
  return { variables, styles };
}

/** A live variable as a write binds it: its default-mode literal and every mode's, aliases followed. */
export async function describeVariable(variable: Variable): Promise<ResolvedVariable> {
  const collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId);
  const defaultMode = collection ? collection.defaultModeId : Object.keys(variable.valuesByMode)[0];
  const literal = (await followAliases(variable.valuesByMode[defaultMode], 0))[0];
  const values: VariableValue[] = [];
  for (const value of Object.values(variable.valuesByMode)) values.push(...(await followAliases(value, 0)));
  return { variable, literal, values };
}

// An alias's target may live in another collection with its own modes, so following one yields every
// value the target can take.
async function followAliases(value: VariableValue, depth: number): Promise<VariableValue[]> {
  if (!isPlainObject(value) || value.type !== "VARIABLE_ALIAS") return [value];
  if (depth > 16) throw new FlcmError("figma", "the variable alias chain through " + String(value.id) + " is too deep to follow (a cycle?). Bind a variable further down the chain, or give the literal.");
  const target = await figma.variables.getVariableByIdAsync(value.id as string);
  if (!target) return [];
  const out: VariableValue[] = [];
  for (const v of Object.values(target.valuesByMode)) out.push(...(await followAliases(v, depth + 1)));
  return out;
}

// ---- apply ----

function resolvedVariable(ref: VariableRef, tokens: ResolvedTokens | undefined): ResolvedVariable {
  const hit = tokens?.variables.get(tokenKey(ref));
  if (!hit) throw new FlcmError("internal", "the variable this property names was not looked up before the call wrote it.", { path: ref.word });
  return hit;
}

export function variableFor(ref: VariableRef, tokens: ResolvedTokens | undefined): Variable {
  return resolvedVariable(ref, tokens).variable;
}

/** What a bound word shows in the default mode — the literal a write lands before (or instead of) binding. */
export function variableLiteral(ref: VariableRef, tokens: ResolvedTokens | undefined): VariableValue {
  return resolvedVariable(ref, tokens).literal;
}

/** Every value a bound word can take across modes. */
export function variableValues(ref: VariableRef, tokens: ResolvedTokens | undefined): readonly VariableValue[] {
  return resolvedVariable(ref, tokens).values;
}

/** The collection and mode a `variableModes` entry resolved to in prepare. */
export function variableModeFor(ref: VariableModeRef, tokens: ResolvedTokens | undefined): ResolvedVariableMode {
  const hit = tokens?.modes.get(tokenKey(ref));
  if (!hit) throw new FlcmError("internal", "the collection this mode names was not looked up before the call wrote it.", { path: ref.word });
  return hit;
}

export function styleFor(ref: StyleRef, tokens: ResolvedTokens | undefined): BaseStyle {
  const hit = tokens?.styles.get(tokenKey(ref));
  if (!hit) throw new FlcmError("internal", "the style this property names was not looked up before the call wrote it.", { path: ref.word });
  return hit;
}

/**
 * Write one node field that a variable may stand in for: bind the variable, or write the literal. A
 * literal over a bound field unbinds it first — the binding would otherwise keep driving the field, and
 * whether a literal write detaches it is not something the plugin API promises for node fields.
 */
export function writeBindable(node: any, field: VariableBindableNodeField | VariableBindableTextField, value: Bindable<unknown>, tokens: ResolvedTokens | undefined): void {
  if (isTokenRef(value)) {
    node.setBoundVariable(field, variableFor(value as VariableRef, tokens));
    return;
  }
  unbindField(node, field);
  node[field] = value;
}

/** Drop a field's binding, if it has one, before a literal write that doesn't go through writeBindable. */
export function unbindField(node: any, field: VariableBindableNodeField | VariableBindableTextField): void {
  const bound = node.boundVariables;
  if (bound && bound[field] && "setBoundVariable" in node) node.setBoundVariable(field, null);
}
