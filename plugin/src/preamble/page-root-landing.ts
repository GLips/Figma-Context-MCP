/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Where a new or copied root sits on its page, and whether it covers something there. A page has
// no layout, so nothing moves aside to make room: left to Figma, a built root lands at the origin
// and a copy lands on its original. The agent holds a handle, not a canvas, so flcm decides.
//
// One rule, two outcomes. A root the agent did not position takes its default spot when that spot
// is clear, and otherwise moves right of everything on the page, as Figma's own Duplicate does.
// A root the agent positioned (`left` or `top`) stays exactly there; if it covers something, a
// warning says so: a condition on the root (canvas-conditions.ts), judged at the verb's end and gone
// once a later verb in the call moves it clear. Both outcomes read one coverage test, so they never
// disagree about what "covers" means.
//
// PAGE LEVEL ONLY. Overlap between children inside a frame is ordinary design (scrims, badges,
// stacked icons). The READ path says nothing about any of this: it is feedback about a placement
// just made, not a property of the document.

import { rectIntersectionArea } from "@framelink/core";
import type { SnapshotRect } from "@framelink/core/snapshot";
import { isReadableSceneNode } from "./scene-readability.js";

/** How much of the root a neighbour must cover before it counts as covering. A hairline kiss
 *  between neighbouring artboards is normal layout; 5% is past "adjacent" and into "one is hiding
 *  the other". */
const COVERAGE_FLOOR = 0.05;

/** The space left between page content and a root moved clear of it. */
const PAGE_ROOT_GUTTER = 100;

/** At most this many neighbours are named. A root dropped onto a busy page can touch a dozen; the
 *  agent needs enough to move it, not an inventory. The rest are counted, never silently dropped. */
const OVERLAP_NOTE_MAX_NAMED = 3;

/** Whether the agent placed the root itself. Either of `left`/`top` counts: it chose a spot. */
export type PageRootPlacement = "authored" | "default";

interface PageNeighbour { name: string; box: SnapshotRect }

// absoluteBoundingBox rather than x/y/width/height: it is the ROTATED bounds, and a rotated node's
// raw width/height describe a box that isn't where the pixels are. Null for a node with no geometry,
// which every caller treats as "skip". At least 1px per axis: a straight LINE's box has zero height,
// and two of them stacked must still count as covering.
function boundsOf(node: any): SnapshotRect | null {
  const box = node.absoluteBoundingBox;
  if (!box) return null;
  return { x: box.x, y: box.y, width: Math.max(box.width, 1), height: Math.max(box.height, 1) };
}

// Figma can list a page-level node it cannot read (inherited slot content moved onto the page);
// it is skipped, never a failed landing.
function pageNeighboursOf(page: any, root: any): PageNeighbour[] {
  const neighbours: PageNeighbour[] = [];
  for (const sibling of page.children) {
    if (sibling.id === root.id || !isReadableSceneNode(sibling) || sibling.visible === false) continue;
    const box = boundsOf(sibling);
    if (box) neighbours.push({ name: sibling.name, box });
  }
  return neighbours;
}

/**
 * The neighbours covering the root, most-covering first. The share is always "how much of THE ROOT
 * this neighbour covers": one denominator. Negative space: a root large enough to engulf a small
 * neighbour counts as clear (the neighbour is ~0% of the root). A page-sized section swallowing an
 * icon is usually intentional, and a second denominator would cost more confusion than it buys.
 */
function coveringNeighbours(rootBox: SnapshotRect, neighbours: PageNeighbour[]): { neighbour: PageNeighbour; share: number }[] {
  const rootArea = rootBox.width * rootBox.height;
  return neighbours
    .map((neighbour) => ({ neighbour, share: rectIntersectionArea(rootBox, neighbour.box) / rootArea }))
    .filter((hit) => hit.share >= COVERAGE_FLOOR)
    .sort((a, b) => b.share - a.share);
}

const px = (n: number): string => String(Math.round(n));

const describeBox = (name: string, b: SnapshotRect): string =>
  '"' + name + '" at ' + px(b.x) + "," + px(b.y) + " (" + px(b.width) + "×" + px(b.height) + ")";

// Roots positioned by the agent that landed in this verb, with the verb that placed them, for the
// overlap rule to judge at the verb's end. The subject stays with the root for later re-judging.
let landed = new Map<string, any>();
const subjects = new Map<string, string>();

/** The roots this verb landed at an authored spot, now handed to the overlap rule; the list starts over. */
export function takeLandedPageRoots(): any[] {
  const roots = [...landed.values()];
  landed = new Map();
  return roots;
}

/**
 * `from` was replaced by `to` mid-verb (createComponentFromNode). An authored root from any verb of
 * the run is judged afresh: a condition an earlier verb raised stays on `from`, which the run's end prunes.
 */
export function retargetLandedPageRoot(from: { id: string }, to: any): void {
  landed.delete(from.id);
  const subject = subjects.get(from.id);
  if (subject === undefined) return;
  subjects.set(to.id, subject);
  landed.set(to.id, to);
}

/**
 * Settle a new or copied root that has just landed: a default-placed root covering something
 * moves right of all page content, keeping its y; an authored one stays, and the verb's end judges
 * what it covers (describePageRootOverlap). Does nothing off the page.
 */
export function settlePageRootLanding(root: any, subject: string, placement: PageRootPlacement): void {
  const page = root.parent;
  if (!page || page.type !== "PAGE") return;
  if (placement === "authored") {
    landed.set(root.id, root);
    subjects.set(root.id, subject);
    return;
  }
  const rootBox = boundsOf(root);
  if (!rootBox) return;
  const neighbours = pageNeighboursOf(page, root);
  if (coveringNeighbours(rootBox, neighbours).length === 0) return;
  const rightEdge = Math.max(...neighbours.map(({ box }) => box.x + box.width));
  // By the bounds' offset, not by assigning x: a rotated root's x is not its bounds' left edge.
  root.x += rightEdge + PAGE_ROOT_GUTTER - rootBox.x;
}

/** The line saying what an authored page root covers on its own page, or null when it is clear or off the page. */
export function describePageRootOverlap(root: any): string | null {
  const page = root.parent;
  if (!page || page.type !== "PAGE") return null;
  const rootBox = boundsOf(root);
  if (!rootBox) return null;
  const hits = coveringNeighbours(rootBox, pageNeighboursOf(page, root));
  if (hits.length === 0) return null;
  const named = hits
    .slice(0, OVERLAP_NOTE_MAX_NAMED)
    .map((h) => describeBox(h.neighbour.name, h.neighbour.box) + " covers " + Math.round(h.share * 100) + "% of it")
    .join("; ");
  const rest = hits.length - OVERLAP_NOTE_MAX_NAMED;
  return (
    (subjects.get(root.id) ?? "flcm") + ": " +
    describeBox(root.name, rootBox) +
    " landed on top of " + hits.length + (hits.length === 1 ? " node" : " nodes") +
    " already on this page: " + named +
    (rest > 0 ? "; and " + rest + " more" : "") +
    ". Its `left`/`top` put it there; change them to move it, or leave both out to land clear."
  );
}
