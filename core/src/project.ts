import { admittedOnWire, childrenInsideDefinition } from "./admission.js";
import { createComponentNotes, extractComponents } from "./components.js";
import { readContext, type ReadContext } from "./read-context.js";
import { isNoiseName } from "./project-names.js";
import { computeGridChildOrder } from "./transformers/layout.js";
import { paintSlot } from "./transformers/style.js";
import { hasAutoLayout } from "./utils.js";
import { componentPath, liveSublayerId } from "./instance-path.js";
import type { SimplifyResult } from "./simplify.js";
import type { NodeSnapshot } from "./snapshot.js";
import type { SimplifiedNode, Elision, WalkScheduler } from "./types.js";

/**
 * Work that may pause, for a producer that shares its thread (the plugin's reply): a generator
 * yielding each pause its scheduler asks for. Without a scheduler it yields nothing.
 */
export type PausableSteps<T> = Generator<Promise<void>, T, void>;

/** The pauses a scheduler asks for before the next item, asked again after each. */
export function* schedulerPauses(
  scheduler: WalkScheduler | undefined,
): Generator<Promise<void>, void, void> {
  for (let pause = scheduler?.(); pause; pause = scheduler?.()) yield pause;
}

/** Steps run to their end now; given no scheduler, they yield nothing to skip. */
export function finishStepsNow<T>(steps: PausableSteps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * Where a value sits in what egress walks, as a chain up to the returned value: built per node,
 * spelled out only when a hook names a place.
 */
export interface EgressPath {
  readonly up: EgressPath | undefined;
  readonly key: string | number;
}

/**
 * How a producer that shares the read with an agent (the plugin) takes part in projecting it. A
 * read node the agent edited projects by the same rules, from what it holds now: the fields it
 * kept pass through `copy`, and a child the read didn't place there is the agent's, copied whole.
 */
export interface ReadEgress {
  scheduler?: WalkScheduler;
  /** Drop noise names from tree nodes here. REST drops them after compression (`projectNames`). */
  names?: boolean;
  /** Copies a kept field's value, or a child that isn't this read's node. Absent: kept as held. */
  copy?(value: unknown, path: EgressPath | undefined): PausableSteps<unknown>;
  /** A field the agent left undefined on a read node at a known place; JSON will drop it. */
  undefinedField?(path: EgressPath): void;
  /** Each node of the output once it is final, the marker for a hidden root included. */
  finished?(node: SimplifiedNode): void;
  /** The objects on the way down, shared with the producer's own walk so a cycle through both is caught. */
  ancestors?: Set<object>;
  refuseCycle?(): never;
  /** JSON lengths counted this egress, so a subtree under several cuts is counted once. */
  lengths?: WeakMap<object, number>;
}

/** What `projectReadSteps` walks: a read's roots, where the one root sits, and whether they're delivered. */
export interface ReadRoots {
  nodes: readonly SimplifiedNode[];
  /** The place of a lone root in what egress walks; fields are only named undefined under it. */
  at?: EgressPath;
  /** False when only the components are delivered, the tree walked for what it notes. */
  delivered?: boolean;
  /**
   * False when the components are not delivered. They are still built, since instances in the tree
   * are reduced against them, but `finished` never sees them, so nothing counts them as shown.
   */
  components?: boolean;
}

/** The wire shape of a whole read. A depth limit is not a projection cut: simplify stopped there. */
export function project(full: SimplifyResult): SimplifyResult {
  return finishStepsNow(projectReadSteps(readContext(full), { nodes: full.nodes }));
}

/** One read node as it leaves alone, or the marker for it when the wire omits it (a hidden root). */
export function* projectReadNodeSteps(
  node: SimplifiedNode,
  egress: ReadEgress = {},
  at?: EgressPath,
): PausableSteps<SimplifiedNode> {
  const result = yield* projectReadSteps(
    readContext(node),
    { nodes: [node], at, components: false },
    egress,
  );
  if (result.nodes[0]) return result.nodes[0];
  const marker: SimplifiedNode = { id: node.id, visible: false, elided: result.elided![0].elided };
  egress.finished?.(marker);
  return marker;
}

// Read metadata and the runtime's own words; overrides and slots are derived again below. `locked`
// is editor state (pointer edits in Figma's UI) with nothing to build from, so only writes see it.
const UNPROJECTED_FIELDS = new Set([
  "children",
  "d",
  "vectorPaths",
  "locked",
  "readOnlySource",
  "visible",
  "overrides",
  "slots",
  // The producer attaches the warnings standing at egress (`finished`); a held copy may be stale.
  "warnings",
]);

/**
 * Design fields the runtime holds whole so a write takes them back, which the wire prints only where
 * they change what gets built. Each returns the wire value, or undefined to omit it.
 */
const WIRE_DEVIATIONS: Record<
  string,
  (
    value: unknown,
    held: Record<string, unknown>,
    snapshot: NodeSnapshot,
    placed?: NodeSnapshot[],
  ) => unknown
> = {
  mixBlendMode: (mode) => (mode === "normal" ? undefined : mode),
  // Only a node placed by coordinates (it carries left/top) is pinned; left/top is the default.
  constraints: (pin, held) => {
    if (held.left === undefined && held.top === undefined) return undefined;
    const { x, y } = pin as NonNullable<SimplifiedNode["constraints"]>;
    const deviation = { ...(x && x !== "left" ? { x } : {}), ...(y && y !== "top" ? { y } : {}) };
    return Object.keys(deviation).length ? deviation : undefined;
  },
  // Figma clips most frames by default, so a clip prints only where it hides a child that spills
  // past the frame. A scroller's `overflow` already says it clips.
  clip: (clip, held, snapshot, placed) =>
    clip === true &&
    held.overflow === undefined &&
    held.overflowX === undefined &&
    held.overflowY === undefined &&
    placed?.some((child) => child.visible !== false && spillsOut(child, snapshot))
      ? true
      : undefined,
};

/** Whether a child's page-space box reaches outside its parent's, past rounding. */
function spillsOut(child: NodeSnapshot, parent: NodeSnapshot): boolean {
  const inner = child.absoluteBoundingBox;
  const outer = parent.absoluteBoundingBox;
  if (!inner || !outer) return false;
  const slack = 0.5;
  return (
    inner.x < outer.x - slack ||
    inner.y < outer.y - slack ||
    inner.x + inner.width > outer.x + outer.width + slack ||
    inner.y + inner.height > outer.y + outer.height + slack
  );
}

/** Whether a field's value is anything but a string, number or boolean, so `copy` must see it. */
const holdsData = (value: unknown): boolean =>
  typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean";

/**
 * The wire shape of `roots` and of the read's components. Output nodes are built from the fields
 * the wire keeps; the read itself is never written. A rule taken from the snapshot applies only
 * where its inputs still match it: a paint folds only if the node holds the paint the snapshot
 * gives, and children reorder or collapse only while they are the read nodes simplify placed.
 */
export function* projectReadSteps(
  context: ReadContext,
  roots: ReadRoots,
  egress: ReadEgress = {},
): PausableSteps<SimplifyResult> {
  const { scheduler } = egress;
  const ancestors = egress.ancestors ?? new Set<object>();
  const lengths = egress.lengths ?? new WeakMap<object, number>();
  // Outputs the agent's own values became: printed whole, never marked or named.
  const foreign = new WeakSet<object>();
  // Children the agent put in a read node's list, kept out of component extraction (which reduces
  // and diffs read nodes only) and put back after it: each at its index, or the whole list.
  const heldBack = new Map<SimplifiedNode, { whole: unknown[] } | { at: [number, unknown][] }>();
  const holdBackWhole = (out: SimplifiedNode, list: unknown[]) => {
    for (const item of list) if (isObjectItem(item)) foreign.add(item as object);
    heldBack.set(out, { whole: list });
  };
  const notes = createComponentNotes();
  const cuts = new Map<string, Elision>();
  const cut = (node: SimplifiedNode, field: "d" | "vectorPaths" | "children", value: unknown) =>
    cuts.set(node.id, { ...cuts.get(node.id), [field]: jsonLength(value, lengths) });
  // Without an egress copy (a plain project), the agent's values are kept as held.
  function* copy(value: unknown, at: EgressPath | undefined): PausableSteps<unknown> {
    return egress.copy ? yield* egress.copy(value, at) : value;
  }

  // The paint a slot prints: the folded one while the node holds what the snapshot unfolds to.
  function paint(
    full: SimplifiedNode,
    snapshot: NodeSnapshot,
    slot: "fill" | "stroke",
    hasChildren: boolean,
  ): { folded: SimplifiedNode["fill"] } | undefined {
    if (!sameJsonValue(full[slot], paintSlot(snapshot, slot, { fold: false, hasChildren })))
      return undefined;
    return { folded: paintSlot(snapshot, slot, { fold: true, hasChildren }) };
  }

  function* projectNode(
    full: SimplifiedNode,
    snapshot: NodeSnapshot,
    at: EgressPath | undefined,
    insideDefinition: boolean,
  ): PausableSteps<SimplifiedNode> {
    const held = full as unknown as Record<string, unknown>;
    const placed = context.childrenOf.get(snapshot);
    const hasChildren = !!placed?.length;
    const paints = {
      fill: paint(full, snapshot, "fill", hasChildren),
      stroke: paint(full, snapshot, "stroke", hasChildren),
    };
    const node = {} as Record<string, unknown>;
    for (const key of Object.keys(held)) {
      const value = held[key];
      if (value === undefined) {
        if (at) egress.undefinedField?.({ up: at, key });
        continue;
      }
      if (UNPROJECTED_FIELDS.has(key)) continue;
      const deviation = WIRE_DEVIATIONS[key];
      if (deviation) {
        const wire = deviation(value, held, snapshot, placed);
        if (wire !== undefined) node[key] = wire;
        continue;
      }
      const folded = (key === "fill" || key === "stroke") && paints[key];
      if (folded) {
        if (folded.folded !== undefined) node[key] = folded.folded;
      } else node[key] = holdsData(value) ? yield* copy(value, at && { up: at, key }) : value;
    }
    for (const slot of ["fill", "stroke"] as const) {
      const folded = paints[slot]?.folded;
      if (folded !== undefined && !(slot in node)) node[slot] = folded;
    }
    const out = node as unknown as SimplifiedNode;
    if (full.type === "VECTOR") out.type = "IMAGE-SVG";
    if (full.d !== undefined) cut(full, "d", full.d);
    if (full.vectorPaths !== undefined) cut(full, "vectorPaths", full.vectorPaths);
    // Notes are collected only for nodes admitted by the wire's visibility/depth rules.
    for (const id of [full.id, full.componentId, snapshot.mainComponent?.set?.id]) {
      if (!id) continue;
      const provenance = context.notes.components.get(id);
      if (provenance) notes.components.set(id, provenance);
    }
    const children = held.children;
    const intact =
      Array.isArray(children) &&
      children.length === placed?.length &&
      children.every((child, i) => context.snapshots.get(child) === placed[i]);
    // The snapshot's variants, not the simplified children: a set at a depth cut emits none.
    if (full.type === "COMPONENT_SET" && (intact || children === undefined))
      for (const child of placed ?? []) {
        const provenance = context.notes.components.get(child.id);
        if (provenance) notes.components.set(child.id, provenance);
      }
    if (context.notes.instanceEdits.has(full.id))
      notes.instanceEdits.set(full.id, context.notes.instanceEdits.get(full.id)!);
    if (context.notes.unverifiedDefinitions.has(full.id)) notes.unverifiedDefinitions.add(full.id);
    // A child that isn't an object (null, a hole) makes the list the agent's, copied whole.
    if (Array.isArray(children) && children.length && children.every(isObjectItem)) {
      const order = (intact && computeGridChildOrder(snapshot, placed)) || undefined;
      const childrenAt = at && { up: at, key: "children" };
      const projected = yield* walk(
        order ? order.map((i) => children[i]) : children,
        (i) => childrenAt && { up: childrenAt, key: order ? order[i] : i },
        childrenInsideDefinition(full, insideDefinition),
      );
      const kept =
        intact && projected.length
          ? collapseSvgContainers(snapshot, placed!, out, projected)
          : projected;
      const added = kept.flatMap((item, i): [number, unknown][] =>
        foreign.has(item) ? [[i, item]] : [],
      );
      // An instance or component the agent added to isn't reduced against its component: as held.
      if (
        added.length &&
        (out.type === "INSTANCE" || out.type === "COMPONENT" || out.type === "COMPONENT_SET")
      )
        holdBackWhole(out, kept);
      else {
        const own = added.length ? kept.filter((item) => !foreign.has(item)) : kept;
        if (own.length) out.children = own;
        if (added.length) heldBack.set(out, { at: added });
      }
      if (kept.length !== children.length) cut(full, "children", children);
      if (!kept.length && out.type !== "IMAGE-SVG") notes.emptiedContainers.add(out.id);
    } else if (Array.isArray(children) && !children.length) {
      if (out.type !== "IMAGE-SVG") notes.emptiedContainers.add(out.id);
    } else if (children !== undefined) {
      const list = yield* copy(children, at && { up: at, key: "children" });
      if (Array.isArray(list)) holdBackWhole(out, list);
      else out.children = list as SimplifiedNode[];
    }
    return out;
  }

  function* walk(
    input: readonly unknown[],
    placeOf: (index: number) => EgressPath | undefined,
    insideDefinition: boolean,
  ): PausableSteps<SimplifiedNode[]> {
    const out: SimplifiedNode[] = [];
    for (const [index, item] of input.entries()) {
      if (scheduler?.()) yield* schedulerPauses(scheduler);
      const at = placeOf(index);
      const snapshot = context.snapshots.get(item as SimplifiedNode);
      if (!snapshot) {
        const own = yield* copy(item, at);
        if (own && typeof own === "object") foreign.add(own);
        out.push(own as SimplifiedNode);
        continue;
      }
      const full = item as SimplifiedNode;
      if (!admittedOnWire(full, insideDefinition)) continue;
      if (ancestors.has(full)) (egress.refuseCycle ?? refuseCycle)();
      ancestors.add(full);
      out.push(yield* projectNode(full, snapshot, at, insideDefinition));
      ancestors.delete(full);
    }
    return out;
  }

  const nodes = yield* walk(roots.nodes, (i) => (i === 0 ? roots.at : undefined), false);
  const definitions = yield* walk(context.definitions, () => undefined, false);
  const components = extractComponents(nodes, notes, definitions);
  for (const [out, held] of heldBack) {
    if ("whole" in held) out.children = held.whole as SimplifiedNode[];
    else {
      const children = (out.children ??= []) as unknown[];
      for (const [index, item] of held.at) children.splice(index, 0, item);
    }
  }
  const result: SimplifyResult = { nodes, styles: {}, templates: {}, components };
  // Size markers attach after diffing so they cannot change component deltas. A depth marker is
  // already on the node while diffing (diffNode reads it); DIFF_SKIP_KEYS keeps it out of deltas,
  // and compression keeps both out of template bodies. Names go after diffing too: a definition
  // keeps its names, so dropping an instance's first would read as an override.
  const mark = (list: SimplifiedNode[], donorId: string | undefined, tree: boolean) => {
    for (const node of list) {
      if (!isObjectItem(node) || foreign.has(node)) continue;
      // A donated body is keyed in the definition's id space; its cuts were recorded on the donor.
      const fullId = donorId ? liveSublayerId(donorId, componentPath(node.id)) : node.id;
      // A depth cut rides in on the node from simplify; the projection's own size cuts join it.
      const entries = { ...node.elided, ...cuts.get(fullId) };
      if (Object.keys(entries).length) node.elided = entries;
      else delete node.elided;
      if (tree && egress.names && node.name !== undefined && isNoiseName(node.name, node.type))
        delete node.name;
      if (node.children) mark(node.children, donorId, tree);
      for (const delta of Object.values(node.overrides ?? {}))
        if (delta.children) mark(delta.children, donorId, false);
      for (const content of Object.values(node.slots ?? {})) mark(content, donorId, false);
      egress.finished?.(node);
    }
  };
  const omittedRoots = roots.nodes.filter((root) => !nodes.some((node) => node.id === root.id));
  if (omittedRoots.length)
    result.elided = omittedRoots.map((root) => ({
      id: root.id,
      elided: { node: jsonLength(root, lengths) },
    }));
  if (roots.delivered !== false) mark(result.nodes, undefined, true);
  if (roots.components !== false)
    for (const entry of Object.values(components))
      if (entry.children) mark(entry.children, entry.childrenFrom, false);
  return result;
}

const isObjectItem = (item: unknown): boolean => !!item && typeof item === "object";

function refuseCycle(): never {
  throw new TypeError("Converting circular structure to JSON");
}

/** Whether two JSON values say the same thing, key order aside. */
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((key) => left[key] !== undefined);
  if (keys.length !== Object.keys(right).filter((key) => right[key] !== undefined).length)
    return false;
  return keys.every((key) => sameJsonValue(left[key], right[key]));
}

/**
 * `JSON.stringify(value).length`, the unit elision counts in. Nodes and child lists are counted
 * by hand and remembered in `lengths`, so a subtree under several cuts is counted once; any other
 * value is short enough to stringify natively.
 */
function jsonLength(value: unknown, lengths: WeakMap<object, number>): number {
  const counting = new Set<object>();
  // Undefined where JSON leaves the value out (undefined, a function, a symbol).
  const lengthOf = (item: unknown): number | undefined => {
    if (!item || typeof item !== "object") return JSON.stringify(item)?.length;
    const known = lengths.get(item);
    if (known !== undefined) return known;
    const isList = Array.isArray(item);
    if (!isList && !Array.isArray((item as { children?: unknown }).children))
      return JSON.stringify(item).length;
    if (counting.has(item)) refuseCycle();
    counting.add(item);
    let length = 2;
    if (isList) {
      for (const [i, entry] of item.entries()) length += (i ? 1 : 0) + (lengthOf(entry) ?? 4);
    } else {
      let first = true;
      for (const [key, entry] of Object.entries(item)) {
        const size = lengthOf(entry);
        if (size === undefined) continue;
        length += (first ? 0 : 1) + JSON.stringify(key).length + 1 + size;
        first = false;
      }
    }
    counting.delete(item);
    lengths.set(item, length);
    return length;
  };
  return lengthOf(value)!;
}

// ---------------------------------------------------------------------------
// SVG container collapse
// ---------------------------------------------------------------------------

/**
 * Node types that can be exported as SVG images.
 * When a collapsible container holds only these types, the container can be flattened to
 * IMAGE-SVG. BOOLEAN_OPERATION is in both this set and the container set below because it's
 * both collapsible AND SVG-eligible as a child (boolean ops always produce vector output).
 *
 * Tightly coupled to the walk above, which renames VECTOR → IMAGE-SVG before this set is
 * consulted.
 */
const SVG_ELIGIBLE_TYPES = new Set([
  "IMAGE-SVG", // VECTOR nodes are converted to IMAGE-SVG, or containers that were collapsed
  "BOOLEAN_OPERATION",
  "STAR",
  "LINE",
  "ELLIPSE",
  "REGULAR_POLYGON",
  "RECTANGLE",
]);

/** Container node types eligible to collapse into a single IMAGE-SVG. */
const COLLAPSIBLE_CONTAINER_TYPES = new Set(["FRAME", "GROUP", "INSTANCE", "BOOLEAN_OPERATION"]);

/**
 * Auto-layout signals authored structure — the spacing/arrangement of children is
 * intentional, so we normally preserve the container even when all its children are
 * SVG-eligible (charts, toolbars, layout test frames, swatch grids, tile mosaics).
 * Above this many children, though, we assume the container is a decorative pattern
 * (dotted backgrounds, noise grids) where the payload cost of preserving every leaf
 * outweighs the structural value, and we collapse anyway.
 *
 * Applies to both flex (HORIZONTAL/VERTICAL) and GRID auto-layout, since both signal
 * authored intent.
 *
 * Pivot point chosen empirically: real charts and structural displays rarely exceed ~10
 * primitives; decorative patterns typically have many dozens. Tune if real-world output
 * shows either category mis-classified.
 */
const SVG_COLLAPSE_AUTOLAYOUT_THRESHOLD = 10;

/**
 * Collapse SVG-heavy containers to IMAGE-SVG. Called by the walk after a
 * node's children are processed (bottom-up), so nested containers collapse
 * innermost-first.
 *
 * Collapses when:
 *   - container is a FRAME, GROUP, INSTANCE, or BOOLEAN_OPERATION
 *   - all children are SVG-eligible types
 *   - neither the node nor any direct child has an image fill
 *   - container is NOT auto-layout, OR child count is past the decorative-pattern threshold
 *
 * The auto-layout carve-out preserves authored layouts (bar charts, button rows, swatch
 * grids) that happen to bottom out in shape primitives. The count threshold reclaims
 * payload for decorative patterns built with auto-layout (e.g., grids of dots).
 *
 * @param node - Original Figma node
 * @param placed - Its snapshot's children, which simplify moved into the read context
 * @param result - SimplifiedNode being built
 * @param children - Processed children
 * @returns Children to include (empty array if collapsed)
 */
function collapseSvgContainers(
  node: NodeSnapshot,
  placed: readonly NodeSnapshot[],
  result: SimplifiedNode,
  children: SimplifiedNode[],
): SimplifiedNode[] {
  if (!COLLAPSIBLE_CONTAINER_TYPES.has(node.type)) return children;
  // `type` is optional on SimplifiedNode only because post-walk template refs
  // drop it; mid-walk every child still has a type, so the `?? ""` is a
  // type-level concession that never matches at runtime.
  if (!children.every((child) => SVG_ELIGIBLE_TYPES.has(child.type ?? ""))) return children;
  if (hasImageFillOnSelfOrDirectChildren(node, placed)) return children;

  if (hasAutoLayout(node) && children.length < SVG_COLLAPSE_AUTOLAYOUT_THRESHOLD) {
    return children;
  }

  result.type = "IMAGE-SVG";
  return [];
}

/**
 * Check whether a node or its direct children have image fills.
 *
 * Only direct children need checking because the collapse runs bottom-up:
 * if a deeper descendant has image fills, its parent won't collapse (stays FRAME),
 * and FRAME isn't SVG-eligible, so the chain breaks naturally at each level.
 */
function hasImageFillOnSelfOrDirectChildren(
  node: NodeSnapshot,
  placed: readonly NodeSnapshot[],
): boolean {
  if (node.fills?.some((fill) => fill.type === "IMAGE")) return true;
  return placed.some((child) => child.fills?.some((fill) => fill.type === "IMAGE"));
}

/** Markers are metadata, including when an agent retypes one into an authored child list. */
export function isElision(value: unknown): value is { elided: Elision } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.keys(value).some((key) => key !== "elided")) return false;
  if (
    !("elided" in value) ||
    !value.elided ||
    typeof value.elided !== "object" ||
    Array.isArray(value.elided)
  )
    return false;
  const entries = Object.entries(value.elided);
  return (
    entries.length > 0 &&
    entries.every(([key, entry]) => (key === "depth" ? isDepthCutCounts(entry) : isCount(entry)))
  );
}

const isCount = (value: unknown): boolean =>
  value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);

function isDepthCutCounts(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 2 &&
    "children" in value &&
    "descendants" in value &&
    isCount(value.children) &&
    isCount(value.descendants)
  );
}
