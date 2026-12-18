/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.screenshot — a PNG of a layer or a page, returned beside the run's reply rather than in its
// result: the host takes the PNGs once the run's queue has drained (takeScreenshots) and the server
// shows them as images. The only way flcm takes a picture; get_screenshot runs this verb too.
import {
  MAX_SCREENSHOT_BYTES_PER_RUN,
  MAX_SCREENSHOT_SCALE,
  MAX_SCREENSHOT_SIDE_PX,
  MAX_SCREENSHOTS_PER_RUN,
} from "../protocol.js";
import { sceneFigma as figma, nativeSceneNode } from "./scene-access.js";
import { awaitNative, reportScratchNodeCreated, reportScratchNodeRemoved } from "./host.js";
import { enterOrderedRead } from "./mutation-lock.js";
import { lookUpTarget } from "./target.js";
import { rejectUnknownKeys, showValue } from "./validate.js";
import { FlcmError, errorNodeOf } from "./flcm-error.js";
import type { ScreenshotOptions, ScreenshotTaken, Target } from "./ir.js";

const OPTION_KEYS: ReadonlySet<string> = new Set(["scale", "context", "margin"]);

// How much canvas `context: true` adds around the layer when no margin is given: 10% of its longest
// side, kept between 80 and 160 px, so a small control shows its neighbours and a page-sized frame
// doesn't shrink into the middle of a sea of canvas.
const CONTEXT_MARGIN = { proportion: 0.1, min: 80, max: 160 } as const;

// The run's PNGs, in the order taken. Module state is per run: the preamble is evaluated fresh for each.
const taken: Uint8Array[] = [];
let takenBytes = 0;

/** The host's: the run's PNGs, handed over once, after its queue drained. */
export function takeScreenshots(): Uint8Array[] {
  takenBytes = 0;
  return taken.splice(0);
}

export function screenshot(target: Target, options?: ScreenshotOptions): Promise<ScreenshotTaken> {
  return enterOrderedRead("screenshot", async () => {
    const { scale, context, margin } = readOptions(options);
    if (taken.length >= MAX_SCREENSHOTS_PER_RUN) {
      throw new FlcmError(
        "authoring",
        `a run returns at most ${MAX_SCREENSHOTS_PER_RUN} screenshots, and this would be one more. ` +
          "Take the rest in another call, or frame several layers at once by screenshotting the frame or section they share.",
      );
    }
    const node = await resolveCaptureTarget(target);
    const page = pageOf(node);
    // Under dynamic-page access an export reads the page's layers whether or not anything loaded it.
    await awaitNative("figma.loadAsync", () => page.loadAsync());
    const subject = errorNodeOf(node);
    const area = context ? contextArea(node, margin) : null;
    const bounds = area ?? exportedBounds(node);
    // Scaled down to fit, never refused: an agent asking for a page wants the overview, and a refusal
    // would only send it back with a guessed scale.
    const fitted = Math.min(scale, MAX_SCREENSHOT_SIDE_PX / Math.max(bounds.width, bounds.height));
    let png = await exportPng(area ? { page, area } : node, fitted);
    let size = pngSize(png);
    let used = fitted;
    // The bounds are Figma's estimate of what it exports; correct once by what it actually made.
    if (Math.max(size.width, size.height) > MAX_SCREENSHOT_SIDE_PX) {
      used = fitted * (MAX_SCREENSHOT_SIDE_PX / Math.max(size.width, size.height)) * 0.999;
      png = await exportPng(area ? { page, area } : node, used);
      size = pngSize(png);
    }
    if (takenBytes + png.length > MAX_SCREENSHOT_BYTES_PER_RUN) {
      throw new FlcmError(
        "authoring",
        `this PNG is ${megabytes(png.length)}, and a run's screenshots may total at most ` +
          `${megabytes(MAX_SCREENSHOT_BYTES_PER_RUN)} (${megabytes(takenBytes)} taken already). Use a lower scale, or take it in another call.`,
        { node: subject },
      );
    }
    taken.push(png);
    takenBytes += png.length;
    const result: ScreenshotTaken = { screenshot: taken.length, node: { type: node.type, name: node.name, id: node.id }, width: size.width, height: size.height };
    if (used < scale) {
      result.scale = Number(used.toPrecision(3));
      result.note =
        `Taken at scale ${result.scale}, not ${scale}: a screenshot's longest side is at most ${MAX_SCREENSHOT_SIDE_PX}px. ` +
        "For detail, screenshot a smaller layer inside it.";
    }
    return result;
  });
}

function readOptions(options: ScreenshotOptions | undefined): { scale: number; context: boolean; margin: number | undefined } {
  if (options === undefined) return { scale: 1, context: false, margin: undefined };
  rejectUnknownKeys(options, OPTION_KEYS, "the options", { noun: "option", reference: "recipes" });
  const { scale = 1, context = false, margin } = options;
  if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0 || scale > MAX_SCREENSHOT_SCALE) {
    throw new FlcmError("authoring", `must be greater than 0 and at most ${MAX_SCREENSHOT_SCALE} — got ${showValue(scale)}.`, { path: "scale" });
  }
  if (typeof context !== "boolean") throw new FlcmError("authoring", `must be true or false — got ${showValue(context)}.`, { path: "context" });
  if (margin !== undefined) {
    if (!context) throw new FlcmError("authoring", "only applies with context: true. Add context: true, or drop margin.", { path: "margin" });
    if (typeof margin !== "number" || !Number.isFinite(margin) || margin < 0) {
      throw new FlcmError("authoring", `must be a finite number of pixels, 0 or more — got ${showValue(margin)}.`, { path: "margin" });
    }
  }
  return { scale, context, margin };
}

/**
 * A layer, or a page when the target names one. A lookup by id may name a page, which the shared
 * resolver types as a layer; here a page is a deliberate whole-page capture, so it is typed as one.
 * Nothing else stands in for a missing target: there is no default page.
 */
async function resolveCaptureTarget(target: Target): Promise<SceneNode | PageNode> {
  if (target === undefined || target === null) {
    throw new FlcmError(
      "authoring",
      "needs a target: the layer to capture, as an id, an flcm/key or a handle. For a whole page, pass the page: " +
        "flcm.screenshot((await flcm.page.current()).page).",
    );
  }
  const found = await lookUpTarget(target);
  if ("absentId" in found) {
    throw new FlcmError("authoring", `no live node has the id ${JSON.stringify(found.absentId)}: it may have been deleted. Find it again with flcm.find.`);
  }
  const node = found.node as BaseNode;
  if (node.type === "DOCUMENT") {
    throw new FlcmError("authoring", "the document itself can't be captured. Pass one of its pages, or a layer on one.");
  }
  return node as SceneNode | PageNode;
}

function pageOf(node: SceneNode | PageNode): PageNode {
  let at: BaseNode | null = node;
  while (at && at.type !== "PAGE") at = at.parent;
  if (!at) throw new FlcmError("authoring", "this layer isn't on any page, so there is nothing to capture.", { node: errorNodeOf(node) });
  return at as PageNode;
}

/** The canvas area `context: true` captures: the layer's box with `margin` (or the default) on each side. */
export function contextualBounds(bounds: Rect, margin?: number): Rect {
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) {
    throw new FlcmError("authoring", "this layer has no visible size to frame a context:true screenshot around. Screenshot it without context, or target the frame it sits in.");
  }
  const padding = margin ?? Math.min(CONTEXT_MARGIN.max, Math.max(CONTEXT_MARGIN.min, Math.max(bounds.width, bounds.height) * CONTEXT_MARGIN.proportion));
  const area = { x: bounds.x - padding, y: bounds.y - padding, width: bounds.width + 2 * padding, height: bounds.height + 2 * padding };
  if (!Object.values(area).every(Number.isFinite)) throw new FlcmError("authoring", "is too large: the area to capture around the layer would be unbounded. Use a smaller margin.", { path: "margin" });
  return area;
}

function contextArea(node: SceneNode | PageNode, margin: number | undefined): Rect {
  // The context capture places a temporary slice, a write Dev Mode refuses with a message naming
  // only Figma's setter.
  if (figma.editorType === "dev") {
    throw new FlcmError("figma", "context: true places a temporary slice on the canvas, which Figma refuses in Dev Mode. Screenshot without context, or switch the file back to Design mode.", { path: "context" });
  }
  if (node.type === "PAGE") {
    throw new FlcmError("authoring", "context: true frames a layer among its neighbours, and a page has none around it. Drop context to capture the page.", { path: "context" });
  }
  const box = node.absoluteBoundingBox;
  if (!box) throw new FlcmError("authoring", "context: true needs a layer with a position on the canvas, and this one has none. Screenshot it without context.", { node: errorNodeOf(node) });
  return contextualBounds(box, margin);
}

/** What Figma exports for a node at scale 1: what it renders, shadows and strokes included; for a page, all of its layers. */
function exportedBounds(node: SceneNode | PageNode): Rect {
  const boxes = node.type === "PAGE" ? node.children.filter((child) => child.visible).map(renderedBox) : [renderedBox(node)];
  const drawn = boxes.filter((box): box is Rect => box !== null && box.width > 0 && box.height > 0);
  if (!drawn.length) {
    throw new FlcmError(
      "authoring",
      node.type === "PAGE" ? "this page has nothing on it to capture." : "this layer draws nothing on the canvas (hidden, or no size), so there is nothing to capture.",
      { node: errorNodeOf(node) },
    );
  }
  const left = Math.min(...drawn.map((b) => b.x)), top = Math.min(...drawn.map((b) => b.y));
  const right = Math.max(...drawn.map((b) => b.x + b.width)), bottom = Math.max(...drawn.map((b) => b.y + b.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// No fallback to the bounding box: Figma gives a hidden layer no render bounds, and it exports none of
// it, so counting its box would shrink the fitted scale for pixels the PNG never holds.
function renderedBox(node: SceneNode): Rect | null {
  return "absoluteRenderBounds" in node ? node.absoluteRenderBounds : null;
}

/**
 * Export at `scale`. An area is exported through a temporary slice on the layer's own page, which
 * the person needn't be viewing; the slice is reported as scratch, so it never counts as a Write,
 * and removed whatever happens, a cancelled export included.
 */
async function exportPng(subject: SceneNode | PageNode | { page: PageNode; area: Rect }, scale: number): Promise<Uint8Array> {
  const settings: ExportSettingsImage = { format: "PNG", constraint: { type: "SCALE", value: scale } };
  if (!("area" in subject)) {
    const native = nativeSceneNode(subject);
    if (!("exportAsync" in native)) throw new FlcmError("figma", "Figma can't export this layer as an image. Screenshot the frame it sits in instead.", { node: errorNodeOf(subject) });
    return awaitNative("figma.exportAsync", () => native.exportAsync(settings));
  }
  const { page, area } = subject;
  const slice = nativeSceneNode(figma.createSlice());
  reportScratchNodeCreated(slice.id);
  try {
    nativeSceneNode(page).appendChild(slice);
    slice.name = "Framelink screenshot area (temporary)";
    slice.x = area.x;
    slice.y = area.y;
    slice.resize(area.width, area.height);
    return await awaitNative("figma.exportAsync", () => slice.exportAsync(settings));
  } finally {
    // A remove that throws skips the report: the slice is still there, so its events still meter.
    if (!slice.removed) slice.remove();
    reportScratchNodeRemoved(slice.id);
  }
}

/** A PNG's pixel size, from its IHDR chunk: width and height are the first two big-endian words after the 16-byte signature and chunk header. */
function pngSize(png: Uint8Array): { width: number; height: number } {
  const word = (at: number) => ((png[at] << 24) | (png[at + 1] << 16) | (png[at + 2] << 8) | png[at + 3]) >>> 0;
  return { width: word(16), height: word(20) };
}

function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

