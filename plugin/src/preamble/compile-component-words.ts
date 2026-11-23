/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// compile-component-words — the SHAPE of the words that only the live document can resolve: an
// instance's property values, swap and override deltas, a component's property definitions under
// edit, and the binding word. Document-blind like every compiler; which names exist is the gate's.

import { keySet, WORD_GROUPS, EDIT_WORDS, BINDING_VOCABULARY, aNodeOfType, bindableFieldsOf, wordsOf } from "./vocabulary.js";
import {
  WriteProps, WriteChild, WriteType, ComponentPropertyInput, OverrideDeltaInput, ComponentPropertyBinding,
  ComponentPropertyDefinitionEdit, InstanceEditWords,
} from "./ir.js";
import type { EditDelta } from "./schema.js";
import { rejectUnknownKeys, rejectNonDeltaWords, own, showValue, words } from "./validate.js";
import { isTargetShaped, compileSwapTarget, COMPONENT_TARGET_HINT } from "./target.js";
import { FlcmError } from "./flcm-error.js";

// The authoring surface (verb Props + effects sugar) is defined ONCE in schema.ts as zod schemas
// with per-field docs; these are the z.infer'd types. Imported `import type` ONLY so schema.ts's zod is
// erased by esbuild and never reaches the sandbox bundle. Change a prop by editing the schema, not here.

// The words an override delta may name — the edit vocabulary, since an override IS an edit of one
// sublayer, judged at construction the way edit's stage 1 judges a delta. At a nested INSTANCE's
// path that includes its own instance words (`componentId`, `componentProperties`, `overrides`,
// `slots`): the entry is that instance's own edit, planned against the tree the call leaves it
// showing (instance.ts). Which path is an instance is the document's to say. Two words stay
// refused, by name below: `exposed` and the component words, which the definition owns.
//
// INSTANCE_COMPONENT_WORDS is also what edit's stage 2 splits off a delta as the instance half
// (edit-plan.ts) — one set, so a word added to either group can't be split by one and refused by the other.
const INSTANCE_COMPONENT_WORDS: ReadonlySet<string> = wordsOf(["instance", "swap"]);
// The COMPONENT half of the same split: what the component DECLARES (`description`,
// `propertyDefinitions`, on a COMPONENT/COMPONENT_SET) and which property drives a SUBLAYER
// (`componentPropertyReferences`). Live-document questions all — which definition a bare name
// reaches, which component owns the node — so edit's stage 2 splits them off raw exactly as it
// splits the instance words, and component-edit.ts resolves them.
const COMPONENT_EDIT_WORDS: ReadonlySet<string> = wordsOf(["componentDefinition", "binding"]);
// Every edit word the sync compile can only judge the SHAPE of. One set, so a word added to either
// half is split by stage 2 and refused by the override gate below without a second edit.
export const DOCUMENT_RESOLVED_EDIT_WORDS: ReadonlySet<string> = keySet([...INSTANCE_COMPONENT_WORDS], [...COMPONENT_EDIT_WORDS]);
// A nested instance's exposure is where its enclosing definition places it, the same for every
// instance, so no one instance's override states it.
const EXPOSED_WORD = "exposed";
// The instance words an override entry carries for the nested instance at its path.
const NESTED_INSTANCE_WORDS: ReadonlySet<string> = keySet([...INSTANCE_COMPONENT_WORDS].filter((k) => k !== EXPOSED_WORD));
// PLUS the one word that exists only inside an override: `children` at a SLOT's path fills the
// slot. Not an edit word on any node type — a bound frame in the definition grows through
// `append`, and the SLOT node's own child list is stated whole, from the instance, or grown
// with the structural verbs. Which path is a slot is the document's to say (instance.ts).
export const SLOT_CONTENT_WORD = WORD_GROUPS.slotContent[0];
const OVERRIDE_DELTA_KEYS = keySet([...EDIT_WORDS].filter((k) => !COMPONENT_EDIT_WORDS.has(k) && k !== EXPOSED_WORD), WORD_GROUPS.slotContent);
// An edit entry also takes a read's `variantOptions` back, restating a set's axis as a no-op.
const PROPERTY_DEFINITION_EDIT_KEYS = keySet(WORD_GROUPS.propertyDefinition, ["variantOptions"]);
// The property bag's SHAPE: an object of names to scalars or component targets. Which names exist,
// what type each takes and which variant combinations are real are the component's to say, at
// prepare. A null value is refused here rather than treated as absence: unlike a compiler word,
// a property has no "unset" — the read never reports one as null, and a null would either
// silently keep the default or throw inside Figma's setter.
//
// `subject` is the verb that met the bag — INSTANCE at construction, flcm.edit/editMany when a
// delta carries the same word. ONE shape gate for both, so what an instance is created with and what
// an instance edit sets can't diverge on what a property value even is.
export function compileComponentPropertyBag(raw: unknown, subject: string): Record<string, ComponentPropertyInput> {
  const where = subject + ".componentProperties";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FlcmError("authoring", 'must be an object of property values by name, e.g. { Size: "Large", Label: "Save" } — got ' + JSON.stringify(raw) + ".", { path: where });
  }
  const out: Record<string, ComponentPropertyInput> = {};
  for (const name of Object.keys(raw)) {
    const value = (raw as Record<string, unknown>)[name];
    if (!name.trim()) throw new FlcmError("authoring", "a property name is empty.", { path: where });
    if (typeof value === "string" || typeof value === "boolean" || isTargetShaped(value)) {
      out[name] = value as ComponentPropertyInput;
      continue;
    }
    throw new FlcmError(
      "authoring",
      "a property value is a string (a variant option or a text), a boolean, or — for an instance-swap property — " +
        COMPONENT_TARGET_HINT + ". Got " + JSON.stringify(value) + ".",
      { path: where + "[" + JSON.stringify(name) + "]" },
    );
  }
  return out;
}

// The refusal's hint when a definition carries `defaultValue`, which no definition takes: the
// default is whatever its bound layer shows.
export function defaultValueHint(raw: object): string {
  return "defaultValue" in raw
    ? "A property's default is its bound layer's content (its text, visible, or instance component) — set that on the layer instead."
    : "";
}

// The edit bag's SHAPE: an object of property names to a definition object or `null`. Which names
// already exist — and therefore whether an entry adds, changes or deletes — is the component's to
// say at prepare (component-edit.ts), exactly as `componentProperties` splits the question.
//
// Names are TRIMMED here, once, for the same reason flcm.component trims them: the dedupe below, the
// live lookup, and the name Figma stores must all see one spelling.
export function compilePropertyDefinitionEditBag(raw: unknown, subject: string): Record<string, ComponentPropertyDefinitionEdit | null> {
  const where = subject + ".propertyDefinitions";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FlcmError("authoring", 'must be an object of definitions by property name, e.g. { Label: { name: "Caption" }, Icon: null } — got ' + JSON.stringify(raw) + ".", { path: where });
  }
  const out: Record<string, ComponentPropertyDefinitionEdit | null> = {};
  for (const rawName of Object.keys(raw)) {
    const name = rawName.trim();
    if (!name) throw new FlcmError("authoring", "a property name is empty.", { path: where });
    if (own(out, name) !== undefined) {
      throw new FlcmError("authoring", "two entries name the property " + JSON.stringify(name) + " — one property, one entry.", { path: where });
    }
    const value = (raw as Record<string, unknown>)[rawName];
    if (value !== null && (!value || typeof value !== "object" || Array.isArray(value))) {
      throw new FlcmError(
        "authoring",
        "must be a definition object — { name } to rename it, { type } to add one (bound in the same editMany), " +
          "or null to delete it. Got " + JSON.stringify(value) + ".",
        { path: where + "[" + JSON.stringify(name) + "]" },
      );
    }
    if (value !== null) rejectUnknownKeys(value, PROPERTY_DEFINITION_EDIT_KEYS, where + "[" + JSON.stringify(name) + "]", { hint: defaultValueHint(value), reference: "components" });
    out[name] = value as ComponentPropertyDefinitionEdit | null;
  }
  return out;
}

// Each override is a delta in the edit vocabulary, keyed by the sublayer's component-relative path.
// The document-blind half of edit's validation runs on every entry now (a misspelled word rejects
// before any component is looked up); the per-type half — which words THIS sublayer takes, what a
// `null` means for it — runs at prepare against the resolved definition (instance.ts).
export function compileOverrideBag(raw: unknown, subject: string): Record<string, OverrideDeltaInput> {
  const where = subject + ".overrides";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FlcmError("authoring", 'must be an object of deltas by layer name path or id path, e.g. { Title: { text: "Save" } } — got ' + JSON.stringify(raw) + ".", { path: where });
  }
  const out: Record<string, OverrideDeltaInput> = {};
  for (const path of Object.keys(raw)) {
    if (!path.trim()) throw new FlcmError("authoring", "a sublayer path is empty.", { path: where });
    const delta = (raw as Record<string, unknown>)[path];
    const at = where + "[" + JSON.stringify(path) + "]";
    if (delta && typeof delta === "object") {
      for (const word of Object.keys(delta)) {
        if (word === EXPOSED_WORD) {
          throw new FlcmError(
            "authoring",
            "`exposed` belongs to the main COMPONENT that holds this nested instance, not to one instance's override — it is where the definition places the layer, the same in every instance. " +
              "Edit the component's own nested layer: flcm.edit(<its id in the component>, { exposed: … }).",
            { path: at },
          );
        }
        // The definition words reach the COMPONENT, and an override is a per-INSTANCE difference —
        // writing one here would change every instance, which is the opposite of what an override is.
        if (COMPONENT_EDIT_WORDS.has(word)) {
          throw new FlcmError(
            "authoring",
            "`" + word + "` belongs to the main COMPONENT, not to one instance's override — setting it here would change every instance of it. " +
              "Edit the component itself: flcm.edit(componentId, { " + word + ": … }).",
            { path: at },
          );
        }
      }
    }
    rejectNonDeltaWords(delta, OVERRIDE_DELTA_KEYS, at);
    // A nested instance's own words take the shape an instance edit's do, one level down.
    takeInstanceEditWords(delta as EditDelta, at);
    if (own(delta as Record<string, unknown>, SLOT_CONTENT_WORD) !== undefined) assertSlotContentShape((delta as Record<string, unknown>)[SLOT_CONTENT_WORD], at + "." + SLOT_CONTENT_WORD);
    out[path] = delta as OverrideDeltaInput;
  }
  return out;
}

// Split an INSTANCE delta's three component words off the delta: they are LIVE-DOCUMENT questions
// (which component a target names, which definition owns a property, which sublayer a path reaches),
// so the sync compile can only judge their SHAPE — the same shape gates INSTANCE runs, called
// here so the create and edit surfaces can't drift on what a property value or an override delta is.
// Returns undefined when the delta names none, so a plain recolor stays exactly what it was.
// (The per-type gate already rejected these words on every non-INSTANCE target.)
//
// A bag's CONTENT decides, not its presence: `componentProperties: {}` resolves to zero writes, so
// counting it as named would carry the delta past the compiled-to-nothing guard below and mint an
// undo step for nothing. The bags still compile — an empty one is legal shape, a non-object isn't.
export function takeInstanceEditWords(changes: EditDelta, subject: string): InstanceEditWords | undefined {
  const words: InstanceEditWords = {};
  if (changes.exposed !== undefined) {
    if (typeof changes.exposed !== "boolean") throw new FlcmError("authoring", "must be a boolean (true or false) — got " + JSON.stringify(changes.exposed) + ".", { path: subject + ".exposed" });
    words.exposed = changes.exposed;
  }
  let named = changes.exposed !== undefined;
  const properties = own(changes as Record<string, unknown>, "componentProperties");
  if (properties != null) {
    const bag = compileComponentPropertyBag(properties, subject);
    if (Object.keys(bag).length) {
      words.componentProperties = bag;
      named = true;
    }
  }
  const overrides = own(changes as Record<string, unknown>, "overrides");
  if (overrides != null) {
    const bag = compileOverrideBag(overrides, subject);
    if (Object.keys(bag).length) {
      words.overrides = bag;
      named = true;
    }
  }
  const slots = own(changes as Record<string, unknown>, "slots");
  if (slots != null) {
    const bag = compileSlotsBag(slots, subject);
    if (Object.keys(bag).length) {
      words.slots = bag;
      named = true;
    }
  }
  const componentId = own(changes as Record<string, unknown>, "componentId");
  if (componentId != null) {
    words.componentId = compileSwapTarget(componentId, subject);
    named = true;
  }
  return named ? words : undefined;
}

// A read states an instance's differences BOTH ways — as `overrides` and in the echoed child — so
// the two agreeing on a word is the ordinary case and merges silently. Two DIFFERENT values for one
// word are two answers to the same question, and neither is obviously the author's: refuse naming
// the path and the word. The explicit override wins nothing; there is nothing to win. `second`
// names where the lifted statement was written, when it is not an echoed child.
export function mergeLiftedChildEdits(
  authored: unknown, lifted: Record<string, Record<string, unknown>>, at: string, second?: (path: string) => string,
): unknown {
  const paths = Object.keys(lifted);
  if (!paths.length) return authored;
  if (authored !== undefined && (typeof authored !== "object" || authored === null || Array.isArray(authored))) {
    throw new FlcmError("authoring", "must be an object keyed by component-relative sublayer path — got " + showValue(authored) + ".", { path: at + ".overrides" });
  }
  const merged: Record<string, unknown> = { ...(authored as Record<string, unknown> | undefined) };
  for (const path of paths) {
    const explicit = merged[path];
    if (explicit === undefined) { merged[path] = lifted[path]; continue; }
    if (!explicit || typeof explicit !== "object" || Array.isArray(explicit)) {
      throw new FlcmError("authoring", "must be an object of props to change — got " + showValue(explicit) + ".", { path: at + ".overrides[" + JSON.stringify(path) + "]" });
    }
    // A fresh delta: the authored bag is merged again by every pass that plans it.
    merged[path] = mergeAgreeingOverrideWords(explicit as Record<string, unknown>, lifted[path], (word) => new FlcmError(
      "authoring",
      second
        ? "this override and " + second(path) + " name the same sublayer and give different values for " + word + ". Keep one of them."
        : "this override and the inherited child at that sublayer path give different values for " + word + ". Keep one of them — the child's value, or the override.",
      { path: at + ".overrides[" + JSON.stringify(path) + "]." + word },
    ));
  }
  return merged;
}

/**
 * Two statements of one sublayer's override as one delta: a word both give with the same value
 * merges, and a word they give different values is two answers to one question, refused through
 * `refuse`, which names the two statements. The one rule wherever two keys reach the same layer.
 */
export function mergeAgreeingOverrideWords(
  first: Readonly<Record<string, unknown>>, second: Readonly<Record<string, unknown>>, refuse: (word: string) => FlcmError,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...first };
  for (const [word, value] of Object.entries(second)) {
    if (Object.prototype.hasOwnProperty.call(merged, word) && !sameAuthoredData(merged[word], value)) throw refuse(word);
    merged[word] = value;
  }
  return merged;
}

/** Structural equality over the plain data copySpec guarantees; key order is not a difference. */
function sameAuthoredData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [ka, kb] = [Object.keys(a), Object.keys(b)];
  return ka.length === kb.length && ka.every(key => Object.prototype.hasOwnProperty.call(b, key) && sameAuthoredData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function assertSlotContentShape(raw: unknown, at: string): void {
  if (!Array.isArray(raw)) throw new FlcmError("authoring", "must be an array of node specs, e.g. [{ type: \"TEXT\", text: \"Hi\" }] — got " + JSON.stringify(raw) + ".", { path: at });
}

/** The path of one named slot's content in a spec, for every message about it. */
export function slotContentPath(subject: string | undefined, name: string): string {
  const word = "slots[" + JSON.stringify(name) + "]";
  return subject === undefined ? word : subject + "." + word;
}

// Slot content by slot name. Shape only: whether a name is one of the component's slots is the
// resolved component's fact, judged in the gate (instance.ts), which lists the real names.
export function compileSlotsBag(raw: unknown, subject: string): Record<string, WriteChild[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FlcmError("authoring", 'must be an object of content by slot name, e.g. { Content: [{ type: "TEXT", text: "Hi" }] } — got ' + JSON.stringify(raw) + ".", { path: subject + ".slots" });
  }
  const out: Record<string, WriteChild[]> = {};
  for (const name of Object.keys(raw)) {
    if (!name.trim()) throw new FlcmError("authoring", "a slot name is empty.", { path: subject + ".slots" });
    const content = (raw as Record<string, unknown>)[name];
    assertSlotContentShape(content, slotContentPath(subject, name));
    out[name] = content as WriteChild[];
  }
  return out;
}

/** Whether an override entry states the instance words of a nested instance at its path. */
export function statesNestedInstanceWords(delta: unknown): delta is OverrideDeltaInput {
  return !!delta && typeof delta === "object" && Object.keys(delta).some((word) => NESTED_INSTANCE_WORDS.has(word) && (delta as Record<string, unknown>)[word] !== undefined);
}

/** An override entry split into the nested instance's own words and the sublayer words beside them. */
export function splitNestedInstanceWords(delta: OverrideDeltaInput): { instance: OverrideDeltaInput; sublayer: OverrideDeltaInput } {
  const instance: OverrideDeltaInput = {};
  const sublayer: OverrideDeltaInput = {};
  for (const [word, value] of Object.entries(delta)) (NESTED_INSTANCE_WORDS.has(word) ? instance : sublayer)[word] = value;
  return { instance, sublayer };
}

/**
 * `overrides` with every path under a nested instance whose own words the bag states gathered
 * into that instance's `overrides`, by the path relative to it: `"9:9;3:3"` beside
 * `"9:9": { componentProperties }` becomes `"9:9": { componentProperties, overrides: { "3:3" } }`.
 * The two spellings name one sublayer, so they merge as a read's two statements do. The outermost
 * such instance gathers; one nested deeper is gathered again when its own entries are planned.
 */
export function gatherNestedInstanceOverrides(overrides: Record<string, OverrideDeltaInput>, at: string | undefined): Record<string, OverrideDeltaInput> {
  const hosts = Object.keys(overrides).filter((path) => statesNestedInstanceWords(overrides[path]));
  const hostOf = (path: string) => hosts.filter((host) => path.startsWith(host + ";")).sort((a, b) => a.length - b.length)[0];
  const out: Record<string, OverrideDeltaInput> = {};
  const gathered = new Map<string, Record<string, Record<string, unknown>>>();
  for (const [path, delta] of Object.entries(overrides)) {
    const host = hostOf(path);
    if (host === undefined) out[path] = delta;
    else gathered.set(host, { ...gathered.get(host), [path.slice(host.length + 1)]: delta });
  }
  for (const [host, under] of gathered) {
    const where = (at === undefined ? "" : at + ".") + "overrides[" + JSON.stringify(host) + "]";
    const stated = out[host] as Record<string, unknown>;
    out[host] = { ...stated, overrides: mergeLiftedChildEdits(stated.overrides, under, where, (path) => "overrides[" + JSON.stringify(host + ";" + path) + "]") };
  }
  return out;
}

/**
 * Every slot-content list an instance's words state, by path under `overrides` and by name under
 * `slots`: what the walks that compile, resolve and gate content trees descend into.
 */
export function statedSlotContentLists(words: { overrides?: Record<string, unknown>; slots?: Record<string, unknown> }): unknown[][] {
  const lists: unknown[][] = [];
  for (const delta of Object.values(words.overrides ?? {})) {
    if (!delta || typeof delta !== "object") continue;
    const content = own(delta as Record<string, unknown>, SLOT_CONTENT_WORD);
    if (Array.isArray(content)) lists.push(content);
    // A nested instance's own slots, by path or by name, one level down.
    lists.push(...statedSlotContentLists(delta as { overrides?: Record<string, unknown>; slots?: Record<string, unknown> }));
  }
  for (const content of Object.values(words.slots ?? {})) if (Array.isArray(content)) lists.push(content);
  return lists;
}

// ---- the BINDING word (`componentPropertyReferences`) ----
//
// Which component property drives which of this node's fields. The compiler judges SHAPE and
// per-type legality only: the names point at properties an flcm.component call declares in the same
// breath, so whether a name exists (and whether its TYPE matches the field) is that verb's prepare
// to say — the same split `componentProperties` takes.

// The per-field legality half, shared by the create bag and the edit bag so a field on the wrong
// node type reads the same either way. `fields` holds the bag's claims only: what counts as absence
// differs between the two (null unbinds under edit). `what` names the node that can't bind ("a TEXT").
function assertBindingFieldsLegal(fields: readonly string[], legal: readonly string[], where: string, what: string): void {
  rejectUnknownKeys(Object.fromEntries(fields.map((field) => [field, true])), new Set(legal), where, {
    noun: "binding field", owner: what, reference: "components", vocabulary: BINDING_VOCABULARY,
  });
}

export function compileBindingBag(raw: unknown, legal: readonly string[], type: string, at: string): ComponentPropertyBinding {
  const where = at + ".componentPropertyReferences";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FlcmError("authoring", 'must be an object naming which component property drives which field, e.g. { text: "Label" } — got ' + JSON.stringify(raw) + ".", { path: where });
  }
  // An explicitly-absent field is absence, not a claim.
  assertBindingFieldsLegal(Object.keys(raw).filter((field) => (raw as Record<string, unknown>)[field] != null), legal, where, aNodeOfType(type));
  const out: Record<string, string> = {};
  for (const field of Object.keys(raw)) {
    const value = (raw as Record<string, unknown>)[field];
    if (value == null) continue;
    if (typeof value !== "string" || !value.trim()) {
      throw new FlcmError(
        "authoring",
        "a binding names the component property that drives this field — a property name declared in the same flcm.component call. Got " + JSON.stringify(value) + ".",
        { path: where + "." + field },
      );
    }
    // Trimmed like a definition's name (component.ts compilePropertyDefinitions), so both sides meet on one spelling.
    out[field] = value.trim();
  }
  return out as ComponentPropertyBinding;
}

/**
 * The EDIT bag's shape gate. One thing separates it from the create bag above: `null` is a CLAIM
 * here, not absence — it unbinds the field — so a null can't be skipped, and the field it names is
 * judged for legality like any other. Which property each name reaches (and whether unbinding this
 * one is legal) is prepare's, against the owning component: component-edit.ts.
 *
 * `what` names the live node's type, since under edit the offending field belongs to a node, not to
 * a compiler: "a TEXT doesn't take the binding field "slot"".
 */
export function compileBindingEditBag(raw: unknown, legal: readonly string[], subject: string, what: string): Record<string, string | null> {
  const where = subject + ".componentPropertyReferences";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FlcmError("authoring", 'must be an object naming which component property drives which field, e.g. { text: "Label" } (or null to unbind) — got ' + JSON.stringify(raw) + ".", { path: where });
  }
  // An explicitly-undefined field is absence; `null` is the unbind, a claim judged like any other.
  assertBindingFieldsLegal(Object.keys(raw).filter((field) => (raw as Record<string, unknown>)[field] !== undefined), legal, where, what);
  const out: Record<string, string | null> = {};
  for (const field of Object.keys(raw)) {
    const value = (raw as Record<string, unknown>)[field];
    if (value === undefined) continue;
    if (value === null) {
      out[field] = null;
      continue;
    }
    if (typeof value !== "string" || !value.trim()) {
      throw new FlcmError(
        "authoring",
        "a binding names the component property that drives this field — a property this component declares — or null to unbind it. Got " + JSON.stringify(value) + ".",
        { path: where + "." + field },
      );
    }
    out[field] = value.trim();
  }
  return out;
}

// The compiler-side half: compile the bag (when named) onto the WriteNode. An empty bag lands
// nothing — a node carrying `componentPropertyReferences: {}` binds nothing and must not read as a
// bound node to flcm.component's gate.
export function compileBindings(wn: WriteProps, props: { componentPropertyReferences?: unknown }, type: WriteType, at: string): void {
  if (props.componentPropertyReferences == null) return;
  const refs = compileBindingBag(props.componentPropertyReferences, bindableFieldsOf(type), type, at);
  if (Object.keys(refs).length) wn.componentPropertyReferences = refs;
}

// Figma keeps ONE name for a slot: the frame's name IS the property's name, binding renames the
// frame, and renaming either side later renames both (verified live). A frame authored under one
// name and bound to a slot of another would silently lose its name, so the pair is refused instead.
// Create and insert only: under edit a frame can bind only the slot it already holds, so a `name`
// there is a rename of the slot itself, which is what Figma does with it.
export function assertSlotFrameNameAgrees(name: string | undefined, refs: ComponentPropertyBinding | undefined, subject: string): void {
  const slot = refs?.slot;
  if (slot === undefined || name === undefined || name === slot) return;
  throw new FlcmError(
    "authoring",
    "a slot frame's name IS its property's name — Figma keeps one name for both — so a frame named " + JSON.stringify(name) +
      " can't be bound to slot " + JSON.stringify(slot) + ". Name the property what the frame should be called, or drop `name` and the frame takes the property's.",
    { path: subject },
  );
}

/**
 * Refuse a tree carrying bindings with no declaring component behind it. A binding names a property
 * that only a component has — through render, or an append landing on a page or a plain frame, the
 * name points at nothing, and Figma would take the reference silently onto a node with no component
 * behind it. Called by every tree-taking verb except flcm.component (which mints the names), and by
 * an insert once it knows its destination is NOT inside a component (component-edit.ts).
 */
export function assertNoComponentPropertyBindings(tree: WriteChild, subject: string): void {
  if (!tree || typeof tree !== "object") return;
  if (tree.liveId !== undefined ? tree.authoring.componentPropertyReferences : tree.componentPropertyReferences) throw noDeclaringComponentError(subject);
  for (const child of tree.children || []) assertNoComponentPropertyBindings(child, subject);
}

/** The refusal of a binding with no declaring component behind it. */
export function noDeclaringComponentError(subject: string): FlcmError {
  return new FlcmError(
    "authoring",
    "`componentPropertyReferences` binds a node to a component property, and nothing here declares one — a binding means something only with a component behind it. " +
      "Either build the component in one call (flcm.component(node, { propertyDefinitions: … }), which declares the properties the tree binds), " +
      "or insert this into a COMPONENT that already declares them (flcm.append(component, node)). To place a copy of a component, use INSTANCE.",
    { path: subject },
  );
}

