/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The read gate's live half: every scenario runs twice in the live file, once under the reference
// checkout's preamble and once under this checkout's, each in its own run. The two answers are
// compared whole and saved under logs/read-gate/<sha>/, and each read is timed inside the sandbox,
// which makes this also the before/after timing report.
//
// Read-only: it creates nothing. The selection scenarios switch page and select a few nodes, and put
// back the page and both pages' selections before their run ends.
//
// Runbook: open the plugin in the file holding the pages, then
//   FIGMA_DOCUMENT=<document id> pnpm read-gate live
// READ_GATE_PAGES lists the page ids (default Website 40:6 and FODMAP 4969:11701).
// READ_GATE_SIDE=reference runs only the reference and saves its answers; READ_GATE_SIDE=current then
// runs only this checkout and compares against them. Every run shares the plugin's one sandbox heap,
// so close and reopen the plugin between the two to give each side a fresh one.
// READ_GATE_RAW=0 skips hashing the in-sandbox value (the egress copy is still compared whole).
//
// Size: the egress copy comes back whole. A page read's wire copy is a few MB, far under the relay's
// 100 MiB frame; the in-sandbox value is much larger (every node keeps its readOnlySource), so the
// sandbox sends only its length and an FNV-1a hash.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSandboxPreamble } from "../../plugin/src/preamble/index.mjs";
import type { ExecuteCodeResult } from "../../plugin/src/protocol.js";
import { defineLiveProbe, type LiveProbe } from "./live-probe.js";
import {
  diffValues,
  formatDifferences,
  partitionDifferences,
  referenceCheckout,
  summarizeExpected,
  DERIVED_FROM,
  SNAPSHOT_GATE_RULE_JS,
  SNAPSHOT_GATE_TABLES,
  type ReferenceCheckout,
} from "./read-gate-support.js";

const PAGES = (process.env.READ_GATE_PAGES ?? "40:6,4969:11701").split(",").map((id) => id.trim());
const HASH_RAW = process.env.READ_GATE_RAW !== "0";
const SIDE = process.env.READ_GATE_SIDE;
// READ_GATE_SCENARIOS names the scenarios to run (comma-separated), to redo one a full page read
// starved: the old read leaves the plugin's heap too full for a second one in the same session.
const ONLY = process.env.READ_GATE_SCENARIOS?.split(",").map((name) => name.trim());
if (SIDE !== undefined && SIDE !== "reference" && SIDE !== "current")
  throw new Error(`READ_GATE_SIDE is reference or current, not ${SIDE}`);

interface LiveScenario {
  name: string;
  /** Sandbox code that returns the read; `PAGE` is the page node, loaded. */
  body: string;
}

// The selection scenario's nodes, chosen the same way on every run: the first, middle and last frame
// in Figma's own order, the first text and the first instance.
const SELECT_FEW = `
const frames = PAGE.findAllWithCriteria({ types: ["FRAME"] });
const pick = [frames[0], frames[Math.floor(frames.length / 2)], frames[frames.length - 1],
  PAGE.findAllWithCriteria({ types: ["TEXT"] })[0], PAGE.findAllWithCriteria({ types: ["INSTANCE"] })[0]];
const chosen = [...new Set(pick.filter(Boolean))];
const startPage = figma.currentPage;
const startSelection = startPage.selection;
const pageSelection = PAGE.selection;
await figma.setCurrentPageAsync(PAGE);
try {
  PAGE.selection = chosen;
  return await timed(() => flcm.selection());
} finally {
  PAGE.selection = pageSelection;
  await figma.setCurrentPageAsync(startPage);
  startPage.selection = startSelection;
}`;

const SCENARIOS: LiveScenario[] = [
  { name: "get page", body: "return await timed(() => flcm.get(PAGE.id));" },
  ...["TEXT", "FRAME", "INSTANCE"].map((type) => ({
    name: `find ${type}`,
    body: `return await timed(() => flcm.find({ type: ${JSON.stringify(type)}, within: PAGE.id }));`,
  })),
  {
    name: "find name",
    body: `return await timed(() => flcm.find({ name: "frame", within: PAGE.id }));`,
  },
  {
    name: "find hasAnnotations",
    body: "return await timed(() => flcm.find({ hasAnnotations: true, within: PAGE.id }));",
  },
  {
    name: "find predicate solid frames",
    body: `return await timed(() => flcm.find({ type: "FRAME", within: PAGE.id }, (n) => typeof n.fill === "string" && n.fill.startsWith("#")));`,
  },
  {
    name: "find predicate styled text",
    body: 'return await timed(() => flcm.find({ type: "TEXT", within: PAGE.id }, (n) => !!n.textStyle));',
  },
  {
    name: "find predicate instances",
    body: 'return await timed(() => flcm.find({ type: "INSTANCE", within: PAGE.id }, (n) => !!n.componentId));',
  },
  { name: "selection few", body: SELECT_FEW },
];

/** The run's code: the page loaded, `timed` around the read, phases and the raw hash after it. */
function scenarioCode(pageId: string, scenario: LiveScenario): string {
  return `
const PAGE = await figma.getNodeByIdAsync(${JSON.stringify(pageId)});
if (!PAGE || PAGE.type !== "PAGE") throw new Error("no page " + ${JSON.stringify(pageId)});
await PAGE.loadAsync();
globalThis.__flcmReadPhases = undefined;
// Section children, for the gate's one listed difference (read-gate-support.ts). Their left/top are
// left out of the raw hash; the egress copy still compares them, against the allow-list.
const SECTION_CHILDREN = new Set(
  PAGE.findAllWithCriteria({ types: ["SECTION"] }).flatMap((section) => section.children.map((child) => child.id)),
);
const withoutSectionPlacement = (key, v) => {
  if (!v || typeof v !== "object" || !SECTION_CHILDREN.has(v.id)) return v;
  const { left, top, ...rest } = v;
  return rest;
};
// The gate's snapshot-field rule (read-gate-support.ts), run here so the raw hash leaves out exactly
// the fields the allow-list would: type-gated and parent-gated snapshot fields, on both preambles.
const GATE_TABLES = ${JSON.stringify(SNAPSHOT_GATE_TABLES)};
const DERIVED_FROM = ${JSON.stringify(DERIVED_FROM)};
${SNAPSHOT_GATE_RULE_JS}
const isNode = (v) => v && typeof v === "object" && !Array.isArray(v) && v.readOnlySource && typeof v.readOnlySource === "object";
// A node in a node's \`children\` takes that node's layout; any other node is a read root, whose
// parent the document answers.
function readRoots(v, underNode, roots) {
  if (!v || typeof v !== "object") return roots;
  if (Array.isArray(v)) { for (const item of v) readRoots(item, underNode, roots); return roots; }
  if (isNode(v) && !underNode) roots.add(v.id);
  for (const [key, item] of Object.entries(v)) readRoots(item, key === "children" && isNode(v), roots);
  return roots;
}
async function withoutGatedFields(value) {
  const rootLayouts = new Map();
  for (const id of readRoots(value, false, new Set())) {
    const node = await figma.getNodeByIdAsync(id);
    rootLayouts.set(id, node && node.parent ? node.parent.layoutMode : undefined);
  }
  const strip = (v, parentLayout) => {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((item) => strip(item, parentLayout));
    const node = isNode(v);
    const out = {};
    for (const [key, item] of Object.entries(v)) {
      if (node && key in DERIVED_FROM && snapshotGateReason(GATE_TABLES, v.readOnlySource.type, DERIVED_FROM[key], undefined) === "type-gated field") continue;
      if (node && key === "readOnlySource") {
        const layout = rootLayouts.has(v.id) ? rootLayouts.get(v.id) : parentLayout;
        out[key] = Object.fromEntries(Object.entries(item).filter(([field]) => !snapshotGateReason(GATE_TABLES, item.type, field, layout)));
      } else out[key] = strip(item, node && key === "children" ? v.readOnlySource.layoutMode : undefined);
    }
    return out;
  };
  return strip(value, undefined);
}
async function timed(read) {
  const started = Date.now();
  const value = await read();
  const ms = Date.now() - started;
  const phases = globalThis.__flcmReadPhases ?? null;
  globalThis.__flcmReadPhases = undefined;
  let raw = null;
  if (${HASH_RAW}) {
    const text = JSON.stringify(await withoutGatedFields(value), withoutSectionPlacement);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    raw = { length: text.length, hash: (hash >>> 0).toString(16) };
  }
  return { ms, phases, raw, value, sectionChildIds: [...SECTION_CHILDREN] };
}
${scenario.body}`;
}

interface ScenarioAnswer {
  ms: number | null;
  phases: unknown;
  sectionChildIds: string[];
  /** What is compared: the read's egress copy, the raw hash, the console and any error. */
  compared: { value: unknown; raw: unknown; console: string[]; errors: string | null };
}

function answerOf(reply: ExecuteCodeResult): ScenarioAnswer {
  const result = (reply.result ?? null) as {
    ms?: number;
    phases?: unknown;
    raw?: unknown;
    value?: unknown;
    sectionChildIds?: string[];
  } | null;
  return {
    ms: result?.ms ?? null,
    phases: result?.phases ?? null,
    sectionChildIds: result?.sectionChildIds ?? [],
    compared: {
      value: result?.value ?? null,
      raw: result?.raw ?? null,
      console: reply.console,
      errors: reply.errors,
    },
  };
}

async function referencePreamble(reference: ReferenceCheckout): Promise<string> {
  const entry = pathToFileURL(join(reference.root, "plugin/src/preamble/index.mjs")).href;
  const { buildSandboxPreamble: buildReference } = (await import(entry)) as {
    buildSandboxPreamble(): Promise<string>;
  };
  return buildReference();
}

const seconds = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(2)}s`);

async function runGate(
  probe: LiveProbe,
  reference: ReferenceCheckout,
  preambles: { reference: string; current: string },
): Promise<string> {
  const out = join("logs", "read-gate", reference.sha.slice(0, 12));
  mkdirSync(out, { recursive: true });
  const rows: string[] = [];
  let failed = 0;
  let expectedCount = 0;
  for (const pageId of PAGES) {
    for (const scenario of SCENARIOS.filter(({ name }) => !ONLY || ONLY.includes(name))) {
      const label = `${pageId} ${scenario.name}`;
      const code = scenarioCode(pageId, scenario);
      const file = `${pageId.replace(":", "-")}-${scenario.name.replace(/\s+/g, "-")}`;
      const referenceFile = join(out, `${file}.reference.json`);
      let before: ScenarioAnswer;
      if (SIDE === "current")
        before = JSON.parse(readFileSync(referenceFile, "utf8")) as ScenarioAnswer;
      else {
        probe.log(`${label}: reference…`);
        before = answerOf(await probe.execute(code, { preamble: preambles.reference }));
        writeFileSync(referenceFile, JSON.stringify(before, null, 1));
        if (SIDE === "reference") {
          rows.push(`saved     ${label.padEnd(40)} ${seconds(before.ms).padStart(8)}`);
          continue;
        }
      }
      probe.log(`${label}: current…`);
      const after = answerOf(await probe.execute(code, { preamble: preambles.current }));
      writeFileSync(join(out, `${file}.current.json`), JSON.stringify(after, null, 1));
      const { expected, unexpected } = partitionDifferences(
        diffValues(before.compared, after.compared),
        new Set(after.sectionChildIds),
        // The egress copy carries no snapshot, and the raw one is a hash: no root layout is asked.
        () => undefined,
        "live",
      );
      if (unexpected.length) failed++;
      else if (expected.length) expectedCount++;
      const verdict = unexpected.length ? "FAIL" : expected.length ? "EXPECTED" : "PASS";
      const speedup = before.ms && after.ms ? `${(before.ms / after.ms).toFixed(1)}×` : "—";
      rows.push(
        `${verdict.padEnd(8)}  ${label.padEnd(40)} ${seconds(before.ms).padStart(8)} → ${seconds(after.ms).padStart(8)}  ${speedup}`,
      );
      if (unexpected.length) rows.push(formatDifferences(unexpected));
      else if (expected.length)
        rows.push(`      listed differences: ${summarizeExpected(expected)}`);
      if (after.phases) rows.push(`      phases: ${JSON.stringify(after.phases)}`);
    }
  }
  console.log(
    `\nread gate vs ${reference.ref} (${reference.sha.slice(0, 12)}); answers in ${out}/`,
  );
  console.log(
    `      ${"scenario".padEnd(40)} ${"reference".padStart(8)} → ${"current".padStart(8)}`,
  );
  for (const row of rows) console.log(row);
  const total = rows.filter((row) => !row.startsWith(" ")).length;
  if (SIDE === "reference")
    return `saved ${total} reference answers; reopen the plugin, then run with READ_GATE_SIDE=current.`;
  if (failed) probe.fail(`${failed} of ${total} live scenarios differ from ${reference.ref}.`);
  return `all ${total} live scenarios match ${reference.ref}, ${expectedCount} only by listed differences.`;
}

export async function runLiveReadGate(): Promise<void> {
  const reference = referenceCheckout();
  const preambles = {
    reference: await referencePreamble(reference),
    current: await buildSandboxPreamble(),
  };
  await defineLiveProbe({
    name: "read-gate",
    banner: `Read gate: ${PAGES.join(", ")} under ${reference.ref} and this checkout. Read-only.`,
    run: (probe) => runGate(probe, reference, preambles),
  });
}
