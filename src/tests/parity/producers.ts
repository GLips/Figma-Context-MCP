import type { GetFileResponse, GetFileNodesResponse, Node as RestNode } from "@figma/rest-api-spec";
import type { RestExport } from "@framelink/rest-decode";
import type { SceneNodeLike } from "@framelink/plugin/node-to-snapshot";
import {
  readSceneDesign,
  type SceneExportLimits,
  type SceneExportSource,
  type SceneReadRoot,
} from "@framelink/plugin/scene-read";
import type { NodeSnapshot } from "@framelink/core/snapshot";
import type { SimplifiedDesign, SimplifyResult } from "@framelink/core";
import { simplify, project } from "@framelink/core";
import { compressDesign } from "@framelink/core/compress";
import { readRestFixture } from "../read-rest-fixture.js";
import type { LoadedScene } from "./scenes-io.js";

/**
 * One case in the parity harness: a shared golden and the per-producer inputs
 * that must all reduce to it. `rest` is the REST wire response; `snapshot` is the
 * committed `NodeSnapshot[]` the REST adapter decodes it to (see snapshots/), for
 * a whole-file read only; `scene` is the plugin-native fixture (roots + its token
 * resolver) fed through the plugin's composed read (see scenes-io.ts).
 */
export interface ParityCase {
  /** Golden basename in ../goldens/expected and the snapshots/ fixture name. */
  name: string;
  rest: GetFileResponse | GetFileNodesResponse;
  /** A targeted read of this node; a whole-file read without one. */
  nodeId?: string;
  /** Levels of children the read keeps below its roots; all of them without one. */
  depth?: number;
  snapshot?: NodeSnapshot[];
  scene: LoadedScene;
}

/**
 * A producer turns a case into a `SimplifiedDesign` via the ONE shared core. The
 * only thing that varies between producers is how the `NodeSnapshot`s reach the
 * core; everything downstream is identical, which is the whole point of the
 * harness. `undefined`: the producer can't model this case.
 */
export interface ParityProducer {
  id: string;
  produce(parityCase: ParityCase): Promise<SimplifiedDesign | undefined>;
}

/** The wire form both producers egress: compressed projection of a full simplify result. */
function compressed(full: SimplifyResult): SimplifiedDesign {
  const { nodes, styles, templates, components } = compressDesign(project(full));
  // `name` is scoped out of the parity view — no source name in a snapshot.
  return { name: "", nodes, components, styles, templates };
}

/**
 * REST producer — the shipped path: `readRestDesign`, the same composed read
 * get_figma_data runs, with Figma served from the recorded response (a targeted
 * read ids-filtered, supplementary fetches answered from the same file). It is
 * independently gated byte-exact against the goldens by goldens.test.ts.
 */
const restProducer: ParityProducer = {
  id: "rest",
  produce: ({ rest, nodeId, depth }) => readRestFixture(rest, { nodeId, depth }),
};

/**
 * Snapshot producer — feeds the committed plan-neutral `NodeSnapshot[]` straight
 * into the same core. It proves the core turns a neutral snapshot into the
 * shared output independent of any adapter, so a `scene` failure localizes to
 * the adapter's decode rather than the core. A targeted case has no committed
 * snapshot: its placement and definitions are the composed reads' to assemble.
 */
const snapshotProducer: ParityProducer = {
  id: "snapshot",
  produce: async ({ snapshot }) => snapshot && compressed(await simplify(snapshot)),
};

/**
 * Scene producer — the plugin path proper: `readSceneDesign`, the composed read
 * the flcm read verbs run, over the plugin-native fixture. Its token resolver
 * reads the fixture's styles and variables tables, standing in for
 * `figma.getStyleByIdAsync` and `figma.variables.getVariableByIdAsync`.
 */
const sceneProducer: ParityProducer = {
  id: "scene",
  produce: async (parityCase) => {
    const full = await readSceneDesign(sceneRootsOf(parityCase), {
      resolveToken: parityCase.scene.resolveToken,
      annotationCategories: new Map(),
      depth: parityCase.depth,
    });
    return compressed(full);
  },
};

/**
 * Export producers — the plugin's full read taking subtrees from Figma's export, which the case's
 * REST response stands in for (Figma's `JSON_REST_V1` is the REST shape). One exports every root
 * whole; the other caps exports at two layers, so walked containers and exported subtrees meet in
 * one tree, as on a big page. Patches read the scene fixture as the live read reads Figma.
 */
function exportProducer(id: string, limits: SceneExportLimits): ParityProducer {
  return {
    id,
    produce: async (parityCase) => {
      if (parityCase.depth !== undefined) return undefined;
      const full = await readSceneDesign(sceneRootsOf(parityCase), {
        resolveToken: parityCase.scene.resolveToken,
        annotationCategories: new Map(),
        exportSource: fixtureExportSource(parityCase, limits),
      });
      return compressed(full);
    },
  };
}

function fixtureExportSource(
  { rest, scene }: ParityCase,
  limits: SceneExportLimits,
): SceneExportSource {
  const envelopes: Omit<RestExport, "document">[] = [];
  const restNodes = new Map<string, [RestNode, Omit<RestExport, "document">]>();
  const index = (node: RestNode, envelope: Omit<RestExport, "document">) => {
    restNodes.set(node.id, [node, envelope]);
    if ("children" in node) node.children.forEach((child) => index(child, envelope));
  };
  if ("document" in rest) {
    const envelope = {
      styles: rest.styles,
      components: rest.components,
      componentSets: rest.componentSets,
    };
    envelopes.push(envelope);
    index(rest.document, envelope);
  } else {
    for (const entry of Object.values(rest.nodes)) {
      if (!entry) continue;
      const envelope = {
        styles: entry.styles,
        components: entry.components,
        componentSets: entry.componentSets,
      };
      index(entry.document, envelope);
    }
  }
  const descendants = (node: SceneNodeLike): SceneNodeLike[] =>
    (node.children ?? []).flatMap((child) => [child, ...descendants(child)]);
  return {
    limits,
    layers: (root) => ({
      root,
      children: (layer) => (layer as SceneNodeLike).children,
      id: (layer) => (layer as SceneNodeLike).id,
    }),
    exportSubtree: async (node) => {
      const found = restNodes.get(node.id);
      if (!found) throw new Error(`The REST fixture has no node ${node.id}.`);
      return { document: found[0], ...found[1] };
    },
    descendantsOfTypes: (node, types) =>
      descendants(node).filter((layer) => types.includes(layer.type)),
    // The fixtures state no transforms, so none mirrors.
    mirroredLayerIds: () => new Set(),
    nodeById: async (id) => findScene(scene.roots, id) ?? null,
  };
}

/** What the plugin reads for a case: the targeted node under its live parent, or every root. */
export function sceneRootsOf({ scene, nodeId }: ParityCase): SceneReadRoot[] {
  if (nodeId === undefined) return scene.roots.map((node) => ({ node }));
  const target = findScene(scene.roots, nodeId);
  if (!target) throw new Error(`Scene has no node ${nodeId}.`);
  // Revived fixtures carry the live parent (scenes-io.ts).
  return [{ node: target, parent: (target.parent as SceneNodeLike | null) ?? undefined }];
}

function findScene(nodes: readonly SceneNodeLike[], id: string): SceneNodeLike | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findScene(node.children ?? [], id);
    if (found) return found;
  }
  return undefined;
}

/** The registered producers; the harness fans over whatever is here. */
export const PARITY_PRODUCERS: ParityProducer[] = [
  restProducer,
  snapshotProducer,
  sceneProducer,
  exportProducer("export-whole", { layerCap: Infinity, minLayers: 0 }),
  exportProducer("export-split", { layerCap: 2, minLayers: 0 }),
];
