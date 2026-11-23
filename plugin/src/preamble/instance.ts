/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { assertExposureTree, assertExposureTarget } from "./instance-exposure.js";
import { assertBounds } from "./size-bounds.js";
import { componentPath, definitionId, isNodeIdShaped, liveSublayerId, sublayerPrefix } from "@framelink/core";
import { allLayers, layerAtPath, layerTreeOf, layersAtNamePath, shortestUniqueNamePath, type LayerTreeNode } from "./layer-name-path.js";
// instance — the component half of the write path, for BOTH verbs that touch one:
//
//   • CREATE (INSTANCE): everything an INSTANCE carries raw (ir.ts WriteProps on why)
//     resolved against the live document in render's synchronous gate, right before its entry
//     seal, so that the build walk (bridge.buildInstance) is a sync sequence of writes with
//     nothing left to look up.
//   • EDIT (flcm.edit / editMany on an INSTANCE target): the same three words as a delta —
//     `componentProperties`, `overrides`, and `componentId`, which under edit SWAPS the component.
//     Read words are write words: what `get` reports on an instance is what changes it, so there is
//     no separate variant/swap verb.
//
// Every refusal here fires with zero writes, and names the component's OWN vocabulary — its real
// property names, the variant combinations it actually has, the sublayer paths it actually holds —
// because the agent is authoring against a definition it can't see.
//
// TWO HALVES, by the lock's phase rule (mutation-lock.ts). The async half (resolveInstanceTreeTargets,
// resolveInstanceEditTargets) turns every target the words name — the component, a swap value, a
// nested instance inside slot content — into a live node ahead of the seal, and decides nothing.
// The sync half (planInstanceTree, planInstanceEdit) reads the component's definitions, picks the
// variant, compiles the overrides against their sublayers, and is what the verb's GATE runs, so
// every one of those reads is made against the document as it stands at the seal. A verb's
// prepare also runs the sync half once, as a HINT: an override's text delta decides which fonts to
// load, and a refusal there is the gate's refusal a moment early.
//
// One shared authority for the property rules, so what an instance is created with and what an
// instance edit sets can't drift: both resolve names, types and variants through the same functions.
// The one place they diverge is deliberate and named at liveRoute — a create's
// override compiles against the component's DEFINITION node (the instance doesn't exist yet), while
// an edit that leaves the instance pointing where it already points compiles against the LIVE
// sublayer, which is the real target and carries the real font and wrap.
//
// A SLOT is filled from here too. Read words are write words: `get` republishes a filled slot's
// content under `slots` by the slot's name (or, for a nested instance's slot, as `children` at its
// path in `overrides`), and stating it the same way — at create or under edit — is what fills one.
// A name becomes a path here, against the variant the instance will show (overrideEntriesOf). The content nodes are built inside the instance's own
// sealed span through the same attach-then-size entry every insert rides (bridge.attachBuiltChild),
// so slot content lands exactly as appended content does; afterwards the structural verbs treat
// it as the ordinary tree it is (structure.ts's gate knows a SLOT's child list is open).

import { WriteNode, BuiltNode, WriteChild, ComponentPropertyInput, InstanceEditWords, OverrideDeltaInput, Target, type WriteProps } from "./ir.js";
import { ResolvedTargets } from "./target.js";
import {
  attachBuiltChild, liveListPlacements, liveParentAttachFacts, assertBuiltRootLandsUnderParent, assertBuiltInteriorLegal,
  InstancePlan, RenderCtx, BatchLayoutDeltas, BecomesContainer,
} from "./bridge.js";
import { assertLayoutRealizableForType } from "./layout-legality.js";
import { layoutModeOf } from "./layout-mode.js";
import {
  EditPlan, EditPlanFailure, InstanceNeeds, type GateResources, compileEditPlan, emptyEditPlan, gateEditPlan, authorizeEditPlan, preflightEditPlan, openEditPlanApply,
  applyEditPlanPhase, trackEditPlanSizing, EDIT_PLAN_PHASES, type EditPlanPhase,
} from "./edit-plan.js";
import {
  isComponentDefinition, variantSetOf, definitionOwnerOf, propertyDefinitionsOf, isSlotHole, SLOT_CONTENT_WIRE_KEY,
  instanceContextOf, projectedInstanceContextOf, type InstanceContextFacts,
} from "./identity.js";
import { assertInstanceRootLayoutMode, type AuthorizedEditPlan, type RealizeOnlyFields } from "./instance-write-authorization.js";
import { gateCallObligations, type RealizeOnlyCheck } from "./call-obligations.js";
import { geometryWritesAt, geometryWritesOf, wholeBoxWrites, writePointGeometryReads, type GeometryEffect } from "./geometry-dependency.js";
import {
  definitionsEditedAt, definitionsInheritedBy, scheduleEditOperations, type EditOperation, type EditOperationPhase, type InstanceMains, type OperationRef,
} from "./operation-schedule.js";
import { realizeOnlyChecksOf } from "./obligation-derivation.js";
import type { Obligation } from "./obligation.js";
import { realizeAtWritePoint } from "./write-point.js";
import {
  SLOT_CONTENT_WORD, gatherNestedInstanceOverrides, mergeAgreeingOverrideWords, slotContentPath, splitNestedInstanceWords, statedSlotContentLists,
  statesNestedInstanceWords, takeInstanceEditWords,
} from "./compile-component-words.js";
import { beginMutatingApply } from "./verb-error.js";
import { own, unknownWordsMessage } from "./validate.js";
import { BINDING_FIELD_WIRE_KEYS, bareName, matchPropertyNames } from "./component-properties.js";
import type { EditDelta } from "./schema.js";
import { ConcurrentEditError, FlcmError, describeNodeIdentity, locateFailure, type FlcmLocation } from "./flcm-error.js";

// A word under a spec path, or the word alone when the failing node is the call's own target.
function pathUnder(base: string | undefined, word: string): string {
  return base === undefined ? word : base + "." + word;
}

// A read `null` in an override delta means "the instance LACKS this field the component has" (the
// read shape omits defaults, so a paint removed or an opacity back at 1 has no value to state).
// Authoring it back needs the removal WORD for that field; these are the fields that have one.
// Everything else (`text`, `layout`, a size) has no "absent" state on a node, and a null there is
// refused rather than guessed.
const NULL_RESTORE: Record<string, unknown> = {
  fill: "none",
  stroke: "none",
  effects: "none",
  opacity: 1,
  borderRadius: 0,
  rotation: 0,
};

/**
 * One sublayer's override: the component-relative path, the key the agent wrote it under (what
 * every failure and obligation names it by), the sublayer's own words as a delta
 * (undefined when the override only fills a slot), the plan compiled from them against the sublayer
 * the route chose (an empty patch for a fill-only override — the existence gate still runs on it),
 * and, at a SLOT's path, the content the override states: the nodes to build there, in order.
 * `realizeOnly` is what the instance write policy made of its words in `context`, where that
 * sublayer sits: words it owes and never writes.
 *
 * `delta` rides along because the plan is compiled AGAIN inside the sealed span, against the live
 * sublayer as it stands after this call's own retarget (beginOverrideApply).
 */
export interface OverridePlan {
  path: string; key: string; delta: EditDelta | undefined; plan: EditPlan; slotContent?: WriteNode[];
  realizeOnly: RealizeOnlyFields; context: InstanceContextFacts;
  /**
   * At a nested INSTANCE whose own words the override states: what re-points it and sets its
   * values. It lands before the path's own words and before every path inside it, which the
   * planner states against the tree it leaves (each one a plan of its own, by its full path).
   */
  retarget?: InstanceRetarget;
}

const NO_REALIZE_ONLY: RealizeOnlyFields = new Map();

/**
 * What the sync planners resolve against: the targets prepare resolved, and — in the gate — the
 * fonts and tokens it loaded, so every override plan is proven against them. `gate` is absent for
 * the HINT call from prepare, where there is nothing loaded yet to prove anything about.
 */
export interface InstancePlanning { targets: ResolvedTargets; gate?: GateResources }

// ---- the async half: targets, resolved ahead of the seal ----

/**
 * Resolve every target the INSTANCE nodes in `tree` name — the tree's own instances, and every one
 * inside the slot content they fill, however deep (a nested instance inside a slot fills ITS slot
 * through the same path). Two rounds per node, because WHICH property values are targets is a fact
 * of the component the first round resolves: its swap-typed properties. Read here as the document
 * stands now; the gate reads the definitions again, and a value that became a swap during the
 * loads is a miss the lookup refuses (target.ts ResolvedTargets).
 */
export async function resolveInstanceTreeTargets(tree: WriteNode, targets: ResolvedTargets): Promise<void> {
  const instances: BuiltNode[] = [];
  collectInstanceNodes(tree, instances);
  for (const wn of instances) {
    await targets.resolve(wn.component as Target);
    const component = componentNodeOrNull(wn.component as Target, targets);
    await resolveSwapValueTargets(component, wn.componentProperties || {}, targets);
    await resolveNestedInstanceTargets(variantsOf(component), wn.overrides, targets);
  }
}

/**
 * The targets of every nested instance an `overrides` bag states its own words for, however deep:
 * its main component (no sync read), the component it swaps to, and its swap-typed values. Which
 * node a path lands on is the gate's to decide (the live layer, or a definition's when the call
 * retargets), so the path is resolved in every `hosts` node it may land in.
 */
async function resolveNestedInstanceTargets(hosts: readonly any[], overrides: Record<string, OverrideDeltaInput> | undefined, targets: ResolvedTargets): Promise<void> {
  if (!overrides) return;
  for (const [path, delta] of Object.entries(gatherNestedInstanceOverrides(overrides, undefined))) {
    if (!statesNestedInstanceWords(delta)) continue;
    const words = delta as InstanceEditWords;
    for (const host of hosts) {
      const layer = sublayerIn(host, path);
      if (layer?.type !== "INSTANCE") continue;
      const main = await targets.resolveMainComponent(layer);
      if (words.componentId != null) await targets.resolve(words.componentId);
      const owner = words.componentId != null ? componentNodeOrNull(words.componentId, targets) : main;
      await resolveSwapValueTargets(owner, words.componentProperties || {}, targets);
      await resolveNestedInstanceTargets([layer, ...variantsOf(owner)], words.overrides, targets);
    }
  }
}

// Every variant a component target may come to show: a set's, or its own set's when it is a variant.
function variantsOf(component: any | null): any[] {
  if (!component) return [];
  if (component.type === "COMPONENT_SET") return [...component.children];
  const set = component.type === "COMPONENT" ? variantSetOf(component) : null;
  return set ? [...set.children] : [component];
}

// The node a component-relative path names inside `host`: a component's definition, or an instance
// (a live one, or one nested in a definition), whose sublayers carry its id as their prefix.
function sublayerIn(host: any, path: string): any | null {
  const id = host.type === "INSTANCE" ? liveSublayerId(host.id, path) : definitionId(path);
  return host.findOne((n: any) => n.id === id);
}

// The resolved component behind a target, or null when the resolution failed — the gate is where
// that failure is reported (targets.node throws it there, at the real path); prepare only needs to
// know whether there is a definition to read swap types off.
function componentNodeOrNull(target: Target, targets: ResolvedTargets): any | null {
  try {
    return targets.node(target, "componentId");
  } catch {
    return null;
  }
}

// The property values a definition declares as INSTANCE_SWAP name components; resolve those. A
// name that matches nothing, or more than one definition, is the gate's refusal to make.
async function resolveSwapValueTargets(owner: any | null, authored: Record<string, ComponentPropertyInput>, targets: ResolvedTargets): Promise<void> {
  if (!owner || !isComponentDefinition(owner)) return;
  const definitions = propertyDefinitionsOf(definitionOwnerOf(owner));
  for (const name of Object.keys(authored)) {
    const matches = matchPropertyNames(name, definitions);
    if (matches.length !== 1 || definitions[matches[0]].type !== "INSTANCE_SWAP") continue;
    const value = authored[name];
    if (typeof value !== "boolean") await targets.resolve(value as Target);
  }
}

// ---- the sync half: the plans, made against the document as it stands ----

/**
 * Plan every INSTANCE node in `tree` (and in the slot content its instances fill). Returns the plans
 * (by WriteNode identity), the font needs the override deltas add, and the slot content trees —
 * prepare spends the last two on its one font load and one image request; the gate spends the
 * first on the build walk.
 */
export function planInstanceTree(tree: WriteNode, planning: InstancePlanning): InstanceNeeds {
  const needs: InstanceNeeds = { plans: new Map(), fontNeeds: [], slotContentTrees: [] };
  const instances: BuiltNode[] = [];
  collectInstanceNodes(tree, instances);
  for (const wn of instances) {
    const { plan, overrides } = (() => {
      try { return planInstanceNode(wn, planning); }
      catch (cause) { throw locateFailure(cause, { path: wn.sourcePath }); }
    })();
    needs.plans.set(wn, plan);
    for (const o of overrides) {
      needs.fontNeeds.push(o.plan);
      if (o.slotContent) needs.slotContentTrees.push(...o.slotContent);
    }
  }
  return needs;
}

// Descends into slot content as well as children: a `INSTANCE` inside an override's `children`
// is an INSTANCE node like any other, and the build walk will ask for its plan by identity.
function collectInstanceNodes(wn: WriteChild, out: BuiltNode[]): void {
  if (!wn || typeof wn !== "object") return;
  if (wn.liveId === undefined && wn.type === "INSTANCE") out.push(wn);
  for (const child of wn.children || []) collectInstanceNodes(child, out);
  // A live instance's slot content is its edit delta's (planInstanceEdit).
  if (wn.liveId !== undefined) return;
  for (const content of statedSlotContentLists(wn)) for (const child of content as WriteChild[]) collectInstanceNodes(child, out);
}

/**
 * The needs of slot content a DELTA states: each content tree's own instances (and their slot
 * content, recursively), gathered so the verb loads them beside the delta's own resources.
 */
function planSlotContentNeeds(content: readonly WriteNode[], planning: InstancePlanning): InstanceNeeds {
  const needs: InstanceNeeds = { plans: new Map(), fontNeeds: [], slotContentTrees: [...content] };
  for (const tree of content) {
    assertExposureTree(tree);
    const nested = planInstanceTree(tree, planning);
    nested.plans.forEach((plan, wn) => needs.plans.set(wn, plan));
    needs.fontNeeds.push(...nested.fontNeeds);
    needs.slotContentTrees.push(...nested.slotContentTrees);
  }
  return needs;
}

function planInstanceNode(wn: BuiltNode, planning: InstancePlanning): { plan: InstancePlan; overrides: OverridePlan[] } {
  // compileTree stamps every node it builds with its spec path, and every INSTANCE comes from it.
  const at = wn.sourcePath!;
  const componentAt = pathUnder(at, "componentId");
  const resolved = resolveComponentNode(planning.targets.node(wn.component as Target, componentAt), componentAt);
  const { component, properties } = resolveComponentProperties(resolved, wn.componentProperties || {}, at, planning.targets);
  // The root's layout words are legal or not by the COMPONENT's mode — the same live fact edit
  // reads off its target. Judged here, not in the compiler, because that is where it's known.
  if (wn.layout) assertBounds(wn.layout.bounds, component, at);
  if (wn.layout) assertLayoutRealizableForType("INSTANCE", wn.layout, component.layoutMode, at, component.layoutWrap === "WRAP");
  assertInstanceRootLayoutMode(at, null, wn.layout?.mode, layoutModeOf(component));
  const overrides = planOverrides(definitionRoute(component), wn, at, planning, { stated: properties, current: null });
  // The instance is sized by its own words before its overrides land, so a realize-only measure can wait on them.
  if (planning.gate) gateCallObligations({ checks: overrideRealizeOnlyChecks(overrides, planning.gate, at), writes: geometryWritesOf(component, { layout: wn.layout }) }, at);
  return {
    plan: {
      component,
      // A create stamps the exact variant (`component` above), so the variant axes are not restated
      // as property writes — only the non-variant values are.
      properties,
      applyOverrides: (instance, ctx) => applyOverridePlans(instance, overrides, component, ctx, { path: wn.sourcePath }),
      overrides,
    },
    overrides,
  };
}

// ---- the component ----

interface ResolvedComponent {
  /** The component to stamp before any variant selection: a set's default, or the named one. */
  base: any;
  /** The set, when the base is a variant — the owner of the property definitions. */
  set: any | null;
}

// A live COMPONENT, plus the set that owns its property definitions when it is a variant.
function resolvedFromComponent(node: any): ResolvedComponent {
  return { base: node, set: variantSetOf(node) };
}

/**
 * The node a component target resolved to, read as a component. Exported because every verb that
 * takes one rides it — INSTANCE's positional component, an instance-swap property's value,
 * and flcm.component's `instance_swap` default — so they all refuse an INSTANCE (or a plain frame)
 * with one sentence. Sync, from a node prepare already resolved: a set's default variant is a live
 * fact, read where every live fact is read.
 */
function resolveComponentNode(node: any, path: string): ResolvedComponent {
  if (node.type === "COMPONENT_SET") return { base: node.defaultVariant, set: node };
  if (node.type === "COMPONENT") return resolvedFromComponent(node);
  const site = { path, node: { type: node.type, name: node.name, id: node.id } };
  if (node.type === "INSTANCE") {
    throw new FlcmError("authoring",
      "this layer is itself an instance, not a component. Pass the component it comes from — flcm.get(" + JSON.stringify(node.id) + ") reports it as `componentId`.",
      site,
    );
  }
  throw new FlcmError("authoring", "this layer is not a component — only a COMPONENT (or a COMPONENT_SET, whose variant `componentProperties` picks) can be instantiated. Pass a component's id or handle.", site);
}


// An authored name resolves to Figma's suffixed one: exact first, else the ONE definition whose
// bare name matches. Two definitions sharing a bare name (legal in Figma — the suffix is the
// identity) refuse rather than guess, listing both full names so the agent can pick.
//
// `where` is the WORD the name was written under (`flcm.edit.componentProperties`,
// `flcm.edit.propertyDefinitions`, a binding field) — the refusal names it so the agent can see
// which half of a multi-word delta it is being told about.
export function resolvePropertyName(authored: string, definitions: Record<string, any>, where: string): string {
  const matches = matchPropertyNames(authored, definitions);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new FlcmError("authoring",
      JSON.stringify(authored) + " names " + matches.length + " properties on this component (" +
        matches.map((m) => JSON.stringify(m)).join(", ") + ") — use the full name with its #suffix.",
      { path: where },
    );
  }
  const available = new Set(Object.keys(definitions).map(bareName));
  if (!available.size) throw new FlcmError("authoring", "this component has no property " + JSON.stringify(authored) + " — it defines no properties.", { path: where });
  throw new FlcmError("authoring",
    unknownWordsMessage([authored], available, {
      noun: "property", owner: "this component", listedBy: "flcm.get on the component lists every one under its `components` entry's propertyDefinitions",
    }),
    { path: where },
  );
}

/**
 * Resolve a property bag against a component's own definitions. `properties` are the NON-variant
 * writes (ready for setProperties, in Figma's suffixed names); `variant` is the authored variant
 * tuple, kept separate because the two verbs spend it differently — create stamps `component`
 * directly, while an edit with no swap writes the axes through setProperties so Figma re-points
 * the instance in place. Either way `component` is the exact variant the combination names, and
 * the whole combination is validated before either verb writes anything.
 */
function resolveComponentProperties(
  resolved: ResolvedComponent, authored: Record<string, ComponentPropertyInput>, at: string | undefined, targets: ResolvedTargets,
): { component: any; properties: Record<string, string | boolean>; variant: Record<string, string> } {
  const definitions = propertyDefinitionsOf(definitionOwnerOf(resolved.base));
  const properties: Record<string, string | boolean> = {};
  const variant: Record<string, string> = {};
  // A slot named here is refused after the loop, so a wrong variant value is reported first.
  let slotNamed: { full: string; where: string } | undefined;
  for (const name of Object.keys(authored)) {
    const full = resolvePropertyName(name, definitions, pathUnder(at, "componentProperties"));
    const def = definitions[full];
    const value = authored[name];
    const where = pathUnder(at, "componentProperties[" + JSON.stringify(name) + "]");
    switch (def.type) {
      case "VARIANT": {
        const options: string[] = def.variantOptions || [];
        if (typeof value !== "string" || options.indexOf(value) === -1) {
          throw new FlcmError("authoring", JSON.stringify(value) + " is not an option of variant axis " + JSON.stringify(full) + " — the options are " + options.map((o) => JSON.stringify(o)).join(", ") + ".", { path: where });
        }
        variant[full] = value;
        break;
      }
      case "BOOLEAN":
        if (typeof value !== "boolean") throw new FlcmError("authoring", JSON.stringify(full) + " is a boolean property — got " + JSON.stringify(value) + ". Pass true or false.", { path: where });
        properties[full] = value;
        break;
      case "TEXT":
        if (typeof value !== "string") throw new FlcmError("authoring", JSON.stringify(full) + " is a text property — got " + JSON.stringify(value) + ". Pass a string.", { path: where });
        properties[full] = value;
        break;
      case "INSTANCE_SWAP": {
        if (typeof value === "boolean") throw new FlcmError("authoring", JSON.stringify(full) + " is an instance-swap property, which takes a component (its node id or a handle) — got " + JSON.stringify(value) + ".", { path: where });
        const swap: any = targets.node(value as Target, where);
        if (swap.type !== "COMPONENT") {
          throw new FlcmError("authoring", JSON.stringify(full) + " swaps in a COMPONENT, and " + describeNodeIdentity(swap) + " is not one. " + (swap.type === "COMPONENT_SET" ? "Pass one of its variants." : "Pass a component's id or handle."), { path: where });
        }
        properties[full] = swap.id;
        break;
      }
      case "SLOT":
        if (!slotNamed) slotNamed = { full, where };
        break;
      default:
        throw new FlcmError("authoring", JSON.stringify(full) + " is a " + String(def.type) + " property, which flcm can't set. Drop it, or set it in Figma.", { path: where });
    }
  }
  const component = Object.keys(variant).length ? selectVariant(resolved, variant, pathUnder(at, "componentProperties")) : resolved.base;
  if (slotNamed) {
    throw new FlcmError("authoring",
      JSON.stringify(bareName(slotNamed.full)) + " is a slot, and a slot has no value. Drop it here and state the slot's content under `slots` instead: " +
        "slots: { " + JSON.stringify(bareName(slotNamed.full)) + ": [ …nodes ] }.",
      { path: slotNamed.where },
    );
  }
  return { component, properties, variant };
}

// The whole variant combination is validated against the set's children — a partial that Figma
// would resolve by "keep the rest of the current variant" is completed the same way here (from
// the base's own axes), then must name EXACTLY one variant. The set's own child list is the
// authority, not the axis options: an axis may list an option no combination actually has.
function selectVariant(resolved: ResolvedComponent, variant: Record<string, string>, path: string): any {
  const { base, set } = resolved;
  if (!set) {
    throw new FlcmError("authoring", describeNodeIdentity(base) + " is a standalone component with no variant axes, but a variant value was named. Drop the variant value.", { path });
  }
  const tuple: Record<string, string> = { ...(base.variantProperties || {}), ...variant };
  const axes = Object.keys(tuple);
  const matches = (set.children as any[]).filter((v) => {
    const props = v.variantProperties || {};
    return axes.every((axis) => props[axis] === tuple[axis]) && Object.keys(props).length === axes.length;
  });
  if (matches.length === 1) return matches[0];
  const spelled = axes.map((a) => a + "=" + tuple[a]).join(", ");
  if (matches.length === 0) {
    const has = (set.children as any[]).map((v) => JSON.stringify(v.name)).join(", ");
    throw new FlcmError("authoring", describeNodeIdentity(set) + " has no variant " + spelled + " — its variants are " + has + ". Name one of those.", { path });
  }
  throw new FlcmError("authoring", describeNodeIdentity(set) + " has " + matches.length + " variants named " + spelled + " (a conflict Figma flags in the set) — resolve it in the file, or pass the variant's own id as componentId.", { path });
}

// ---- the overrides ----

// The frame bound to a slot property in ONE definition, or null. The variant's own subtree, not
// the set's: each variant realizes the set's slot with its own frame.
function slotFrameBoundTo(definition: any, full: string): any | null {
  return definition.findOne((n: any) => own((n.componentPropertyReferences || {}) as Record<string, string>, SLOT_CONTENT_WIRE_KEY) === full);
}

// The slot paths a definition HAS — what a `children` at the wrong path is told instead.
function slotPathsSentence(definition: any): string {
  const paths = (definition.findAll((n: any) => isSlotHole(n)) as any[]).map((n) => JSON.stringify(componentPath(n.id)));
  if (paths.length) return "The slot" + (paths.length > 1 ? "s" : "") + " of " + describeNodeIdentity(definition) + " " + (paths.length > 1 ? "are" : "is") + " at " + paths.join(", ") + ".";
  return describeNodeIdentity(definition) + " has no slot — declare one on the component first (a frame bound with componentPropertyReferences: { slot }), then fill it here.";
}




/**
 * The tree an instance's override keys resolve against on one route, and how a path's sublayer is
 * found there. A create, or an edit that retargets, resolves against the variant's DEFINITION (the
 * sublayers the paths name don't exist yet); an edit that leaves the variant alone resolves
 * against the LIVE instance, whose swapped nested instances may hold other sublayers than the
 * definition. A name path reaches exactly what an id path reaches on the same route.
 */
interface OverrideRoute {
  /** The variant the instance shows once the call lands: what every refusal names. */
  variant: any;
  /** The node a refusal is located at. */
  site: any;
  sublayerAt(path: string): any | null;
  /** The route's sublayers by name, built on first use: only a name key needs them. */
  layers(): LayerTreeNode;
  contextOf(sublayer: any): InstanceContextFacts;
  /** What a refusal says of an id path the route doesn't hold. */
  missingIdPath: string;
  /** The definition a nested instance's own paths project from, when the instance doesn't exist yet. */
  projectedFrom: any | null;
}

function definitionLayerTree(component: any): LayerTreeNode {
  return layerTreeOf(component, (n: any) => componentPath(n.id));
}

// The compile runs against the DEFINITION node: a fresh instance's sublayer is a copy of it (same
// type, same font, same wrap), and the definition exists before the instance does. A path from a
// sibling variant refuses here: it names a real node this component doesn't hold.
function definitionRoute(component: any): OverrideRoute {
  let tree: LayerTreeNode | undefined;
  return {
    variant: component,
    site: component,
    sublayerAt: (path) => component.findOne((n: any) => n.id === definitionId(path)),
    layers: () => (tree ??= definitionLayerTree(component)),
    contextOf: (sublayer) => projectedInstanceContextOf(sublayer, component),
    projectedFrom: component,
    missingIdPath: "this component has no sublayer at that path. Id paths are component-relative, exactly as flcm.get keys an instance's `overrides`, and each variant has its own; " +
      'a layer\'s name path (`{ "Copy/Title": … }`) reaches it in every variant.',
  };
}

// The live sublayer IS the target when nothing retargets: it carries the live font and the live
// wrap mode, which is what a text delta's font enrichment and a clamp's bounded-width gate need to
// read. Slot content has ordinary ids, not sublayer ids, so neither key kind reaches it. An
// instance nested in a definition (`projectedFrom`) is the same route, its words judged where the
// copy will sit.
function liveRoute(instance: any, component: any, projectedFrom: any | null = null): OverrideRoute {
  const prefix = sublayerPrefix(instance.id);
  let tree: LayerTreeNode | undefined;
  return {
    variant: component,
    site: instance,
    sublayerAt: (path) => instance.findOne((n: any) => n.id === liveSublayerId(instance.id, path)),
    layers: () => (tree ??= layerTreeOf(instance, (n: any) => (n.id.startsWith(prefix) ? componentPath(n.id, instance.id) : undefined))),
    contextOf: (sublayer) => (projectedFrom ? projectedInstanceContextOf(sublayer, projectedFrom) : instanceContextOf(sublayer)),
    projectedFrom,
    missingIdPath: "this instance has no sublayer at that path. Id paths are component-relative, exactly as flcm.get keys this instance's `overrides`, and each variant has its own; " +
      'read the instance to see the ones it has, or key the layer by its name path (`{ "Copy/Title": … }`).',
  };
}

/**
 * One sublayer's override as stated: the key the agent wrote, the component-relative path it
 * resolved to and the sublayer there, its delta, and where the agent wrote it — `where` for the
 * delta's own words, `contentAt` for the slot content it carries.
 */
interface OverrideEntry { key: string; path: string; sublayer: any; delta: OverrideDeltaInput; where: string; contentAt: string }

/**
 * An instance's `overrides` and named `slots` as one entry per sublayer, resolved on `route`. Every
 * address an agent writes becomes a path here and nowhere else: an id path as written, a name path
 * by the layer it reaches, a slot name by the frame bound to it in the variant the instance shows
 * (so one name fills the same slot in every variant). Two keys reaching one layer merge where they
 * agree; content stated for one slot both under `slots` and in `overrides` is refused.
 */
function overrideEntriesOf(route: OverrideRoute, words: { overrides?: Record<string, OverrideDeltaInput>; slots?: Record<string, WriteChild[]> }, at: string | undefined): OverrideEntry[] {
  const entries = new Map<string, OverrideEntry>();
  // Gathered before any key resolves: a nested instance's own words may swap it, and the layers
  // its gathered entries name exist only in the incoming component.
  for (const [key, delta] of Object.entries(gatherNestedInstanceOverrides(words.overrides ?? {}, at))) {
    const where = pathUnder(at, "overrides[" + JSON.stringify(key) + "]");
    const contentAt = where + "." + SLOT_CONTENT_WORD;
    const { path, sublayer } = resolveOverrideKey(route, key, where);
    const stated = entries.get(path);
    if (!stated) {
      entries.set(path, { key, path, sublayer, delta, where, contentAt });
      continue;
    }
    // Compiled content carries the key it was written under, so two lists never compare equal:
    // one slot's content stated twice is refused as that, not as a disagreement.
    if (own(stated.delta, SLOT_CONTENT_WORD) !== undefined && own(delta, SLOT_CONTENT_WORD) !== undefined) {
      throw new FlcmError("authoring",
        JSON.stringify(stated.key) + " and " + JSON.stringify(key) + " name the same slot (" + JSON.stringify(path) + ") and both state its content. State it once.",
        { path: contentAt, node: siteOf(route) },
      );
    }
    const merged = mergeAgreeingOverrideWords(stated.delta, delta, (word) => new FlcmError("authoring",
      JSON.stringify(stated.key) + " and " + JSON.stringify(key) + " name the same layer (" + JSON.stringify(path) + ") and give different values for " + word + ". Keep one of them.",
      { path: where + "." + word, node: siteOf(route) },
    ));
    entries.set(path, { ...stated, delta: merged as OverrideDeltaInput, contentAt: own(stated.delta, SLOT_CONTENT_WORD) === undefined ? contentAt : stated.contentAt });
  }
  for (const [name, content] of Object.entries(words.slots ?? {})) {
    const contentAt = slotContentPath(at, name);
    const path = componentPath(slotFrameNamed(route.variant, name, contentAt).id);
    const stated = entries.get(path);
    if (stated && own(stated.delta, SLOT_CONTENT_WORD) !== undefined) {
      throw new FlcmError("authoring",
        "slot " + JSON.stringify(name) + " is at path " + JSON.stringify(path) + ", and `overrides` states its content there too. State it once: under `slots`.",
        { path: contentAt },
      );
    }
    const sublayer = stated?.sublayer ?? sublayerOrRefuse(route, path, contentAt);
    entries.set(path, { key: stated?.key ?? path, path, sublayer, delta: { ...stated?.delta, [SLOT_CONTENT_WORD]: content }, where: stated?.where ?? contentAt, contentAt });
  }
  return [...entries.values()];
}

function siteOf(route: OverrideRoute) {
  return { type: route.site.type, name: route.site.name, id: route.site.id };
}

// What a refusal calls the variant: `Verdict Card (Verdict=Take)`, or a lone component's name.
function variantLabel(component: any): string {
  const set = variantSetOf(component);
  return set ? set.name + " (" + component.name + ")" : component.name;
}

// Each listed match searches for its own unique name path, so a key hitting every cell of a big
// table lists a few rather than spending the call on all of them.
const MATCHES_SHOWN = 6;

// An id-shaped key is an id path, as a read prints it; any other key is a name path.
function resolveOverrideKey(route: OverrideRoute, key: string, where: string): { path: string; sublayer: any } {
  if (isNodeIdShaped(key)) return { path: key, sublayer: sublayerOrRefuse(route, key, where) };
  const tree = route.layers();
  const hits = layersAtNamePath(tree, key);
  if (hits.length === 1) return { path: hits[0].path, sublayer: route.sublayerAt(hits[0].path) };
  const label = variantLabel(route.variant);
  if (hits.length > 1) {
    throw new FlcmError("authoring",
      JSON.stringify(key) + " matches " + hits.length + " layers in " + label + ": " + hits.slice(0, MATCHES_SHOWN).map((l) => layerKeySentence(tree, l)).join(", ") +
        (hits.length > MATCHES_SHOWN ? ", and " + (hits.length - MATCHES_SHOWN) + " more" : "") + ". Use one of these keys.",
      { path: where, node: siteOf(route) },
    );
  }
  throw new FlcmError("authoring",
    "no layer in " + label + " matches " + JSON.stringify(key) + ", hidden layers included. A name matches exactly, case and all, and each name in a path sits somewhere under the one before it. " +
      nearNamesSentence(tree, key),
    { path: where, node: siteOf(route) },
  );
}

// A layer as a key the agent can write: its shortest unique name path with its id path, or the id
// path alone when no name path reaches it alone.
function layerKeySentence(tree: LayerTreeNode, layer: LayerTreeNode): string {
  const named = shortestUniqueNamePath(tree, layer);
  return named === undefined ? JSON.stringify(layer.path) : JSON.stringify(named) + " (" + layer.path + ")";
}

// The layers a missed name most likely meant: ones whose name holds its last name, or sits inside
// it, case aside. Failing that, the variant's layer names, so a guess has the real vocabulary.
const NEAR_NAMES_SHOWN = 6;
const LAYER_NAMES_SHOWN = 12;
function nearNamesSentence(tree: LayerTreeNode, key: string): string {
  const layers = allLayers(tree);
  if (!layers.length) return "It has no layers.";
  const wanted = key.slice(key.lastIndexOf("/") + 1).toLowerCase();
  const near = wanted === "" ? [] : layers.filter((l) => {
    const name = l.name.toLowerCase();
    return name !== "" && (name.includes(wanted) || (name.length >= 3 && wanted.includes(name)));
  });
  if (near.length) return "Did you mean " + near.slice(0, NEAR_NAMES_SHOWN).map((l) => layerKeySentence(tree, l)).join(", ") + "?";
  const names = [...new Set(layers.map((l) => l.name).filter((n) => n !== ""))];
  return "Its layers are named " + names.slice(0, LAYER_NAMES_SHOWN).map((n) => JSON.stringify(n)).join(", ") +
    (names.length > LAYER_NAMES_SHOWN ? ", and " + (names.length - LAYER_NAMES_SHOWN) + " more" : "") + ".";
}

// The sublayer at an id path on `route`, refused when the route holds none there, with the name
// path to use instead when the path came from a sibling variant (a read of another variant).
function sublayerOrRefuse(route: OverrideRoute, path: string, where: string): any {
  const sublayer = route.sublayerAt(path);
  if (sublayer) return sublayer;
  throw new FlcmError("authoring", route.missingIdPath + siblingVariantHint(route, path), { path: where, node: siteOf(route) });
}

function siblingVariantHint(route: OverrideRoute, path: string): string {
  const set = variantSetOf(route.variant);
  if (!set) return "";
  const id = definitionId(path);
  const sibling = (set.children as any[]).find((c) => c !== route.variant && c.type === "COMPONENT" && c.findOne((n: any) => n.id === id));
  if (!sibling) return "";
  const tree = definitionLayerTree(sibling);
  const layer = layerAtPath(tree, path)!;
  const carried = shortestUniqueNamePath(tree, layer, route.layers());
  if (carried !== undefined) {
    const here = layersAtNamePath(route.layers(), carried)[0];
    return " That path is " + JSON.stringify(carried) + " in " + sibling.name + "; on this variant write " + JSON.stringify(carried) + " (or " + JSON.stringify(here.path) + ").";
  }
  const named = shortestUniqueNamePath(tree, layer);
  return " That path is " + (named === undefined ? "a layer named " + JSON.stringify(layer.name) : JSON.stringify(named)) + " in " + sibling.name +
    ", and no name path reaches one layer like it on this variant. " + nearNamesSentence(route.layers(), layer.name);
}

// The frame bound to the slot property `name` names in `component` (one variant), refused with the
// component's slot names when there is no such slot.
function slotFrameNamed(component: any, name: string, where: string): any {
  const definitions = propertyDefinitionsOf(definitionOwnerOf(component));
  const slots = Object.keys(definitions).filter((full) => definitions[full].type === "SLOT");
  const matches = matchPropertyNames(name, Object.fromEntries(slots.map((full) => [full, definitions[full]])));
  const site = { path: where, node: { type: component.type, name: component.name, id: component.id } };
  if (matches.length > 1) {
    throw new FlcmError("authoring", JSON.stringify(name) + " names " + matches.length + " slots on this component (" + matches.map((m) => JSON.stringify(m)).join(", ") + ") — use the full name with its #suffix.", site);
  }
  if (!matches.length) {
    const names = slots.map((full) => JSON.stringify(bareName(full)));
    throw new FlcmError("authoring",
      "this component has no slot " + JSON.stringify(name) + " — " + (names.length ? "its slot" + (names.length > 1 ? "s are " : " is ") + names.join(", ") + "." : "it has no slots."),
      site,
    );
  }
  const hole = slotFrameBoundTo(component, matches[0]);
  if (!hole) {
    throw new FlcmError("figma", describeNodeIdentity(component) + " declares slot " + JSON.stringify(bareName(matches[0])) + " but no frame of this variant is bound to it. Bind one in the component first.", site);
  }
  return hole;
}

// Every override on `route`, compiled against the sublayer its key reached. `values` are the
// property values the same words set, which a bound sublayer word is reconciled with.
function planOverrides(
  route: OverrideRoute, words: { overrides?: Record<string, OverrideDeltaInput>; slots?: Record<string, WriteChild[]> }, at: string | undefined,
  planning: InstancePlanning, values: PropertyValues,
): OverridePlan[] {
  return overrideEntriesOf(route, words, at).flatMap((entry) => {
    const delta = withoutBoundEchoes(entry.sublayer, entry.delta, values, entry.where);
    if (statesNestedInstanceWords(delta)) return planNestedInstanceOverride({ ...entry, delta }, route, planning);
    return [compileOverride(entry.sublayer, route.variant, delta, entry.path, entry.key, entry.where, entry.contentAt, planning.gate, route.contextOf(entry.sublayer))];
  });
}

/** The property values an instance's words set, by full key, beside the ones it shows now (null on a create). */
interface PropertyValues { readonly stated: Record<string, string | boolean>; readonly current: Record<string, unknown> | null }

function currentPropertyValues(instance: any): Record<string, unknown> {
  return Object.fromEntries(Object.entries((instance.componentProperties ?? {}) as Record<string, { value: unknown }>).map(([key, p]) => [key, p.value]));
}

/**
 * A read states a bound layer's value twice: as the instance's property and as the layer's own
 * word (a bound text's `text`). An edit changes one. A word equal to the property, or to what the
 * layer shows now while the property changes, is the echo and drops; a word changed beside an
 * unchanged property is the edit, and becomes that property's value, which is how Figma holds it.
 */
function withoutBoundEchoes(sublayer: any, delta: OverrideDeltaInput, values: PropertyValues, where: string): OverrideDeltaInput {
  const refs = (sublayer.componentPropertyReferences ?? {}) as Record<string, string>;
  let out = delta;
  for (const field of ["text", "visible"]) {
    const key = refs[BINDING_FIELD_WIRE_KEYS[field].wire];
    const word = (delta as Record<string, unknown>)[field];
    if (!key || word === undefined || !Object.prototype.hasOwnProperty.call(values.stated, key)) continue;
    const stated = values.stated[key];
    const shows = field === "text" ? sublayer.characters : sublayer.visible;
    if (word !== stated && word !== shows) {
      if (values.current?.[key] !== stated) {
        throw new FlcmError("authoring",
          "this layer's `" + field + "` is bound to the property " + JSON.stringify(bareName(key)) + ", and the same call sets that property to " + JSON.stringify(stated) + " and this layer to " + JSON.stringify(word) +
            ". They are one value: keep the property's, or drop it and keep this one.",
          { path: where + "." + field },
        );
      }
      values.stated[key] = word as string | boolean;
    }
    const { [field]: _echo, ...rest } = out as Record<string, unknown>;
    out = rest as OverrideDeltaInput;
  }
  return out;
}

/**
 * An override at a nested INSTANCE that states its own words: that instance's edit, planned by
 * planInstanceEdit one level down, against the definition it is nested in or the live layer. The
 * path's own words compile beside it, and its sublayers' plans follow under their full paths.
 */
function planNestedInstanceOverride(entry: OverrideEntry, route: OverrideRoute, planning: InstancePlanning): OverridePlan[] {
  const { sublayer } = entry;
  const { instance: raw, sublayer: words } = splitNestedInstanceWords(entry.delta);
  if (sublayer.type !== "INSTANCE") {
    throw new FlcmError("authoring",
      "`" + Object.keys(raw).join("`, `") + "` edit" + (Object.keys(raw).length > 1 ? "" : "s") + " a nested INSTANCE's own component, and this layer is " + aLayerOfType(sublayer.type) +
        ", not an instance. Drop " + (Object.keys(raw).length > 1 ? "them" : "it") + ", or name a nested instance's path.",
      { path: entry.where, node: { type: sublayer.type, name: sublayer.name, id: sublayer.id } },
    );
  }
  const nested = planInstanceEdit(
    sublayer, takeInstanceEditWords(raw as EditDelta, entry.where) ?? {}, planning.targets.mainComponent(sublayer.id, entry.where), planning, entry.where, route.projectedFrom,
  );
  const self = compileOverride(sublayer, route.variant, words, entry.path, entry.key, entry.where, entry.contentAt, planning.gate, route.contextOf(sublayer));
  const retarget: InstanceRetarget = { swapTo: nested.swapTo, becomes: nested.becomes, properties: nested.properties, retargets: nested.retargets };
  return [{ ...self, retarget }, ...nested.overrides.map((o) => ({ ...o, path: entry.path + ";" + o.path, key: entry.key + ";" + o.key }))];
}

function aLayerOfType(type: string): string {
  return (/^[AEIOU]/.test(type) ? "an " : "a ") + type;
}

// The fill word splits off FIRST: `children` is not an edit word (the sublayer compile would
// refuse it as a `get` result), and what it carries is built, not written. The rest is the sublayer's
// own delta and compiles as the words it is — a slot's `layout`/`fill` restyle the hole exactly
// as before.
// One override, compiled against the sublayer the route chose (the definition node, or the live
// one) and preflighted against the instance write policy in `context`, where that sublayer will sit.
// With `gate` — the gate's call — font coverage is judged too; without it — prepare's hint — it
// is not. Either way nothing is minted: the apply authorizes the live sublayer it finds.
function compileOverride(
  sublayer: any, definition: any, delta: OverrideDeltaInput, path: string, key: string, where: string, contentAt: string, gate: GateResources | undefined, context: InstanceContextFacts,
): OverridePlan {
  const { rest, slotContent } = splitSlotContent(sublayer, definition, delta, where);
  // An override that only fills (or only restated the read's `type`) has no words to write, and
  // an empty compile would refuse it; the empty plan still runs the existence gate at apply.
  const words = Object.keys(rest).length ? restoreNullWords(rest, where) : undefined;
  const plan: EditPlan = words ? compileEditPlan(sublayer, words, where) : emptyEditPlan(sublayer);
  const realizeOnly = words ? preflightEditPlan(plan, gate, where, context).realizeOnly : NO_REALIZE_ONLY;
  if (!slotContent) return { path, key, delta: words, plan, realizeOnly, context };
  // The content's roots are judged against the slot as THIS override will leave it (its own
  // layout words projected, the way a batch projects a parent's delta) — a percent under a hug
  // slot, or a fill-height text in its flow, refuses here with zero writes, not from the span.
  const deltas: BatchLayoutDeltas | undefined = plan.patch.layout ? { [sublayer.id]: plan.patch.layout } : undefined;
  // A live root is judged against the slot where it lands, like every live node it places (live-tree.ts).
  for (const content of slotContent) {
    if (content.liveId === undefined) assertBuiltRootLandsUnderParent(sublayer, content, contentAt, deltas);
    assertBuiltInteriorLegal(content);
  }
  return { path, key, delta: words, plan, slotContent, realizeOnly, context };
}

// The fill word, taken off the delta and judged against the one authority on what a slot is
// (identity.isSlotHole): legal only when the sublayer at that path IS one, refused naming the
// path and the slots the component has otherwise. The array's shape and its nodes' provenance
// were judged at construction; the falsy entries a children list allows are dropped here.
function splitSlotContent(sublayer: any, definition: any, delta: OverrideDeltaInput, where: string): { rest: OverrideDeltaInput; slotContent?: WriteNode[] } {
  const raw = own(delta, SLOT_CONTENT_WORD);
  const isSlot = isSlotHole(sublayer);
  const rest: OverrideDeltaInput = {};
  for (const key of Object.keys(delta)) {
    if (key === SLOT_CONTENT_WORD) continue;
    // A read spells a slot's `type` as SLOT — what the instance shows — where the node a create
    // compiles against is the definition's bound FRAME. That word is identity, not a claim, so at
    // a slot it folds here instead of tripping the compile's wrong-type check.
    if (key === "type" && isSlot && delta[key] === "SLOT") continue;
    rest[key] = delta[key];
  }
  if (raw === undefined) return { rest };
  if (!isSlot) {
    throw new FlcmError("authoring",
      "`" + SLOT_CONTENT_WORD + "` fills a SLOT, and this layer is not one. " + slotPathsSentence(definition),
      { path: where, node: { type: sublayer.type, name: sublayer.name, id: sublayer.id } },
    );
  }
  return { rest, slotContent: (raw as WriteChild[]).filter((child): child is WriteNode => !!child) };
}

function restoreNullWords(delta: OverrideDeltaInput, where: string): EditDelta {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(delta)) {
    const value = delta[key];
    if (value !== null) {
      out[key] = value;
      continue;
    }
    const restore = own(NULL_RESTORE, key);
    if (restore === undefined) {
      throw new FlcmError("authoring",
        "`" + key + "` is null. A read's null means the instance lacks a field the component has, and flcm can't remove `" + key + "` — the fields it can remove: " +
          Object.keys(NULL_RESTORE).join(", ") + ". Pass a value, or leave the field to the component.",
        { path: where },
      );
    }
    out[key] = restore;
  }
  return out as EditDelta;
}

// An override's words land on a sublayer its instance locks, under that sublayer's own parent.
function overrideSite(plan: EditPlan, context: InstanceContextFacts) {
  const parent = plan.node.parent;
  return {
    instance: { ownWritesLockedBy: context.ownWritesLockedBy, isInstanceRoot: false },
    parentMode: layoutModeOf(parent && "layoutMode" in parent ? (parent as { layoutMode?: string }) : undefined),
  };
}

/** Every override's realize-only words, as checks against the sublayer each was compiled on. */
export function overrideRealizeOnlyChecks(overrides: readonly OverridePlan[], gate: GateResources, path: string): RealizeOnlyCheck[] {
  return overrides.flatMap((o) => realizeOnlyChecksOf(o.plan, o.realizeOnly, gate, overrideSite(o.plan, o.context), path, o.context));
}

/**
 * `checks` on an instance root, minus its direction when the delta retargets it: the gate compared
 * that word to the incoming component's already, and the retarget is what makes it hold.
 */
export function withoutRetargetHeldChecks(checks: readonly RealizeOnlyCheck[], plan: InstanceEditPlan | undefined): RealizeOnlyCheck[] {
  return plan?.retargets ? checks.filter((check) => check.rule !== "instance.root-layout-mode") : [...checks];
}

/**
 * What an instance delta does to the box its override sublayers measure against: the root's own size
 * words, and a retarget's change of size. Projected overrides measure against the incoming
 * component's definition, so the writes are named on it.
 */
export function instanceGeometryWrites(node: SceneNode, rootPatch: WriteProps, plan: InstanceEditPlan): GeometryEffect[] {
  if (!plan.retargets) return geometryWritesOf(node, rootPatch);
  const component = plan.becomes;
  const writes = geometryWritesOf(component, rootPatch);
  if (Math.abs(node.width - component.width) > 0.01) writes.push({ node: component, aspect: "size-h" });
  if (Math.abs(node.height - component.height) > 0.01) writes.push({ node: component, aspect: "size-v" });
  return writes;
}

/** One phase of one override path's writes, as the call's scheduler orders it. */
export interface OverrideOperation extends EditOperation {
  readonly override: OverridePlan;
}

/** What an instance's override operations inherit and wait on, beyond their own sublayers. */
export interface OverrideOperationContext {
  /** The instance's entry in the call. Its retarget, which replaces the tree the paths name, lands first. */
  readonly entry: number;
  /** How a cycle refusal tags the instance's words (`[2]`, a tree path). */
  readonly tag: string;
  /** The component the instance shows once the call's own retarget lands. */
  readonly becomes: { readonly id: string };
  readonly mains: InstanceMains;
  /** The operation that puts the instance where it lands, when another entry's does (a live tree's child). */
  readonly attachedBy?: OperationRef;
  /** The words the paths owe, where the gate schedules before recording them. */
  readonly obligations?: readonly Obligation[];
}

/**
 * Every override's writes as operations, one per phase per path, in the order a path lands them:
 * edit's own phases on the sublayer, and a slot's content between the constraints and the sizes (a
 * hug slot must measure its new content). A path compiled against the definition (a create, a
 * retarget) has no live sublayer yet, so it names no geometry and keeps only the phase order.
 */
export function overrideOperationsOf(instance: SceneNode, overrides: readonly OverridePlan[], at: OverrideOperationContext): OverrideOperation[] {
  const defines = definitionsEditedAt(instance);
  const retargeted = overrides.filter((o) => o.retarget);
  return overrides.flatMap((override) => {
    const layer = liveSublayerId(instance.id, override.path);
    const live = override.context.basis === "live";
    const sublayer = override.plan.node;
    // A nested instance re-pointed in this call replaces the layers beneath it, so every path
    // inside one waits on its retarget, as every path waits on the instance's own.
    const within = retargeted.filter((o) => override.path.startsWith(o.path + ";"));
    const inherits = definitionsInheritedBy(layer, sublayer.type === "INSTANCE", at.mains).add(at.becomes.id);
    for (const o of within) inherits.add(o.retarget!.becomes.id);
    const unwritten = new Set(override.realizeOnly.keys());
    const phases: EditOperationPhase[] = [...EDIT_PLAN_PHASES];
    if (override.slotContent) phases.splice(phases.indexOf("percent-size"), 0, "slot-content");
    if (override.retarget) phases.unshift("retarget");
    const waitsFor = [
      { entry: at.entry, layer: instance.id, phase: "retarget" as const },
      ...within.map((o) => ({ entry: at.entry, layer: liveSublayerId(instance.id, o.path), phase: "retarget" as const })),
      ...(at.attachedBy ? [at.attachedBy] : []),
    ];
    const retargetWrites = live && (override.retarget?.retargets || Object.keys(override.retarget?.properties ?? {}).length) ? wholeBoxWrites(sublayer) : [];
    return phases.map((phase) => ({
      entry: at.entry, phase, layer, defines, inherits, override, waitsFor,
      writes: !live ? [] : phase === "retarget" ? retargetWrites : phase === "slot-content" ? [{ node: sublayer, aspect: "flow" as const }] : geometryWritesAt(sublayer, override.plan.patch, phase, unwritten),
      reads: live && phase !== "retarget" ? writePointGeometryReads(sublayer, phase as EditPlanPhase, at.obligations) : [],
      label: at.tag + " overrides[" + JSON.stringify(override.key) + "] (" + phase + ")",
    }));
  });
}

/**
 * The sealed apply of `instance`'s override operations, one at a time in the order the call's
 * schedule gives. A path's live sublayer is found by the composite id the path predicts, the first
 * time one of its operations runs: re-acquired then, not trusted from the gate, because a swap or a
 * variant write earlier in the same span replaced the tree the paths named. `at` is where its
 * failures say they happened — a batch entry's call, a placed node's spec path.
 */
export function beginOverrideApply(instance: any, ctx: RenderCtx, at: FlcmLocation): (operation: OverrideOperation) => void {
  const acquired = new Map<OverridePlan, { editPlan: AuthorizedEditPlan; fail: EditPlanFailure; where: string }>();
  const whereOf = (key: string) => pathUnder(at.path, "overrides[" + JSON.stringify(key) + "]");
  const sublayerAt = (path: string, where: string) => {
    const liveId = liveSublayerId(instance.id, path);
    const node = instance.findOne((n: any) => n.id === liveId);
    if (!node) {
      throw new FlcmError("authoring",
        "this instance has no sublayer at that path any more: componentId or a variant in componentProperties in the same call replaced its layers. Make that change in one call, read the instance again, then set the override in the next.",
        { path: where, node: { type: instance.type, name: instance.name, id: instance.id } },
      );
    }
    return node;
  };
  const acquire = ({ path, key, delta, slotContent }: OverridePlan) => {
    const where = whereOf(key);
    const node = sublayerAt(path, where);
    // The gate judged the path a slot on the tree it could see; a retarget in this span may have
    // put something else there. Asked again on the live node, loud, before a child is touched.
    if (slotContent && node.type !== "SLOT") {
      throw new FlcmError("authoring",
        "this layer is no longer a SLOT: componentId or a variant in componentProperties in the same call replaced the instance's layers. Make that change in one call, read the instance again, then fill the slot in the next.",
        { path: where, node: { type: node.type, name: node.name, id: node.id } },
      );
    }
    // Compiled HERE, against the sublayer the span actually holds — a create's fresh copy, or the
    // tree a retarget just produced — so the words land on what is there, not on the definition
    // node the gate could see. For a non-retargeting edit this is the same node the gate compiled
    // against, and the same answer unless this span's own setProperties moved a bound text's
    // fonts, in which case this answer is the right one. Every refusal from here is a rollback,
    // which is the cost of a fact that does not exist before the seal. A realize-only word that
    // doesn't hold is the finalizer's to name, once every write in the call has landed.
    const editPlan = delta ? gateEditPlan(node, delta, ctx, where) : authorizeEditPlan(emptyEditPlan(node), ctx, where);
    trackEditPlanSizing(editPlan);
    return { editPlan, fail: openEditPlanApply(editPlan, ctx.span, { path: where }), where };
  };
  return (operation) => {
    const { override } = operation;
    // Ahead of the path's own words, which are compiled against the tree it leaves.
    if (operation.phase === "retarget") {
      const where = whereOf(override.key);
      const node = sublayerAt(override.path, where);
      if (node.type !== "INSTANCE") {
        throw new FlcmError("authoring",
          "this layer is no longer an instance: componentId or a variant in componentProperties in the same call replaced the instance's layers. Make that change in one call, read the instance again, then edit the nested instance in the next.",
          { path: where, node: { type: node.type, name: node.name, id: node.id } },
        );
      }
      applyInstanceRetarget(beginMutatingApply(node, { path: where }), node, override.retarget!);
      return;
    }
    let landing = acquired.get(override);
    if (!landing) acquired.set(override, (landing = acquire(override)));
    if (operation.phase === "slot-content") placeSlotContent(landing.fail, landing.editPlan.node, override.slotContent!, ctx, landing.where);
    else applyEditPlanPhase(landing.fail, landing.editPlan, operation.phase as EditPlanPhase, ctx);
  };
}

// A created instance's overrides: their own schedule, since nothing else in the walk writes the sublayers.
function applyOverridePlans(instance: any, overrides: OverridePlan[], component: { id: string }, ctx: RenderCtx, at: FlcmLocation): void {
  if (!overrides.length) return;
  const tag = at.path ?? "";
  const operations = overrideOperationsOf(instance, overrides, { entry: 0, tag, becomes: component, mains: new Map() });
  const land = beginOverrideApply(instance, ctx, at);
  for (const operation of scheduleEditOperations(operations, tag)) land(operation);
}

// Fill a live SLOT: the content nodes, in order, appended after what it holds through the
// attach-then-size entry every insert rides. Nothing is removed: unmentioned content (a fresh
// instance's placeholder included) stays ahead of it, and a listed node already in place stays put.
function placeSlotContent(fail: EditPlanFailure, slot: any, slotContent: readonly WriteNode[], ctx: RenderCtx, path: string): void {
  try {
    const facts = liveParentAttachFacts(slot, path);
    const placeAt = liveListPlacements(slot, slotContent, ctx, (child) => slot.appendChild(child));
    slotContent.forEach((content, i) => attachBuiltChild(slot, content, ctx, facts, placeAt(i)));
  } catch (cause) {
    throw fail(cause);
  }
}

// ---- editing a live instance ----

/** What re-points an instance and sets its property values: the retarget phase's whole input. */
export type InstanceRetarget = Pick<InstanceEditPlan, "swapTo" | "becomes" | "properties" | "retargets" | "exposed">;

/**
 * One instance delta's component half, resolved. `swapTo` is the component to `swapComponent` to
 * (null when this delta leaves the instance pointing where it points, including when it names the
 * component it already has); `properties` are ready for setProperties; `overrides` are compiled
 * per sublayer. The call's schedule lands them around the node-local phases — see edit-apply.ts.
 *
 * `retargets` is the fact the rest of the pipeline turns on: this delta REPLACES the sublayer tree
 * (a swap, or a variant change Figma re-points through). It decides which sublayers the override
 * plans compile against (the LIVE ones, gated with zero writes — or the incoming definition's,
 * with the live ones only existing inside the span), and it tells a batch that any sibling entry
 * aimed inside this instance is about to be writing to a detached node.
 *
 * `becomesContainer` is the container fact AFTER the retarget — the incoming component's auto-layout
 * mode and wrap, which is what the root's own layout words must be gated against, not the outgoing
 * one's. `undefined` when nothing retargets, meaning "read it off the live node".
 */
export interface InstanceEditPlan {
  swapTo: any | null;
  /** The component the instance points at once this delta lands — the swap's, or a variant change's. */
  becomes: any;
  /**
   * The COMPONENT whose DECLARED properties this delta names by name — null when it names none. A
   * batch reads it to refuse an entry that sets a property another entry is redeclaring in the same
   * call (see assertNoDefinitionBindingCrossReference); it is the VARIANT for a set, so a caller
   * that wants the node the declarations live on goes through definitionOwnerOf. A variant axis is
   * deliberately not counted: a set's axes ARE its members' names, which no `propertyDefinitions`
   * edit can reach, so an axis change depends on nothing a definition entry could move.
   */
  namesDeclaredPropertiesOf: any | null;
  properties: Record<string, string | boolean>;
  overrides: OverridePlan[];
  /** What the slot content among `overrides` needs loaded — empty when none fills a slot. */
  needs: InstanceNeeds;
  retargets: boolean;
  becomesContainer: BecomesContainer | undefined;
  exposed?: boolean;
}

/**
 * The async half of an instance edit: the instance's CURRENT main component — getMainComponentAsync
 * is the one instance fact with no sync read under dynamic-page, so the gate takes it as a handle
 * (null when the component is unreadable; the gate refuses that) — plus every target the words
 * name: the swap target, the swap-typed property values, and the instances inside any slot content.
 */
export async function resolveInstanceEditTargets(node: SceneNode, words: InstanceEditWords, targets: ResolvedTargets): Promise<any | null> {
  const instance: any = node;
  const current: any = await instance.getMainComponentAsync();
  if (words.componentId != null) await targets.resolve(words.componentId);
  // Swap types are read off the component being swapped IN when the delta names one (its
  // definitions are the ones the values are judged against), else the current one.
  const owner = words.componentId != null ? componentNodeOrNull(words.componentId, targets) : current;
  await resolveSwapValueTargets(owner, words.componentProperties || {}, targets);
  for (const content of statedSlotContentLists(words)) {
    for (const tree of content as WriteChild[]) if (tree && typeof tree === "object") await resolveInstanceTreeTargets(tree, targets);
  }
  // The live layers when the delta leaves the instance where it is; the incoming variant's otherwise.
  const hosts = [instance, ...variantsOf(owner)];
  await resolveNestedInstanceTargets(hosts, words.overrides, targets);
  return current;
}

/**
 * The sync half of an instance edit, run in the verb's gate: resolve the property values and every
 * override path against the document as it stands at the seal, and compile the overrides against
 * their sublayers. Everything the component can refuse is refused here, with zero writes. `at` is
 * the spec path the instance's words sit at, rooted at the call.
 */
export function planInstanceEdit(node: SceneNode, words: InstanceEditWords, current: any | null, planning: InstancePlanning, at: string, projectedFrom: any | null = null): InstanceEditPlan {
  const instance: any = node;
  if (words.exposed !== undefined) assertExposureTarget(node, at);
  if (!current) {
    throw new FlcmError("figma",
      "this instance has no readable main component: it comes from a library the file can't reach right now, so its properties and sublayers can't be read. " +
        "Make the library available to this file in Figma, or leave componentId, componentProperties and overrides out of the call.",
      { path: at, node: { type: instance.type, name: instance.name, id: instance.id } },
    );
  }
  assertInstanceStillOf(instance, current, at);
  // The base the property names and variant axes are read against: the component being swapped IN
  // when the delta names one, else the instance's CURRENT main (so a partial variant tuple
  // completes from the variant it is on, exactly as Figma's own "keep the rest" does).
  const resolved = words.componentId != null
    ? resolveComponentNode(planning.targets.node(words.componentId, pathUnder(at, "componentId")), pathUnder(at, "componentId"))
    : resolvedFromComponent(current);
  const { component, properties, variant } = resolveComponentProperties(resolved, words.componentProperties || {}, at, planning.targets);
  // The one fact that decides everything downstream: does this delta leave the instance pointing at
  // the component it already points at? A swap to the same component and a variant value restating
  // the current one are both no-ops, and the sublayer tree the override paths name is unchanged.
  const retargets = component !== current;
  const swapTo = words.componentId != null && retargets ? component : null;
  // A retarget replaces the sublayers the keys name, so they resolve against the incoming
  // definition and the apply span re-acquires the live sublayers after the retarget lands.
  const overrides = planOverrides(
    retargets ? definitionRoute(component) : liveRoute(instance, component, projectedFrom), words, at, planning,
    { stated: properties, current: retargets ? null : currentPropertyValues(instance) },
  );
  return {
    swapTo,
    becomes: component,
    namesDeclaredPropertiesOf: Object.keys(properties).length ? component : null,
    // With no swap the variant axes ride setProperties — Figma re-points the instance itself, keeps
    // its id, and carries the overrides it can. With one, the swap already landed on the exact
    // variant the combination names, so restating the axes would be a second write for nothing.
    properties: swapTo ? properties : { ...properties, ...variant },
    overrides,
    needs: planSlotContentNeeds(overrides.flatMap((o) => o.slotContent || []), planning),
    retargets,
    // The same fact create's own gate reads (planInstanceNode above): the RESOLVED component's mode, not
    // the instance's current one, which the retarget is about to replace.
    becomesContainer: retargets ? { mode: layoutModeOf(component), wrap: component.layoutWrap === "WRAP" } : undefined,
    exposed: words.exposed,
  };
}

// `current` is the one handle the gate takes from prepare rather than reading live: the main
// component has no sync read under dynamic-page. So the gate proves it by the one sync fact that
// mirrors it — an instance's sublayers carry its component's ids, prefixed (liveSublayerId), and
// a swap or variant change during the loads re-points every one of them. Without this, a delta
// naming the component the instance HAD would plan as a no-op against the one it has now, and
// report success for a swap that never happened.
//
// Negative space: an empty component has no sublayers to compare, so a swap between two empty
// components passes. There is nothing to override on one, and its property writes are gated
// against the component the delta names.
function assertInstanceStillOf(instance: any, current: any, at: string): void {
  if (instanceStillShows(instance, current)) return;
  throw new ConcurrentEditError({
    path: at,
    node: { type: instance.type, name: instance.name, id: instance.id },
    changed: "its main component changed; it was " + describeNodeIdentity(current),
  });
}

/** Whether `instance`'s sublayers are still `component`'s, prefixed: the sync proof of a main component prepare resolved. */
export function instanceStillShows(instance: any, component: any): boolean {
  const live: string[] = instance.children.map((c: any) => c.id);
  const expected: string[] = component.children.map((c: any) => liveSublayerId(instance.id, componentPath(c.id)));
  return live.length === expected.length && live.every((id, i) => id === expected[i]);
}

/**
 * The first half of the sealed apply: re-point the instance, then set its property values. Runs
 * BEFORE the node-local writes so this delta's own root words land on top of what the new component
 * brought, and before the overrides so their sublayers are the ones the retarget produced.
 */
export function applyInstanceRetarget(fail: EditPlanFailure, node: SceneNode, plan: InstanceRetarget): void {
  const instance: any = node;
  try {
    if (plan.swapTo) instance.swapComponent(plan.swapTo);
    // A value the instance already shows is not set again, since setting it pins it as an override
    // where it was inherited.
    const names = Object.keys(plan.properties);
    const at = realizeAtWritePoint(node, [
      ...(plan.exposed === undefined ? [] : ["word:exposed" as const]), ...names.map((name) => `word:property:${name}` as const),
    ]);
    if (plan.exposed !== undefined && at.writes.has("word:exposed")) instance.isExposedInstance = plan.exposed;
    const properties = Object.fromEntries(names.filter((name) => at.writes.has(`word:property:${name}`)).map((name) => [name, plan.properties[name]]));
    if (Object.keys(properties).length) instance.setProperties(properties);
    at.landed();
  } catch (cause) {
    throw fail(cause);
  }
}

