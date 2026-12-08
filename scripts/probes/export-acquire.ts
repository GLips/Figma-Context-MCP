/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE (fig-204): the experiment that decides whether the chunked export read gets built, and
// the facts fig-202 left open.
// - acquire-<page>: count each subtree with a paced walk down `children`, choose every export root
//   from those counts (descending through any container over CAP layers), then export and decode
//   each root under the pacer, with a chained timer beside it. No patching.
// - sizing: the count walk alone, against one `findAllWithCriteria` per top-level child.
// - rotation: the plugin's `rotation` and `relativeTransform` beside the export's `rotation`.
// - tokens, annotations: lookups run first, so Figma's caches are as cold as a fresh plugin's.
//
// Runbook: open the plugin in the "Framelink" file, then
//   FIGMA_DOCUMENT=<id> pnpm tsx scripts/probes/export-acquire.ts [scenario…]
// Read-only: it creates nothing.

import { mkdirSync, writeFileSync } from "node:fs";
import { buildDecoder } from "./export-read/build-decoder.js";
import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

const OUT_DIR = process.env.OUT_DIR ?? "/tmp/fig204";
const PAGES = { website: "40:6", fodmap: "4969:11701" } as const;
const WEBSITE = PAGES.website;
// The most layers one export may hold (fig-204: a 1,577-layer FODMAP section took 106 ms).
const CAP = Number(process.env.CAP ?? 1000);

const PRELUDE = `
function ticker() {
  let ticks = 0, last = Date.now(), longest = 0, on = true;
  const tick = () => { if (!on) return; const now = Date.now(); longest = Math.max(longest, now - last); last = now; ticks++; setTimeout(tick, 0); };
  setTimeout(tick, 0);
  return () => { on = false; longest = Math.max(longest, Date.now() - last); return { ticks, longestGapMs: longest }; };
}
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

let decoder = "";

async function run(probe: LiveProbe, label: string, body: string): Promise<void> {
  const started = Date.now();
  const reply = await probe.execute(`${decoder}\n${PRELUDE}\n${body}`);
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

// Count, then export: choose every export root from the counts before any export, descending
// through each container over the cap, then export and decode each root under the pacer, with a
// chained timer beside it whose longest gap is how long Figma's thread went unanswered. No patching.
const acquire =
  (key: keyof typeof PAGES): Scenario =>
  (probe) =>
    run(
      probe,
      `acquire-${key}`,
      `
const page = await pageById(${JSON.stringify(PAGES[key])});
const stopTicker = ticker();
const pace = pacer();
const startedAt = Date.now();
const sizes = new Map();
await countLayers(page, sizes, pace);
const countWallMs = Date.now() - startedAt;
const roots = [], descended = [];
const plan = (node) => {
  const children = "children" in node ? node.children : undefined;
  if (sizes.get(node) <= ${CAP} || !children || !children.length) { roots.push(node); return; }
  descended.push({ id: node.id, type: node.type, layers: sizes.get(node), children: children.length });
  for (const child of children) plan(child);
};
for (const child of page.children) plan(child);
const calls = [];
let exportMs = 0, decodeMs = 0, snapshots = 0;
for (const node of roots) {
  await pace.due();
  let at = Date.now();
  const exported = await node.exportAsync({ format: "JSON_REST_V1" });
  const ms = Date.now() - at;
  exportMs += ms;
  calls.push({ id: node.id, type: node.type, layers: sizes.get(node), ms });
  await pace.due();
  at = Date.now();
  const decoded = __restDecode.parseRestResponse({ name: node.name, nodes: { [node.id]: exported } });
  decodeMs += Date.now() - at;
  snapshots += decoded.snapshots.length;
}
const wallMs = Date.now() - startedAt;
const outer = stopTicker();
const slowest = [...calls].sort((a, b) => b.ms - a.ms).slice(0, 6);
const single = calls.filter((c) => c.layers === 1);
return { cap: ${CAP}, layers: sizes.get(page), countWallMs, descended: descended.length, exportRoots: roots.length,
  exportMs, decodeMs, wallMs, ...pace.stats(), outerLongestGapMs: outer.longestGapMs, outerTicks: outer.ticks,
  singleLayerCalls: single.length, singleLayerMeanMs: single.length ? +(single.reduce((s, c) => s + c.ms, 0) / single.length).toFixed(3) : null,
  overBudget: calls.filter((c) => c.ms > 100), slowest, widest: descended.sort((a, b) => b.children - a.children).slice(0, 5) };`,
    );

// Annotations on a page that has some, read cold: every node's own, and the category names.
const annotations: Scenario = (probe) =>
  run(
    probe,
    "annotations",
    `
const page = await pageById(${JSON.stringify(PAGES.fodmap)});
let at = Date.now();
const categories = await figma.annotations.getAnnotationCategoriesAsync();
const categoriesMs = Date.now() - at;
const all = page.findAllWithCriteria({ types: [] });
at = Date.now();
let withAny = 0;
for (const node of all) if ("annotations" in node && node.annotations.length) withAny++;
const readMs = Date.now() - at;
return { nodes: all.length, withAny, readMs, categories: categories.length, categoriesMs };`,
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

// How the export names a node's style beside the plugin's style id, on both pages.
const styleIds: Scenario = (probe) =>
  run(
    probe,
    "style-ids",
    `
const out = [];
for (const pageId of ${JSON.stringify(Object.values(PAGES))}) {
  const page = await pageById(pageId);
  const styled = page.findAllWithCriteria({ types: ["FRAME", "TEXT", "RECTANGLE", "INSTANCE"] })
    .filter((n) => typeof n.fillStyleId === "string" && n.fillStyleId || typeof n.textStyleId === "string" && n.textStyleId).slice(0, 6);
  for (const node of styled) {
    const exported = await node.exportAsync({ format: "JSON_REST_V1" });
    const restStyles = exported.document.styles ?? {};
    const slots = {};
    for (const [slot, restId] of Object.entries(restStyles)) {
      const entry = exported.styles?.[restId];
      const live = slot === "fill" ? node.fillStyleId : slot === "text" ? node.textStyleId : slot === "stroke" ? node.strokeStyleId : slot === "effect" ? node.effectStyleId : node.gridStyleId;
      const guess = entry && "S:" + entry.key + "," + restId;
      const found = guess && await figma.getStyleByIdAsync(guess);
      slots[slot] = { restId, key: entry?.key, remote: entry?.remote, live: typeof live === "string" ? live : String(live), guessMatches: guess === live, guessResolves: !!found };
    }
    out.push({ id: node.id, type: node.type, slots });
  }
}
return { nodes: out };`,
  );

const SCENARIOS: Record<string, Scenario> = {
  "style-ids": styleIds,
  tokens,
  annotations,
  sizing,
  "acquire-website": acquire("website"),
  "acquire-fodmap": acquire("fodmap"),
  rotation,
};

void defineLiveProbe({
  name: "export-acquire",
  banner: "Sizing, splitting, rotation sign and cold token lookups for the chunked export read.",
  async run(probe) {
    mkdirSync(OUT_DIR, { recursive: true });
    decoder = await buildDecoder();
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
