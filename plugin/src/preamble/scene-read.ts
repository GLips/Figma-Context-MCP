/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * The plugin producer's one composed read: scene nodes in, the core's full simplify result out,
 * with every precondition the core leaves to its producer met here — off-tree component
 * definitions, the placement context of a targeted node, comment counts on-node.
 *
 * Its document lookups arrive as arguments, so this module never touches the `figma` global: the
 * read verbs pass live lookups, and the REST↔plugin parity harness passes a fixture's.
 */
import { offTreeComponentIds, simplify, type PlacementContext, type SimplifyResult } from "@framelink/core";
import type { NodeSnapshot } from "@framelink/core/snapshot";
import {
  sceneNodeToSnapshot,
  scenePlacement,
  type MainComponentSink,
  type SceneNodeLike,
  type SceneReadLimit,
  type SceneTokenResolver,
  type UnreadableSink,
} from "./node-to-snapshot.js";
import { failureKindOf } from "./flcm-error.js";
import { exportedSubtreeAcquirer, planSceneExport, type SceneExportSource } from "./exported-read.js";

export type { SceneExportLimits, SceneExportSource } from "./exported-read.js";
import type { ThreadPacer } from "../thread-pacer.js";
import { timeSceneReadPhase, type SceneReadTimings } from "./read-phases.js";

/** Unresolved comment threads per node id — the `comments: n` on read results. */
export type CommentCounts = ReadonlyMap<string, number>;

/** One root of a read, with its live parent when it should keep the sizing and position it has there. */
export interface SceneReadRoot {
  node: SceneNodeLike;
  parent?: SceneNodeLike;
}

export interface SceneReadOptions {
  resolveToken: SceneTokenResolver;
  annotationCategories: ReadonlyMap<string, string>;
  /** Collects the ids the walk had to omit; the caller reports them. */
  unreadable?: UnreadableSink;
  comments?: CommentCounts;
  /**
   * Levels of children to keep (`SimplifyOptions.maxDepth`). The walk reads one level past it,
   * because a cut node's own words depend on its children (whether all of them stretch, a set's
   * variants), and counts what lies below that; simplify then cuts. Unset, it reads everything.
   */
  depth?: number;
  /** How to count what lies under a cut node; see `SceneReadLimit.countDescendants`. */
  countDescendants?: SceneReadLimit["countDescendants"];
  /** Where each phase's time is added, for a caller that reports it (read-phases.ts). */
  timings?: SceneReadTimings;
  /** Hands Figma its thread back through the walk, the definitions and simplify. */
  pace?: ThreadPacer;
  /** Collects the id of every node read, definitions included. */
  visited?: Set<string>;
  /** Awaited once the document is read, before simplify, which works on plain data. */
  afterDocumentRead?: () => Promise<void>;
  /** Lets a full read take big subtrees from Figma's export instead of node by node (exported-read.ts). */
  exportSource?: SceneExportSource;
}

/**
 * Every root read together: one component catalog, one pass over off-tree definitions. Each root
 * reads under its own parent, so roots from different places in the document share a read.
 */
export async function readSceneDesign(
  roots: readonly SceneReadRoot[],
  { resolveToken, annotationCategories, unreadable, comments, depth, countDescendants, timings, pace, visited, afterDocumentRead, exportSource }: SceneReadOptions,
): Promise<SimplifyResult> {
  const limit: SceneReadLimit = { levels: depth === undefined ? Infinity : depth + 1, countDescendants };
  const mainComponents: MainComponentSink = new Map();
  // A depth-limited read stays a walk: it reads few layers, and its cut counts what lies below.
  const plan = exportSource && depth === undefined
    ? await timeSceneReadPhase("count", timings, () => planSceneExport(roots.map(({ node }) => exportSource.layers(node)), pace, exportSource.limits))
    : undefined;
  const acquire = plan && exportSource && exportedSubtreeAcquirer({
    plan, source: exportSource, resolveToken, annotationCategories, mainComponents, pace, visited, timings,
  });
  const snapshots: NodeSnapshot[] = [];
  const placements = new Map<string, PlacementContext>();
  await timeSceneReadPhase("snapshot", timings, async () => {
    for (const { node, parent } of roots) {
      const snapshot = await sceneNodeToSnapshot(node, resolveToken, { mainComponents, annotationCategories, unreadable, parent, limit, pace, visited, acquire });
      snapshots.push(snapshot);
      if (parent) placements.set(snapshot.id, scenePlacement(parent));
    }
  });
  const componentDefinitions = await timeSceneReadPhase("definitions", timings, () =>
    offTreeDefinitions(snapshots, mainComponents, annotationCategories, resolveToken, limit, pace, visited),
  );
  await timeSceneReadPhase("comments", timings, () => {
    if (comments?.size) for (const snapshot of snapshots) attachCommentCounts(snapshot, comments);
  });
  await afterDocumentRead?.();
  return timeSceneReadPhase("simplify", timings, () =>
    simplify(snapshots, {
      componentDefinitions,
      placements,
      maxDepth: depth,
      scheduler: pace?.due,
    }),
  );
}

/**
 * The real definition for every component this subtree instantiates but doesn't contain.
 *
 * Free here in a way it never is over REST: the snapshot walk ALREADY resolved every instance's
 * main component (that is where `componentId` comes from), so `mainComponents` is that work handed
 * back rather than repeated. Published library components included — no key lookup, no second
 * file, no permission that can be missing. So the scope is the whole runtime read, hidden layers
 * included, and a fetched definition's own nested components are followed in turn.
 *
 * Supplementary by definition, so it never fails the read: a component that refuses to snapshot
 * costs its own entry a donated body, nothing more.
 */
async function offTreeDefinitions(
  snapshots: NodeSnapshot[],
  mainComponents: MainComponentSink,
  annotationCategories: ReadonlyMap<string, string>,
  resolveToken: SceneTokenResolver,
  limit: SceneReadLimit,
  pace: ThreadPacer | undefined,
  visited: Set<string> | undefined,
): Promise<NodeSnapshot[]> {
  const definitions: NodeSnapshot[] = [];
  const attempted = new Set<string>();
  for (;;) {
    const wanted = offTreeComponentIds([...snapshots, ...definitions], { read: "runtime" })
      .filter((id) => !attempted.has(id));
    if (wanted.length === 0) return definitions;
    // A round's definitions are read together, then kept in the order they were wanted.
    const round = await Promise.all(
      wanted.map((id) => {
        attempted.add(id);
        const main = mainComponents.get(id);
        if (!main) return undefined;
        return sceneNodeToSnapshot(main, resolveToken, {
          mainComponents,
          annotationCategories,
          // Simplify cuts a definition at the same depth as the tree, counting from its root.
          limit,
          pace,
          visited,
        }).catch((failure: unknown) => {
          // A cancelled run ends the read here too, at a pause or a pending Figma call.
          if (failureKindOf(failure) === "run-ended") throw failure;
          // The component was deleted mid-read, or the library refused to load it. Donor floor.
          return undefined;
        });
      }),
    );
    for (const definition of round) if (definition) definitions.push(definition);
  }
}

function attachCommentCounts(snapshot: NodeSnapshot, counts: CommentCounts): void {
  const count = counts.get(snapshot.id);
  if (count) snapshot.comments = count;
  for (const child of snapshot.children ?? []) attachCommentCounts(child, counts);
}
