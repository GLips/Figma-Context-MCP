/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE (fig-202): could a plugin read take its data from Figma's own export,
// `exportAsync({ format: "JSON_REST_V1" })`, decoded by the REST adapter, instead of the snapshot
// walk? Each scenario times one thing in the sandbox, with a timer chained beside it whose longest
// gap is how long Figma's thread went unanswered, and saves what it brought back under OUT_DIR for
// the offline diff (export-read/diff.ts) and memory measure (export-read/memory.ts).
//
// The REST decode and the core's simplify are bundled from this checkout and prepended to a run, so
// the export path's JavaScript is timed in QuickJS, where it would run.
//
// Runbook: open the plugin in the "Framelink" file, then
//   FIGMA_DOCUMENT=<id> pnpm tsx scripts/probes/export-read.ts [scenario…]
// Scenarios run in the order given; with none, all of them. It creates nodes only in `unsaved`.

import { mkdirSync, writeFileSync } from "node:fs";
import { buildDecoder } from "./export-read/build-decoder.js";
import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

const OUT_DIR = process.env.OUT_DIR ?? "/tmp/fig202";
const PAGES = { fodmap: "4969:11701", website: "40:6" } as const;
type PageKey = keyof typeof PAGES;
// Graham's rule (11-23): about this much work between pauses while Figma is showing.
const STALL_BUDGET_MS = 100;

// Sandbox helpers: `timed` runs one awaited step with a ticker beside it.
const PRELUDE = `
function __ticker() {
  let ticks = 0, last = Date.now(), longest = 0, on = true;
  const tick = () => { if (!on) return; const now = Date.now(); longest = Math.max(longest, now - last); last = now; ticks++; setTimeout(tick, 0); };
  setTimeout(tick, 0);
  return () => { on = false; longest = Math.max(longest, Date.now() - last); return { ticks, longestGapMs: longest }; };
}
async function timed(run) {
  const stop = __ticker();
  const started = Date.now();
  const value = await run();
  const ms = Date.now() - started;
  return { value, ms, ...stop() };
}
async function pageById(id) {
  const page = await figma.getNodeByIdAsync(id);
  if (!page || page.type !== "PAGE") throw new Error("no page " + id);
  await page.loadAsync();
  return page;
}
function wrapNodes(name, id, exported) { return { name, nodes: { [id]: exported } }; }
// A top-level child read under its page, as flcm.get reads it: the page shell gives it placement.
function wrapInPage(page, exported) {
  return { name: "probe", components: exported.components, componentSets: exported.componentSets, styles: exported.styles,
    schemaVersion: 0, document: { id: "0:0", name: "Document", type: "DOCUMENT", visible: true,
      children: [{ id: page.id, name: page.name, type: "CANVAS", visible: true, backgroundColor: { r: 1, g: 1, b: 1, a: 1 }, children: [exported.document] }] } };
}
// The export path's off-tree definitions: every component instantiated but not contained, found by
// id and exported in turn, as the snapshot walk's main-component sink does today.
async function exportDefinitions(snapshots) {
  const definitions = [], attempted = new Set(); let lookups = 0, missing = 0;
  for (;;) {
    const wanted = __restDecode.offTreeComponentIds([...snapshots, ...definitions], { read: "runtime" }).filter((id) => !attempted.has(id));
    if (!wanted.length) return { definitions, lookups, missing };
    for (const id of wanted) {
      attempted.add(id); lookups++;
      const main = await figma.getNodeByIdAsync(id);
      if (!main) { missing++; continue; }
      const exported = await main.exportAsync({ format: "JSON_REST_V1" });
      definitions.push(__restDecode.parseRestResponse(wrapNodes("def", id, exported)).snapshots[0]);
    }
  }
}
async function exportPath(page, root, exported, maxDepth) {
  const parsed = await timed(() => root === page
    ? __restDecode.parseRestResponse(wrapNodes(page.name, page.id, exported))
    : __restDecode.parseRestResponse(wrapInPage(page, exported), root.id));
  const defs = await timed(() => exportDefinitions(parsed.value.snapshots));
  const placements = parsed.value.placement ? new Map([[parsed.value.snapshots[0].id, parsed.value.placement]]) : undefined;
  const simplified = await timed(() => __restDecode.simplify(parsed.value.snapshots, { componentDefinitions: defs.value.definitions, placements, maxDepth }));
  return { decodeMs: parsed.ms, definitionsMs: defs.ms, definitionLookups: defs.value.lookups, definitionsMissing: defs.value.missing, simplifyMs: simplified.ms, result: simplified.value };
}
const fullOf = (result) => JSON.stringify({ nodes: result.nodes, components: result.components, elided: result.elided });
const getOf = (read) => JSON.stringify({ nodes: [read.node], components: read.components ?? {} });
`;

interface Saved {
  [key: string]: unknown;
}

function save(name: string, value: string): void {
  writeFileSync(`${OUT_DIR}/${name}`, value);
}

type Scenario = (probe: LiveProbe, decoder: string) => Promise<void>;

async function run<T extends Saved>(
  probe: LiveProbe,
  decoder: string,
  label: string,
  body: string,
): Promise<T> {
  const started = Date.now();
  const reply = await probe.execute(`${decoder}\n${PRELUDE}\n${body}`);
  if (reply.errors) probe.fail(`${label}: ${reply.errors}`);
  const result = reply.result as T;
  const { strings, ...numbers } = result as T & { strings?: Record<string, string> };
  for (const [name, text] of Object.entries(strings ?? {})) save(`${label}.${name}.json`, text);
  probe.log(`${label} (${Date.now() - started} ms round trip): ${JSON.stringify(numbers)}`);
  for (const line of reply.console)
    if (!line.startsWith("[info] reply split")) probe.log(`${label}: ${line.slice(0, 300)}`);
  save(`${label}.timings.json`, JSON.stringify(numbers, null, 2));
  return result;
}

const inventory: Scenario = async (probe, decoder) => {
  await run(
    probe,
    decoder,
    "inventory",
    `
const out = {};
for (const [key, id] of Object.entries(${JSON.stringify(PAGES)})) {
  const page = await pageById(id);
  const types = {};
  for (const n of page.findAllWithCriteria({ types: [] })) types[n.type] = (types[n.type] ?? 0) + 1;
  const top = page.children.map((c) => {
    const inside = {};
    if ("findAllWithCriteria" in c) for (const n of c.findAllWithCriteria({ types: [] })) inside[n.type] = (inside[n.type] ?? 0) + 1;
    inside[c.type] = (inside[c.type] ?? 0) + 1;
    return { id: c.id, type: c.type, name: c.name, nodes: Object.values(inside).reduce((a, b) => a + b, 0), types: Object.keys(inside) };
  });
  out[key] = { types, top };
}
return out;`,
  );
};

// Today's read of a whole page, and its export-path twin, both kept for the diff.
const todayRead =
  (key: PageKey, keep: boolean, depth?: number): Scenario =>
  async (probe, decoder) => {
    const label = `today-${key}${depth ? `-depth${depth}` : ""}`;
    await run(
      probe,
      decoder,
      label,
      `
globalThis.__flcmReadPhases = [];
const page = await pageById(${JSON.stringify(PAGES[key])});
await figma.setCurrentPageAsync(page);
const read = await timed(() => flcm.get(page.id${depth ? `, { depth: ${depth} }` : ""}));
const out = { readMs: read.ms, ticks: read.ticks, longestGapMs: read.longestGapMs, phases: globalThis.__flcmReadPhases.slice() };
${keep ? "out.strings = { read: getOf(read.value) };" : ""}
return out;`,
    );
  };

const wholeExport =
  (key: PageKey, keep: boolean): Scenario =>
  async (probe, decoder) => {
    await run(
      probe,
      decoder,
      `export-${key}`,
      `
const page = await pageById(${JSON.stringify(PAGES[key])});
const exported = await timed(() => page.exportAsync({ format: "JSON_REST_V1" }));
const text = await timed(() => JSON.stringify(exported.value));
const path = await exportPath(page, page, exported.value);
const depth2 = await exportPath(page, page, exported.value, 2);
const out = { exportMs: exported.ms, exportTicks: exported.ticks, exportLongestGapMs: exported.longestGapMs,
  stringifyMs: text.ms, exportChars: text.value.length,
  decodeMs: path.decodeMs, definitionsMs: path.definitionsMs, definitionLookups: path.definitionLookups,
  definitionsMissing: path.definitionsMissing, simplifyMs: path.simplifyMs };
${keep ? "out.strings = { raw: text.value, simplified: fullOf(path.result), depth2: fullOf(depth2.result) };" : "out.strings = text.value.length < 90e6 ? { raw: text.value } : {};"}
return out;`,
    );
  };

// Export by subtree: every top-level child, splitting any that holds the thread past the budget
// into its children, down to MAX_SPLIT levels. Each call's own time is its stall.
const chunkedExport =
  (key: PageKey): Scenario =>
  async (probe, decoder) => {
    await run(
      probe,
      decoder,
      `chunked-${key}`,
      `
const page = await pageById(${JSON.stringify(PAGES[key])});
const calls = [];
let decodeMs = 0, simplifyMs = 0;
async function exportChunk(node, level) {
  const exported = await timed(() => node.exportAsync({ format: "JSON_REST_V1" }));
  const children = "children" in node ? node.children.length : 0;
  calls.push({ id: node.id, type: node.type, level, ms: exported.ms, longestGapMs: exported.longestGapMs, children });
  if (exported.ms > ${STALL_BUDGET_MS} && children && level < 4) {
    for (const child of node.children) await exportChunk(child, level + 1);
    return;
  }
  const decoded = await timed(() => __restDecode.parseRestResponse(wrapNodes(node.name, node.id, exported.value)));
  const simplified = await timed(() => __restDecode.simplify(decoded.value.snapshots, {}));
  decodeMs += decoded.ms; simplifyMs += simplified.ms;
}
const total = await timed(async () => { for (const child of page.children) await exportChunk(child, 1); });
const leaves = calls.filter((c, i) => !(c.ms > ${STALL_BUDGET_MS} && c.children && c.level < 4));
return {
  totalMs: total.ms, longestGapMs: total.longestGapMs, calls: calls.length,
  // A split node was exported whole once before its children were: that call is the probe's cost, not the plan's.
  leafCalls: leaves.length, leafExportMs: leaves.reduce((s, c) => s + c.ms, 0), longestLeafMs: Math.max(...leaves.map((c) => c.ms)),
  leavesOverBudget: leaves.filter((c) => c.ms > ${STALL_BUDGET_MS}).map((c) => ({ id: c.id, type: c.type, level: c.level, ms: c.ms })),
  splitCalls: calls.filter((c) => !leaves.includes(c)).map((c) => ({ id: c.id, type: c.type, level: c.level, ms: c.ms, children: c.children })),
  decodeMs, simplifyMs,
  strings: { calls: JSON.stringify(calls) },
};`,
    );
  };

// Website is too big to bring back whole as both reads: diff top-level subtrees that together cover
// every node type on the page, each read under the page as today's get reads it.
const websiteSubtrees: Scenario = async (probe, decoder) => {
  await run(
    probe,
    decoder,
    "subtrees-website",
    `
const page = await pageById(${JSON.stringify(PAGES.website)});
await figma.setCurrentPageAsync(page);
const pageTypes = new Set(page.findAllWithCriteria({ types: [] }).map((n) => n.type));
const candidates = page.children.map((c) => {
  const nodes = "findAllWithCriteria" in c ? c.findAllWithCriteria({ types: [] }) : [];
  return { node: c, size: nodes.length + 1, types: new Set([c.type, ...nodes.map((n) => n.type)]) };
});
const chosen = [], covered = new Set();
while ([...pageTypes].some((t) => !covered.has(t))) {
  const best = candidates.filter((c) => !chosen.includes(c))
    .map((c) => ({ c, gain: [...c.types].filter((t) => !covered.has(t)).length }))
    .filter((x) => x.gain > 0)
    .sort((a, b) => b.gain - a.gain || a.c.size - b.c.size)[0];
  if (!best) break;
  chosen.push(best.c); for (const t of best.c.types) covered.add(t);
}
// Instances and texts are where the suspects live: add the smallest roots holding them, up to a few.
for (const c of candidates.filter((c) => !chosen.includes(c) && (c.types.has("INSTANCE") || c.types.has("TEXT"))).sort((a, b) => a.size - b.size).slice(0, 4)) chosen.push(c);
const reads = [], paths = [];
for (const { node } of chosen) {
  reads.push(JSON.parse(getOf(await flcm.get(node.id))));
  const exported = await node.exportAsync({ format: "JSON_REST_V1" });
  paths.push(JSON.parse(fullOf((await exportPath(page, node, exported)).result)));
}
return { chosen: chosen.map((c) => ({ id: c.node.id, type: c.node.type, size: c.size })), uncovered: [...pageTypes].filter((t) => !covered.has(t)),
  strings: { read: JSON.stringify(reads), simplified: JSON.stringify(paths) } };`,
  );
};

// Does the export see what a run just did, unsaved? And does a page need loadAsync first?
const unsavedAndPaging: Scenario = async (probe, decoder) => {
  await run(
    probe,
    decoder,
    "unsaved",
    `
const page = await pageById(${JSON.stringify(PAGES.fodmap)});
await figma.setCurrentPageAsync(page);
const frame = figma.createFrame();
frame.name = ${JSON.stringify(probe.nodeName("unsaved"))};
frame.fills = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }];
frame.resize(123, 45);
const rect = figma.createRectangle(); frame.appendChild(rect); rect.name = "edited-child"; rect.visible = false;
const first = await frame.exportAsync({ format: "JSON_REST_V1" });
frame.resize(321, 54); rect.name = "edited-again";
const second = await frame.exportAsync({ format: "JSON_REST_V1" });
const box = (e) => e.document.absoluteBoundingBox;
const unloaded = [];
for (const p of figma.root.children) {
  if (Object.values(${JSON.stringify(PAGES)}).includes(p.id) || p === figma.currentPage) continue;
  try { const e = await p.exportAsync({ format: "JSON_REST_V1" }); unloaded.push({ id: p.id, ok: true, children: e.document.children?.length }); }
  catch (error) { unloaded.push({ id: p.id, error: String(error.message ?? error) }); }
  if (unloaded.length >= 2) break;
}
return {
  first: { box: box(first), fill: first.document.fills, child: first.document.children[0] && { name: first.document.children[0].name, visible: first.document.children[0].visible } },
  second: { box: box(second), child: { name: second.document.children[0].name } },
  unloaded,
};`,
  );
};

// What each gap the diff found would cost to patch in after an export, on Website.
const patchCosts: Scenario = async (probe, decoder) => {
  await run(
    probe,
    decoder,
    "patch-website",
    `
const page = await pageById(${JSON.stringify(PAGES.website)});
await figma.setCurrentPageAsync(page);
const all = page.findAllWithCriteria({ types: [] });
const out = { nodes: all.length };
const exported = await page.exportAsync({ format: "JSON_REST_V1" });
// Ids the export names but a read must still name: bound variables and styles.
const variableIds = new Set(), styleIds = new Set();
const visit = (n) => {
  const walk = (v) => { if (!v || typeof v !== "object") return; if (v.type === "VARIABLE_ALIAS" && v.id) variableIds.add(v.id); for (const x of Object.values(v)) walk(x); };
  walk(n.boundVariables); walk(n.fills); walk(n.strokes); walk(n.effects);
  for (const id of Object.values(n.styles ?? {})) styleIds.add(id);
  for (const c of n.children ?? []) visit(c);
};
visit(exported.document);
const vars = await timed(async () => {
  const collections = new Set();
  for (const id of variableIds) { const v = await figma.variables.getVariableByIdAsync(id); if (v) collections.add(v.variableCollectionId); }
  for (const id of collections) await figma.variables.getVariableCollectionByIdAsync(id);
  return collections.size;
});
out.variables = { ids: variableIds.size, collections: vars.value, ms: vars.ms };
const styles = await timed(async () => { for (const id of styleIds) await figma.getStyleByIdAsync(id); });
out.styles = { ids: styleIds.size, ms: styles.ms };
const annotations = await timed(() => all.filter((n) => "annotations" in n && n.annotations.length).length);
out.annotations = { withAny: annotations.value, ms: annotations.ms, longestGapMs: annotations.longestGapMs };
const modes = await timed(() => all.filter((n) => "explicitVariableModes" in n && Object.keys(n.explicitVariableModes).length).length);
out.explicitVariableModes = { withAny: modes.value, ms: modes.ms };
const vectors = page.findAllWithCriteria({ types: ["VECTOR", "BOOLEAN_OPERATION", "STAR", "POLYGON", "LINE"] });
const paths = await timed(() => vectors.reduce((s, n) => s + ("vectorPaths" in n ? n.vectorPaths.length : 0), 0));
out.vectorPaths = { nodes: vectors.length, paths: paths.value, ms: paths.ms };
const texts = page.findAllWithCriteria({ types: ["TEXT"] });
const runs = await timed(() => texts.reduce((s, t) => s + t.getStyledTextSegments(["fontName", "fontSize", "fills", "textStyleId", "boundVariables"]).length, 0));
out.textRuns = { texts: texts.length, runs: runs.value, ms: runs.ms };
const instances = page.findAllWithCriteria({ types: ["INSTANCE"] });
const mains = await timed(async () => { const ids = new Set(); for (const i of instances) { const m = await i.getMainComponentAsync(); if (m) ids.add(m.id); } return ids.size; });
out.mainComponents = { instances: instances.length, distinct: mains.value, ms: mains.ms };
const hidden = await timed(() => all.filter((n) => !n.visible).length);
out.hidden = { count: hidden.value, ms: hidden.ms };
return out;`,
  );
};

const SCENARIOS: Record<string, Scenario> = {
  inventory,
  "today-fodmap": todayRead("fodmap", true),
  "export-fodmap": wholeExport("fodmap", true),
  "today-fodmap-depth2": todayRead("fodmap", true, 2),
  "chunked-fodmap": chunkedExport("fodmap"),
  unsaved: unsavedAndPaging,
  "today-website": todayRead("website", false),
  "export-website": wholeExport("website", false),
  "chunked-website": chunkedExport("website"),
  "subtrees-website": websiteSubtrees,
  "patch-website": patchCosts,
};

void defineLiveProbe({
  name: "export-read",
  banner: "Figma's JSON_REST_V1 export as a read source: time, stalls, fidelity.",
  async run(probe) {
    mkdirSync(OUT_DIR, { recursive: true });
    const decoder = await buildDecoder();
    const wanted = process.argv.slice(2);
    const unknown = wanted.filter((name) => !(name in SCENARIOS));
    if (unknown.length)
      probe.fail(
        `unknown scenario(s) ${unknown.join(", ")}; known: ${Object.keys(SCENARIOS).join(", ")}`,
      );
    for (const name of wanted.length ? wanted : Object.keys(SCENARIOS))
      await SCENARIOS[name](probe, decoder);
    return `saved under ${OUT_DIR}`;
  },
});
