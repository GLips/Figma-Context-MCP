/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { warnings } from "./warnings.js";
import type { AuthorizedLayout } from "./instance-write-authorization.js";
import { concedeRealization } from "./obligation.js";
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
  clipsContent?: boolean;
  absoluteTransform?: readonly (readonly number[])[];
  relativeTransform?: readonly (readonly number[])[];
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

// The min/max that clamps a requested size, if one does. A clamp is a warning at finish, not a refusal.
function clampingBound(node: SizingNode, axis: "width" | "height", requested: number): "minWidth" | "maxWidth" | "minHeight" | "maxHeight" | undefined {
  const [min, max] = axis === "width" ? ["minWidth", "maxWidth"] as const : ["minHeight", "maxHeight"] as const;
  return node[min] != null && requested < node[min]! ? min : node[max] != null && requested > node[max]! ? max : undefined;
}

/**
 * THE resize: every planned resize in the preamble lands through here (px own sizing, percent,
 * cover, aspect ratio, a path's scale, a vector's kept box), and is read back on the `checks` axes
 * (both by default). A clamp excuses only the value its min/max allows. On a layer an instance
 * locks, a miss throws mid-apply and the verb rolls back: the policy let the write through, so the
 * miss is a gap in it. Anywhere else, the instance root and slot content included, it is a warning.
 */
export function resizeToPlannedSize(
  node: SizingNode, layout: AuthorizedLayout, size: { width: number; height: number }, checks: { width?: boolean; height?: boolean } = { width: true, height: true },
): void {
  trackSizing(node);
  node.resize(size.width, size.height);
  requests.set(node.id, { node, width: size.width, height: size.height });
  for (const axis of ["width", "height"] as const) {
    if (!checks[axis]) continue;
    const requested = size[axis];
    // Figma enforces min/max only in auto-layout, so a bound may or may not have clamped.
    const bound = clampingBound(node, axis, requested);
    const actual = node[axis];
    if (Math.abs(actual - requested) <= 0.01) continue;
    if (bound && Math.abs(actual - node[bound]!) <= 0.01) continue;
    const message = "asked for " + axis + " " + Number(requested.toFixed(2)) + "; Figma made it " + Number(actual.toFixed(2));
    if (layout.context.ownWritesLockedBy) {
      throw new FlcmError("internal", message + ", and inside an instance flcm should have known before writing that Figma wouldn't take this size.", {
        node: { type: node.type, name: node.name, id: node.id },
      });
    }
    misses.push({ node, prop: axis, authored: requested, realized: actual, message });
    // The miss stays a warning; the finalizer accepts this value, and fails only if it moves again.
    concedeRealization(node, { kind: "write-time-resize-miss", axis, realized: actual });
  }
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
// Project each child's own corners into the container's coordinates. Absolute transforms avoid
// the special coordinate convention of children under groups and handle rotated containers.
function overflow(container: SizingNode, child: SizingNode): { axis: "x" | "y"; amount: number } {
  const a = container.absoluteTransform, b = child.absoluteTransform;
  let transform: readonly (readonly number[])[];
  if (a && b) {
    const determinant = a[0][0] * a[1][1] - a[0][1] * a[1][0];
    if (Math.abs(determinant) < 1e-10) return { axis: "x", amount: 0 };
    const inverse = [[a[1][1] / determinant, -a[0][1] / determinant], [-a[1][0] / determinant, a[0][0] / determinant]];
    transform = inverse.map(row => [row[0] * b[0][0] + row[1] * b[1][0], row[0] * b[0][1] + row[1] * b[1][1], row[0] * (b[0][2] - a[0][2]) + row[1] * (b[1][2] - a[1][2])]);
  } else {
    transform = child.relativeTransform || [[1, 0, child.x], [0, 1, child.y]];
  }
  let xExcess = 0, yExcess = 0;
  for (const [x, y] of [[0, 0], [child.width, 0], [0, child.height], [child.width, child.height]]) {
    const cx = transform[0][0] * x + transform[0][1] * y + transform[0][2];
    const cy = transform[1][0] * x + transform[1][1] * y + transform[1][2];
    xExcess = Math.max(xExcess, -cx, cx - container.width);
    yExcess = Math.max(yExcess, -cy, cy - container.height);
  }
  return xExcess >= yExcess ? { axis: "x", amount: xExcess } : { axis: "y", amount: yExcess };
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

export function finishSizingDiagnostics(verb: string): void {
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
      if (onCanvas(node) && (node.width !== width || node.height !== height)) {
        affected.set(node.id, node);
        if (node.parent && node.parent.type !== "PAGE") affected.set(node.parent.id, node.parent);
      }
    }
    for (const node of affected.values()) {
      if (!node.children || node.visible === false || !onCanvas(node)) continue;
      // A child of an on-canvas container is on the canvas by construction — visibility is the only
      // question left to ask about it.
      const offenders = node.children.filter(child => child.visible !== false)
        .map(child => ({ child, ...overflow(node, child) }))
        .filter(hit => hit.amount > 0.01).sort((a, b) => b.amount - a.amount);
      const worst = offenders[0];
      if (worst) warnings.add({
        id: null,
        message: worst.child.id + " " + JSON.stringify(worst.child.name ?? "") + " overflows " +
          node.id + " " + JSON.stringify(node.name ?? "") + " by " + Number(worst.amount.toFixed(2)) + "px on " + worst.axis +
          (offenders.length > 1 ? " and " + (offenders.length - 1) + " more" : "") +
          (node.clipsContent ? "; the parent clips, so the excess is invisible." : "; the parent does not clip, so the excess paints outside it."),
      });
    }
  } catch (error) {
    warnings.add({ id: null, message: "flcm." + verb + ": the change was made, but flcm could not check the sizes it ended with: " + describeFailure(error) });
  } finally {
    beginSizingDiagnostics();
  }
}
