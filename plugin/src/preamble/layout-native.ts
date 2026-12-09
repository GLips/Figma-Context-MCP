/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { assertGridSizing, isGapPair } from "./layout-legality.js";
import { writeBindable, type ResolvedTokens } from "./tokens.js";
import type { WriteLayout } from "./ir.js";
import { AXES, LAYOUT_MODES, layoutModeOf, type LayoutMode, type Axis, type ChildLayout } from "./layout-mode.js";
import { hugGridTracks, rowsForGridClaims, type GridClaim, type GridTrack } from "./grid-tracks.js";
import { FlcmError, describeNodeIdentity } from "./flcm-error.js";

// Native layout policy owns mode-dependent writes. Bridge orchestration only chooses a policy.
interface LayoutBehavior {
  rawHugs(node: any, axis: Axis): boolean;
  container(node: any, layout: WriteLayout, previous: LayoutMode, tokens: ResolvedTokens | undefined): void;
  ownSize(node: any, sizing: NonNullable<WriteLayout["sizing"]>): void;
  /** Returns the axis a container's stretch filled, which that container word owes. */
  fill(parent: any, child: any, context: ChildLayout, crossStretch: boolean): Axis | undefined;
  clearFill(parent: any, child: any, layout: WriteLayout): void;
  /** Drop every child's fill marks under the mode that set them, before the parent's mode changes. */
  clearChildren(parent: any): void;
  place(parent: any, child: any, context: ChildLayout): void;
}
const noWrite = () => {};
const JUSTIFY = { start: "MIN", center: "CENTER", end: "MAX", between: "SPACE_BETWEEN" } as const;
const ALIGN = { start: "MIN", center: "CENTER", end: "MAX", baseline: "BASELINE" } as const;

function flowBehavior(mode: Extract<LayoutMode, { kind: "flow" }>): LayoutBehavior {
  function restoreCrossHug(child: any): void {
    const own = layoutModeOf(child);
    if (own.kind === "flow" && own.main === mode.cross) child.primaryAxisSizingMode = "AUTO";
  }
  function stretch(child: any, axis: Axis): void {
    // A grid child fills through the native word alone — see fillAxis for why the flow branch's
    // mark-then-own-size pair cannot be used on one.
    const own = layoutModeOf(child);
    if (own.kind === "grid") { fillAxis(child, axis); return; }
    child[axis === mode.main ? "layoutGrow" : "layoutAlign"] = axis === mode.main ? 1 : "STRETCH";
    // Only a flow child’s primary HUG overrides stretch; its counter HUG must survive un-fill.
    if (own.kind === "flow" && own.main === axis) child.primaryAxisSizingMode = "FIXED";
  }
  return {
    rawHugs(node, axis) { return node[axis === mode.main ? "primaryAxisSizingMode" : "counterAxisSizingMode"] === "AUTO"; },
    container(f, layout, _previous, tokens) {
      if (mode.word === "row" && layout.wrap !== undefined) f.layoutWrap = layout.wrap ? "WRAP" : "NO_WRAP";
      if (layout.gap !== undefined) {
        const gap = isGapPair(layout.gap) ? layout.gap : { row: layout.gap, column: layout.gap };
        writeBindable(f, "itemSpacing", mode.word === "row" ? gap.column : gap.row, tokens);
        if (f.layoutWrap === "WRAP") { f.counterAxisAlignContent = "AUTO"; writeBindable(f, "counterAxisSpacing", mode.word === "row" ? gap.row : gap.column, tokens); }
      }
      if (layout.justifyContent) f.primaryAxisAlignItems = JUSTIFY[layout.justifyContent];
      if (layout.alignItems) {
        for (const child of f.children || []) {
          if (layout.alignItems === "stretch") {
            if (child.layoutPositioning !== "ABSOLUTE") stretch(child, mode.cross);
          } else if (child.layoutAlign === "STRETCH") { child.layoutAlign = "INHERIT"; restoreCrossHug(child); }
        }
        if (layout.alignItems !== "stretch") f.counterAxisAlignItems = ALIGN[layout.alignItems];
      }
    },
    ownSize(node, sizing) {
      for (const axis of [mode.main, mode.cross]) {
        const value = sizing[axis];
        if (value && value !== "fill") node[axis === mode.main ? "primaryAxisSizingMode" : "counterAxisSizingMode"] = value === "hug" ? "AUTO" : "FIXED";
      }
    },
    fill(_parent, child, context, crossStretch) {
      const s = context.layout.sizing || {};
      for (const axis of [mode.main, mode.cross]) if (s[axis] === "fill") stretch(child, axis);
      if (!crossStretch || s[mode.cross] === "fixed" || s[mode.cross] === "fill") return undefined;
      stretch(child, mode.cross);
      return mode.cross;
    },
    clearFill(_parent, child, layout) {
      const s = layout.sizing || {};
      if (s[mode.main] === "fixed" || s[mode.main] === "hug") child.layoutGrow = 0;
      if ((s[mode.cross] === "fixed" || s[mode.cross] === "hug") && child.layoutAlign === "STRETCH") child.layoutAlign = "INHERIT";
    },
    clearChildren(parent) {
      for (const child of parent.children || []) {
        child.layoutGrow = 0;
        if (child.layoutAlign === "STRETCH") { child.layoutAlign = "INHERIT"; restoreCrossHug(child); }
      }
    },
    place: noWrite,
  };
}

// THE one way any parent policy fills a child on an axis, and the only write that states it for a
// node whose OWN mode is grid. Figma keeps one word per axis: `layoutSizing*` is derived from the
// flow marks under a row/column and writes back through them, so a grid child marked STRETCH and
// then given its own axis mode loses the mark to the second write [verified live: layoutAlign
// "STRETCH" reads FILL, and layoutSizing* = "FIXED" resets it to INHERIT — scripts/probes/grid.ts].
// Stating the fill as the native word is what makes the order irrelevant.
function fillAxis(child: any, axis: Axis): void { child[AXES[axis].sizing] = "FILL"; }

function gridOwnSize(node: any, sizing: NonNullable<WriteLayout["sizing"]>): void {
  for (const axis of ["horizontal", "vertical"] as const) {
    const value = sizing[axis];
    if (value && value !== "fill") node[AXES[axis].sizing] = value === "hug" ? "HUG" : "FIXED";
  }
}
// The one native track write. A hugging axis refuses new tracks (they arrive FLEX), so the axis is
// temporarily bounded while the count changes and restored once the types are what the caller asked.
function writeGridTracks(node: any, axis: Axis, requested: readonly GridTrack[]): void {
  const { count, tracks, sizing } = AXES[axis];
  node.gridAutoTracks = "NONE";
  const previous = node[sizing];
  if (previous === "HUG") node[sizing] = "FIXED";
  node[count] = requested.length;
  requested.forEach((track, i) => {
    node[tracks][i].type = track.type;
    if (track.type !== "HUG") node[tracks][i].value = track.value;
  });
  if (previous === "HUG" && !requested.some(t => t.type === "FLEX")) node[sizing] = "HUG";
}

/** Rows are implicit exactly while every row track hugs — the shape an omitted template leaves. */
function hasImplicitRows(node: any): boolean {
  const tracks = node.gridRowSizes;
  return !!tracks?.length && tracks.every((track: { type: string }) => track.type === "HUG");
}
const inFlow = (child: any) => child.layoutPositioning !== "ABSOLUTE";
const claimOfChild = (child: any): GridClaim => ({ column: child.gridColumnAnchorIndex, columnSpan: child.gridColumnSpan, row: child.gridRowAnchorIndex, rowSpan: child.gridRowSpan });
function gridClaimOf(layout: WriteLayout): GridClaim {
  return { column: layout.gridColumn?.anchor, columnSpan: layout.gridColumn?.span, row: layout.gridRow?.anchor, rowSpan: layout.gridRow?.span };
}

// What a grid's children claim right now. A frame BECOMING a grid has no placement yet — its
// anchors are a non-grid frame's untouched zeros, not intent — so its children claim nothing and
// auto-place; a frame that already was one has anchors worth reading.
function liveGridClaims(node: any, wasGrid: boolean): GridClaim[] {
  const children = (node.children ?? []).filter(inFlow);
  return wasGrid ? children.map(claimOfChild) : children.map(() => ({}));
}

const GRID: LayoutBehavior = {
  rawHugs(node, axis) { return node[AXES[axis].sizing] === "HUG"; },
  container(node, layout, previous) {
    // Rows nobody named are implicit, and resolving them into the REQUEST (rather than after it)
    // is what lets the sizing gate judge the tracks this write actually leaves instead of a fresh
    // frame's fractional default.
    const wasGrid = previous.word === "grid";
    if (!layout.gridTemplateRows && (!wasGrid || hasImplicitRows(node))) {
      const columns = layout.gridTemplateColumns?.length ?? node.gridColumnCount;
      layout = { ...layout, gridTemplateRows: hugGridTracks(rowsForGridClaims(columns, liveGridClaims(node, wasGrid))) };
    }
    assertGridSizing(layout, node, undefined);
    for (const axis of ["horizontal", "vertical"] as const) {
      const requested = layout[AXES[axis].template];
      if (requested) writeGridTracks(node, axis, requested);
    }
    if (layout.gap !== undefined) {
      // Legality refused a bound grid gap, so these sides are numbers.
      node.gridRowGap = isGapPair(layout.gap) ? layout.gap.row : layout.gap;
      node.gridColumnGap = isGapPair(layout.gap) ? layout.gap.column : layout.gap;
    }
  },
  ownSize: gridOwnSize,
  fill(_parent, child, context) {
    for (const axis of ["horizontal", "vertical"] as const) if (context.layout.sizing?.[axis] === "fill") fillAxis(child, axis);
    return undefined;
  },
  clearFill(_parent, child, layout) { gridOwnSize(child, layout.sizing || {}); },
  clearChildren(parent) {
    for (const child of parent.children || []) for (const axis of ["horizontal", "vertical"] as const) {
      if (child[AXES[axis].sizing] === "FILL") child[AXES[axis].sizing] = "FIXED";
    }
  },
  place(parent, child, context) {
    if (context.kind !== "grid") return;
    const layout = context.layout;
    if (layout.gridColumn || layout.gridRow || layout.zIndex !== undefined) parent.gridItemsPositioning = "MANUAL";
    if (layout.gridColumn) child.gridColumnSpan = 1;
    if (layout.gridRow) child.gridRowSpan = 1;
    if (layout.gridColumn?.anchor !== undefined || layout.gridRow?.anchor !== undefined) child.setGridChildPosition(layout.gridRow?.anchor ?? child.gridRowAnchorIndex, layout.gridColumn?.anchor ?? child.gridColumnAnchorIndex);
    if (layout.gridColumn) child.gridColumnSpan = layout.gridColumn.span;
    if (layout.gridRow) child.gridRowSpan = layout.gridRow.span;
    if (layout.justifySelf) child.gridChildHorizontalAlign = layout.justifySelf;
    if (context.align) child.gridChildVerticalAlign = context.align;
  },
};
const FREE: LayoutBehavior = {
  rawHugs: () => false,
  container: noWrite, ownSize: noWrite, fill: () => undefined, clearFill: noWrite, place: noWrite,
  clearChildren(parent) {
    // Parked flow marks cannot become active merely because a free-form parent gains a direction.
    for (const child of parent.children || []) { child.layoutGrow = 0; if (child.layoutAlign === "STRETCH") child.layoutAlign = "INHERIT"; }
  },
};
const BEHAVIORS: Record<LayoutMode["word"], LayoutBehavior> = { none: FREE, row: flowBehavior(LAYOUT_MODES.row), column: flowBehavior(LAYOUT_MODES.column), grid: GRID };
export function behaviorForMode(mode: LayoutMode): LayoutBehavior { return BEHAVIORS[mode.word]; }
export function layoutBehavior(node: { layoutMode?: string }): LayoutBehavior { return BEHAVIORS[layoutModeOf(node).word]; }

/**
 * Make room for a child about to enter an implicit-row grid. Growth only: Figma would otherwise
 * grow a FIXED row of its own the moment a child lands past the last cell [observed live,
 * scripts/probes/grid.ts], and a FIXED row in a hug-height grid is a size nobody authored. A grid
 * whose rows the author NAMED is left exactly as named, and a removal leaves its row behind — an
 * empty hug track is zero tall.
 */
export function growImplicitGridRows(parent: any, layout: WriteLayout): void {
  if (layoutModeOf(parent).kind !== "grid" || layout.position === "absolute" || !hasImplicitRows(parent)) return;
  const rows = rowsForGridClaims(parent.gridColumnCount, [...liveGridClaims(parent, true), gridClaimOf(layout)]);
  if (rows > parent.gridRowCount) writeGridTracks(parent, "vertical", hugGridTracks(rows));
}

/** Explicit indexes occupy slots; unmentioned siblings fill the remaining slots in their existing order. */
export function applySiblingOrder(parent: any, edits: readonly { child: any; index: number }[]): void {
  if (!edits.length) return;
  const slots: any[] = new Array(parent.children.length);
  const named = new Set(edits.map(edit => edit.child));
  for (const { child, index } of edits) {
    const node = { type: child.type, name: child.name, id: child.id };
    if (index >= slots.length) {
      throw new FlcmError("authoring", "zIndex " + index + " is past the last sibling: the grid has " + slots.length + " children. Use 0 to " + (slots.length - 1) + ".", { node });
    }
    if (slots[index]) {
      throw new FlcmError("authoring", "zIndex " + index + " is also given to " + describeNodeIdentity(slots[index]) + " in this call. Give each child a different zIndex.", { node });
    }
    slots[index] = child;
  }
  const rest = parent.children.filter((child: any) => !named.has(child));
  for (let i = 0; i < slots.length; i++) slots[i] ??= rest.shift();
  parent.gridItemsPositioning = "MANUAL";
  // Move backward into earlier slots only. No pre/post-removal index convention can change that index.
  // The order is mirrored locally: each read of parent.children copies the whole list from Figma.
  const order = [...parent.children];
  for (let i = 0; i < slots.length; i++) {
    if (order[i] === slots[i]) continue;
    order.splice(order.indexOf(slots[i]), 1);
    order.splice(i, 0, slots[i]);
    parent.insertChild(i, slots[i]);
  }
}
