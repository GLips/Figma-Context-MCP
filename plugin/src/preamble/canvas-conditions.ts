/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// canvas-conditions — the rules that judge how the canvas stands, as condition records (warnings.ts).
// After each committed verb the lock hands them the nodes that verb changed (sizing-diagnostics.ts,
// the one changed set) and each rule replaces its records for those nodes; at the run's end, records
// on nodes gone from the canvas are pruned and the read-only rules re-judge the rest, so a fix later
// in the call, or a raw figma.* move, leaves no stale line behind.

import { warnings, type ClippedCrop, type ConditionRule } from "./warnings.js";
import { describePageRootOverlap, takeLandedPageRoots } from "./page-root-landing.js";
import { describeFailure } from "./flcm-error.js";
import { measureTextLayout, textCanOutgrowItsBox } from "./text-measure.js";
import { isSublayerId, printCssPx } from "@framelink/core";
import { scrollAxesOf } from "./ir.js";
import { findVariantBindingGaps } from "./variant-binding-gaps.js";

/** Rules that only read the canvas: cheap enough to re-judge once more at the run's end. The text
 *  rules measure on a scratch copy, which needs an undo step of its own, so they are only pruned. */
const READ_ONLY_RULES: readonly ConditionRule[] = ["overflow", "root-overlap", "variant-binding-gap"];

const TOLERANCE = 0.01;

// Attachment to a page, not `removed`: a descendant of a removed node still answers false.
function onCanvas(node: BaseNode): boolean {
  for (let n: BaseNode | null = node; n; n = n.parent) {
    if (n.removed) return false;
    if (n.type === "PAGE" || n.type === "DOCUMENT") return true;
  }
  return false;
}

function shown(node: SceneNode): boolean {
  for (let n: BaseNode | null = node; n && n.type !== "PAGE" && n.type !== "DOCUMENT"; n = n.parent) {
    if ((n as SceneNode).visible === false) return false;
  }
  return true;
}


interface Box { width: number; height: number; x: number; y: number; absoluteTransform?: Transform; relativeTransform?: Transform }

// The child's corners in the container's coordinates, as an axis-aligned box. Absolute transforms
// avoid the coordinate convention of children under groups and handle rotated containers.
function projectedBox(container: Box, child: Box): { left: number; top: number; right: number; bottom: number } | null {
  const a = container.absoluteTransform, b = child.absoluteTransform;
  let transform: readonly (readonly number[])[];
  if (a && b) {
    const determinant = a[0][0] * a[1][1] - a[0][1] * a[1][0];
    if (Math.abs(determinant) < 1e-10) return null;
    const inverse = [[a[1][1] / determinant, -a[0][1] / determinant], [-a[1][0] / determinant, a[0][0] / determinant]];
    transform = inverse.map(row => [row[0] * b[0][0] + row[1] * b[1][0], row[0] * b[0][1] + row[1] * b[1][1], row[0] * (b[0][2] - a[0][2]) + row[1] * (b[1][2] - a[1][2])]);
  } else {
    transform = child.relativeTransform || [[1, 0, child.x], [0, 1, child.y]];
  }
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of [[0, 0], [child.width, 0], [0, child.height], [child.width, child.height]]) {
    const cx = transform[0][0] * x + transform[0][1] * y + transform[0][2];
    const cy = transform[1][0] * x + transform[1][1] * y + transform[1][2];
    left = Math.min(left, cx); right = Math.max(right, cx); top = Math.min(top, cy); bottom = Math.max(bottom, cy);
  }
  return { left, top, right, bottom };
}

interface Offender { child: SceneNode; axis: "x" | "y"; amount: number; hidden: boolean }

// Content past the edge on an axis the frame scrolls on AND clips is reached by scrolling, so it never
// offends. A scrolling frame that doesn't clip still paints its overflow outside its box on the canvas.
function offendersOf(container: SceneNode & ChildrenMixin): Offender[] {
  const clips = (container as FrameNode).clipsContent === true;
  const axes = scrollAxesOf((container as FrameNode).overflowDirection);
  const scrolls = { x: clips && axes.x, y: clips && axes.y };
  const offenders: Offender[] = [];
  for (const child of container.children) {
    if (child.visible === false) continue;
    const box = projectedBox(container as unknown as Box, child as unknown as Box);
    if (!box) continue;
    const x = scrolls.x ? 0 : Math.max(0, -box.left, box.right - container.width);
    const y = scrolls.y ? 0 : Math.max(0, -box.top, box.bottom - container.height);
    const amount = Math.max(x, y);
    if (amount <= TOLERANCE) continue;
    const hidden = !scrolls.x && (box.right <= 0 || box.left >= container.width) || !scrolls.y && (box.bottom <= 0 || box.top >= container.height);
    offenders.push({ child, axis: x >= y ? "x" : "y", amount, hidden });
  }
  return offenders.sort((a, b) => b.amount - a.amount);
}

const named = (node: SceneNode): string => node.id + " " + JSON.stringify(node.name ?? "");
const px = printCssPx;
const andMore = (count: number): string => (count > 1 ? " and " + (count - 1) + " more" : "");

/**
 * Whether a container's children are its main component's, not the author's: an instance, or a layer
 * inside one. Overflow there is the component's design (often a bleed under a clipping parent), which
 * the author can neither see nor fix from the instance. A slot's children are the author's.
 */
function laidOutByItsComponent(container: SceneNode): boolean {
  return container.type === "INSTANCE" || (isSublayerId(container.id) && container.type !== "SLOT");
}

/**
 * One container's overflow. Unclipped overflow paints outside the parent and a child a clipping
 * parent hides entirely can't be seen at all: each gets its own line. A partial crop is usually a
 * deliberate bleed, so crops speak in the summary only through the run's one fold line.
 */
function judgeOverflow(container: SceneNode): void {
  if (!("children" in container) || !shown(container) || !onCanvas(container) || laidOutByItsComponent(container)) {
    warnings.setCondition("overflow", container, null);
    return;
  }
  const offenders = offendersOf(container as SceneNode & ChildrenMixin);
  if (offenders.length === 0) { warnings.setCondition("overflow", container, null); return; }
  if (!(container as FrameNode).clipsContent) {
    const [worst] = offenders;
    const line = named(worst.child) + " overflows " + named(container) + " by " + px(worst.amount) + " on " + worst.axis +
      andMore(offenders.length) + "; the parent does not clip, so the excess paints outside it.";
    warnings.setCondition("overflow", container, { message: line, line });
    return;
  }
  const hidden = offenders.filter(offender => offender.hidden);
  const crops: ClippedCrop[] = offenders.filter(offender => !offender.hidden).map(offender => ({ id: offender.child.id, amount: offender.amount }));
  const hiddenLine = hidden.length
    ? named(hidden[0].child) + " sits entirely outside " + named(container) + andMore(hidden.length) +
      ", which clips, so it can't be seen at all."
    : null;
  const cropText = crops.length
    ? crops.length + (crops.length === 1 ? " child is" : " children are") + " cropped by " + named(container) +
      " (largest " + px(crops[0].amount) + "): " + crops.map(crop => crop.id).join(", ") + "."
    : null;
  warnings.setCondition("overflow", container, {
    message: [hiddenLine, cropText].filter(Boolean).join(" "),
    line: hiddenLine,
    crops: crops.length ? crops : undefined,
  });
}

function judgeRootOverlap(root: SceneNode): void {
  const line = shown(root) && onCanvas(root) ? describePageRootOverlap(root) : null;
  warnings.setCondition("root-overlap", root, line === null ? null : { message: line, line });
}

/**
 * Whether a text shows all of its text. The test is layout height, never glyph bounds, which would
 * flag descenders and italic overhang on texts that fit. A clamp or a truncating fixed box cuts text
 * off; a fixed box that doesn't truncate lets it spill. Wraps are never reported.
 */
async function judgeTextFit(text: TextNode): Promise<void> {
  const fits = (): void => {
    warnings.setCondition("text-cut-off", text, null);
    warnings.setCondition("text-spill", text, null);
  };
  if (!shown(text) || !onCanvas(text) || !textCanOutgrowItsBox(text)) return fits();
  const measured = await measureTextLayout(text);
  // Unmeasurable here (a font the file lacks): what was judged before stands.
  if (!measured) return;
  if (measured.naturalHeight <= text.height + TOLERANCE) return fits();
  const needs = "its text needs " + px(measured.naturalHeight) + " at this width";
  if (text.textTruncation === "ENDING") {
    const line = text.maxLines != null
      ? named(text) + " is cut off: " + needs + ", and its lineClamp of " + text.maxLines + " shows " + px(text.height) +
        ". Raise lineClamp, make it wider, or shorten the text."
      : named(text) + " is cut off: " + needs + ", and its fixed height shows " + px(text.height) +
        '. Set its height to "hug", make it taller, or shorten the text.';
    warnings.setCondition("text-spill", text, null);
    warnings.setCondition("text-cut-off", text, { message: line, line });
    return;
  }
  const line = named(text) + " spills out of its box: " + needs + ", but the box is " + px(text.height) +
    ' high, so the excess paints outside it. Set its height to "hug", make it taller, or shorten the text.';
  warnings.setCondition("text-cut-off", text, null);
  warnings.setCondition("text-spill", text, { message: line, line });
}

const GAP_LAYERS_NAMED = 5;

/**
 * A read of a set judges whether its variants agree on their bindings: one line per layer some bind
 * and others leave unbound, naming the unbound layers. Only the set itself: a variant's read would
 * walk every sibling too. Never fails the read; a set Figma won't let it walk says so as an event.
 */
export function judgeVariantBindingGaps(node: SceneNode): void {
  try {
    const lines = node.type !== "COMPONENT_SET" ? [] : findVariantBindingGaps(node).map((gap) => {
      const ids = gap.unbound.slice(0, GAP_LAYERS_NAMED).map(({ id }) => id).join(", ") +
        (gap.unbound.length > GAP_LAYERS_NAMED ? " and " + (gap.unbound.length - GAP_LAYERS_NAMED) + " more" : "");
      // An observation, not an order: a variant may leave a layer unbound on purpose (a Loading state's fixed spinner).
      return JSON.stringify(gap.layer) + " is unbound from property " + JSON.stringify(gap.property) + " (" + gap.field + ") in " +
        gap.unbound.length + " variant(s) of " + named(node) + " while " + gap.boundIn + " bind it, so their instances ignore it: " + ids +
        ". Unless that is deliberate, bind each: flcm.edit(id, { componentPropertyReferences: { " + gap.field + ": " + JSON.stringify(gap.property) + " } }).";
    });
    // Cleared on a node that is no longer a set too, so a dissolved set's line doesn't outlive it.
    warnings.setCondition("variant-binding-gap", node, lines.length ? { message: lines.join("\n"), line: lines.join("\n") } : null);
  } catch (error) {
    warnings.add({ id: node.id, message: "flcm could not check whether this set's variants agree on their property bindings: " + describeFailure(error) });
  }
}

/**
 * Re-judge the conditions of the nodes one committed verb changed. Overflow checks each node and its
 * parent; overlap checks the roots this verb landed and any root already holding an overlap record;
 * text fit checks every TEXT. Never fails the verb: a rule that can't read the canvas says so as an
 * event. Runs inside the verb's undo step, so the text rules' scratch copies never become a step.
 */
export async function checkCanvasConditions(verb: string, changed: Iterable<SceneNode>): Promise<void> {
  try {
    const containers = new Map<string, SceneNode>();
    const held = new Set(warnings.heldConditions().filter(condition => condition.rule === "root-overlap").map(condition => condition.node.id));
    const roots = new Map(takeLandedPageRoots().map((root: SceneNode) => [root.id, root]));
    for (const node of changed) {
      containers.set(node.id, node);
      const parent = node.parent;
      if (parent && parent.type !== "PAGE" && parent.type !== "DOCUMENT") containers.set(parent.id, parent as SceneNode);
      if (held.has(node.id)) roots.set(node.id, node);
    }
    for (const container of containers.values()) judgeOverflow(container);
    for (const root of roots.values()) judgeRootOverlap(root);
    for (const node of containers.values()) if (node.type === "TEXT") await judgeTextFit(node);
  } catch (error) {
    warnings.add({ id: null, message: "flcm." + verb + ": the change was made, but flcm could not check how the canvas ended up: " + describeFailure(error) });
  }
}

/**
 * At the run's end, after every queued verb drained: drop conditions on nodes removed, off the canvas
 * or hidden, and re-judge the read-only rules once more on every node still holding one.
 */
export function settleCanvasConditions(): void {
  try {
    for (const held of warnings.heldConditions()) {
      const { rule } = held, node = held.node as SceneNode;
      if (!onCanvas(node) || !shown(node)) { warnings.setCondition(rule, node, null); continue; }
      if (!READ_ONLY_RULES.includes(rule)) continue;
      if (rule === "overflow") judgeOverflow(node);
      else if (rule === "root-overlap") judgeRootOverlap(node);
      else judgeVariantBindingGaps(node);
    }
  } catch (error) {
    // Runs in the host's reply path, where a throw would cost the run its reply.
    warnings.add({ id: null, message: "flcm could not re-check how the canvas ended up, so warnings about it may describe an earlier state: " + describeFailure(error) });
  }
}
