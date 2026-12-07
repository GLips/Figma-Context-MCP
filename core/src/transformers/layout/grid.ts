import { hasGridLayout, isFrameFamily, isLayout } from "../../utils.js";
import { anyRectsOverlap } from "../../rect.js";
import type { NodeSnapshot } from "../../snapshot.js";
import { cssGridPlacementFromSnapshot, printCssGridPlacement } from "../../css-values/index.js";
import type { SimplifiedLayout } from "./common.js";

/**
 * Compute the order in which a grid container's children should appear so that
 * array position matches grid-flow (reading) order.
 *
 * Why: Figma returns children in z-order (back-to-front), which can differ
 * from the order their grid anchors place them in. CSS auto-placement uses
 * DOM order, so emitting children in Figma's z-order lands them in the wrong
 * cells. Sorting into anchor order lets us emit idiomatic flowing-grid CSS
 * (no explicit `grid-column` / `grid-row` per child) while keeping rendering
 * correct. The original z-order is surfaced via {@link SimplifiedLayout.zIndex}
 * on children whose position changed.
 *
 * ABSOLUTE-positioned children don't participate in grid flow, so they keep
 * their original slot in the array — only in-flow children are reordered
 * relative to each other.
 *
 * Returns null when the parent isn't a grid, has no children, or when the
 * existing order already matches anchor order (no work to do).
 */
export function computeGridChildOrder(
  parent: NodeSnapshot,
  // After simplify a snapshot's children live in its read context, so projection passes them.
  children: readonly NodeSnapshot[] | undefined = parent.children,
): number[] | null {
  if (!hasGridLayout(parent) || !children) return null;
  if (children.length < 2) return null;

  const isAbsolute = (c: NodeSnapshot) => isLayout(c) && c.layoutPositioning === "ABSOLUTE";

  const inFlow = children
    .map((_, i) => i)
    .filter((i) => !isAbsolute(children[i]))
    .sort((a, b) => {
      const ca = children[a];
      const cb = children[b];
      const ar = ca.gridRowAnchorIndex ?? 0;
      const br = cb.gridRowAnchorIndex ?? 0;
      if (ar !== br) return ar - br;
      const ac = ca.gridColumnAnchorIndex ?? 0;
      const bc = cb.gridColumnAnchorIndex ?? 0;
      if (ac !== bc) return ac - bc;
      return a - b; // stable on equal anchors
    });

  // Slot absolute children back into their original positions, and fill the
  // remaining slots with the sorted in-flow indices.
  const result: number[] = [];
  let cursor = 0;
  for (let i = 0; i < children.length; i++) {
    if (isAbsolute(children[i])) {
      result.push(i);
    } else {
      result.push(inFlow[cursor++]);
    }
  }

  return result.every((idx, i) => idx === i) ? null : result;
}

/** Check whether a grid's children fill a packed sequence with no empty cells. */
export function isPackedGrid(children: NodeSnapshot[]): boolean {
  const occupied = new Set<string>();

  for (const child of children) {
    if (!isLayout(child) || child.layoutPositioning === "ABSOLUTE") continue;

    const colAnchor = child.gridColumnAnchorIndex ?? 0;
    const rowAnchor = child.gridRowAnchorIndex ?? 0;
    const colSpan = child.gridColumnSpan ?? 1;
    const rowSpan = child.gridRowSpan ?? 1;

    for (let r = rowAnchor; r < rowAnchor + rowSpan; r++) {
      for (let c = colAnchor; c < colAnchor + colSpan; c++) {
        occupied.add(`${r},${c}`);
      }
    }
  }

  if (occupied.size === 0) return true;

  let maxRow = 0;
  let maxCol = 0;
  for (const key of occupied) {
    const [r, c] = key.split(",").map(Number);
    maxRow = Math.max(maxRow, r);
    maxCol = Math.max(maxCol, c);
  }

  // Packed means every cell in the bounding rectangle is occupied
  return occupied.size === (maxRow + 1) * (maxCol + 1);
}

/**
 * Whether any pair of a grid's in-flow children overlap (AABB intersection on
 * `absoluteBoundingBox`).
 *
 * Used to gate `zIndex` emission: when children don't overlap, their CSS
 * stacking can't affect what the user sees, so the z-order annotation is
 * noise. ABSOLUTE-positioned children are excluded — they manage their own
 * stacking and don't participate in grid flow.
 *
 * Edges that merely touch (e.g., adjacent cells with gap = 0) are NOT
 * overlap; core/rect.js owns that edge case for both directions.
 */
function gridChildrenOverlap(parent: NodeSnapshot): boolean {
  if (!parent.children) return false;
  return anyRectsOverlap(
    parent.children
      .filter((c) => isLayout(c) && c.layoutPositioning !== "ABSOLUTE")
      .map((c) => c.absoluteBoundingBox)
      .filter((b): b is NonNullable<typeof b> => b != null),
  );
}

/**
 * What every child of one GRID parent needs to know about its siblings. Computed once per parent:
 * packing, the anchor sort and pairwise overlap are each O(n) or worse over the children, so
 * deriving them per child would make a grid cubic in its child count.
 */
export interface GridFacts {
  packed: boolean;
  /** `computeGridChildOrder`'s answer: null when the children already sit in anchor order. */
  order: number[] | null;
  overlap: boolean;
}

/** Undefined when `parent` isn't a GRID frame with a child list. */
export function gridFacts(parent: NodeSnapshot | undefined): GridFacts | undefined {
  if (!isFrameFamily(parent) || parent.layoutMode !== "GRID" || !parent.children) return undefined;
  return {
    packed: isPackedGrid(parent.children),
    order: computeGridChildOrder(parent),
    overlap: gridChildrenOverlap(parent),
  };
}

function convertGridAlign(align: "MIN" | "CENTER" | "MAX"): "start" | "end" | "center" {
  switch (align) {
    case "MIN":
      return "start";
    case "MAX":
      return "end";
    case "CENTER":
      return "center";
  }
}

/**
 * Build the grid-child-specific positioning fields for a node whose parent is a
 * GRID frame: `gridColumn` / `gridRow` (only when needed), self-alignment, and
 * the `zIndex` annotation that preserves Figma z-order when overlap matters.
 *
 * The caller is responsible for confirming the parent is a grid and the child
 * is in-flow (not ABSOLUTE).
 */
export function buildGridChildPositioning(
  n: NodeSnapshot,
  parent: NodeSnapshot,
  grid: GridFacts,
): Partial<SimplifiedLayout> {
  const out: Partial<SimplifiedLayout> = {};

  const colSpan = n.gridColumnSpan ?? 1;
  const rowSpan = n.gridRowSpan ?? 1;

  if (!grid.packed) {
    out.gridColumn = printGridPlacement({ anchor: n.gridColumnAnchorIndex ?? 0, span: colSpan });
    out.gridRow = printGridPlacement({ anchor: n.gridRowAnchorIndex ?? 0, span: rowSpan });
  } else {
    if (colSpan > 1) out.gridColumn = printGridPlacement({ span: colSpan });
    if (rowSpan > 1) out.gridRow = printGridPlacement({ span: rowSpan });
  }

  const hAlign = n.gridChildHorizontalAlign;
  if (hAlign && hAlign !== "AUTO") {
    out.justifySelf = convertGridAlign(hAlign);
  }

  const vAlign = n.gridChildVerticalAlign;
  if (vAlign && vAlign !== "AUTO") {
    out.alignSelf = convertGridAlign(vAlign);
  }

  // When sorting moves this child AND siblings actually overlap, surface its
  // original Figma stacking position so CSS can preserve z-order. Skipped when:
  //   - sort is a no-op (no reorder happened)
  //   - this child's slot didn't move
  //   - no in-flow siblings overlap (stacking can't affect rendering)
  if (grid.order && grid.overlap) {
    const originalIndex = parent.children?.indexOf(n) ?? -1;
    const newIndex = grid.order.indexOf(originalIndex);
    if (originalIndex !== newIndex) {
      out.zIndex = originalIndex;
    }
  }

  return out;
}

function printGridPlacement(placement: { anchor?: number; span: number }): string {
  return printCssGridPlacement(cssGridPlacementFromSnapshot(placement));
}
