/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * A full read's fast path: subtrees read from Figma's own export (`JSON_REST_V1`) instead of node by
 * node. Reading ~34 fields on each of a page's 40,000 layers costs seconds in host calls; one export
 * of the same layers costs about 40 µs each. The walk stays the reference, and an exported subtree
 * must read exactly as the walk would have read it (exported-snapshot.ts, then the patches here).
 *
 * The read counts its layers first and plans from the counts: every container over the cap is
 * walked, reading its own fields as the walk always has, and every other subtree is exported whole.
 * Never export to find a size: an oversized export holds Figma's thread for its whole length.
 *
 * What the export lacks or states differently is patched from the live nodes, found once per subtree:
 * text runs, vector paths, an instance's main component and overrides, a section's corners, and the
 * placement Figma can't solve for a half-turned layer. Token names come from the read's resolver,
 * as the walk's do.
 */
import type { NodeSnapshot, SnapshotStyleSlot, SnapshotTokenRef } from "@framelink/core/snapshot";
import { restExportToSnapshot, type RestExport } from "@framelink/rest-decode";
import { finishWorkPaced, pausesDue, type PausableWork, type ThreadPacer } from "../thread-pacer.js";
import { decodeAnnotations, type SceneAnnotation } from "./annotations.js";
import { sceneShapedSnapshot } from "./exported-snapshot.js";
import {
  decodePerCornerRadii,
  decodeSceneText,
  decodeStyleSlots,
  decodeScenePaints,
  decodeVariableModes,
  mainComponentOf,
  mainComponentRef,
  nameVariables,
  namedRef,
  ownOriginIn,
  sceneOwnPlacement,
  styleSlotIds,
  variableRefsOf,
  type MainComponentSink,
  type SceneNodeLike,
  type SceneParentSpace,
  type SceneSubtreeAcquirer,
  type SceneTokenResolver,
} from "./node-to-snapshot.js";
import { readSceneFieldsOf, sceneTypeDeclares, type SceneFieldName } from "./scene-fields.js";
import type { SceneReadTimings } from "./read-phases.js";

/**
 * The most layers one export may hold. Measured live (fig-204): a 1,577-layer section took 106 ms,
 * and under this cap no export of the Website page took over 16 ms.
 */
const EXPORT_LAYER_CAP = 1000;

/** A read of fewer layers keeps the node-by-node walk: it is quick enough, and needs no patching. */
const EXPORT_READ_MIN_LAYERS = 200;

/** A read root's layers, listed below scene access: a count reads only child lists and a few ids. */
export interface SceneLayerTree<L> {
  readonly root: L;
  children(layer: L): ReadonlyArray<L> | undefined;
  id(layer: L): string;
}

/** How big an export may get, and how small a read stays a walk. */
export interface SceneExportLimits {
  layerCap: number;
  minLayers: number;
}

const MEASURED_EXPORT_LIMITS: SceneExportLimits = { layerCap: EXPORT_LAYER_CAP, minLayers: EXPORT_READ_MIN_LAYERS };

/** What a full read asks of Figma to read subtrees from their export. */
export interface SceneExportSource {
  /** Smaller limits, for fixtures too small to export under the measured ones. */
  limits?: SceneExportLimits;
  layers(root: SceneNodeLike): SceneLayerTree<unknown>;
  /** Figma's `JSON_REST_V1` export of the subtree. */
  exportSubtree(node: SceneNodeLike): Promise<RestExport>;
  /** The node's live descendants of these types, in document order. */
  descendantsOfTypes(node: SceneNodeLike, types: readonly string[]): ReadonlyArray<SceneNodeLike>;
  /**
   * The ids of the node and its descendants whose transform mirrors them: the node by its page
   * transform, which carries every ancestor's mirror, each descendant by its own.
   */
  mirroredLayerIds(node: SceneNodeLike): ReadonlySet<string>;
  nodeById(id: string): Promise<SceneNodeLike | null>;
}

/** The containers a full read walks itself, each too big to export whole; every other subtree is exported. */
export interface SceneExportPlan {
  walked: ReadonlySet<string>;
}

/** Count every root's layers, then plan; undefined when the read is too small to export at all. */
export async function planSceneExport(
  trees: readonly SceneLayerTree<unknown>[],
  pace: ThreadPacer | undefined,
  { layerCap, minLayers }: SceneExportLimits = MEASURED_EXPORT_LIMITS,
): Promise<SceneExportPlan | undefined> {
  const sizes = new Map<unknown, number>();
  let total = 0;
  for (const tree of trees) total += await finishWorkPaced(countLayers(tree, tree.root, sizes, pace));
  if (total < minLayers) return undefined;
  const walked = new Set<string>();
  for (const tree of trees) {
    const descend = (layer: unknown): void => {
      const children = (sizes.get(layer) ?? 0) > layerCap ? tree.children(layer) : undefined;
      if (!children?.length) return;
      walked.add(tree.id(layer));
      children.forEach(descend);
    };
    descend(tree.root);
  }
  return { walked };
}

function* countLayers(
  tree: SceneLayerTree<unknown>,
  layer: unknown,
  sizes: Map<unknown, number>,
  pace: ThreadPacer | undefined,
): PausableWork<number> {
  if (pace?.due()) yield* pausesDue(pace);
  let size = 1;
  for (const child of tree.children(layer) ?? []) size += yield* countLayers(tree, child, sizes, pace);
  sizes.set(layer, size);
  return size;
}

/** One full read's shared state for its exported subtrees. */
export interface SceneExportReadOptions {
  plan: SceneExportPlan;
  source: SceneExportSource;
  resolveToken: SceneTokenResolver;
  annotationCategories: ReadonlyMap<string, string>;
  mainComponents?: MainComponentSink;
  pace?: ThreadPacer;
  visited?: Set<string>;
  timings?: SceneReadTimings;
}

/**
 * The walk's acquirer for one full read: it takes every node the plan doesn't walk. Subtrees are read
 * one at a time, though the walk asks for siblings together: each export holds the thread anyway, and
 * one at a time only one raw export is alive and each phase's time is its own.
 */
export function exportedSubtreeAcquirer(read: SceneExportReadOptions): SceneSubtreeAcquirer {
  const styles = new Map<string, Promise<SnapshotTokenRef | undefined>>();
  let previous: Promise<unknown> = Promise.resolve();
  return (node, name, parentSpace) => {
    if (read.plan.walked.has(node.id)) return undefined;
    const reading = previous.then(() => readExportedSubtree(node, name, parentSpace, read, styles));
    previous = reading.catch(() => undefined);
    return reading;
  };
}

/** The raw export's fields read here, which the shared decoder doesn't carry. */
interface ExportedLayer {
  readonly id: string;
  readonly children?: readonly ExportedLayer[];
  readonly annotations?: readonly SceneAnnotation[];
  readonly explicitVariableModes?: { readonly [collectionId: string]: string };
}

// Types a live read still patches: text runs, vector paths, an instance's main component and
// overrides, a section's corners. Figma's findAllWithCriteria refuses TEXT_PATH, so a text path,
// rare, is looked up by its id.
const PATCHED_TYPES = ["TEXT", "VECTOR", "HIGHLIGHT", "INSTANCE", "SECTION"];
const PATCHED_BY_ID_TYPES = ["TEXT_PATH"];
const TEXT_FIELDS: SceneFieldName[] = [
  "characters", "textAlignHorizontal", "textAlignVertical", "textTruncation", "maxLines", "fills",
  "fillStyleId", "strokeStyleId", "textStyleId", "effectStyleId",
];
const STYLE_SLOT_FIELDS: Record<SnapshotStyleSlot, SceneFieldName> = {
  fill: "fillStyleId",
  stroke: "strokeStyleId",
  text: "textStyleId",
  effect: "effectStyleId",
  grid: "gridStyleId",
};

async function readExportedSubtree(
  node: SceneNodeLike,
  name: string,
  parentSpace: SceneParentSpace,
  read: SceneExportReadOptions,
  styles: Map<string, Promise<SnapshotTokenRef | undefined>>,
): Promise<NodeSnapshot | undefined> {
  const { source, pace, timings } = read;
  for (let pause = pace?.due(); pause; pause = pace?.due()) await pause;
  let startedAt = Date.now();
  let exported: RestExport;
  try {
    exported = await source.exportSubtree(node);
  } catch {
    // Figma refused to export this subtree; the walk reads anything the export can't.
    return undefined;
  } finally {
    if (timings) timings.exportMs += Date.now() - startedAt;
  }

  startedAt = Date.now();
  const type = exported.document.type === "CANVAS" ? "PAGE" : exported.document.type;
  const own = readSceneFieldsOf(node, type, parentSpace.childLayout, [
    "x", "y", "width", "height", "rotation", "componentPropertyReferences",
  ]);
  // The export states the root's rotation against its container; its descendants' boxes are solved
  // on the page, so the decode needs the page rotation of that container.
  const { absoluteTransform } = node;
  const containerPageRotation = absoluteTransform ? rotationOf(absoluteTransform) - (own.rotation ?? 0) : 0;
  const decoded = restExportToSnapshot(exported, { containerPageRotation });
  const snapshot = sceneShapedSnapshot(decoded, {
    layout: parentSpace.childLayout,
    // A component's references are stated whatever contains it; nothing contains one but a page or a frame.
    underComponent: type !== "COMPONENT" && own.componentPropertyReferences != null,
  });
  if (timings) timings.decodeMs += Date.now() - startedAt;

  startedAt = Date.now();
  // The root's placement is stated against the walked parent, which the export can't see.
  const { width, height } = own;
  Object.assign(snapshot, { name });
  setField(snapshot, "ownSize", typeof width === "number" && typeof height === "number" ? { width, height } : undefined);
  setField(snapshot, "ownOrigin", ownOriginIn(own, parentSpace));
  setField(snapshot, "rotation", (own.rotation ?? 0) - parentSpace.rotation || undefined);
  setField(snapshot, "componentPropertyReferences", own.componentPropertyReferences ?? undefined);

  const layers: [NodeSnapshot, ExportedLayer, NodeSnapshot | undefined][] = [];
  const gather = (layer: NodeSnapshot, raw: ExportedLayer, parent: NodeSnapshot | undefined): void => {
    layers.push([layer, raw, parent]);
    layer.children?.forEach((child, index) => gather(child, raw.children![index], layer));
  };
  gather(snapshot, exported.document as unknown as ExportedLayer, undefined);

  // A live read can find a layer Figma lists but can't read, which the walk leaves out and reports;
  // so a subtree whose live reads fail is handed back to the walk. Pauses stay outside, so a cancel
  // still ends the read at its next one.
  const taken: string[] = [];
  const handBack = (): undefined => {
    for (const id of taken) read.visited?.delete(id);
    if (timings) timings.patchMs += Date.now() - startedAt;
    return undefined;
  };
  let patch: LayerPatch;
  try {
    patch = livePatchOf(node, snapshot, source);
  } catch {
    return handBack();
  }
  for (const [layer, raw, parent] of layers) {
    for (let pause = pace?.due(); pause; pause = pace?.due()) await pause;
    read.visited?.add(layer.id);
    taken.push(layer.id);
    try {
      await patchExportedLayer(layer, raw, parent, patch, read, styles);
    } catch {
      return handBack();
    }
  }
  if (timings) timings.patchMs += Date.now() - startedAt;
  return snapshot;
}

/** The live layers an exported subtree is patched from, found once per subtree. */
interface LayerPatch {
  live: Map<string, SceneNodeLike>;
  // The export states no transform, so a box can't show a mirror: a mirrored layer, and every layer
  // below it, is placed live.
  mirrored: Set<string>;
}

function livePatchOf(node: SceneNodeLike, snapshot: NodeSnapshot, source: SceneExportSource): LayerPatch {
  const live = new Map<string, SceneNodeLike>([[snapshot.id, node]]);
  if (snapshot.children?.length) {
    for (const descendant of source.descendantsOfTypes(node, PATCHED_TYPES)) live.set(descendant.id, descendant);
  }
  return { live, mirrored: new Set(source.mirroredLayerIds(node)) };
}

async function patchExportedLayer(
  layer: NodeSnapshot,
  raw: ExportedLayer,
  parent: NodeSnapshot | undefined,
  { live, mirrored }: LayerPatch,
  read: SceneExportReadOptions,
  styles: Map<string, Promise<SnapshotTokenRef | undefined>>,
): Promise<void> {
  const { source } = read;
  const liveLayer =
    live.get(layer.id) ??
    (PATCHED_BY_ID_TYPES.includes(layer.type) ? ((await source.nodeById(layer.id)) ?? undefined) : undefined);
  const stylesRead = liveLayer ? await patchLiveLayer(layer, liveLayer, read) : false;
  if (parent && mirrored.has(parent.id)) mirrored.add(layer.id);
  const unplaced = layer.ownOrigin === undefined || layer.ownSize === undefined;
  if (parent && (unplaced || mirrored.has(layer.id)) && sceneTypeDeclares(layer.type, "x")) {
    await placeLayerLive(layer, parent, source);
  }
  if (hasImagePaint(layer.fills) || hasImagePaint(layer.strokes)) await readPaintsLive(layer, liveLayer, source);
  // The export spells an annotation by an HTML-escaped label alone, with no category: read it live.
  if (raw.annotations?.length && sceneTypeDeclares(layer.type, "annotations")) {
    const node = liveLayer ?? (await source.nodeById(layer.id));
    const { annotations } = node ? readSceneFieldsOf(node, layer.type, "free", ["annotations"]) : {};
    setField(layer, "annotations", decodeAnnotations(annotations, read.annotationCategories));
  }
  const modes = raw.explicitVariableModes;
  if (layer.type !== "PAGE" && modes && Object.keys(modes).length) {
    layer.variableModes = await decodeVariableModes(modes, read.resolveToken);
  }
  if (layer.styles && !stylesRead) await nameStyles(layer, read, styles);
  const variables = variableRefsOf(layer);
  if (variables.length) await nameVariables(variables, read.resolveToken);
}

/**
 * What only the live layer states. True when its style slots were read here too, as a text layer's
 * are: a text style can be mixed across runs, and then the walk names no text style at all.
 */
async function patchLiveLayer(layer: NodeSnapshot, node: SceneNodeLike, read: SceneExportReadOptions): Promise<boolean> {
  switch (layer.type) {
    case "TEXT": {
      const fields = readSceneFieldsOf(node, "TEXT", "free", TEXT_FIELDS);
      const text = decodeSceneText(node, fields);
      layer.text = text;
      // Per-run fills: the walk falls back to the first run's, as REST's node fills do not.
      if (typeof fields.fills === "symbol") setField(layer, "fills", text.style.fills);
      const ids = styleSlotIds(fields);
      setField(layer, "styles", ids.length ? await decodeStyleSlots(ids, read.resolveToken) : undefined);
      return true;
    }
    case "VECTOR":
    case "TEXT_PATH":
    case "HIGHLIGHT":
      setField(layer, "vectorPaths", node.vectorPaths?.map((path) => ({ data: path.data, windingRule: path.windingRule })));
      return false;
    case "INSTANCE": {
      const main = await mainComponentOf(node);
      if (main && read.mainComponents && !read.mainComponents.has(main.id)) read.mainComponents.set(main.id, main);
      setField(layer, "componentId", main?.id);
      setField(layer, "mainComponent", mainComponentRef(main));
      const overrides = node.overrides;
      setField(
        layer,
        "overrides",
        overrides?.length ? overrides.map((entry) => ({ id: entry.id, fields: [...entry.overriddenFields] })) : undefined,
      );
      return false;
    }
    case "SECTION": {
      // The export leaves out a section's corner radius.
      const { cornerRadius } = readSceneFieldsOf(node, "SECTION", "free", ["cornerRadius"]);
      const mixed = typeof cornerRadius === "symbol";
      setField(layer, "cornerRadius", typeof cornerRadius === "number" ? cornerRadius : undefined);
      setField(layer, "rectangleCornerRadii", mixed ? decodePerCornerRadii(node) : undefined);
      return false;
    }
    default:
      return false;
  }
}

/**
 * A placement a box can't solve: a half-turned layer's (Figma states a horizontal flip as a
 * half-turn too), one turned near 45° (its box fits many sizes), and a mirrored one's. Read live,
 * with its parent, as the walk reads them.
 */
async function placeLayerLive(layer: NodeSnapshot, parent: NodeSnapshot, source: SceneExportSource): Promise<void> {
  const [node, parentNode] = await Promise.all([source.nodeById(layer.id), source.nodeById(parent.id)]);
  if (!node || !parentNode) return;
  const { ownOrigin, rotation } = sceneOwnPlacement(node, parentNode);
  const { width, height } = readSceneFieldsOf(node, layer.type, "free", ["width", "height"]);
  setField(layer, "ownOrigin", ownOrigin);
  setField(layer, "rotation", rotation);
  setField(layer, "ownSize", typeof width === "number" && typeof height === "number" ? { width, height } : undefined);
}

const hasImagePaint = (paints: NodeSnapshot["fills"]): boolean => !!paints?.some((paint) => paint.type === "IMAGE");

/**
 * The export spells a video paint as an image of its poster frame, where the walk reads an image naming
 * the clip (videoRef); so a layer showing an image has its paints read live. A text's mixed fills were read with its runs.
 */
async function readPaintsLive(layer: NodeSnapshot, liveLayer: SceneNodeLike | undefined, source: SceneExportSource): Promise<void> {
  const node = liveLayer ?? (await source.nodeById(layer.id));
  if (!node) return;
  const { fills, strokes } = readSceneFieldsOf(node, layer.type, "free", ["fills", "strokes"]);
  if (typeof fills !== "symbol") setField(layer, "fills", decodeScenePaints(fills));
  setField(layer, "strokes", decodeScenePaints(strokes));
}

/**
 * Name each style slot as the walk does, through the read's resolver. The export knows a style by its
 * key, and the plugin by an id that, for a library style, names the library's node; so the id is read
 * once per style off one live layer using it.
 */
async function nameStyles(
  layer: NodeSnapshot,
  read: SceneExportReadOptions,
  styles: Map<string, Promise<SnapshotTokenRef | undefined>>,
): Promise<void> {
  const slots = layer.styles!;
  for (const slot of Object.keys(slots) as SnapshotStyleSlot[]) {
    const exported = slots[slot]!;
    let named = styles.get(exported.id);
    if (!named) {
      named = (async () => {
        const node = await read.source.nodeById(layer.id);
        const styleId = node?.[STYLE_SLOT_FIELDS[slot]];
        if (typeof styleId !== "string" || !styleId) return undefined;
        const style = await read.resolveToken("style", styleId);
        return style?.name ? namedRef(style.key || styleId, style) : undefined;
      })();
      styles.set(exported.id, named);
    }
    const ref = await named;
    if (ref) slots[slot] = { ...ref };
  }
}

/** A transform's rotation in counterclockwise degrees, as the plugin states `rotation`. */
function rotationOf(transform: NonNullable<SceneNodeLike["absoluteTransform"]>): number {
  return (Math.atan2(-transform[1][0], transform[0][0]) * 180) / Math.PI;
}

/** Set a field, or remove it: a snapshot never carries an absent field as `undefined`. */
function setField<K extends keyof NodeSnapshot>(snapshot: NodeSnapshot, field: K, value: NodeSnapshot[K] | undefined): void {
  if (value === undefined) delete snapshot[field];
  else snapshot[field] = value;
}
