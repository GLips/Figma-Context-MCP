import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import type { SimplifiedDesign } from "@framelink/core";
import { parseRestResponse } from "~/adapters/rest/response.js";
import { GOLDEN_FIXTURES } from "./goldens/fixtures.js";
import { expectedPath } from "./goldens/harness.js";
import { PARITY_CASES } from "./parity/cases.js";
import {
  compressed,
  fixtureExportSource,
  PARITY_PRODUCERS,
  sceneRootsOf,
  type ParityCase,
} from "./parity/producers.js";
import { readSceneDesign, type SceneExportSource } from "@framelink/plugin/scene-read";
import { loadSnapshot } from "./parity/snapshots-io.js";
import { parityView } from "./parity/shared-subset.js";
import { loadSceneTokenIds } from "./parity/scenes-io.js";
import { sceneNodeToSnapshot } from "@framelink/plugin/node-to-snapshot";
import { diffSnapshots, SNAPSHOT_DIVERGENCES } from "./parity/snapshot-diff.js";

/**
 * REST↔plugin parity harness — "one output, two producers".
 *
 * Every producer must reduce every case to the SAME shared view (parityView), and
 * that view must equal the golden's — so the canonical output can't fork between
 * the REST and plugin producers. Three parity producers run: `rest` and `scene`,
 * each its producer's composed read (`readRestDesign`, `readSceneDesign`) so
 * targeted placement and off-tree definitions are gated too, plus `snapshot`,
 * which feeds the committed decode straight to core to localize a failure.
 *
 * The strict byte-exact golden regression gate is separate (goldens.test.ts) —
 * this harness deliberately compares the SHARED SUBSET (via parityView) so a
 * producer's legitimate incidental differences and plugin-only enrichments
 * don't read as parity failures.
 */
describe("parity harness", () => {
  // The committed snapshot fixtures must stay faithful to what the REST adapter
  // actually decodes. `toEqual` (not
  // `toStrictEqual`) so the JSON round-trip's dropped `undefined` fields — absent
  // in the committed file, present-but-undefined in a live decode — don't matter.
  describe("committed snapshots stay faithful to the REST decode", () => {
    for (const fixture of GOLDEN_FIXTURES.filter(({ nodeId }) => nodeId === undefined)) {
      it(`snapshot matches the live decode for "${fixture.name}"`, () => {
        const fresh = parseRestResponse(fixture.response).snapshots;
        expect(loadSnapshot(fixture.name)).toEqual(fresh);
      });
    }
  });

  // One layer down: the two adapters' decodes, before the core can flatten a difference away.
  describe("adapters decode to the same snapshots, up to named divergences", () => {
    const exercised = new Set<string>();
    for (const parityCase of PARITY_CASES) {
      it(`REST and scene decode "${parityCase.name}" alike`, async () => {
        const rest = parseRestResponse(parityCase.rest, parityCase.nodeId).snapshots;
        const scene = await Promise.all(
          sceneRootsOf(parityCase).map(({ node, parent }) =>
            sceneNodeToSnapshot(node, parityCase.scene.resolveToken, { parent }),
          ),
        );
        const differences = diffSnapshots(rest, scene);
        for (const { allowedBy } of differences) if (allowedBy) exercised.add(allowedBy);
        expect(differences.filter(({ allowedBy }) => !allowedBy)).toEqual([]);
      });
    }
    it("names no divergence the cases never show", () => {
      expect(Object.keys(SNAPSHOT_DIVERGENCES).filter((name) => !exercised.has(name))).toEqual([]);
    });
  });

  describe("producers agree over the shared subset", () => {
    for (const parityCase of PARITY_CASES) {
      it(`all producers reduce to the golden for "${parityCase.name}"`, async () => {
        const golden = JSON.parse(
          readFileSync(expectedPath(parityCase.name), "utf8"),
        ) as SimplifiedDesign;
        const tokenIds = loadSceneTokenIds(parityCase.name);
        const target = parityView(golden, tokenIds);

        for (const producer of PARITY_PRODUCERS) {
          const design = await producer.produce(parityCase);
          if (!design) continue;
          expect(parityView(design, tokenIds), `producer "${producer.id}"`).toEqual(target);
        }
      });
    }
  });

  // The export producers above meet the golden only over the shared subset. A full read taking subtrees
  // from Figma's export must give the walk's read, and take the same nodes, so a change under it still
  // warns. The scene fixtures leave out defaults live Figma states, so a field only the export states
  // in a node's source is no difference, and nor is the size of a cut that holds one.
  describe("a full read from Figma's export reads as the walk does", () => {
    const readCase = async (parityCase: ParityCase, exportSource?: SceneExportSource) => {
      const visited = new Set<string>();
      const full = await readSceneDesign(sceneRootsOf(parityCase), {
        resolveToken: parityCase.scene.resolveToken,
        annotationCategories: new Map(),
        visited,
        exportSource,
      });
      const fields: Record<string, unknown> = {};
      const flatten = (value: unknown, path: string) => {
        if (value && typeof value === "object") {
          for (const [key, item] of Object.entries(value)) flatten(item, `${path}.${key}`);
        } else if (value !== undefined) {
          // Float noise from solving boxes is below what any output prints.
          fields[path] = typeof value === "number" ? Math.round(value * 1000) / 1000 : value;
        }
      };
      flatten(JSON.parse(JSON.stringify(compressed(full))), "");
      return { fields, visited: [...visited].sort() };
    };
    for (const parityCase of PARITY_CASES.filter(({ depth }) => depth === undefined)) {
      it(`"${parityCase.name}" reads alike, exported whole, split, or refused`, async () => {
        const walk = await readCase(parityCase);
        const whole = fixtureExportSource(parityCase, { layerCap: Infinity, minLayers: 0 });
        const refused: SceneExportSource = {
          ...whole,
          exportSubtree: () => Promise.reject(new Error("Figma refused the export")),
        };
        for (const [label, source] of [
          ["whole", whole],
          ["split", fixtureExportSource(parityCase, { layerCap: 2, minLayers: 0 })],
          ["refused", refused],
        ] as const) {
          const exported = await readCase(parityCase, source);
          const differing = [
            ...new Set([...Object.keys(walk.fields), ...Object.keys(exported.fields)]),
          ].filter(
            (path) =>
              walk.fields[path] !== exported.fields[path] &&
              !path.endsWith(".elided.children") &&
              !(path.includes(".readOnlySource.") && !(path in walk.fields)),
          );
          expect(
            differing.map(
              (path) =>
                `${path}: walk ${String(walk.fields[path])}, export ${String(exported.fields[path])}`,
            ),
            label,
          ).toEqual([]);
          expect(exported.visited, label).toEqual(walk.visited);
        }
      });
    }
  });
});
