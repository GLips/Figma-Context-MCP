/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE (fig-204): the questions fig-202 left open before the chunked export can be built.
// - sizing: what it costs to count a subtree's layers before exporting it, by a paced walk down
//   `children` and by one `findAllWithCriteria` per top-level child.
// - chunks: whether sizing first and splitting until each piece holds at most BUDGET layers keeps
//   every export under ~100 ms on Website, wide containers of small children included, and what
//   one export call costs on its own.
// - rotation: which sign is right, from the plugin's `rotation` and `relativeTransform` beside the
//   export's `rotation` for the same nodes.
// - tokens: the cost of naming every variable and style the page binds, run first so Figma's caches
//   are as cold as a fresh plugin's.
//
// Runbook: open the plugin in the "Framelink" file, then
//   FIGMA_DOCUMENT=<id> pnpm tsx scripts/probes/export-acquire.ts [scenario…]
// Read-only: it creates nothing.

import { mkdirSync, writeFileSync } from "node:fs";
import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

const OUT_DIR = process.env.OUT_DIR ?? "/tmp/fig204";
const WEBSITE = "40:6";
const BUDGET = Number(process.env.BUDGET ?? 2000);

const PRELUDE = `
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
// Work this long between pauses, as the read's pacer does while Figma shows.
function pacer() {
  let resumed = Date.now(), longest = 0, pausedMs = 0, pauses = 0;
  return {
    async due() {
      const worked = Date.now() - resumed;
      if (worked < 100) return;
      longest = Math.max(longest, worked);
      const at = Date.now(); await pause(); pausedMs += Date.now() - at; pauses++; resumed = Date.now();
    },
    stats() { return { longestStretchMs: Math.max(longest, Date.now() - resumed), pausedMs, pauses }; },
  };
}
async function pageById(id) {
  const page = await figma.getNodeByIdAsync(id);
  if (!page || page.type !== "PAGE") throw new Error("no page " + id);
  await page.loadAsync();
  return page;
}
// Layers under and including each node, by a paced walk down children. Returns the root's count.
async function countLayers(root, sizes, pace) {
  const walk = async (node) => {
    await pace.due();
    const children = "children" in node ? node.children : undefined;
    let size = 1;
    if (children) for (const child of children) size += await walk(child);
    sizes.set(node, size);
    return size;
  };
  return walk(root);
}
`;

type Scenario = (probe: LiveProbe) => Promise<void>;

async function run(probe: LiveProbe, label: string, body: string): Promise<void> {
  const started = Date.now();
  const reply = await probe.execute(`${PRELUDE}\n${body}`);
  if (reply.errors) probe.fail(`${label}: ${reply.errors}`);
  const result = reply.result as Record<string, unknown>;
  writeFileSync(`${OUT_DIR}/${label}.json`, JSON.stringify(result, null, 2));
  const text = JSON.stringify(result);
  probe.log(
    `${label} (${Date.now() - started} ms round trip): ${text.length > 4000 ? `${text.slice(0, 4000)}…` : text}`,
  );
}

const tokens: Scenario = (probe) =>
  run(
    probe,
    "tokens",
    `
const page = await pageById(${JSON.stringify(WEBSITE)});
const ids = { variables: new Set(), styles: new Set() };
const visit = (n) => {
  const walk = (v) => { if (!v || typeof v !== "object") return; if (v.type === "VARIABLE_ALIAS" && v.id) ids.variables.add(v.id); for (const x of Object.values(v)) walk(x); };
  walk(n.boundVariables); walk(n.fills); walk(n.strokes); walk(n.effects); walk(n.style); walk(n.styleOverrideTable);
  for (const id of Object.values(n.styles ?? {})) ids.styles.add(id);
  for (const c of n.children ?? []) visit(c);
};
const exported = await page.exportAsync({ format: "JSON_REST_V1" });
visit(exported.document);
// The export's style ids are REST's; the plugin names a style by the id on the node, so look up by key too.
const styleKeys = Object.keys(exported.styles ?? {});
let started = Date.now();
const collections = new Set(); let missing = 0;
for (const id of ids.variables) { const v = await figma.variables.getVariableByIdAsync(id); if (v) collections.add(v.variableCollectionId); else missing++; }
const variablesMs = Date.now() - started;
started = Date.now();
for (const id of collections) await figma.variables.getVariableCollectionByIdAsync(id);
const collectionsMs = Date.now() - started;
started = Date.now();
let stylesFound = 0;
for (const id of ids.styles) if (await figma.getStyleByIdAsync(id)) stylesFound++;
const stylesMs = Date.now() - started;
started = Date.now();
const local = await figma.variables.getLocalVariablesAsync();
const localMs = Date.now() - started;
return { variables: ids.variables.size, missing, variablesMs, collections: collections.size, collectionsMs,
  styles: ids.styles.size, stylesFound, stylesMs, styleTableKeys: styleKeys.slice(0, 3), sampleStyleIds: [...ids.styles].slice(0, 3),
  localVariables: local.length, localMs };`,
  );

const sizing: Scenario = (probe) =>
  run(
    probe,
    "sizing",
    `
const page = await pageById(${JSON.stringify(WEBSITE)});
const pace = pacer();
const sizes = new Map();
let started = Date.now();
const total = await countLayers(page, sizes, pace);
const walkMs = Date.now() - started;
const walk = { layers: total, ms: walkMs, ...pace.stats() };
const perChild = [];
for (const child of page.children) {
  await pause();
  const at = Date.now();
  const n = "findAllWithCriteria" in child ? child.findAllWithCriteria({ types: [] }).length : 0;
  perChild.push({ id: child.id, layers: n + 1, ms: Date.now() - at });
}
perChild.sort((a, b) => b.ms - a.ms);
// The walk's cost split from Figma's: the same walk again, children reads only, unpaced.
started = Date.now();
let reads = 0;
const stack = [page];
while (stack.length) { const node = stack.pop(); reads++; if ("children" in node) for (const c of node.children) stack.push(c); }
const unpacedMs = Date.now() - started;
return { walk, unpaced: { layers: reads, ms: unpacedMs, usPerLayer: Math.round(unpacedMs * 1000 / reads) },
  findAll: { calls: perChild.length, totalMs: perChild.reduce((s, c) => s + c.ms, 0), slowest: perChild.slice(0, 5) } };`,
  );

const chunks: Scenario = (probe) =>
  run(
    probe,
    "chunks",
    `
const page = await pageById(${JSON.stringify(WEBSITE)});
const sizes = new Map();
await countLayers(page, sizes, pacer());
// Split every node holding more than BUDGET layers; export the rest whole.
const roots = [], split = [];
const plan = (node) => {
  if (sizes.get(node) <= ${BUDGET} || !("children" in node) || !node.children.length) { roots.push(node); return; }
  split.push({ id: node.id, type: node.type, layers: sizes.get(node), children: node.children.length });
  for (const child of node.children) plan(child);
};
for (const child of page.children) plan(child);
const calls = [];
const pace = pacer();
const started = Date.now();
for (const node of roots) {
  await pace.due();
  const at = Date.now();
  await node.exportAsync({ format: "JSON_REST_V1" });
  calls.push({ id: node.id, type: node.type, layers: sizes.get(node), ms: Date.now() - at });
}
const wallMs = Date.now() - started;
const exportMs = calls.reduce((s, c) => s + c.ms, 0);
const single = calls.filter((c) => c.layers === 1);
const slowest = [...calls].sort((a, b) => b.ms - a.ms).slice(0, 8);
const layers = calls.reduce((s, c) => s + c.layers, 0);
const big = calls.filter((c) => c.layers >= 200);
return { budget: ${BUDGET}, calls: calls.length, layers, exportMs, wallMs, ...pace.stats(),
  usPerLayerOnBigCalls: Math.round(big.reduce((s, c) => s + c.ms, 0) * 1000 / Math.max(1, big.reduce((s, c) => s + c.layers, 0))),
  singleLayerCalls: single.length, singleLayerMeanMs: single.length ? +(single.reduce((s, c) => s + c.ms, 0) / single.length).toFixed(3) : null,
  overBudget: calls.filter((c) => c.ms > 100), slowest, split: split.slice(0, 40) };`,
  );

const rotation: Scenario = (probe) =>
  run(
    probe,
    "rotation",
    `
const page = await pageById(${JSON.stringify(WEBSITE)});
const rotated = page.findAllWithCriteria({ types: [] }).filter((n) => "rotation" in n && Math.abs(n.rotation) > 0.01).slice(0, 12);
const out = [];
for (const node of rotated) {
  const exported = await node.exportAsync({ format: "JSON_REST_V1" });
  out.push({ id: node.id, type: node.type, parentType: node.parent.type, pluginRotation: node.rotation,
    relativeTransform: node.relativeTransform, absoluteTransform: node.absoluteTransform,
    exportRotationRad: exported.document.rotation, exportRotationDeg: exported.document.rotation === undefined ? null : exported.document.rotation * 180 / Math.PI,
    exportRelativeTransform: exported.document.relativeTransform ?? null });
}
return { count: out.length, nodes: out };`,
  );

const SCENARIOS: Record<string, Scenario> = { tokens, sizing, chunks, rotation };

void defineLiveProbe({
  name: "export-acquire",
  banner: "Sizing, splitting, rotation sign and cold token lookups for the chunked export read.",
  async run(probe) {
    mkdirSync(OUT_DIR, { recursive: true });
    const wanted = process.argv.slice(2);
    const unknown = wanted.filter((name) => !(name in SCENARIOS));
    if (unknown.length)
      probe.fail(
        `unknown scenario(s) ${unknown.join(", ")}; known: ${Object.keys(SCENARIOS).join(", ")}`,
      );
    for (const name of wanted.length ? wanted : Object.keys(SCENARIOS))
      await SCENARIOS[name](probe);
    return `saved under ${OUT_DIR}`;
  },
});
