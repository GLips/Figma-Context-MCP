/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * How many unresolved comment threads point at each node — the `comments: n` on read results.
 *
 * The server sends pins (anchor frame + offset); the guess at the node under each pin runs here, on live
 * geometry, through the same core hit-test the REST comments tool uses. Each thread lands on exactly one
 * node, so counts add up across a tree. Page-anchored threads point at no node and aren't counted.
 *
 * One fetch per execution: the preamble is evaluated afresh for every run, so this module's memo dies
 * with the run — which is also what keeps one user's comments out of another's run.
 */
import { hitTestCommentPin, type CommentPinGeometry } from "@framelink/core";
import { sceneFigma as figma, sceneAccessGeneration } from "./scene-access.js";
import { requestHostCommentPins, type HostCommentPin } from "./host.js";
import { isReadableSceneNode, readableChildren } from "./scene-readability.js";
import type { CommentCounts } from "./scene-read.js";


let pins: Promise<readonly HostCommentPin[]> | undefined;
let assigned: { generation: number; counts: Promise<CommentCounts> } | undefined;

/**
 * Counts against the document as it stands now. The pins are fetched once per run, and assigned
 * again only once the scene-access generation moves: the run's own edits can move a node out from
 * under a pin. Empty, never an error, when comments can't be read.
 */
export function readCommentCounts(): Promise<CommentCounts> {
  const generation = sceneAccessGeneration();
  if (assigned?.generation !== generation) assigned = { generation, counts: assignPins() };
  return assigned.counts;
}

async function assignPins(): Promise<CommentCounts> {
  pins ??= loadCommentPins();
  const tally = new Map<string, number>();
  for (const pin of await pins) {
    const assigned = await assignPin(pin).catch(() => null);
    if (assigned) tally.set(assigned, (tally.get(assigned) ?? 0) + 1);
  }
  return tally;
}

// A node a hit-test can't read (orphaned slot content) is treated as invisible: skipped, never fatal.
const livePinGeometry: CommentPinGeometry<BaseNode> = {
  bounds: (node) => ("absoluteBoundingBox" in node ? node.absoluteBoundingBox : null),
  visible: (node) => isReadableSceneNode(node) && (!("visible" in node) || node.visible),
  clipsContent: (node) => "clipsContent" in node && node.clipsContent,
  children: (node) => {
    const children = "children" in node ? (readableChildren<BaseNode>(node) ?? []) : [];
    const reversed =
      "itemReverseZIndex" in node && node.itemReverseZIndex && node.layoutMode !== "NONE";
    return reversed ? [...children].reverse() : children;
  },
};

async function loadCommentPins(): Promise<readonly HostCommentPin[]> {
  return (await requestHostCommentPins()) ?? [];
}

// The id the thread counts against, or null for a page pin or a deleted anchor. Throws when Figma
// can't walk the anchor (another page not loaded under dynamic-page); the caller drops that one pin.
async function assignPin(pin: HostCommentPin): Promise<string | null> {
  const anchor = await figma.getNodeByIdAsync(pin.nodeId);
  if (!anchor || anchor.removed || anchor.type === "PAGE" || anchor.type === "DOCUMENT") return null;
  const box = livePinGeometry.bounds(anchor);
  const below =
    box && ancestorsVisible(anchor)
      ? hitTestCommentPin(anchor, { x: box.x + pin.x, y: box.y + pin.y }, livePinGeometry)
      : [];
  return (below[below.length - 1] ?? anchor).id;
}

// A pin under a hidden ancestor points at nothing on screen; it stays on its anchor.
function ancestorsVisible(node: BaseNode): boolean {
  for (let up = node.parent; up && up.type !== "PAGE"; up = up.parent) {
    if (!livePinGeometry.visible(up)) return false;
  }
  return true;
}
