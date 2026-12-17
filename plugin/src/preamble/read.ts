/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { sceneFigma as figma, invalidateSceneAccess, nativeSceneNode } from "./scene-access.js";

import { readAnnotationCategoryNames } from "./annotation-categories.js";
import { decodeAnnotations } from "./annotations.js";
import { readCommentCounts } from "./comment-counts.js";
import { Target, FindQuery, SlimHandle, ReadPredicate, GetOptions, GetResult, ReadNode } from "./ir.js";
import { keyedDescendants, readKey, identityOf } from "./identity.js";
import { resolveTarget, resolveScanRoot, type ScanRoot } from "./target.js";
import { type UnreadableSink, type SceneNodeLike, type SceneTokenResolver } from "./node-to-snapshot.js";
import { readSceneDesign, type SceneReadRoot } from "./scene-read.js";
import type { SceneExportSource } from "./exported-read.js";
import type { RestExport } from "@framelink/rest-decode";
import { readSlimLayouts } from "./slim-read.js";
import { rejectUnknownKeys, showValue } from "./validate.js";
import { registerGetResult, registerHandle } from "./egress.js";
import { FlcmError, callAgentCode } from "./flcm-error.js";
import { isReadableSceneNode, readableChildren } from "./scene-readability.js";
import { warnings } from "./warnings.js";
import { judgeVariantBindingGaps } from "./canvas-conditions.js";
import { mapInBatches } from "./batches.js";
import { createThreadPacer, type ThreadPacer } from "../thread-pacer.js";
import { currentHost, refuseIfRunFinished, untilCancelled } from "./host.js";
import { reportReadChanges, watchReadChanges, type ReadChanges } from "./read-changes.js";
import { FIND_MATERIALIZE_CAP } from "../protocol.js";
import { TokenLookups } from "./tokens.js";
import { uniquelyNamedModes } from "./variable-modes.js";
import { emptySceneReadTimings, recordSceneReadPhases, timeSceneReadPhase } from "./read-phases.js";
import { ARTBOARD_READ_NOTE, simplify, readContext, readHasArtboard, type SimplifiedNode, type SimplifyResult } from "@framelink/core";
import { viewingPage } from "./working-page.js";

/**
 * Token names for one read. Cached per id because a token repeats across a tree — every run of a
 * bound text, every card on one fill variable. An unresolvable id (a deleted style, an unloaded
 * library variable) reads as a reference carrying its id only. Whether the name (or name and collection) suffices is
 * asked of the write side's own reach, so a read pasted back binds the tokens it showed.
 */
function liveTokenResolver(styles?: Set<string>): SceneTokenResolver {
  const reach = new TokenLookups();
  const cache = new Map<string, ReturnType<SceneTokenResolver>>();
  return (kind, id) => {
    const key = `${kind}:${id}`;
    let lookup = cache.get(key);
    if (!lookup) {
      if (kind === "style") styles?.add(id);
      lookup = kind === "style"
        ? figma.getStyleByIdAsync(id).then(async (style) => style && { name: style.name, key: style.key, bindsBy: (await reach.nameBindsStyle(style)) ? "name" as const : undefined })
        : kind === "collection"
          ? figma.variables.getVariableCollectionByIdAsync(id).then(async (collection) => collection && {
            name: collection.name, bindsBy: (await reach.nameBindsCollection(collection)) ? "name" as const : undefined, modes: uniquelyNamedModes(collection),
          })
          : figma.variables.getVariableByIdAsync(id).then(async (variable) => variable && {
            name: variable.name, collection: await reach.collectionName(variable), bindsBy: await reach.variableBinding(variable),
          });
      cache.set(key, lookup);
    }
    return lookup;
  };
}

// Every root reads under its live parent (simplify's placement), so a nested target keeps the sizing
// and position it has as a child. The resulting data is complete in the sandbox; egress makes every
// lossy decision, knowing a read node by its read's snapshot map (egress.ts).
async function simplifyScene(
  nodes: readonly (PageNode | SceneNode)[],
  { pace, unreadable, visited, styles, tookFields }: ReadRun,
  { categories, depth, afterDocumentRead }: { categories?: ReadonlyMap<string, string>; depth?: number; afterDocumentRead?: () => Promise<void> } = {},
): Promise<import("@framelink/core").SimplifyResult> {
  const timings = emptySceneReadTimings();
  // Each root's placement reads its parent.
  tookFields.push(() => nodes.flatMap((node) => (node.parent ? [node.parent.id] : [])));
  const comments = await timeSceneReadPhase("comments", timings, readCommentCounts);
  const full = await readSceneDesign(nodes.map(inContext), {
    resolveToken: liveTokenResolver(styles),
    annotationCategories: categories ?? await readAnnotationCategoryNames(),
    unreadable,
    comments,
    depth,
    countDescendants: (node) => (nativeSceneNode(node as SceneNode) as SceneNode & ChildrenMixin).findAllWithCriteria({ types: [] }).length,
    exportSource: depth === undefined ? await liveExportSource(nodes) : undefined,
    timings,
    pace,
    visited,
    afterDocumentRead,
  });
  await timeSceneReadPhase("register", timings, () => attachStandingWarnings(full));
  recordSceneReadPhases(nodes.length, timings, pace.stats());
  return full;
}

/**
 * Figma's export, below scene access: the native node exports and lists, and lookups by id go through
 * scene access like any other. Each root's page is loaded first, since an export reads the page's
 * layers whether or not anything loaded it.
 */
async function liveExportSource(nodes: readonly (PageNode | SceneNode)[]): Promise<SceneExportSource> {
  const pages = new Set<PageNode>();
  for (const node of nodes) {
    let at: BaseNode | null = nativeSceneNode(node);
    while (at && at.type !== "PAGE") at = at.parent;
    if (at) pages.add(at as PageNode);
  }
  for (const page of pages) await page.loadAsync();
  const native = (node: SceneNodeLike) => nativeSceneNode(node as SceneNode);
  return {
    layers: (root) => ({
      root: native(root),
      children: (layer) => readableChildren(layer as { readonly children?: ReadonlyArray<BaseNode> }),
      id: (layer) => (layer as BaseNode).id,
    }),
    exportSubtree: async (node) => (await native(node).exportAsync({ format: "JSON_REST_V1" })) as unknown as RestExport,
    // Searched through scene access, so each layer patched is a view, as the walk's are.
    descendantsOfTypes: (node, types) =>
      (node as unknown as ChildrenMixin).findAllWithCriteria({ types: types as NodeType[] }) as unknown as SceneNodeLike[],
    mirroredLayerIds: (node) => {
      const root = native(node);
      const mirrored = (transform: Transform) => transform[0][0] * transform[1][1] - transform[0][1] * transform[1][0] < 0;
      const ids = new Set<string>();
      if (mirrored(root.absoluteTransform)) ids.add(root.id);
      if ("findAll" in root) {
        for (const layer of root.findAll((layer) => mirrored(layer.relativeTransform))) ids.add(layer.id);
      }
      return ids;
    },
    nodeById: async (id) => (await figma.getNodeByIdAsync(id)) as SceneNodeLike | null,
  };
}

/**
 * The warnings already standing on the read's nodes, shown on them in the script. Found from the
 * records (few), so a read made while none stand touches no node. One raised later shows on an old
 * read only once it leaves the run (egress.ts).
 */
function attachStandingWarnings(full: SimplifyResult): void {
  const byId = warnings.indexById();
  if (!byId.size) return;
  for (const node of readContext(full).snapshots.keys()) {
    const records = byId.get(node.id);
    if (records) node.warnings = records;
  }
}

/** One read verb's own state, from its first document access to its result. */
interface ReadRun {
  pace: ThreadPacer;
  unreadable: UnreadableSink;
  /** Every node the snapshot walk read, child list included, and every style it named. */
  visited: Set<string>;
  styles: Set<string>;
  /** The other nodes the read took, listed only when something changed under it: their fields alone, or their child lists too. */
  tookFields: (() => Iterable<string>)[];
  tookLists: (() => Iterable<string>)[];
}

/**
 * Run one read verb: it shares Figma's thread (thread-pacer.ts), and says what it could not read
 * and what changed under it while it read (read-changes.ts). The window closes when `read` returns,
 * or earlier, when the read calls `closeWindow` once it stops touching the document.
 */
async function runRead<T>(verb: string, read: (run: ReadRun, closeWindow: () => Promise<void>) => Promise<T>): Promise<T> {
  const run: ReadRun = {
    // A read stops at its next pause once its run is cancelled: a pause is when the CANCEL can arrive.
    pace: createThreadPacer({
      isFigmaShowing: () => currentHost()?.isFigmaShowing() ?? true,
      yieldThread: () => currentHost()?.yieldThread() ?? new Promise((resolve) => setTimeout(resolve, 0)),
      interrupt: (pause) => untilCancelled(`flcm.${verb}`, pause),
    }),
    unreadable: new Set(),
    visited: new Set(),
    styles: new Set(),
    tookFields: [],
    tookLists: [],
  };
  const watch = watchReadChanges(run.pace);
  let changes: ReadChanges | undefined;
  const closeWindow = async (): Promise<void> => {
    changes ??= await watch.close(() => ({
      nodes: new Set(run.tookFields.flatMap((took) => [...took()])),
      lists: new Set([...run.visited, ...run.tookLists.flatMap((took) => [...took()])]),
      styles: run.styles,
    }));
  };
  try {
    const result = await read(run, closeWindow);
    // A runtime whose run already replied refuses: nothing will carry the read out, and a stored flcm
    // reading on must fail loud rather than look like it works.
    refuseIfRunFinished();
    await closeWindow();
    reportUnreadable(verb, run.unreadable);
    reportReadChanges(verb, changes!);
    return result;
  } finally {
    watch.stop();
  }
}

// A page's parent is the document, which gives a read no context.
function inContext(node: PageNode | SceneNode): SceneReadRoot {
  const parent = node.parent;
  return { node: sceneView(node), parent: parent && parent.type !== "DOCUMENT" ? sceneView(parent) : undefined };
}

/**
 * The adapter's structural view of a live node, checked against @figma/plugin-typings here — the
 * one place both types are in scope. Every node family must satisfy `SceneNodeLike` (an instance's
 * main component included, through `getMainComponentAsync`), so a plugin API change to a field the
 * adapter reads fails the build instead of decoding to `undefined` while parity, fed by fixtures
 * written to the view, still passes.
 */
function sceneView(node: PageNode | SceneNode): SceneNodeLike {
  return node;
}

// A skipped node must never read as absent: the agent is told what Figma listed but couldn't read.
function reportUnreadable(verb: string, unreadable: UnreadableSink): void {
  if (!unreadable.size) return;
  const ids = [...unreadable];
  const named = ids.slice(0, 5).join(", ") + (ids.length > 5 ? ` and ${ids.length - 5} more` : "");
  warnings.add({
    id: null,
    message: `flcm.${verb}: Figma could not read ${ids.length} node(s) or their contents (${named}), so this result omits them. ` +
      "They may still render on the canvas.",
  });
}

// The one place a ReadNode is minted: only a get result carries the brand that lets a read pass
// whole as a NodeSpec (ir.ts ReadNode).
const asReadNode = (node: SimplifiedNode): ReadNode => node as ReadNode;

const GET_OPTION_KEYS: ReadonlySet<string> = new Set(["depth"]);

// Agent input: a depth that isn't a whole number of levels would cut somewhere nobody asked for.
function readGetDepth(options: unknown): number | undefined {
  if (options === undefined) return undefined;
  rejectUnknownKeys(options, GET_OPTION_KEYS, "the options", { noun: "option", reference: "reads" });
  const { depth } = options as GetOptions;
  if (depth === undefined) return undefined;
  if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 1) {
    throw new FlcmError("authoring", "must be a positive whole number of levels below the target — got " + showValue(depth) + ".", { path: "depth" });
  }
  return depth;
}

/**
 * Read the subtree, including hidden targets and instance descendants: all of it, or `depth`
 * levels of children, each cut node marked with how much lies under it.
 */
export async function get(target: Target, options?: GetOptions): Promise<GetResult> {
  const depth = readGetDepth(options);
  const node = await resolveTarget(target);
  // Judged first, so the read shows the gap on the set as it attaches standing warnings.
  judgeVariantBindingGaps(node);
  const full = await runRead("get", (run, closeWindow) => simplifyScene([node], run, { depth, afterDocumentRead: closeWindow }));
  const { nodes, components } = full;
  const note = readHasArtboard(nodes) ? ARTBOARD_READ_NOTE : undefined;
  const result: GetResult = { node: asReadNode(nodes[0]) };
  if (Object.keys(components).length > 0) result.components = components;
  if (note) result.note = note;
  registerGetResult(result, full);
  return result;
}

// ---- locate: find / findOne / selection → SlimHandle[] ----
//
// A locate costs what it returns. The query filters live nodes by cheap facets. A slim hit is then read
// alone under its live parent, so the core still computes its in-context sizing words (Invariant 1)
// from only the fields they take (slim-read.ts). A predicate needs the full shape: only the outermost
// candidates are read in full, each under its parent, and every nested candidate is taken from there.

const FIND_KEYS = ["type", "name", "key", "within", "hasAnnotations"] as const;
// Tie the runtime allow-list to FindQuery: a new facet on the type that isn't listed here fails typecheck,
// so the fail-loud check can't silently start rejecting a legitimate new query key.
type _FindKeysCoverFindQuery = keyof FindQuery extends (typeof FIND_KEYS)[number] ? true : never;
const _findKeysExhaustive: _FindKeysCoverFindQuery = true;
void _findKeysExhaustive;

// A locate query is agent input at a system boundary, so an unknown facet (a typo'd `tpye`) FAILS LOUD
// rather than silently matching every node — the ADR-0003 fail-loud contract, via the same closed-set gate
// (validate.rejectUnknownKeys) the authoring compilers use, just with "query key" wording. Built once.
const FIND_KEY_SET: ReadonlySet<string> = new Set(FIND_KEYS);
// The query is a deliberately TINY closed set — the facets that can pre-filter live nodes cheaply, before
// anything is materialized. Every other way to narrow a search exists, one layer along, so the refusal
// must say so: without this an agent reads "not a query key" as "flcm cannot filter on that" and gives up
// on a search the predicate answers directly.
const FIND_PREDICATE_HINT =
  "Filter text, componentId or any other read field in the predicate, find's second argument.";

// AND-combine the query facets. Empty-string facets are treated as "unset" (an empty substring would match
// everything). `type`/`key` exact; `name` case-insensitive substring.
function matchesQuery(node: SceneNode, query: FindQuery): boolean {
  if (query.hasAnnotations !== undefined && Boolean("annotations" in node && node.annotations.length) !== query.hasAnnotations) return false;
  if (query.type && node.type !== query.type) return false;
  if (query.key && readKey(node) !== query.key) return false;
  if (query.name instanceof RegExp) {
    const pattern = new RegExp(query.name.source, query.name.flags);
    if (!pattern.test(node.name)) return false;
  } else if (query.name && !node.name.toLowerCase().includes(query.name.toLowerCase())) return false;
  return true;
}

// Project a live hit + its core-simplified twin into a SlimHandle. IDENTITY (id/type/name/key/text) comes
// from the LIVE node via identityOf — deliberately, not from the simplified node: a SlimHandle IS a Handle
// (plus a layout world-model), and the whole handle family reports live identity, so slim.type is the live
// type you queried on (including VECTOR)
// and slim.text is the plain characters, a cheap locate label rather than get's rich run structure. childCount
// is live too — the truest "is this a container" signal, undimmed by any core-side child dropping. Only the
// LAYOUT WORLD-MODEL (width/height/layout.mode/position/left/top) is the core's own output — that is where
// Invariant 1's "one vocabulary" bites, and it reads exactly like the matching fields of `get`. Only the
// container mode survives from `layout`; a leaf (mode "none") drops it.
function projectSlim(node: SceneNode, simplified: SimplifiedNode, categories: ReadonlyMap<string, string>): SlimHandle {
  const slim: SlimHandle = identityOf(node);
  if (simplified.visible === false) slim.visible = false;
  const annotations = decodeAnnotations("annotations" in node ? node.annotations : undefined, categories);
  if (annotations) slim.annotations = annotations;
  if (simplified.comments) slim.comments = simplified.comments;
  if (simplified.artboard) slim.artboard = true;
  if (simplified.width !== undefined) slim.width = simplified.width;
  if (simplified.height !== undefined) slim.height = simplified.height;
  if (simplified.minWidth !== undefined) slim.minWidth = simplified.minWidth;
  if (simplified.maxWidth !== undefined) slim.maxWidth = simplified.maxWidth;
  if (simplified.minHeight !== undefined) slim.minHeight = simplified.minHeight;
  if (simplified.maxHeight !== undefined) slim.maxHeight = simplified.maxHeight;

  const mode = typeof simplified.layout === "object" ? simplified.layout.mode : undefined;
  if (mode && mode !== "none") slim.layout = { mode };
  if (simplified.position === "absolute") slim.position = "absolute";
  if (simplified.left !== undefined) slim.left = simplified.left;
  if (simplified.top !== undefined) slim.top = simplified.top;
  const childCount = "children" in node ? readableChildren(node)?.length : 0;
  if (childCount) slim.childCount = childCount;
  registerHandle(slim);
  return slim;
}

// Each hit read alone, under its live parent. Empty stays empty without reading anything.
async function projectHits(hits: readonly SceneNode[], { unreadable, pace, styles }: ReadRun): Promise<SlimHandle[]> {
  const readable = hits.filter((hit) => {
    if (isReadableSceneNode(hit)) return true;
    unreadable.add(hit.id);
    return false;
  });
  if (!readable.length) return [];
  const categories = await readAnnotationCategoryNames();
  const layouts = await readSlimLayouts(readable.map(inContext), liveTokenResolver(styles), await readCommentCounts(), pace);
  return projectSlims(readable.map((hit, i) => [hit, layouts[i]]), categories, pace);
}

async function projectSlims(read: readonly [SceneNode, SimplifiedNode][], categories: ReadonlyMap<string, string>, pace: ThreadPacer): Promise<SlimHandle[]> {
  const slims: SlimHandle[] = [];
  for (const [hit, simplified] of read) {
    for (let pause = pace.due(); pause; pause = pace.due()) await pause;
    slims.push(projectSlim(hit, simplified, categories));
  }
  return slims;
}

// The predicate path of find. Each candidate is handed its full read shape, as `get` would give it. Only
// the outermost candidates are read, each with its subtree under its own parent, in one read sharing
// one pass over component definitions; a nested candidate's shape is its node inside that read.
async function filterByPredicate(hits: SceneNode[], root: ScanRoot, predicate: ReadPredicate, run: ReadRun): Promise<SlimHandle[]> {
  const { pace, unreadable } = run;
  if (hits.length > FIND_MATERIALIZE_CAP) {
    throw new FlcmError(
      "authoring",
      `the query matched ${hits.length} nodes, and a predicate can be run on at most ${FIND_MATERIALIZE_CAP}. ` +
        `Narrow the query (type, name, key or within) so fewer nodes reach the predicate.`,
    );
  }
  if (!hits.length) return [];
  const categories = await readAnnotationCategoryNames();
  const { nodes } = await simplifyScene(outermost(hits, root), run, { categories });
  const read = readHits(hits, indexById(nodes), unreadable);
  // Awaited because an async predicate's Promise is always truthy. Batched, so a predicate that calls flcm
  // per candidate doesn't open thousands of reads at once.
  const verdicts = await mapInBatches(read, ([, simplified]) => callAgentCode(predicate, simplified), pace);
  return projectSlims(read.filter((_, i) => verdicts[i]), categories, pace);
}

// The candidates with no candidate above them, up to the scan root.
function outermost(hits: readonly SceneNode[], root: ScanRoot): SceneNode[] {
  const ids = new Set(hits.map((hit) => hit.id));
  return hits.filter((hit) => {
    for (let up = hit.parent; up && up.id !== root.id; up = up.parent) if (ids.has(up.id)) return false;
    return true;
  });
}

function indexById(nodes: readonly SimplifiedNode[]): Map<string, SimplifiedNode> {
  const index = new Map<string, SimplifiedNode>();
  const walk = (node: SimplifiedNode): void => {
    index.set(node.id, node);
    node.children?.forEach(walk);
  };
  nodes.forEach(walk);
  return index;
}

// A bare string is deliberately NOT accepted as a query (ruled 2026-08-08). Target resolution can
// afford one because EXISTENCE disambiguates — id, key, or neither, all checkable against the
// document, ambiguity fails loud (resolveString). A query string has no tiebreak: "TEXT" is a
// valid type, a plausible name, and a plausible key, and no amount of looking at the document
// tells you which was meant. And the failure modes aren't symmetric — a wrong target guess is a
// loud "no node found"; a wrong query guess is an EMPTY RESULT SET, a silently wrong answer.
// So: steer to the object spelling, never guess. (A query is a FILTER; the target-shaped field
// is `within` — the docs say the same.)
function rejectStringQuery(query: unknown, verb: string): void {
  if (typeof query === "string") {
    throw new FlcmError(
      "authoring",
      `the query must be an object, not a string. Did you mean ${verb}({ type: ${JSON.stringify(query)} }) — ` +
        `or filter by name/key? The query keys are ${[...FIND_KEY_SET].map((k) => JSON.stringify(k)).join(", ")} ` +
        `(within is the target-shaped scope).`,
    );
  }
}

/**
 * flcm.find locates matching descendants as SlimHandles. Facets AND-combine; within scopes
 * the scan to a container. Hidden nodes and annotations participate. Handles carry annotations
 * alongside the layout projection.
 *
 * An optional `predicate` filters by anything in the full read shape ("every frame with a white fill"): the
 * query pre-filters live nodes, then each candidate is read in full, as `get` reads it. A predicate-only
 * find reads every candidate, up to the admission cap (see FIND_MATERIALIZE_CAP).
 */
export async function find(query: FindQuery = {}, predicate?: ReadPredicate): Promise<SlimHandle[]> {
  invalidateSceneAccess();
  rejectStringQuery(query, "flcm.find");
  rejectUnknownKeys(query, FIND_KEY_SET, "the query", { noun: "query key", hint: FIND_PREDICATE_HINT, reference: "reads" });
  if (query.hasAnnotations !== undefined && typeof query.hasAnnotations !== "boolean") throw new FlcmError("authoring", "must be true or false — got " + showValue(query.hasAnnotations) + ".", { path: "hasAnnotations" });
  for (const key of ["type", "key"] as const) {
    if (query[key] !== undefined && typeof query[key] !== "string") throw new FlcmError("authoring", "must be a string — got " + showValue(query[key]) + ".", { path: key });
  }
  if (query.name !== undefined && typeof query.name !== "string" && !(query.name instanceof RegExp)) throw new FlcmError("authoring", "must be a string (matched as a literal substring) or a RegExp — got " + showValue(query.name) + ".", { path: "name" });
  if (predicate !== undefined && typeof predicate !== "function") throw new FlcmError("authoring", "the predicate (find's second argument) must be a function — got " + showValue(predicate) + ".");
  // A present-but-nullish `within` is almost always an unset variable (`within: copy.id` off a value that has
  // no id). Falling back to the page default would answer with someone else's nodes, so only an ABSENT key
  // means "the working page".
  if ("within" in query && query.within == null) {
    throw new FlcmError(
      "authoring",
      `got ${showValue(query.within)}, which usually means an unset variable. Pass a container target ` +
        "(id, flcm/key or a handle), or omit within to search the working page.",
      { path: "within" },
    );
  }
  const root = await resolveScanRoot(query.within);
  // The window is the whole verb: a predicate find touches the document again after its predicates.
  return runRead("find", async (run) => {
    // findAllWithCriteria, not findAll(callback): Figma's own walk crashes the whole search when a
    // callback reads a node it lists but cannot read. Collecting first lets each node be checked.
    // One native call, so it holds the thread whole: about 0.4 s on a 40,000-node page.
    // A key facet narrows natively, so Figma never hands over the rest of a large page.
    const candidates = query.key ? keyedDescendants(root) : root.findAllWithCriteria({ types: [] });
    run.tookLists.push(() => [root.id, ...candidates.map((node) => node.id)]);
    const hits: SceneNode[] = [];
    for (const node of candidates) {
      for (let pause = run.pace.due(); pause; pause = run.pace.due()) await pause;
      if (!isReadableSceneNode(node)) run.unreadable.add(node.id);
      else if (matchesQuery(node, query)) hits.push(node);
    }
    return predicate ? filterByPredicate(hits, root, predicate, run) : projectHits(hits, run);
  });
}

/**
 * flcm.findOne — exactly one hit or throw. The cardinality guard (naming the count) is the whole point: a
 * blind agent must never over-trust a fuzzy name and silently act on the first of several matches. Narrow
 * with type/key/within (or the predicate) when it throws on >1. Same query+predicate as `find`.
 */
export async function findOne(query: FindQuery = {}, predicate?: ReadPredicate): Promise<SlimHandle> {
  rejectStringQuery(query, "flcm.findOne");
  const hits = await find(query, predicate);
  if (hits.length !== 1) {
    throw new FlcmError(
      "authoring",
      `expected exactly one match for ${JSON.stringify(query)} but found ${hits.length}. ` +
        `Use flcm.find for zero-or-many, or narrow the query or predicate.`,
    );
  }
  return hits[0];
}

/**
 * flcm.selection — the user's current selection as SlimHandles (same shape as find). The primary on-ramp
 * for "edit the selected frame/button/text" tasks. Each selected node is read alone, in context.
 */
export async function selection(): Promise<SlimHandle[]> {
  invalidateSceneAccess();
  return runRead("selection", (run) => {
    const selected = viewingPage().selection;
    // A hit's handle counts its children; its placement reads its parent.
    run.tookLists.push(() => selected.map((node) => node.id));
    run.tookFields.push(() => selected.flatMap((node) => (node.parent ? [node.parent.id] : [])));
    return projectHits(selected, run);
  });
}


// Pair each live candidate with its read shape. One the read omitted sits inside a container Figma could
// not list; it joins the unreadable report rather than failing the whole search.
function readHits(hits: readonly SceneNode[], index: ReadonlyMap<string, SimplifiedNode>, unreadable: UnreadableSink): [SceneNode, SimplifiedNode][] {
  const read: [SceneNode, SimplifiedNode][] = [];
  for (const hit of hits) {
    const simplified = index.get(hit.id);
    if (simplified) read.push([hit, simplified]);
    else unreadable.add(hit.id);
  }
  return read;
}
