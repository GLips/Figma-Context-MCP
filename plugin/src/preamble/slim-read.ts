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
import type { NodeSnapshot, SnapshotNodeVariableField } from "@framelink/core/snapshot";
import {
  namedRef,
  sceneOwnPlacement,
  scenePlacement,
  type SceneNodeLike,
  type SceneTokenResolver,
} from "./node-to-snapshot.js";
import { readSceneFieldsOf, sceneChildLayoutOf, type SceneFieldName } from "./scene-fields.js";
import type { ThreadPacer } from "../thread-pacer.js";
import type { CommentCounts, SceneReadRoot } from "./scene-read.js";

/** What a slim hit reads, each only where its type declares it and its parent applies it. */
const SLIM_FIELDS = [
  "visible", "absoluteBoundingBox", "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight",
  "layoutSizingHorizontal", "layoutSizingVertical", "layoutAlign", "layoutGrow", "layoutPositioning",
  "layoutMode", "textAutoResize", "boundVariables",
  "gridColumnAnchorIndex", "gridRowAnchorIndex", "gridColumnSpan", "gridRowSpan",
] as const satisfies ReadonlyArray<SceneFieldName>;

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
  pace?: ThreadPacer,
): Promise<SimplifiedNode[]> {
  const placements = new Map<string, PlacementContext>();
  const byParent = new Map<string, PlacementContext>();
  const snapshots: NodeSnapshot[] = [];
  for (const { node, parent } of hits) {
    for (let pause = pace?.due(); pause; pause = pace?.due()) await pause;
    snapshots.push(await slimSnapshot(node, parent, resolveToken, comments));
    if (!parent) continue;
    let placement = byParent.get(parent.id);
    if (!placement) byParent.set(parent.id, (placement = scenePlacement(parent)));
    placements.set(node.id, placement);
  }
  return (await simplify(snapshots, { placements, scheduler: pace?.due })).nodes;
}

async function slimSnapshot(
  node: SceneNodeLike,
  parent: SceneNodeLike | undefined,
  resolveToken: SceneTokenResolver,
  comments: CommentCounts,
): Promise<NodeSnapshot> {
  const type = node.type;
  const fields = readSceneFieldsOf(node, type, sceneChildLayoutOf(parent?.layoutMode), SLIM_FIELDS);
  return {
    id: node.id,
    name: node.name,
    type: type === "POLYGON" ? "REGULAR_POLYGON" : type,
    visible: fields.visible,
    absoluteBoundingBox: fields.absoluteBoundingBox,
    ownSize:
      typeof fields.width === "number" && typeof fields.height === "number"
        ? { width: fields.width, height: fields.height }
        : undefined,
    ...sceneOwnPlacement(node, parent),
    minWidth: fields.minWidth,
    maxWidth: fields.maxWidth,
    minHeight: fields.minHeight,
    maxHeight: fields.maxHeight,
    layoutSizingHorizontal: fields.layoutSizingHorizontal,
    layoutSizingVertical: fields.layoutSizingVertical,
    layoutAlign: fields.layoutAlign,
    layoutGrow: fields.layoutGrow === 1 ? 1 : undefined,
    layoutPositioning: fields.layoutPositioning,
    layoutMode: fields.layoutMode,
    textAutoResize: fields.textAutoResize,
    // A GRID places a cell against every sibling, the hit among them (core's rootParent); the
    // reader keeps these only under a GRID parent.
    gridColumnAnchorIndex: fields.gridColumnAnchorIndex,
    gridRowAnchorIndex: fields.gridRowAnchorIndex,
    gridColumnSpan: fields.gridColumnSpan,
    gridRowSpan: fields.gridRowSpan,
    boundVariables: await slimBindings(fields.boundVariables, resolveToken),
    comments: comments.get(node.id),
  };
}

// Named as a full read names them, so a bound size reads alike in `find` and `get`.
async function slimBindings(
  bound: SceneNodeLike["boundVariables"],
  resolveToken: SceneTokenResolver,
): Promise<NodeSnapshot["boundVariables"]> {
  if (!bound) return undefined;
  const out: NonNullable<NodeSnapshot["boundVariables"]> = {};
  for (const field of SLIM_BOUND_FIELDS) {
    const id = bound[field]?.id;
    if (!id) continue;
    const variable = await resolveToken("variable", id);
    out[field] = variable?.name ? namedRef(id, variable) : { id };
  }
  return Object.keys(out).length ? out : undefined;
}
