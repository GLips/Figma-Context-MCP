/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * The read behind a locate verb's SlimHandle: each hit alone, under its own live parent, with only the
 * fields its layout world-model takes. The core still computes every sizing word (Invariant 1); it is
 * handed a snapshot holding what `buildNodeGeometry` and the artboard rule read, and nothing it doesn't:
 * no children, paints, text runs, component definition or vector paths.
 *
 * Like scene-read.ts, it never touches the `figma` global; its document lookups arrive as arguments.
 */
import { simplify, type PlacementContext, type SimplifiedNode } from "@framelink/core";
import type { NodeSnapshot, SnapshotNodeVariableField, SnapshotTokenRef } from "@framelink/core/snapshot";
import {
  sceneOwnPlacement,
  scenePlacement,
  type SceneNodeLike,
  type SceneTokenResolver,
} from "./node-to-snapshot.js";
import type { CommentCounts, SceneReadRoot } from "./scene-read.js";

/** The bindings a slim field can show: a bound size reads as its variable, as in `get`. */
const SLIM_BOUND_FIELDS = [
  "width",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
] as const satisfies ReadonlyArray<SnapshotNodeVariableField>;

/** Each hit's simplified layout, in hit order. A GRID parent's sibling list is read once per parent. */
export async function readSlimLayouts(
  hits: readonly SceneReadRoot[],
  resolveToken: SceneTokenResolver,
  comments: CommentCounts,
): Promise<SimplifiedNode[]> {
  const placements = new Map<string, PlacementContext>();
  const byParent = new Map<string, PlacementContext>();
  const snapshots: NodeSnapshot[] = [];
  for (const { node, parent } of hits) {
    snapshots.push(await slimSnapshot(node, parent, resolveToken, comments));
    if (!parent) continue;
    let placement = byParent.get(parent.id);
    if (!placement) byParent.set(parent.id, (placement = scenePlacement(parent)));
    placements.set(node.id, placement);
  }
  return (await simplify(snapshots, { placements })).nodes;
}

async function slimSnapshot(
  node: SceneNodeLike,
  parent: SceneNodeLike | undefined,
  resolveToken: SceneTokenResolver,
  comments: CommentCounts,
): Promise<NodeSnapshot> {
  const snapshot: NodeSnapshot = {
    id: node.id,
    name: node.name,
    type: node.type === "POLYGON" ? "REGULAR_POLYGON" : node.type,
    visible: node.visible,
    absoluteBoundingBox: node.absoluteBoundingBox,
    ownSize:
      typeof node.width === "number" && typeof node.height === "number"
        ? { width: node.width, height: node.height }
        : undefined,
    ...sceneOwnPlacement(node, parent),
    minWidth: node.minWidth,
    maxWidth: node.maxWidth,
    minHeight: node.minHeight,
    maxHeight: node.maxHeight,
    layoutSizingHorizontal: node.layoutSizingHorizontal,
    layoutSizingVertical: node.layoutSizingVertical,
    layoutAlign: node.layoutAlign,
    layoutGrow: node.layoutGrow === 1 ? 1 : undefined,
    layoutPositioning: node.layoutPositioning,
    layoutMode: node.layoutMode,
    textAutoResize: node.type === "TEXT" ? node.textAutoResize : undefined,
    boundVariables: await slimBindings(node, resolveToken),
    comments: comments.get(node.id),
  };
  // A GRID places a cell against every sibling, the hit among them (core's rootParent).
  if (parent?.layoutMode === "GRID") {
    snapshot.gridColumnAnchorIndex = node.gridColumnAnchorIndex;
    snapshot.gridRowAnchorIndex = node.gridRowAnchorIndex;
    snapshot.gridColumnSpan = node.gridColumnSpan;
    snapshot.gridRowSpan = node.gridRowSpan;
  }
  return snapshot;
}

// Named as a full read names them, so a bound size reads alike in `find` and `get`.
async function slimBindings(
  node: SceneNodeLike,
  resolveToken: SceneTokenResolver,
): Promise<NodeSnapshot["boundVariables"]> {
  const bound = node.boundVariables;
  if (!bound) return undefined;
  const out: NonNullable<NodeSnapshot["boundVariables"]> = {};
  for (const field of SLIM_BOUND_FIELDS) {
    const id = bound[field]?.id;
    if (!id) continue;
    const variable = await resolveToken("variable", id);
    const ref: SnapshotTokenRef = { id };
    if (variable?.name) {
      ref.name = variable.name;
      if (variable.nameSuffices) ref.nameSuffices = true;
    }
    out[field] = ref;
  }
  return Object.keys(out).length ? out : undefined;
}
