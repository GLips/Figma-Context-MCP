import { stableStringify } from "./utils.js";
import { componentPath, definitionId } from "./instance-path.js";
import type { NodeDelta, SimplifiedComponentEntry, SimplifiedNode } from "./types.js";

/**
 * The components pass: emit each component's `children` ONCE into a sidecar, and rewrite every
 * instance as a diff against them.
 *
 * Why a post-walk pass rather than part of the walk: choosing which copy of a component's
 * children to publish needs GLOBAL knowledge the single-pass walk can't have — whether the
 * definition is in the tree at all, and which of N instances is the least-edited donor. Same
 * reason compression runs after projection.
 *
 * The priority for a component's children is fixed, and `childrenFrom` says which case fired:
 *   1. the definition's own node, when the read fetched it (in-tree)
 *   2. a definition supplied by the adapter (REST's off-tree fetch, the plugin's live main node)
 *   3. a donated instance — the least-edited one, marked `childrenFrom`
 * Cases 1 and 2 are the same thing to this pass: a real definition node. Case 3 is the floor,
 * and it is not a fallback we can design away — an unpublished component, a 429, or a library
 * the user can't open all land there.
 */

/**
 * What the walk records about a component as it passes an INSTANCE or a definition node. The
 * walk can see this and the pass cannot: `NodeSnapshot` carries the provenance, the emitted
 * `SimplifiedNode` deliberately does not.
 */
export interface ComponentProvenance {
  type: string;
  name: string;
  key?: string;
  componentSetId?: string;
  description?: string;
  propertyDefinitions?: SimplifiedComponentEntry["propertyDefinitions"];
}

/**
 * What the walk hands this pass. `components` is provenance merged per id — an instance and its
 * in-tree definition both contribute. `instanceEdits` is how many fields Figma reports the
 * designer changed by hand on each INSTANCE, used ONLY to pick the least-edited donor and never
 * emitted: the read shape states differences as values, not as a list of field names.
 */
export interface ComponentNotes {
  components: Map<string, ComponentProvenance>;
  instanceEdits: Map<string, number>;
  /**
   * Nodes the walk descended into whose children ALL dropped out — every one hidden by hand. Only
   * the walk can tell this apart from the two other ways a node ends up with no `children`: a
   * genuinely childless node, and a subtree the depth limit cut short. Without the distinction,
   * "hid every layer in here" and "left it alone" emit the same bytes.
   */
  emptiedContainers: Set<string>;
  /**
   * Definition ids whose subtree the producer fetched separately and cannot prove matches what this
   * document adopted (see `NodeSnapshot.definitionUnverified`). Only used when such a definition is
   * the one that actually publishes, which is why it is a note rather than a field on the node.
   */
  unverifiedDefinitions: Set<string>;
}

export function createComponentNotes(): ComponentNotes {
  return {
    components: new Map(),
    instanceEdits: new Map(),
    emptiedContainers: new Set(),
    unverifiedDefinitions: new Set(),
  };
}

/**
 * Merge one sighting of a component into the notes. Later sightings only FILL GAPS: the
 * definition node's own reading of its name/key wins over an instance's second-hand copy,
 * whichever order the walk happens to meet them in.
 */
export function noteComponent(
  notes: ComponentNotes,
  id: string,
  seen: Partial<ComponentProvenance> & { type: string; name: string },
): void {
  const existing = notes.components.get(id);
  if (!existing) {
    notes.components.set(id, { ...seen });
    return;
  }
  for (const [key, value] of Object.entries(seen)) {
    if (value !== undefined && existing[key as keyof ComponentProvenance] === undefined) {
      (existing as unknown as Record<string, unknown>)[key] = value;
    }
  }
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

/**
 * Rewrite `nodes` in place: definitions lose their `children` to the sidecar, instances lose
 * theirs to an `overrides` diff. `definitions` are extra definition subtrees the adapter
 * resolved for components that aren't in the tree (see priority 2 above).
 */
export function extractComponents(
  nodes: SimplifiedNode[],
  notes: ComponentNotes,
  definitions: SimplifiedNode[] = [],
): Record<string, SimplifiedComponentEntry> {
  const index = indexComponentSources(nodes, definitions);
  const ids = componentIds(index, notes);

  // The children each entry publishes, captured BEFORE any node is rewritten — an instance that
  // donates is itself reduced afterwards (against its own donation, so its diff comes out empty).
  const sources = new Map<string, ChildrenSource>();
  for (const id of ids) {
    const source = chooseComponentSource(id, index, notes, { rekeyDonation: true });
    if (source) sources.set(id, source);
  }

  for (const definition of index.definitionNodes.values()) delete definition.children;

  const components: Record<string, SimplifiedComponentEntry> = {};
  const resolved = new Map<string, SimplifiedNode[] | undefined>();
  const resolving = new Set<string>();

  // Publish an entry's children, themselves reduced (they can hold instances of other
  // components). Memoized, and guarded against a definition that somehow contains itself —
  // Figma forbids it, but a malformed fixture must not hang the read.
  const resolveChildren = (id: string): SimplifiedNode[] | undefined => {
    if (resolved.has(id)) return resolved.get(id);
    if (resolving.has(id)) return undefined;
    resolving.add(id);
    const source = sources.get(id);
    const children = source
      ? source.children.map((child) =>
          reduceNode(clone(child), references, notes.emptiedContainers),
        )
      : undefined;
    resolving.delete(id);
    resolved.set(id, children);

    components[id] = componentEntry(id, notes, source, children);
    return children;
  };
  const references: ComponentReferences = {
    root: (id) => index.definitionNodes.get(id),
    children: (id) => {
      const children = resolveChildren(id);
      // Published children are re-keyed into the definition's id space, donated or not.
      return children && { children, referenceRoot: "" };
    },
  };

  for (const id of ids) resolveChildren(id);
  for (const node of nodes) reduceNode(node, references, notes.emptiedContainers);
  return components;
}

/**
 * What a diff compares an instance against, by component id: the definition's root node, for the
 * words an instance of it shows on its own root, and its published children with the id space they
 * are keyed in. Either is undefined when the read has no source for it.
 */
interface ComponentReferences {
  root(id: string): SimplifiedNode | undefined;
  children(id: string): { children: SimplifiedNode[]; referenceRoot: string } | undefined;
}

/**
 * Thrown from any depth of one instance's diff when a nested instance shows a component the read
 * holds no definition for: its words can't be stated against what it shows, so the outermost
 * instance keeps its subtree whole, which pastes back through the echo.
 */
class InexpressibleInstanceDiff extends Error {}

interface DiffContext {
  references: ComponentReferences;
  emptied: ReadonlySet<string>;
}

/** `diffChildren` at the top of one instance, or null when its subtree must stay whole. */
function diffInstance(
  reference: SimplifiedNode[],
  actual: SimplifiedNode[],
  ids: DiffIds,
  context: DiffContext,
): Record<string, NodeDelta> | null {
  try {
    return diffChildren(reference, actual, ids, context);
  } catch (error) {
    if (error instanceof InexpressibleInstanceDiff) return null;
    throw error;
  }
}

interface ComponentSources {
  definitionNodes: Map<string, SimplifiedNode>;
  instancesByComponent: Map<string, SimplifiedNode[]>;
}

/** Where each component's children could come from: its definition node, or its instances. */
function indexComponentSources(
  nodes: SimplifiedNode[],
  definitions: SimplifiedNode[],
): ComponentSources {
  const index: ComponentSources = { definitionNodes: new Map(), instancesByComponent: new Map() };
  indexTree(nodes, index);
  for (const definition of definitions) {
    indexTree([definition], index);
    // `indexTree` only registers COMPONENT/COMPONENT_SET-typed roots, so a fetched definition whose
    // root is neither still needs registering. First-wins there and here, for the same reason.
    if (!index.definitionNodes.has(definition.id))
      index.definitionNodes.set(definition.id, definition);
  }
  return index;
}

/**
 * Every id anything in this read names — instances point at components the tree may not hold,
 * and the notes hold provenance for exactly those. Sorted so two runs emit the same sidecar.
 */
function componentIds(index: ComponentSources, notes: ComponentNotes): string[] {
  return [
    ...new Set([
      ...notes.components.keys(),
      ...index.definitionNodes.keys(),
      ...index.instancesByComponent.keys(),
    ]),
  ].sort();
}

function indexTree(nodes: SimplifiedNode[], index: ComponentSources): void {
  for (const node of nodes) {
    if (node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
      // First wins. The tree is indexed before any adapter-supplied definition, so this is what
      // enforces priority 1 over 2: the in-tree node is the definition as THIS document has it,
      // while a fetched one is the library's current state, which the document may not have taken.
      if (!index.definitionNodes.has(node.id)) index.definitionNodes.set(node.id, node);
    } else if (node.type === "INSTANCE" && node.componentId) {
      const list = index.instancesByComponent.get(node.componentId);
      if (list) list.push(node);
      else index.instancesByComponent.set(node.componentId, [node]);
    }
    if (node.children) indexTree(node.children, index);
  }
}

interface ChildrenSource {
  children: SimplifiedNode[];
  /** The donor instance's id when the children are a donation, still keyed in its id space. */
  from?: string;
  unverified?: true;
}

/**
 * Pick the children an entry publishes — the one source policy for the runtime catalog and the wire
 * pass. They differ only in `rekeyDonation`, deliberately: the wire re-keys a donation (on a clone)
 * into the definition's id space so a reader resolves a path the same way whatever the provenance
 * was — `I<donor>;<path>` on the canvas, `<path>` once published — while the runtime keeps the live
 * subtree itself, so an agent's read holds ids it can write to.
 */
function chooseComponentSource(
  id: string,
  index: ComponentSources,
  notes: ComponentNotes,
  { rekeyDonation }: { rekeyDonation: boolean },
): ChildrenSource | undefined {
  const definition = index.definitionNodes.get(id);
  if (definition?.children?.length) {
    const children = definition.children;
    return notes.unverifiedDefinitions.has(id) ? { children, unverified: true } : { children };
  }
  // The least-edited instance first, then the next — an instance whose own sublayers were all
  // hidden has nothing to donate, and stopping at it would publish no children for a component
  // some other instance could have shown whole.
  for (const donor of byEditCount(index.instancesByComponent.get(id), notes.instanceEdits)) {
    if (!donor.children?.length) continue;
    const children = rekeyDonation
      ? donor.children.map((child) => rekey(clone(child), donor.id))
      : donor.children;
    return { children, from: donor.id };
  }
  return undefined;
}

/** One sidecar entry: the component's provenance, plus where its published children came from. */
function componentEntry(
  id: string,
  notes: ComponentNotes,
  source: ChildrenSource | undefined,
  children: SimplifiedNode[] | undefined,
): SimplifiedComponentEntry {
  const provenance = notes.components.get(id);
  const entry: SimplifiedComponentEntry = {
    type: provenance?.type ?? "COMPONENT",
    name: provenance?.name ?? id,
  };
  if (provenance?.key) entry.key = provenance.key;
  if (provenance?.componentSetId) entry.componentSetId = provenance.componentSetId;
  if (provenance?.description) entry.description = provenance.description;
  if (provenance?.propertyDefinitions) entry.propertyDefinitions = provenance.propertyDefinitions;
  if (children) entry.children = children;
  if (source?.from) entry.childrenFrom = source.from;
  if (source?.unverified) entry.childrenUnverified = true;
  return entry;
}

/**
 * Candidate donors, closest to the component's own children first. Fewest override entries wins;
 * ties break on id so the choice doesn't depend on walk order. A donor with edits is still worth
 * publishing — `childrenFrom` warns the reader — because the alternative is N full subtrees.
 *
 * Fewest-edits is a heuristic, not proof of a pristine body: Figma records a hand edit, not a
 * layout side-effect, so an instance that was merely stretched counts as clean. It is the best
 * signal available without the definition itself, which is what the fetched upgrade is for.
 */
function byEditCount(
  instances: SimplifiedNode[] | undefined,
  instanceEdits: Map<string, number>,
): SimplifiedNode[] {
  if (!instances?.length) return [];
  return [...instances].sort((a, b) => {
    const byEdits = (instanceEdits.get(a.id) ?? 0) - (instanceEdits.get(b.id) ?? 0);
    return byEdits !== 0 ? byEdits : a.id.localeCompare(b.id);
  });
}

function rekey(node: SimplifiedNode, donorId: string): SimplifiedNode {
  node.id = definitionId(componentPath(node.id, donorId));
  for (const child of node.children ?? []) rekey(child, donorId);
  return node;
}

/** JSON round-trip, not `structuredClone`: the core also runs in QuickJS, and these are plain JSON values. */
function clone(node: SimplifiedNode): SimplifiedNode {
  return JSON.parse(JSON.stringify(node)) as SimplifiedNode;
}

/**
 * The one rule for a node with no child list that no walk emptied: the read never went below it (a
 * component with no children, or a depth limit). Nothing under it is a difference, and an absent
 * list diffed as empty would read as every child hidden by hand.
 */
function readStoppedAbove(node: SimplifiedNode, emptied: ReadonlySet<string>): boolean {
  return !node.children && !emptied.has(node.id);
}

/**
 * Reduce one node in place, depth-first: an INSTANCE loses its children to an `overrides` diff
 * against its component's published children; everything else just recurses.
 */
function reduceNode(
  node: SimplifiedNode,
  references: ComponentReferences,
  emptied: Set<string>,
): SimplifiedNode {
  if (node.children) {
    for (const child of node.children) reduceNode(child, references, emptied);
  }
  if (node.type !== "INSTANCE" || !node.componentId) return node;
  if (readStoppedAbove(node, emptied)) return node;

  const reference = references.children(node.componentId);
  if (!reference) return node;

  const overrides = diffInstance(
    reference.children,
    node.children ?? [],
    { instanceId: node.id, referenceRoot: reference.referenceRoot },
    { references, emptied },
  );
  // `null` means the instance added children the diff can't express as a delta (a filled slot
  // at the top level). Keeping the full subtree is the honest answer for that instance.
  if (overrides === null) return node;
  const slots = liftOwnSlotContent(node, overrides);
  delete node.children;
  if (Object.keys(overrides).length > 0) node.overrides = overrides;
  if (slots) node.slots = slots;
  return node;
}

/**
 * Move the content of every filled slot of the instance's own component out of `overrides` (keyed
 * by a path that differs per variant) into a map keyed by the slot's name, which doesn't. The
 * walk stops at a nested INSTANCE (its slots are its component's) and at a SLOT (what it holds is
 * content, not the component's tree). Mutates `overrides`; undefined when no slot is filled.
 */
function liftOwnSlotContent(
  instance: SimplifiedNode,
  overrides: Record<string, NodeDelta>,
): Record<string, SimplifiedNode[]> | undefined {
  const slots: Record<string, SimplifiedNode[]> = {};
  const visit = (nodes: SimplifiedNode[]) => {
    for (const node of nodes) {
      if (node.type === "INSTANCE") continue;
      if (node.type !== "SLOT") {
        visit(node.children ?? []);
        continue;
      }
      const name = node.componentPropertyReferences?.slot;
      const path = componentPath(node.id, instance.id);
      const delta = overrides[path];
      if (!name || !delta?.children) continue;
      slots[name] = delta.children;
      delete delta.children;
      if (Object.keys(delta).length === 0) delete overrides[path];
    }
  };
  visit(instance.children ?? []);
  return Object.keys(slots).length ? slots : undefined;
}

/**
 * The two id spaces a diff strips down to component-relative paths: the instance being diffed, and
 * the reference's — `""` for a definition's own ids, or the donor instance whose live ids a runtime
 * donation still carries.
 */
interface DiffIds {
  instanceId: string;
  referenceRoot: string;
}

/**
 * Diff a child list against the reference's, writing every delta into one flat map keyed by
 * component-relative path. Returns null when the instance ADDS children at this level — new
 * content, not a change — which the caller answers by keeping the subtree whole.
 */
function diffChildren(
  reference: SimplifiedNode[],
  actual: SimplifiedNode[],
  ids: DiffIds,
  context: DiffContext,
): Record<string, NodeDelta> | null {
  const referenceByPath = new Map<string, SimplifiedNode>();
  for (const child of reference)
    referenceByPath.set(componentPath(child.id, ids.referenceRoot), child);

  const out: Record<string, NodeDelta> = {};
  const matched = new Set<string>();
  const order: string[] = [];
  for (const child of actual) {
    const path = componentPath(child.id, ids.instanceId);
    const counterpart = referenceByPath.get(path);
    if (!counterpart) return null;
    matched.add(path);
    order.push(path);
    const delta = diffNode(counterpart, child, ids, out, context);
    if (delta) out[path] = delta;
  }

  // Sibling order IS the z-order and the layout flow, and the diff states differences by path, not
  // by position — so a resequenced list (slot content the designer rearranged) would otherwise come
  // out as no difference at all. Republish this level whole rather than inventing an order word.
  const referenceOrder = [...referenceByPath.keys()].filter((path) => matched.has(path));
  if (order.some((path, index) => path !== referenceOrder[index])) return null;

  // Present in the component, absent here: the designer hid this layer by hand. The read shape
  // drops hidden nodes, so the deviation would otherwise vanish entirely.
  for (const path of referenceByPath.keys()) {
    // The path is the key; a delta never restates it.
    if (!matched.has(path)) out[path] = { visible: false };
  }
  return out;
}

/**
 * Fields never compared: the id is implied by the path, children are compared structurally, and
 * `warnings` describe the canvas, not a designer's override (a held read gains them mid-call).
 */
// `exposed` is the definition's fact about a nested instance, never one instance's difference: no
// override can change it, so stating it would be a word the write side refuses.
const DIFF_SKIP_KEYS = new Set([
  "id",
  "children",
  "readOnlySource",
  "elided",
  "warnings",
  "exposed",
]);

/**
 * A nested instance's words its PARENT's definition decides (where it sits, which property swaps
 * it): a swap keeps them, so a swapped instance is compared on these against the layer it replaced.
 */
const PARENT_RELATIVE_KEYS = [
  "position",
  "left",
  "top",
  "rotation",
  "constraints",
  "componentPropertyReferences",
];

/**
 * A definition root's words no instance of it shows on its own root: where the definition sits on
 * its page, and what belongs to that one node (its comments, annotations, Dev Mode mark, lock).
 */
const DEFINITION_ONLY_KEYS = new Set([
  "type",
  "artboard",
  "comments",
  "annotations",
  "devStatus",
  "locked",
  ...PARENT_RELATIVE_KEYS,
]);

/**
 * A field's comparable form. A token reference compares by identity: the same variable resolving
 * to another value is a mode switch, not a designer's override, and would otherwise report every
 * bound field under a dark-mode instance.
 */
function overrideIdentity(value: unknown): string {
  const comparable = (field: unknown): unknown => {
    if (Array.isArray(field)) return field.map(comparable);
    if (!field || typeof field !== "object") return field;
    const isReference = "variable" in field || "style" in field;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(field)) {
      if (isReference && key === "value") continue;
      out[key] = isReference && (key === "variable" || key === "style") ? inner : comparable(inner);
    }
    return out;
  };
  return stableStringify(comparable(value));
}

/**
 * The per-node delta: only the fields that differ, plus a structural answer for children. A
 * child list that gained entries is republished WHOLE on this node rather than diffed, because
 * a filled slot's content is new content rather than an edit to the component's.
 */
function diffNode(
  reference: SimplifiedNode,
  actual: SimplifiedNode,
  ids: DiffIds,
  out: Record<string, NodeDelta>,
  context: DiffContext,
): NodeDelta | undefined {
  if (
    reference.type === "INSTANCE" &&
    actual.type === "INSTANCE" &&
    actual.componentId &&
    reference.componentId !== actual.componentId
  )
    return diffRetargetedInstance(reference, actual, ids, out, context);

  const delta = diffWords(reference, actual);

  // An emptied container has no `children` to compare, but an EMPTY list is the honest actual:
  // every one of the component's children then falls out below as `visible: false`.
  const actualChildren = actual.children ?? (context.emptied.has(actual.id) ? [] : undefined);
  if (actualChildren) {
    const nested = reference.children
      ? diffChildren(reference.children, actualChildren, ids, context)
      : null;
    if (nested === null) delta.children = actualChildren;
    else Object.assign(out, nested);
  }

  if (Object.keys(delta).length === 0) return undefined;
  return delta as NodeDelta;
}

/**
 * A nested instance swapped (or moved to another variant) away from the one its parent's
 * definition holds, stated against the component it now shows: `componentId`, the root words that
 * differ from what that component gives an instance of it, and its sublayers diffed against that
 * component's children, keyed under this instance's path. `componentProperties` come out whole:
 * the read carries no property defaults to compare them to, and restating one writes nothing.
 */
function diffRetargetedInstance(
  reference: SimplifiedNode,
  actual: SimplifiedNode,
  ids: DiffIds,
  out: Record<string, NodeDelta>,
  context: DiffContext,
): NodeDelta {
  const componentId = actual.componentId!;
  const root = context.references.root(componentId);
  if (!root) throw new InexpressibleInstanceDiff();
  const referenceRecord = reference as unknown as Record<string, unknown>;
  const shown: Record<string, unknown> = { type: actual.type };
  for (const [key, value] of Object.entries(root))
    if (!DEFINITION_ONLY_KEYS.has(key)) shown[key] = value;
  for (const key of PARENT_RELATIVE_KEYS)
    if (referenceRecord[key] !== undefined) shown[key] = referenceRecord[key];
  const delta = diffWords(shown as unknown as SimplifiedNode, actual);

  const actualChildren = actual.children ?? (context.emptied.has(actual.id) ? [] : undefined);
  if (actualChildren) {
    const published = context.references.children(componentId);
    // Children this very instance donated are no reference for it: they'd diff as no change.
    if (!published || published.referenceRoot === actual.id) throw new InexpressibleInstanceDiff();
    const nested = diffChildren(
      published.children,
      actualChildren,
      { instanceId: actual.id, referenceRoot: published.referenceRoot },
      context,
    );
    if (nested === null) delta.children = actualChildren;
    else {
      const prefix = componentPath(actual.id, ids.instanceId) + ";";
      for (const [path, nestedDelta] of Object.entries(nested)) out[prefix + path] = nestedDelta;
    }
  }
  return delta as NodeDelta;
}

/** The node's own words that differ from the reference's, children aside. */
function diffWords(reference: SimplifiedNode, actual: SimplifiedNode): Record<string, unknown> {
  const delta: Record<string, unknown> = {};
  const referenceRecord = reference as unknown as Record<string, unknown>;
  const actualRecord = actual as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(referenceRecord), ...Object.keys(actualRecord)])) {
    if (DIFF_SKIP_KEYS.has(key)) continue;
    const before = referenceRecord[key];
    const after = actualRecord[key];
    // Absent on the instance but present on the component: the designer put the field back to its
    // default (opacity to 1, a radius to 0, a paint removed). The read shape omits defaults, so
    // there is no value to state — `null` is the delta's word for "this field is not here", and
    // without it the reader would rebuild the component's value on a node that lost it.
    if (after === undefined) {
      if (before !== undefined) delta[key] = null;
      continue;
    }
    // Every instance shows its component's slot frame as a SLOT, while the plugin reads that
    // frame in the definition as the FRAME it is: the same layer, not an override.
    if (key === "type" && after === "SLOT") continue;
    // A nested instance read with its children (the plugin read) states its differences through
    // them, which the walk descends into; its own `overrides`/`slots` summarize the same thing
    // against ITS component, so comparing them would report the component's content as a
    // difference of this instance, in words an override path can't carry. One a depth limit cut
    // says nothing about them, nor about whether its content would collapse to an SVG.
    if ((key === "overrides" || key === "slots") && (actual.children || actual.elided?.depth))
      continue;
    if (key === "type" && actual.elided?.depth) continue;
    if (overrideIdentity(before) !== overrideIdentity(after)) delta[key] = after;
  }
  return delta;
}

/**
 * The runtime sidecar. Unlike `extractComponents` it neither clones nor re-keys: a published
 * definition or donation is the live subtree itself, so an agent's read keeps live ids.
 */
export function componentCatalog(
  nodes: SimplifiedNode[],
  notes: ComponentNotes,
  definitions: SimplifiedNode[],
): Record<string, SimplifiedComponentEntry> {
  const index = indexComponentSources(nodes, definitions);
  const result: Record<string, SimplifiedComponentEntry> = {};
  for (const id of componentIds(index, notes)) {
    const source = chooseComponentSource(id, index, notes, { rekeyDonation: false });
    result[id] = componentEntry(id, notes, source, source?.children);
  }
  return result;
}

/**
 * Semantic differences are useful to author an instance without moving its inherited layers.
 * `definitions` are the definition subtrees `componentCatalog` took: a swapped nested instance is
 * stated against its component's root.
 */
export function describeInstanceChanges(
  nodes: SimplifiedNode[],
  components: Record<string, SimplifiedComponentEntry>,
  definitions: SimplifiedNode[],
): void {
  const roots = indexComponentSources(nodes, definitions).definitionNodes;
  const references: ComponentReferences = {
    root: (id) => roots.get(id),
    children: (id) => {
      const entry = components[id];
      return (
        entry?.children && { children: entry.children, referenceRoot: entry.childrenFrom ?? "" }
      );
    },
  };
  describeInstanceChangesIn(nodes, references);
}

function describeInstanceChangesIn(nodes: SimplifiedNode[], references: ComponentReferences): void {
  for (const node of nodes) {
    if (node.children) describeInstanceChangesIn(node.children, references);
    const reference = node.componentId ? references.children(node.componentId) : undefined;
    // `readStoppedAbove`, with nothing emptied yet: the walk only empties containers at projection.
    if (node.type !== "INSTANCE" || !reference || !node.children) continue;
    const overrides = diffInstance(
      reference.children,
      node.children,
      { instanceId: node.id, referenceRoot: reference.referenceRoot },
      { references, emptied: new Set() },
    );
    if (!overrides) continue;
    const slots = liftOwnSlotContent(node, overrides);
    if (Object.keys(overrides).length) node.overrides = JSON.parse(JSON.stringify(overrides));
    if (slots) node.slots = JSON.parse(JSON.stringify(slots));
  }
}
