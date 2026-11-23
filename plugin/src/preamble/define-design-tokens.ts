/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// define-design-tokens — flcm.defineDesignTokens(definition), the write that takes what designTokens()
// lists: collections with their modes, variables with a value per mode, and paint, effect and text
// styles. An upsert keyed by name: a local token of that name (within its collection, for a
// variable) is updated in the fields given, and with none a local token is created. Re-running a call
// changes nothing, and a listing copied from another file recreates its tokens.
//
// One verb under the lock (mutation-lock.ts), its three phases split as every verb's are:
//   prepare  shape-check the whole input (token-definition.ts), find every named token among the
//            file's local ones, compile every value through the node write's own compilers, resolve
//            every alias and binding (this call's tokens first, then TokenLookups), refuse cycles,
//            and load the text styles' fonts. Every refusal lands here, before the first write.
//   apply    synchronous: create, rename and re-mode collections; create and update variables, then
//            write their values (so an alias can name a token this call creates); write styles; read
//            every value back; and only then the destructive writes (mode and token removals).
//
// Rollback is the verb's own, not the lock's undo: whether Figma's undo covers variable and style
// writes is not yet probed live (annotation categories are not covered), so every write before the
// removals journals its inverse, a failure replays the journal, and the lock is told the failure is
// compensated. A removal can't be journaled (a recreated token is a different token, its bindings
// gone), which is why removals come last.
import { sceneFigma as figma } from "./scene-access.js";
import { FlcmError, appendToFailure, describeFailure, locatedParse } from "./flcm-error.js";
import { compensatedMutationFailure, enterMutatingVerb, type VerbResultBuilder } from "./mutation-lock.js";
import {
  collectTokenRefs, compileVariableRef, describeVariable, isStyleInput, isVariableInput, tokenKey, TokenLookups, unbindField, writeBindable,
  type ResolvedTokens, type ResolvedVariable,
} from "./tokens.js";
import { checkScopes, parseTokenDefinition, type CollectionDefinition, type DefinedVariableType, type StyleDefinition, type TokenDefinition, type TokenRemoval, type VariableDefinition } from "./token-definition.js";
import { compilePaintWord } from "./compile-nodes.js";
import { normalizeEffects } from "./effects-input.js";
import { compileTextStyleWords, TEXT_STYLE_COVERED_WORDS } from "./compile-text.js";
import { liveFontWords, loadFontForRun, loadFontsForTree, resolveFont, fontDivergences, type FontMap } from "./fonts.js";
import { DECORATION, toFigmaPaints, warnFontDivergences } from "./bridge.js";
import { toFigmaEffects } from "./effects.js";
import { warnings } from "./warnings.js";
import { isTokenRef, namesFontIdentity, type DesignTokenCodeSyntax, type RemovedDesignToken, type VariableRef, type WriteEffect, type WriteNode, type WritePaintStack, type WriteTextStyle } from "./ir.js";
import { parseCssColor, UNIT_CSS_BOX } from "@framelink/core";

const VERB = "defineDesignTokens";

/** What apply hands the reply: the tokens it wrote, by id, and what it removed. */
export interface DefinedTokenIds {
  collections: string[];
  variables: string[];
  styles: string[];
  removed: RemovedToken[];
}
type RemovedToken = RemovedDesignToken;

export function defineDesignTokens(input: unknown): Promise<DefinedTokenIds> {
  return enterMutatingVerb(VERB, () => prepareDefinition(input), (plan) => plan, applyDefinition);
}

// ---- prepare: the plan ----

/** A mode the collection ends with: one it has (by id), its first when the call creates it, or one the call adds. */
interface ModePlan { name: string; liveId?: string; placeholder?: true }

interface CollectionPlan {
  at: string;
  live?: VariableCollection;
  /** Its name once the call is done. */
  name: string;
  /** The name the definition gives it, which after a rename is its old one: a variable may name either. */
  definedAs?: string;
  /** Each mode rename, in the order the definition gives them, so a chain (B → C, then A → B) never collides. */
  modeRenames: { id: string; from: string; to: string }[];
  renamed: boolean;
  modes: ModePlan[];
  /** Modes the call removes, by id: written last. */
  removeModes: { name: string; id: string }[];
}

type PlannedValue = { literal: VariableValue } | { alias: AliasTarget };
type AliasTarget = { plan: VariablePlan } | { variable: Variable };

interface VariablePlan {
  def: VariableDefinition;
  collection: CollectionPlan;
  live?: Variable;
  type: DefinedVariableType;
  name: string;
  values: Map<string, PlannedValue>;
  /** The binding a style value makes to it, filled with the variable once apply creates it. */
  binding?: ResolvedVariable;
  /** Set by apply when this call made the variable. */
  created?: true;
}

interface StylePlan {
  def: StyleDefinition;
  live?: BaseStyle;
  type: "PAINT" | "EFFECT" | "TEXT";
  name: string;
  paints?: WritePaintStack;
  effects?: WriteEffect[];
  text?: WriteTextStyle;
  /** An updated text style's bindings before the call, for the journal to restore. */
  priorBindings?: Map<VariableBindableTextField, Variable>;
}

type RemovalPlan =
  | { kind: "variable"; live: Variable; removed: RemovedToken }
  | { kind: "style"; live: BaseStyle; removed: RemovedToken }
  | { kind: "collection"; live: VariableCollection; removed: RemovedToken };

interface DefinitionPlan {
  collections: CollectionPlan[];
  variables: VariablePlan[];
  styles: StylePlan[];
  removals: RemovalPlan[];
  tokens: ResolvedTokens;
  fonts: FontMap;
}

const refuse = (problem: string, path: string) => new FlcmError("authoring", problem, { path });
const quoted = (names: readonly string[]) => names.map((n) => JSON.stringify(n)).join(", ");

async function prepareDefinition(input: unknown): Promise<DefinitionPlan> {
  const definition = parseTokenDefinition(input);
  if (definition.skippedRemote.length) {
    warnings.add({ id: null, message: "flcm.defineDesignTokens: library tokens are never edited, so " + definition.skippedRemote.join(", ") + " stayed as the library has them." });
  }
  const lookups = new TokenLookups();
  const localCollections = await figma.variables.getLocalVariableCollectionsAsync();
  const localVariables = await lookups.fileVariables();
  const localStyles = await lookups.fileStyles();
  const collections = planCollections(definition.collections, localCollections);
  const collectionFor = collectionResolver(collections, localCollections);
  const variables = await resolveVariableValues(
    definition.variables.map((def) => planVariable(def, collectionFor(def.collection, def.at + ".collection"), localVariables)), lookups);
  await refuseAliasCycles(variables);
  const styles = definition.styles.map((def) => planStyle(def, localStyles));
  const tokens = await resolveStyleBindings(styles, variables, lookups);
  const fonts = await loadStyleFonts(styles, tokens);
  const removals = planRemovals(definition.remove, { collections: localCollections, variables: localVariables, styles: localStyles }, { collections, variables, styles, tokens });
  for (const plan of variables) if (!plan.live) await warnFarNamesakes(lookups, "variable", plan.name);
  for (const plan of styles) if (!plan.live) await warnFarNamesakes(lookups, "style", plan.name);
  return { collections, variables, styles, removals, tokens, fonts };
}

async function warnFarNamesakes(lookups: TokenLookups, token: "variable" | "style", name: string): Promise<void> {
  const far = await lookups.farNamesakes(token, name);
  if (far.length) {
    warnings.add({ id: null, message: "flcm.defineDesignTokens: the new local " + token + " " + JSON.stringify(name) + " shares its name with " + far.join(", ") + ". From now on the bare name binds the local one." });
  }
}

function planCollections(defs: readonly CollectionDefinition[], local: readonly VariableCollection[]): CollectionPlan[] {
  return defs.map((def) => {
    const named = (name: string) => local.filter((c) => c.name === name);
    let matches = named(def.name);
    // A rename an earlier run already made: the collection goes by its new name now.
    if (!matches.length && def.rename !== undefined) matches = named(def.rename);
    if (matches.length > 1) throw refuse("this file has " + matches.length + " collections named " + JSON.stringify(matches[0].name) + ", so the name picks none. Rename one in Figma first.", def.at + ".name");
    const live = matches[0];
    const name = def.rename ?? def.name;
    if (def.rename !== undefined && live && live.name !== def.rename && named(def.rename).length) {
      throw refuse("another collection is already named " + JSON.stringify(def.rename) + ".", def.at + ".rename");
    }
    const plan: CollectionPlan = {
      at: def.at, live, name, definedAs: def.name, renamed: !!live && live.name !== name, modeRenames: [],
      modes: live ? live.modes.map((m) => ({ name: m.name, liveId: m.modeId })) : [{ name: "", placeholder: true }],
      removeModes: [],
    };
    planModes(plan, def);
    return plan;
  });
}

// Renames first, then removals, then the modes it must have: the names each step reads are the
// previous step's results, which is how the call itself reads them.
function planModes(plan: CollectionPlan, def: CollectionDefinition): void {
  const at = (key: string) => def.at + "." + key;
  const byName = (name: string) => plan.modes.find((m) => m.name === name);
  for (const [from, to] of def.renameModes) {
    const mode = byName(from);
    if (mode && !mode.placeholder) {
      if (from !== to && byName(to)) throw refuse("the collection already has a mode named " + JSON.stringify(to) + ".", at("renameModes." + from));
      if (from !== to) plan.modeRenames.push({ id: mode.liveId!, from, to });
      mode.name = to;
    } else if (!byName(to)) {
      throw refuse("the collection has no mode named " + JSON.stringify(from) + ". Its modes: " + quoted(liveModeNames(plan)) + ".", at("renameModes." + from));
    }
  }
  for (const name of def.removeModes) {
    if (def.modes?.includes(name)) throw refuse("lists " + JSON.stringify(name) + " in both modes and removeModes. Keep it or remove it.", at("removeModes"));
    const mode = byName(name);
    if (!mode || mode.placeholder) continue; // already gone
    if (mode.liveId === plan.live!.defaultModeId) {
      throw refuse(JSON.stringify(name) + " is the collection's default mode, which the plugin API can't remove or replace. Rename it instead.", at("removeModes"));
    }
    plan.modes = plan.modes.filter((m) => m !== mode);
    plan.removeModes.push({ name, id: mode.liveId! });
  }
  const wanted = def.modes ?? [];
  const placeholder = plan.modes.find((m) => m.placeholder);
  if (placeholder) placeholder.name = wanted[0] ?? "Mode 1";
  for (const name of wanted) if (!byName(name)) plan.modes.push({ name });
}

function liveModeNames(plan: CollectionPlan): string[] {
  return plan.modes.filter((m) => !m.placeholder).map((m) => m.name);
}

// A variable names its collection as the call leaves it: a collection defined here by its new name or
// its old, else a local collection by name.
function collectionResolver(plans: CollectionPlan[], local: readonly VariableCollection[]): (name: string, at: string) => CollectionPlan {
  const extra = new Map<string, CollectionPlan>();
  return (name, at) => {
    const defined = plans.find((p) => p.name === name) ?? plans.find((p) => p.live?.name === name || p.definedAs === name);
    if (defined) return defined;
    const known = extra.get(name);
    if (known) return known;
    const matches = local.filter((c) => c.name === name);
    if (matches.length > 1) throw refuse("this file has " + matches.length + " collections named " + JSON.stringify(name) + ", so the name picks none. Rename one in Figma first.", at);
    if (!matches.length) {
      const names = [...new Set([...plans.map((p) => p.name), ...local.map((c) => c.name)])];
      throw refuse("no collection is named " + JSON.stringify(name) + (names.length ? " (this file's: " + quoted(names) + ")" : "") +
        '. Define it in collections: [{ name: ' + JSON.stringify(name) + ', modes: [...] }].', at);
    }
    const live = matches[0];
    const plan: CollectionPlan = { at, live, name, renamed: false, modeRenames: [], modes: live.modes.map((m) => ({ name: m.name, liveId: m.modeId })), removeModes: [] };
    extra.set(name, plan);
    return plan;
  };
}

// A plan with its values compiled but its aliases not yet resolved: an alias may name a variable a
// later entry defines, so resolving waits until every entry is planned.
type PlannedVariable = { plan: VariablePlan; compiled: Map<string, CompiledValue> };

function planVariable(def: VariableDefinition, collection: CollectionPlan, local: readonly Variable[]): PlannedVariable {
  const inCollection = (name: string) => collection.live ? local.filter((v) => v.variableCollectionId === collection.live!.id && v.name === name) : [];
  let live = inCollection(def.name)[0];
  if (!live && def.rename !== undefined) live = inCollection(def.rename)[0];
  const name = def.rename ?? def.name;
  if (def.rename !== undefined && live && live.name !== def.rename && inCollection(def.rename).length) {
    throw refuse("collection " + JSON.stringify(collection.name) + " already has a variable named " + JSON.stringify(def.rename) + ".", def.at + ".rename");
  }
  if (live && def.type !== undefined && def.type !== live.resolvedType) {
    throw refuse("the variable " + JSON.stringify(live.name) + " is " + live.resolvedType + ", and Figma can't change a variable's type. Remove it and define it again, or keep " + live.resolvedType + ".", def.at + ".type");
  }
  if (!live && def.type === undefined) throw refuse("creates " + JSON.stringify(name) + " in " + JSON.stringify(collection.name) + ", so it needs its type: COLOR, FLOAT, STRING or BOOLEAN.", def.at);
  const type = (live ? live.resolvedType : def.type) as DefinedVariableType;
  if (def.scopes) checkScopes(def.scopes, type, def.at + ".scopes");
  const plan: VariablePlan = { def, collection, live, type, name, values: new Map() };
  const compiled = new Map<string, CompiledValue>();
  const modeNames = collection.modes.map((m) => m.name);
  const removed = collection.removeModes.map((m) => m.name);
  const entries: [string, unknown][] = def.values === undefined ? [] : "every" in def.values ? modeNames.map((m) => [m, (def.values as { every: unknown }).every]) : def.values.byMode;
  for (const [mode, raw] of entries) {
    const at = def.at + ".values" + ("every" in (def.values ?? {}) ? "" : "." + mode);
    if (!modeNames.includes(mode)) {
      throw refuse((removed.includes(mode) ? JSON.stringify(mode) + " is a mode this call removes" : "collection " + JSON.stringify(collection.name) + " has no mode named " + JSON.stringify(mode)) +
        ". Its modes: " + quoted(modeNames) + ".", at);
    }
    compiled.set(mode, compileValue(raw, type, at));
  }
  if (!live) {
    const missing = modeNames.filter((m) => !compiled.has(m));
    if (missing.length) throw refuse("creates " + JSON.stringify(name) + " without a value for " + quoted(missing) + ". Give every mode a value, or one value for all: values: " + valueExample(type) + ".", def.at + ".values");
  }
  return { plan, compiled };
}

function valueExample(type: DefinedVariableType): string {
  return { COLOR: '"#FFFFFF"', FLOAT: "16", STRING: '"Inter"', BOOLEAN: "true" }[type];
}

type CompiledValue = { literal: VariableValue } | { aliasRef: VariableRef };

function compileValue(raw: unknown, type: DefinedVariableType, at: string): CompiledValue {
  if (isVariableInput(raw)) return { aliasRef: compileVariableRef(raw, at, type) };
  const wrong = () => refuse("a " + type + " value must be " + { COLOR: "a CSS colour", FLOAT: "a number", STRING: "a string", BOOLEAN: "true or false" }[type] + " or an alias { variable } — got " + JSON.stringify(raw) + ".", at);
  if (type === "COLOR") {
    if (typeof raw !== "string") throw wrong();
    const { r, g, b, a } = locatedParse(() => parseCssColor(raw), at);
    return { literal: { r, g, b, a } };
  }
  if (type === "FLOAT") {
    if (typeof raw !== "number" || !Number.isFinite(raw)) throw wrong();
    return { literal: raw };
  }
  if (type === "STRING" ? typeof raw !== "string" : typeof raw !== "boolean") throw wrong();
  return { literal: raw as string | boolean };
}

/**
 * Every alias's target: a variable this call defines, by its name as the call leaves it (and its
 * collection, when the alias names one), else whatever a write binds by that name (TokenLookups).
 */
async function resolveVariableValues(planned: PlannedVariable[], lookups: TokenLookups): Promise<VariablePlan[]> {
  const plans = planned.map((p) => p.plan);
  for (const { plan, compiled } of planned) {
    for (const [mode, value] of compiled) {
      plan.values.set(mode, "literal" in value ? value : { alias: await resolveDefinedVariable(value.aliasRef, plans, lookups) });
    }
  }
  return plans;
}

async function resolveDefinedVariable(ref: VariableRef, plans: VariablePlan[], lookups: TokenLookups): Promise<AliasTarget> {
  if (ref.name !== undefined && ref.id === undefined) {
    const defined = plans.filter((p) => p.name === ref.name && (ref.collection === undefined || p.collection.name === ref.collection));
    if (defined.length > 1) {
      throw refuse("this call defines " + JSON.stringify(ref.name) + " in " + quoted(defined.map((p) => p.collection.name)) + ". Name one as { name, collection }.", ref.word);
    }
    if (defined.length === 1) {
      if (defined[0].type !== ref.resolvedType) throw refuse("the variable " + JSON.stringify(ref.name) + " is " + defined[0].type + ", and this needs a " + ref.resolvedType + " variable.", ref.word);
      return defined[0].live ? { variable: defined[0].live } : { plan: defined[0] };
    }
  }
  const variable = await lookups.variable(ref);
  // A variable the call defines may be the one the lookup found, under its old name.
  const plan = plans.find((p) => p.live?.id === variable.id);
  return plan ? { variable: plan.live! } : { variable };
}

// A cycle is followed mode by mode within a collection; an alias into another collection resolves in
// whichever of its modes applies where it is used, so it may reach any of them. The walk goes through
// live variables the call doesn't write too: one may alias a variable the call points back at it.
async function refuseAliasCycles(plans: VariablePlan[]): Promise<void> {
  const byLive = new Map(plans.filter((p) => p.live).map((p) => [p.live!.id, p]));
  const collections = new Map<string, Promise<VariableCollection | null>>();
  const collectionOf = (id: string) => {
    let hit = collections.get(id);
    if (!hit) collections.set(id, (hit = figma.variables.getVariableCollectionByIdAsync(id)));
    return hit;
  };
  // A step of the walk: a planned variable, or a live one the call leaves as it is.
  type Step = { plan: VariablePlan } | { variable: Variable };
  const stepOf = (target: AliasTarget): Step => {
    if ("plan" in target) return target;
    const plan = byLive.get(target.variable.id);
    return plan ? { plan } : target;
  };
  const collectionIdOf = (step: Step) => ("plan" in step ? step.plan.collection.live?.id ?? step.plan.collection : step.variable.variableCollectionId);
  const keyOf = (step: Step) => ("plan" in step ? "p" + plans.indexOf(step.plan) : "v" + step.variable.id);
  const nameOf = (step: Step) => ("plan" in step ? step.plan.name : step.variable.name);
  // The value in mode `mode` (a name), as the call leaves it.
  async function valueAt(step: Step, mode: string): Promise<AliasTarget | undefined> {
    if ("plan" in step) {
      const planned = step.plan.values.get(mode);
      if (planned) return "alias" in planned ? planned.alias : undefined;
      const live = step.plan.live;
      const id = step.plan.collection.modes.find((m) => m.name === mode)?.liveId;
      return live && id ? await liveAlias(live.valuesByMode[id]) : undefined;
    }
    const collection = await collectionOf(step.variable.variableCollectionId);
    const id = collection?.modes.find((m) => m.name === mode)?.modeId;
    return id ? await liveAlias(step.variable.valuesByMode[id]) : undefined;
  }
  async function modesOf(step: Step): Promise<string[]> {
    if ("plan" in step) return step.plan.collection.modes.map((m) => m.name);
    return ((await collectionOf(step.variable.variableCollectionId))?.modes ?? []).map((m) => m.name);
  }
  for (const start of plans) {
    for (const mode of start.values.keys()) {
      const seen = new Set<string>();
      const walk = async (step: Step, at: string, depth: number): Promise<void> => {
        const key = keyOf(step) + "\u0000" + at;
        if (seen.has(key)) throw refuse("the alias chain from " + JSON.stringify(start.name) + " (" + mode + ") comes back to " + JSON.stringify(nameOf(step)) + ". Point one of them at a value.", start.def.at + ".values");
        // The path so far, not every step taken: two modes reaching one token is no cycle.
        seen.add(key);
        const target = depth < ALIAS_DEPTH_LIMIT ? await valueAt(step, at) : undefined;
        if (target) {
          const next = stepOf(target);
          const modes = collectionIdOf(next) === collectionIdOf(step) ? [at] : await modesOf(next);
          for (const m of modes) await walk(next, m, depth + 1);
        }
        seen.delete(key);
      };
      await walk({ plan: start }, mode, 0);
    }
  }
}

// Figma's own alias chains are far shorter; this only bounds a walk through a file's live cycle.
const ALIAS_DEPTH_LIMIT = 64;

async function liveAlias(value: VariableValue | undefined): Promise<AliasTarget | undefined> {
  if (typeof value !== "object" || value === null || !("type" in value) || value.type !== "VARIABLE_ALIAS") return undefined;
  const variable = await figma.variables.getVariableByIdAsync(value.id);
  return variable ? { variable } : undefined;
}

const STYLE_CREATE_WORDS = { PAINT: "a fill value", EFFECT: "an effects value", TEXT: "textStyle words" } as const;
// What a text style holds: the words a node refuses beside textStyle.style, which a style sets itself.
const TEXT_STYLE_IR_WORDS: ReadonlySet<string> = new Set(["fontFamily", "fontWeight", "fontSize", "fontStyle", "lineHeight", "letterSpacing",
  "textDecoration", "textCase", "paragraphSpacing", "paragraphIndent", "listSpacing"]);

function planStyle(def: StyleDefinition, local: readonly BaseStyle[]): StylePlan {
  const named = (name: string) => local.filter((s) => s.name === name && (def.type === undefined || s.type === def.type));
  let matches = named(def.name);
  if (!matches.length && def.rename !== undefined) matches = named(def.rename);
  // The read's id hint picks one of several same-named styles; in another file it names none.
  const hinted = def.id === undefined ? undefined : matches.find((s) => s.key === def.id || s.id === def.id);
  if (!hinted && matches.length > 1) {
    throw refuse(matches.length + " local styles are named " + JSON.stringify(def.name) + (def.type ? "" : " (" + [...new Set(matches.map((s) => s.type))].join(", ") + ")") +
      ". Give the type, or the read's { name, id }, to pick one.", def.at + ".reference");
  }
  const live = hinted ?? matches[0];
  const name = def.rename ?? def.name;
  if (def.rename !== undefined && live && live.name !== def.rename && local.some((s) => s !== live && s.type === live.type && s.name === def.rename)) {
    throw refuse("another " + live.type + " style is already named " + JSON.stringify(def.rename) + ".", def.at + ".rename");
  }
  if (!live && def.type === undefined) throw refuse("creates the style " + JSON.stringify(name) + ", so it needs its type: PAINT, EFFECT or TEXT.", def.at);
  const type = (live ? live.type : def.type) as StylePlan["type"];
  if (!live && def.value === undefined) throw refuse("creates the " + type + " style " + JSON.stringify(name) + ", so it needs its value: " + STYLE_CREATE_WORDS[type] + ".", def.at);
  const plan: StylePlan = { def, live, type, name };
  if (def.value === undefined) return plan;
  const at = def.at + ".value";
  if (type === "PAINT") {
    plan.paints = compilePaintWord(def.value as never, at);
    if (plan.paints.some((p) => p.kind === "image" && "url" in p)) throw refuse("a paint style can't fetch an image. Give a colour or gradient, or an image fill a read gave (its hash).", at);
  } else if (type === "EFFECT") {
    if (isStyleInput(def.value) || isVariableInput(def.value)) throw refuse("an effect style's value is the effects themselves, not a token.", at);
    plan.effects = def.value === "none" ? [] : normalizeEffects(def.value, at, "FRAME");
  } else {
    plan.text = compileTextStyleWords(def.value, at);
    if (plan.text.style) throw refuse("a text style's value is its own words, not another style.", at);
    const outside = Object.keys(plan.text).filter((word) => !TEXT_STYLE_IR_WORDS.has(word));
    if (outside.length) {
      throw refuse("a text style holds only " + TEXT_STYLE_COVERED_WORDS.join(", ") + ". " + outside.join(", ") + " belong" + (outside.length === 1 ? "s" : "") + " on the text itself.", at);
    }
    // A weight alone keeps the style's family, as an edit keeps a live text's.
    if (live && namesFontIdentity(plan.text)) plan.text = { ...liveFontWords((live as TextStyle).fontName), ...plan.text };
  }
  return plan;
}

/**
 * The tokens style values bind, resolved as writes resolve them except that a variable this call
 * defines wins: a style can bind a variable created a moment earlier in the same apply.
 */
async function resolveStyleBindings(styles: StylePlan[], variables: VariablePlan[], lookups: TokenLookups): Promise<ResolvedTokens> {
  const resolved = new Map<string, ResolvedVariable>();
  for (const plan of styles) {
    for (const ref of collectTokenRefs([plan.paints, plan.effects, plan.text])) {
      if (ref.token !== "variable" || resolved.has(tokenKey(ref))) continue;
      const target = await resolveDefinedVariable(ref, variables, lookups);
      resolved.set(tokenKey(ref), "plan" in target ? await plannedBinding(target.plan) : await describeVariable(target.variable));
    }
    if (plan.type === "TEXT" && plan.live) plan.priorBindings = await priorTextBindings(plan.live as TextStyle);
  }
  return { variables: resolved, styles: new Map(), modes: new Map() };
}

// What a bound word shows before apply creates its variable: the planned values, aliases followed.
// Its `variable` is filled in by apply, the moment the variable exists.
// A live collection's default mode needn't be its first; a new one's is its first.
function defaultModeName(collection: CollectionPlan): string {
  const id = collection.live?.defaultModeId;
  return (collection.modes.find((m) => m.liveId === id) ?? collection.modes[0]).name;
}

async function plannedBinding(plan: VariablePlan): Promise<ResolvedVariable> {
  // Two spellings of one variable ("bg", { name: "bg", collection }) share the one binding apply fills.
  if (plan.binding) return plan.binding;
  const valuesOf = async (p: VariablePlan, depth: number): Promise<VariableValue[]> => {
    const out: VariableValue[] = [];
    for (const value of p.values.values()) {
      if ("literal" in value) out.push(value.literal);
      else if ("plan" in value.alias) { if (depth < 16) out.push(...(await valuesOf(value.alias.plan, depth + 1))); }
      else out.push(...(await describeVariable(value.alias.variable)).values);
    }
    return out;
  };
  const values = await valuesOf(plan, 0);
  const first = plan.values.get(defaultModeName(plan.collection));
  const literal = first && "literal" in first ? first.literal : values[0];
  plan.binding = { variable: undefined as unknown as Variable, literal, values };
  return plan.binding;
}

async function priorTextBindings(style: TextStyle): Promise<Map<VariableBindableTextField, Variable>> {
  const out = new Map<VariableBindableTextField, Variable>();
  for (const [field, alias] of Object.entries(style.boundVariables ?? {}) as [VariableBindableTextField, VariableAlias | undefined][]) {
    const variable = alias && await figma.variables.getVariableByIdAsync(alias.id);
    if (variable) out.set(field, variable);
  }
  return out;
}

// A text style's fonts load as a text node's do; an updated style's current font loads too, since
// Figma refuses any change to a text style whose font isn't loaded, the journal's restore included.
async function loadStyleFonts(styles: StylePlan[], tokens: ResolvedTokens): Promise<FontMap> {
  const fonts: FontMap = {};
  for (const plan of styles) {
    if (plan.type !== "TEXT") continue;
    if (plan.live) await loadFontForRun((plan.live as TextStyle).fontName);
    if (plan.text && namesFontIdentity(plan.text)) Object.assign(fonts, await loadFontsForTree({ type: "TEXT", textStyle: plan.text } as WriteNode, tokens));
    else if (!plan.live) Object.assign(fonts, await loadFontsForTree({ type: "TEXT", textStyle: {} } as WriteNode, tokens));
  }
  return fonts;
}

// A removal is matched against the call's plans by the live token, so a rename in either direction
// can't hide that the call writes what it removes.
function planRemovals(removals: readonly TokenRemoval[], local: { collections: readonly VariableCollection[]; variables: readonly Variable[]; styles: readonly BaseStyle[] }, plan: Omit<DefinitionPlan, "removals" | "fonts">): RemovalPlan[] {
  const out: RemovalPlan[] = [];
  const collectionName = (v: Variable) => local.collections.find((c) => c.id === v.variableCollectionId)?.name ?? v.variableCollectionId;
  const conflict = (what: string, at: string) => refuse("removes " + what + ", which this call also defines or writes into. Do one or the other.", at);
  const bound = new Set([
    ...plan.variables.flatMap((v) => [...v.values.values()].flatMap((value) => ("alias" in value && "variable" in value.alias ? [value.alias.variable.id] : []))),
    ...[...plan.tokens.variables.values()].flatMap((r) => (r.variable ? [r.variable.id] : [])),
  ]);
  for (const removal of removals) {
    if (removal.kind === "collection") {
      const matches = local.collections.filter((c) => c.name === removal.name);
      if (matches.length > 1) throw refuse("this file has " + matches.length + " collections named " + JSON.stringify(removal.name) + ", so the name picks none.", removal.at);
      if (!matches.length) continue; // already gone
      const id = matches[0].id;
      if (plan.collections.some((c) => c.live?.id === id) || plan.variables.some((v) => v.collection.live?.id === id)) throw conflict("collection " + JSON.stringify(removal.name), removal.at);
      if (local.variables.some((v) => v.variableCollectionId === id && bound.has(v.id))) throw refuse("removes collection " + JSON.stringify(removal.name) + ", whose variables this call aliases or binds. Do one or the other.", removal.at);
      out.push({ kind: "collection", live: matches[0], removed: { collection: removal.name } });
    } else if (removal.kind === "variable") {
      const matches = local.variables.filter((v) => v.name === removal.name && (removal.collection === undefined || collectionName(v) === removal.collection));
      if (matches.length > 1) throw refuse(matches.length + " local variables are named " + JSON.stringify(removal.name) + " (in " + quoted(matches.map(collectionName)) + "). Name one as { variable: { name, collection } }.", removal.at);
      if (!matches.length) continue;
      const id = matches[0].id;
      if (plan.variables.some((v) => v.live?.id === id)) throw conflict("the variable " + JSON.stringify(removal.name), removal.at);
      if (bound.has(id)) throw refuse("removes the variable " + JSON.stringify(removal.name) + ", which this call aliases or binds. Do one or the other.", removal.at);
      out.push({ kind: "variable", live: matches[0], removed: { variable: { name: removal.name, collection: collectionName(matches[0]) } } });
    } else {
      const named = local.styles.filter((s) => s.name === removal.name);
      const matches = removal.id === undefined ? named : named.filter((s) => s.key === removal.id || s.id === removal.id);
      if (matches.length > 1) throw refuse(matches.length + " local styles are named " + JSON.stringify(removal.name) + ". Give the read's { name, id } to pick one.", removal.at);
      if (!matches.length) continue;
      if (plan.styles.some((s) => s.live?.id === matches[0].id)) throw conflict("the style " + JSON.stringify(removal.name), removal.at);
      out.push({ kind: "style", live: matches[0], removed: { style: removal.name } });
    }
  }
  return out;
}

// ---- apply ----

// Every write before the removals pushes its inverse here; a failure replays them newest first.
type Journal = (() => void)[];

function applyDefinition(plan: DefinitionPlan): VerbResultBuilder<DefinedTokenIds> {
  const journal: Journal = [];
  const removed: RemovedToken[] = [];
  let collectionIds: string[], variableIds: string[], styleIds: string[];
  try {
    const live = new Map<CollectionPlan, VariableCollection>();
    const modeIds = new Map<ModePlan, string>();
    for (const collection of plan.collections) live.set(collection, writeCollection(collection, modeIds, journal));
    for (const variable of plan.variables) {
      if (!live.has(variable.collection)) live.set(variable.collection, variable.collection.live!);
      writeVariable(variable, live.get(variable.collection)!, journal);
    }
    for (const variable of plan.variables) writeVariableValues(variable, modeIds, journal);
    for (const style of plan.styles) writeStyle(style, plan, journal);
    for (const variable of plan.variables) checkVariableReadsBack(variable, modeIds);
    collectionIds = plan.collections.map((c) => live.get(c)!.id);
    variableIds = plan.variables.map((v) => v.live!.id);
    styleIds = plan.styles.map((s) => s.live!.id);
  } catch (cause) {
    throw compensatedMutationFailure(replayJournal(journal, cause));
  }
  // Past this point nothing can be journaled. Until the first removal lands the journal still takes
  // everything back; after it, a removal Figma refuses keeps the call's writes, and says so, since
  // replaying the journal over removed modes would fail partway.
  const removedModes: string[] = [];
  try {
    for (const collection of plan.collections) for (const mode of collection.removeModes) {
      figmaWrite("remove the mode " + JSON.stringify(mode.name) + " of " + JSON.stringify(collection.name), () => collection.live!.removeMode(mode.id));
      removedModes.push(JSON.stringify(mode.name) + " of " + JSON.stringify(collection.name));
    }
    for (const removal of plan.removals) {
      figmaWrite("remove " + JSON.stringify(removal.removed), () => removal.live.remove());
      removed.push(removal.removed);
    }
  } catch (cause) {
    if (!removedModes.length && !removed.length) throw compensatedMutationFailure(replayJournal(journal, cause));
    const made = [...removedModes.map((m) => "the mode " + m), ...removed.map((r) => JSON.stringify(r))];
    throw compensatedMutationFailure(appendToFailure(cause, "Its other writes were kept, and so " + (made.length === 1 ? "was this removal: " : "were these removals: ") + made.join(", ") +
      ". Call flcm.designTokens() to see where the tokens stand, then run the call again to finish: what it already did is skipped."), "kept");
  }
  return () => ({ collections: collectionIds, variables: variableIds, styles: styleIds, removed });
}

function replayJournal(journal: Journal, cause: unknown): unknown {
  const failed: string[] = [];
  for (const restore of journal.reverse()) {
    try {
      restore();
    } catch (err) {
      failed.push(describeFailure(err));
    }
  }
  if (!failed.length) return cause;
  return appendToFailure(cause, "Undoing the call's writes failed " + failed.length + " time" + (failed.length === 1 ? "" : "s") + " (" + failed.slice(0, 3).join("; ") + "), so some tokens may be half-written: call flcm.designTokens() to see them.");
}

// Figma words its plan limit at write time ("Limited to 4 modes only"); this names it.
function figmaWrite<T>(what: string, write: () => T): T {
  try {
    return write();
  } catch (err) {
    if (err instanceof FlcmError) throw err;
    const message = describeFailure(err);
    const limit = /limited to (\d+) modes?/i.exec(message);
    if (limit) {
      throw new FlcmError("figma", "this file's Figma plan allows " + limit[1] + " mode" + (limit[1] === "1" ? "" : "s") + " per collection, so " + what + " can't be added. Use fewer modes, or move the file to a plan with more.");
    }
    throw new FlcmError("figma", "Figma refused to " + what + ": " + message + ".");
  }
}

function writeCollection(plan: CollectionPlan, modeIds: Map<ModePlan, string>, journal: Journal): VariableCollection {
  let collection = plan.live;
  if (!collection) {
    collection = figmaWrite("create the collection " + JSON.stringify(plan.name), () => figma.variables.createVariableCollection(plan.name));
    const created = collection;
    journal.push(() => created.remove());
    plan.live = created;
  } else if (plan.renamed) {
    const before = collection.name;
    const target = collection;
    target.name = plan.name;
    journal.push(() => { target.name = before; });
  }
  const live = collection;
  for (const { id, from, to } of plan.modeRenames) {
    live.renameMode(id, to);
    journal.push(() => live.renameMode(id, from));
  }
  for (const mode of plan.modes) {
    if (mode.placeholder) {
      const first = live.modes[0];
      modeIds.set(mode, first.modeId);
      if (first.name !== mode.name) live.renameMode(first.modeId, mode.name);
    } else if (mode.liveId) {
      modeIds.set(mode, mode.liveId);
    } else {
      const id = figmaWrite("the mode " + JSON.stringify(mode.name) + " of " + JSON.stringify(plan.name), () => live.addMode(mode.name));
      journal.push(() => live.removeMode(id));
      modeIds.set(mode, id);
    }
  }
  return live;
}

function writeVariable(plan: VariablePlan, collection: VariableCollection, journal: Journal): void {
  const { def } = plan;
  let variable = plan.live;
  if (!variable) {
    variable = figmaWrite("create the variable " + JSON.stringify(plan.name), () => figma.variables.createVariable(plan.name, collection, plan.type));
    const created = variable;
    journal.push(() => created.remove());
    plan.live = created;
    plan.created = true;
  } else if (variable.name !== plan.name) {
    restoring(journal, variable, "name", plan.name);
  }
  if (plan.binding) plan.binding.variable = variable;
  if (def.description !== undefined && variable.description !== def.description) restoring(journal, variable, "description", def.description);
  if (def.scopes !== undefined && !sameMembers(def.scopes, variable.scopes)) {
    const scopes = def.scopes;
    figmaWrite("scope " + JSON.stringify(plan.name), () => restoring(journal, variable!, "scopes", [...scopes]));
  }
  if (def.codeSyntax !== undefined && !sameJson(def.codeSyntax, variable.codeSyntax)) writeCodeSyntax(variable, def.codeSyntax, journal);
}

const sameMembers = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
// Key order aside, Figma's objects are plain data: what it hands back equal is equal.
const sameJson = (a: unknown, b: unknown) => JSON.stringify(sortedKeys(a)) === JSON.stringify(sortedKeys(b));
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortedKeys((value as Record<string, unknown>)[k])]));
}

// Set a field, journaling its value before. Objects Figma hands out are copied, never kept live.
function restoring<O extends object, K extends keyof O>(journal: Journal, owner: O, field: K, value: O[K]): void {
  const before = owner[field];
  const kept = (typeof before === "object" && before !== null ? JSON.parse(JSON.stringify(before)) : before) as O[K];
  owner[field] = value;
  journal.push(() => { owner[field] = kept; });
}

// A code syntax given is the variable's whole set: a platform it leaves out is cleared.
function writeCodeSyntax(variable: Variable, wanted: DesignTokenCodeSyntax, journal: Journal): void {
  const before = { ...variable.codeSyntax };
  for (const platform of Object.keys(before) as CodeSyntaxPlatform[]) if (wanted[platform] === undefined) variable.removeVariableCodeSyntax(platform);
  for (const [platform, name] of Object.entries(wanted) as [CodeSyntaxPlatform, string][]) variable.setVariableCodeSyntax(platform, name);
  journal.push(() => {
    for (const platform of Object.keys(variable.codeSyntax) as CodeSyntaxPlatform[]) if (before[platform] === undefined) variable.removeVariableCodeSyntax(platform);
    for (const [platform, name] of Object.entries(before) as [CodeSyntaxPlatform, string][]) variable.setVariableCodeSyntax(platform, name);
  });
}

function writeVariableValues(plan: VariablePlan, modeIds: Map<ModePlan, string>, journal: Journal): void {
  const variable = plan.live!;
  for (const [modeName, value] of plan.values) {
    const modeId = modeIds.get(plan.collection.modes.find((m) => m.name === modeName)!) ?? liveModeId(plan.collection, modeName);
    const before = variable.valuesByMode[modeId];
    if (sameValue(before, value)) continue;
    const next = nativeValue(value);
    figmaWrite("set " + JSON.stringify(plan.name) + " in " + JSON.stringify(modeName), () => variable.setValueForMode(modeId, next));
    // A variable the call created is removed whole by the journal; its values need no inverse.
    if (before !== undefined && !plan.created) journal.push(() => variable.setValueForMode(modeId, before));
  }
}

function liveModeId(collection: CollectionPlan, name: string): string {
  const mode = collection.live!.modes.find((m) => m.name === name);
  if (!mode) throw new FlcmError("internal", "the mode " + JSON.stringify(name) + " was planned but not made before its values were written.");
  return mode.modeId;
}

function nativeValue(value: PlannedValue): VariableValue {
  if ("literal" in value) return value.literal;
  const target = "plan" in value.alias ? value.alias.plan.live! : value.alias.variable;
  return figma.variables.createVariableAlias(target);
}

function checkVariableReadsBack(plan: VariablePlan, modeIds: Map<ModePlan, string>): void {
  const variable = plan.live!;
  const unmet: string[] = [];
  if (variable.name !== plan.name) unmet.push("its name is " + JSON.stringify(variable.name));
  for (const [modeName, value] of plan.values) {
    const modeId = modeIds.get(plan.collection.modes.find((m) => m.name === modeName)!) ?? liveModeId(plan.collection, modeName);
    const now = variable.valuesByMode[modeId];
    if (!sameValue(now, value)) unmet.push(modeName + " reads " + JSON.stringify(now));
  }
  if (unmet.length) {
    throw new FlcmError("figma", "Figma didn't keep what this call wrote to the variable " + JSON.stringify(plan.name) + ": " + unmet.join("; ") + ".", { path: plan.def.at });
  }
}

// Figma stores a colour channel as a float32, so a written channel reads back a hair off.
const CHANNEL_EPSILON = 1e-4;
function sameValue(now: VariableValue | undefined, value: PlannedValue): boolean {
  if (now === undefined) return false;
  if ("alias" in value) {
    const target = "plan" in value.alias ? value.alias.plan.live! : value.alias.variable;
    return typeof now === "object" && "type" in now && now.type === "VARIABLE_ALIAS" && now.id === target.id;
  }
  const want = value.literal;
  if (typeof want !== "object") return typeof want === "number" && typeof now === "number" ? Math.abs(want - now) < CHANNEL_EPSILON : want === now;
  if (typeof now !== "object" || "type" in now) return false;
  const a = (c: RGB | RGBA) => ("a" in c ? c.a : 1);
  const w = want as RGBA, n = now as RGBA;
  return Math.abs(w.r - n.r) < CHANNEL_EPSILON && Math.abs(w.g - n.g) < CHANNEL_EPSILON && Math.abs(w.b - n.b) < CHANNEL_EPSILON && Math.abs(a(w) - a(n)) < CHANNEL_EPSILON;
}

const STYLE_CONSTRUCTORS: Record<StylePlan["type"], () => BaseStyle> = {
  PAINT: () => figma.createPaintStyle(),
  EFFECT: () => figma.createEffectStyle(),
  TEXT: () => figma.createTextStyle(),
};

function writeStyle(plan: StylePlan, all: DefinitionPlan, journal: Journal): void {
  const { def } = plan;
  const created = !plan.live;
  let style = plan.live;
  if (!style) {
    style = figmaWrite("create the style " + JSON.stringify(plan.name), STYLE_CONSTRUCTORS[plan.type]);
    const made = style;
    journal.push(() => made.remove());
    made.name = plan.name;
    plan.live = made;
  } else if (style.name !== plan.name) {
    restoring(journal, style, "name", plan.name);
  }
  if (def.description !== undefined && style.description !== def.description) restoring(journal, style, "description", def.description);
  const what = "write the style " + JSON.stringify(plan.name);
  const unmet: string[] = [];
  if (style.name !== plan.name) unmet.push("its name reads " + JSON.stringify(style.name));
  if (plan.paints) {
    const paints = toFigmaPaints(plan.paints, UNIT_CSS_BOX, { images: {}, tokens: all.tokens });
    if (!sameJson(paints, (style as PaintStyle).paints)) figmaWrite(what, () => restoring(journal, style as PaintStyle, "paints", paints));
    if (!samePaintStack((style as PaintStyle).paints, paints)) unmet.push("its paints read " + JSON.stringify((style as PaintStyle).paints));
  }
  if (plan.effects) {
    const effects = toFigmaEffects(plan.effects);
    if (!sameJson(effects, (style as EffectStyle).effects)) figmaWrite(what, () => restoring(journal, style as EffectStyle, "effects", effects));
    const now = (style as EffectStyle).effects;
    if (now.length !== effects.length || now.some((e, i) => e.type !== effects[i].type)) unmet.push("its effects read " + JSON.stringify(now));
  }
  const target = style as TextStyle;
  if (plan.text) {
    const text = plan.text;
    // A style the call made is removed whole by the journal; restoring its fields first would set a
    // font this call never loaded, which Figma refuses.
    if (!created) journalTextStyle(target, plan.priorBindings, journal);
    const written = figmaWrite(what, () => writeTextStyleWords(target, text, all.fonts, all.tokens));
    if (written.fontName && !sameJson(target.fontName, written.fontName)) unmet.push("its font reads " + JSON.stringify(target.fontName));
    if (written.fontSize !== undefined && target.fontSize !== written.fontSize) unmet.push("its fontSize reads " + target.fontSize);
  } else if (plan.type === "TEXT" && created) {
    // A new text style with no font words starts in the default font, which loadStyleFonts loaded.
    target.fontName = resolveFont(all.fonts, undefined, undefined, false);
  }
  if (unmet.length) throw new FlcmError("figma", "Figma didn't keep what this call wrote to the style " + JSON.stringify(plan.name) + ": " + unmet.join("; ") + ".", { path: def.at });
}

// A paint reads back with fields Figma fills in itself, so only what the call chose is compared.
function samePaintStack(now: readonly Paint[], wrote: readonly Paint[]): boolean {
  return now.length === wrote.length && now.every((paint, i) => {
    const want = wrote[i];
    if (paint.type !== want.type) return false;
    if (paint.type !== "SOLID" || want.type !== "SOLID") return true;
    const bound = want.boundVariables?.color?.id;
    if (bound) return paint.boundVariables?.color?.id === bound;
    const near = (a: number, b: number) => Math.abs(a - b) < CHANNEL_EPSILON;
    return near(paint.color.r, want.color.r) && near(paint.color.g, want.color.g) && near(paint.color.b, want.color.b) && near(paint.opacity ?? 1, want.opacity ?? 1);
  });
}

const TEXT_STYLE_FIELDS = ["fontName", "fontSize", "lineHeight", "letterSpacing", "textDecoration", "textCase", "paragraphSpacing", "paragraphIndent", "listSpacing"] as const;

// A text style's words are many fields, some bound: the journal restores every literal, then rebinds
// what was bound (prepare fetched those variables, since apply can't await).
function journalTextStyle(style: TextStyle, prior: ReadonlyMap<VariableBindableTextField, Variable> | undefined, journal: Journal): void {
  const before = Object.fromEntries(TEXT_STYLE_FIELDS.map((field) => [field, JSON.parse(JSON.stringify(style[field]))]));
  journal.push(() => {
    for (const field of Object.keys(style.boundVariables ?? {}) as VariableBindableTextField[]) style.setBoundVariable(field, null);
    Object.assign(style, before);
    for (const [field, variable] of prior ?? []) style.setBoundVariable(field, variable);
  });
}

// The text words a style holds, written as applyTextProps writes them on a text node — the same
// font resolution, snap warning and literal-over-binding rule. Kept apart because a style has no
// characters, runs, alignment or link, and applyTextProps's resources are a whole render's.
// Answers the literal font and size it set, for the read-back.
function writeTextStyleWords(style: TextStyle, ts: WriteTextStyle, fonts: FontMap, tokens: ResolvedTokens): { fontName?: FontName; fontSize?: number } {
  const written: { fontName?: FontName; fontSize?: number } = {};
  if (namesFontIdentity(ts)) {
    if (ts.fontFamily !== undefined && !isTokenRef(ts.fontFamily)) unbindField(style, "fontFamily");
    if (ts.fontWeight !== undefined && !isTokenRef(ts.fontWeight)) unbindField(style, "fontWeight");
    const italic = ts.fontStyle === "italic";
    style.fontName = written.fontName = resolveFont(fonts, ts.fontFamily, ts.fontWeight, italic);
    warnFontDivergences(style, "the style", fontDivergences(ts.fontFamily, ts.fontWeight, italic, style.fontName));
  }
  if (isTokenRef(ts.fontFamily)) writeBindable(style, "fontFamily", ts.fontFamily, tokens);
  if (isTokenRef(ts.fontWeight)) writeBindable(style, "fontWeight", ts.fontWeight, tokens);
  if (ts.fontSize !== undefined) writeBindable(style, "fontSize", ts.fontSize, tokens);
  if (ts.lineHeight) writeBindable(style, "lineHeight", ts.lineHeight, tokens);
  if (ts.letterSpacing) writeBindable(style, "letterSpacing", ts.letterSpacing, tokens);
  if (ts.textDecoration) style.textDecoration = DECORATION[ts.textDecoration];
  if (ts.textCase) style.textCase = ts.textCase;
  if (ts.paragraphSpacing !== undefined) writeBindable(style, "paragraphSpacing", ts.paragraphSpacing, tokens);
  if (ts.paragraphIndent !== undefined) writeBindable(style, "paragraphIndent", ts.paragraphIndent, tokens);
  if (typeof ts.listSpacing === "number") style.listSpacing = ts.listSpacing;
  if (typeof ts.fontSize === "number") written.fontSize = ts.fontSize;
  return written;
}
