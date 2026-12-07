/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { warnings } from "./warnings.js";
import type { AuthorizedLayout } from "./instance-write-authorization.js";
import { concedeRealization, obligationsInCall, resolveObligationTarget, type ObligationKind } from "./obligation.js";
import { FlcmError, describeFailure } from "./flcm-error.js";
// One accumulator per synchronous mutation span. Diagnostics observe final geometry after all
// entries, overrides and percent sizing settle; they never turn a successful write into a failure,
// with one exception: a planned resize Figma ignores on a layer an instance locks (resizeToPlannedSize).
interface SizingNode {
  id: string;
  name?: string;
  type: string;
  removed: boolean;
  visible?: boolean;
  width: number;
  height: number;
  x: number;
  y: number;
  minWidth?: number | null;
  maxWidth?: number | null;
  minHeight?: number | null;
  maxHeight?: number | null;
  parent?: SizingNode | null;
  children?: readonly SizingNode[];
  resize(width: number, height: number): void;
}
interface Measurement { node: SizingNode; width: number; height: number }
interface ResizeRequest { node: SizingNode; width: number; height: number }
let measured = new Map<string, Measurement>();
let affected = new Map<string, SizingNode>();
let requests = new Map<string, ResizeRequest>();
let roots = new Set<string>();
let misses: { node: SizingNode; prop: "width" | "height"; authored: number; realized: number; message: string }[] = [];
let inspectionError: unknown;

export function beginSizingDiagnostics(): void {
  measured = new Map();
  affected = new Map();
  requests = new Map();
  roots = new Set();
  misses = [];
  inspectionError = undefined;
}

function walk(node: SizingNode, visit: (node: SizingNode) => void): void {
  if (node.removed || node.visible === false) return;
  visit(node);
  if (node.children) for (const child of node.children) walk(child, visit);
}

// `removed` answers for the node remove() was CALLED on, not for the subtree it took with it: a
// descendant of a detached node still answers false while keeping whatever geometry it held the
// moment it left the canvas. A verb that swaps a subtree out (replace) would otherwise report
// overflow inside the thing it deleted — a warning about a box no reader can see. Attachment to a
// page is the fact diagnostics actually want, so ask that instead of the flag.
function onCanvas(node: SizingNode): boolean {
  for (let n: SizingNode | null | undefined = node; n; n = n.parent) {
    if (n.removed) return false;
    if (n.type === "PAGE" || n.type === "DOCUMENT") return true;
  }
  return false;
}

export function trackSizing(node: SizingNode): void {
  try {
    // Snapshot only the containing layout tree, never the page/document. Siblings whose size changes
    // through fill/hug join the affected set after sizing settles; unchanged siblings stay out.
    let root = node;
    for (let parent = node.parent; parent && parent.type !== "PAGE" && parent.type !== "DOCUMENT"; parent = parent.parent) root = parent;
    if (!roots.has(root.id)) walk(root, n => {
      if (!measured.has(n.id)) measured.set(n.id, { node: n, width: n.width, height: n.height });
    });
    roots.add(root.id);
    walk(node, n => affected.set(n.id, n));
    for (let parent = node.parent; parent && parent.type !== "PAGE" && parent.type !== "DOCUMENT"; parent = parent.parent) affected.set(parent.id, parent);
  } catch (error) { inspectionError = error; }
}

/** `from` was replaced by `to` mid-verb (createComponentFromNode): judge `to` at finish. Reads only `from.id`. */
export function retargetSizingDiagnostics(from: SizingNode, to: SizingNode): void {
  const measurement = measured.get(from.id);
  if (measurement) { measured.delete(from.id); measured.set(to.id, { ...measurement, node: to }); }
  if (affected.delete(from.id)) affected.set(to.id, to);
  const request = requests.get(from.id);
  if (request) { requests.delete(from.id); requests.set(to.id, { ...request, node: to }); }
  if (roots.delete(from.id)) roots.add(to.id);
  for (const miss of misses) if (miss.node === from) miss.node = to;
}

type SizeBoundsReading = Pick<SizingNode, "minWidth" | "maxWidth" | "minHeight" | "maxHeight">;

// The min/max that clamps a requested size, if one does. A clamp is a warning at finish, not a refusal.
function clampingBound(node: SizeBoundsReading, axis: "width" | "height", requested: number): "minWidth" | "maxWidth" | "minHeight" | "maxHeight" | undefined {
  const [min, max] = axis === "width" ? ["minWidth", "maxWidth"] as const : ["minHeight", "maxHeight"] as const;
  return node[min] != null && requested < node[min]! ? min : node[max] != null && requested > node[max]! ? max : undefined;
}

/**
 * What authorized a resize: an authorized layout, or the authorized edit plan of a path redraw, which
 * may name no layout word at all. Either carries the instance context a miss is judged by.
 */
export type SizingAuthority = Pick<AuthorizedLayout, "context">;

/**
 * THE resize: every planned resize in the preamble lands through here (px own sizing, percent,
 * cover, aspect ratio, a path's scale, a vector's kept box), and is read back on the `checks` axes
 * (both by default). A clamp excuses only the value its min/max allows. On a layer an instance
 * locks, a miss throws mid-apply and the verb rolls back: the policy let the write through, so the
 * miss is a gap in it. Anywhere else, the instance root and slot content included, it is a warning.
 */
export function resizeToPlannedSize(
  node: SizingNode, layout: SizingAuthority, size: { width: number; height: number }, checks: { width?: boolean; height?: boolean } = { width: true, height: true },
): void {
  trackSizing(node);
  node.resize(size.width, size.height);
  requests.set(node.id, { node, width: size.width, height: size.height });
  for (const axis of ["width", "height"] as const) {
    if (!checks[axis]) continue;
    const requested = size[axis], actual = node[axis];
    const miss = judgeResizeReadBack(node, axis, requested, actual, !!layout.context.ownWritesLockedBy);
    if (!miss) continue;
    if (miss.kind === "internal") throw new FlcmError("internal", miss.text, { node: { type: node.type, name: node.name, id: node.id } });
    misses.push({ node, prop: axis, authored: requested, realized: actual, message: miss.text });
    // The miss stays a warning; the finalizer accepts this value, and fails only if it moves again.
    concedeRealization(node, { kind: "write-time-resize-miss", axis, realized: actual });
  }
}

/**
 * One axis of a planned resize, read back: nothing when Figma made the size asked or the one a
 * min/max clamps it to; otherwise the miss. On a layer an instance locks the miss is flcm's own bug,
 * since the policy let the write through; anywhere else it is a warning.
 */
export function judgeResizeReadBack(
  bounds: SizeBoundsReading, axis: "width" | "height", requested: number, actual: number, lockedByInstance: boolean,
): { kind: "warning" | "internal"; text: string } | undefined {
  if (Math.abs(actual - requested) <= 0.01) return undefined;
  // Figma enforces min/max only in auto-layout, so a bound may or may not have clamped.
  const bound = clampingBound(bounds, axis, requested);
  if (bound && Math.abs(actual - bounds[bound]!) <= 0.01) return undefined;
  const message = "asked for " + axis + " " + Number(requested.toFixed(2)) + "; Figma made it " + Number(actual.toFixed(2));
  return lockedByInstance
    ? { kind: "internal", text: message + ", and inside an instance flcm should have known before writing that Figma wouldn't take this size." }
    : { kind: "warning", text: message };
}
/**
 * Put back the size a node showed before a layout-mode flip moved it (a hug that took over, a fill
 * whose mark was cleared). Restores, so nothing is tracked: no word of this call asked for a size.
 * Writes nothing when neither axis moved; otherwise resize() fixes BOTH axes of an auto-layout
 * frame, so the caller writes its hugs back after.
 */
export function restoreSizeAfterFlip(node: SizingNode, size: { width: number; height: number }): void {
  if (Math.abs(size.width - node.width) > 0.01 || Math.abs(size.height - node.height) > 0.01) node.resize(size.width, size.height);
}
/**
 * Grow a free-form container's box to hold children placed past its edge (a component set's new
 * variants). Without constraints, so no child pinned right or bottom moves or stretches. Untracked:
 * no word asked for this size, so there is nothing to read back against.
 */
export function growToHoldChildren(node: SizingNode & { resizeWithoutConstraints(width: number, height: number): void }, size: { width: number; height: number }): void {
  if (size.width > node.width || size.height > node.height) node.resizeWithoutConstraints(Math.max(node.width, size.width), Math.max(node.height, size.height));
}

/**
 * Accept every clamp the call's last resize of a node ended in. Measured once all writes have
 * landed, before the finalizer observes: a built node is sized before it is attached, and Figma
 * clamps to min/max only once it sits in auto-layout. The clamp is the warning finish reports.
 */
export function concedeSizeBoundClamps(): void {
  for (const { node, ...size } of requests.values()) {
    if (!onCanvas(node)) continue;
    for (const axis of ["width", "height"] as const) {
      const bound = clampingBound(node, axis, size[axis]);
      if (bound && Math.abs(node[axis] - node[bound]!) <= 0.01) concedeRealization(node, { kind: "size-bound-clamp", axis, realized: node[axis] });
    }
  }
}

/**
 * Record the verb's size events and return the nodes it changed: the one changed set every condition
 * rule re-judges (canvas-conditions.ts). Empty when the sizes couldn't be read.
 */
const APPEARANCE_ONLY: ReadonlySet<ObligationKind> = new Set<ObligationKind>([
  "name", "blendMode", "locked", "pluginKey", "opacity", "paintStack", "styleLink", "strokeWeight", "strokeAlign",
  "cornerRadii", "effects", "annotations", "textAlign", "textAlignVertical", "textDecoration", "hyperlink", "zIndex",
  "exposedInstance", "componentDescription", "propertyDefinition", "propertyBinding",
]);

export function finishSizingDiagnostics(verb: string): SceneNode[] {
  try {
    if (inspectionError) throw inspectionError;
    for (const { node, prop, authored, realized, message } of misses) {
      warnings.add({ id: node.id, prop, authored, realized, message: "flcm." + verb + ": " + message + "." });
    }
    for (const request of requests.values()) {
      const node = request.node;
      if (!onCanvas(node)) continue;
      for (const axis of ["width", "height"] as const) {
        const requested = request[axis], actual = node[axis];
        const bound = clampingBound(node, axis, requested);
        if (bound && Math.abs(actual - requested) > 0.01) warnings.add({
          id: node.id, prop: axis, authored: requested, realized: actual,
          message: "flcm." + verb + ": size constrained by " + bound + " " + node[bound] + ".",
        });
      }
    }
    for (const { node, width, height } of measured.values()) {
      if (onCanvas(node) && (node.width !== width || node.height !== height)) affected.set(node.id, node);
    }
    // Every node the verb authored a word on that can move a box or a text's fit, sized or not: a
    // text whose characters changed, a root moved by left/top. Appearance alone moves nothing, and
    // would re-report a parent's standing overflow on every recolour.
    for (const { kind, target } of obligationsInCall()) {
      if (APPEARANCE_ONLY.has(kind)) continue;
      const node = resolveObligationTarget(target);
      if (node) affected.set(node.id, node as unknown as SizingNode);
    }
    return [...affected.values()].filter(onCanvas) as unknown as SceneNode[];
  } catch (error) {
    warnings.add({ id: null, message: "flcm." + verb + ": the change was made, but flcm could not check the sizes it ended with: " + describeFailure(error) });
    return [];
  } finally {
    beginSizingDiagnostics();
  }
}
