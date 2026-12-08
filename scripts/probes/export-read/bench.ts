/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// OFFLINE (fig-208): what decoding and simplifying a page's export costs in QuickJS, the engine
// Figma's sandbox runs. It loads a saved export (export-read.ts saves them), then times REPS rounds
// of the plugin's export read minus its live calls: decode, reshape as the walk reads, simplify.
// Each round decodes afresh, since simplify takes the snapshots' children.
//
//   QUICKJS_DIR=/tmp/fig202-qjs pnpm tsx scripts/probes/export-read/bench.ts <export.json> [reps]
// With ENGINE=node it runs the same bundle in Node instead, for a CPU profile (--cpu-prof). With
// OUT=<file> it also writes the last round's reshaped snapshot and simplified read, so a change
// meant to be faster can be shown to change nothing.

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { buildDecoder } from "./build-decoder.js";

interface QuickJsHandle {
  dispose(): void;
}
interface QuickJsContext {
  evalCode(code: string): { error?: QuickJsHandle; value?: QuickJsHandle };
  dump(handle: QuickJsHandle): unknown;
}
interface QuickJsRuntime {
  setMemoryLimit(bytes: number): void;
  setMaxStackSize(bytes: number): void;
  newContext(): QuickJsContext;
  executePendingJobs(): { error?: QuickJsHandle };
}

const [exportPath, repsArg] = process.argv.slice(2);
if (!exportPath) throw new Error("usage: bench.ts <export.json> [reps]");
const reps = Number(repsArg ?? 5);

// One round, in the engine: the decode's own work, then simplify's. Reshaping is part of the
// plugin's decode phase.
const ROUND = `
globalThis.__round = () => {
  const d = __bench;
  let started = Date.now();
  const decoded = d.restExportToSnapshot(globalThis.__export, { containerPageRotation: 0 });
  const decodeMs = Date.now() - started;
  started = Date.now();
  const shaped = d.sceneShapedSnapshot(decoded, { layout: "free", underComponent: false });
  const reshapeMs = Date.now() - started;
  const shapedText = globalThis.__keep ? JSON.stringify(shaped) : undefined;
  started = Date.now();
  return d.simplify([shaped], {}).then((result) => {
    globalThis.__last = { decodeMs, reshapeMs, simplifyMs: Date.now() - started };
    if (shapedText) globalThis.__kept = shapedText + "\\n" + JSON.stringify(result);
  });
};`;

const bundle = await buildDecoder(new URL("./bench-entry.ts", import.meta.url).pathname, "__bench");
const raw = readFileSync(exportPath, "utf8");
type Round = { decodeMs: number; reshapeMs: number; simplifyMs: number };
const rounds: Round[] = [];

if (process.env.ENGINE === "node") {
  const g = globalThis as Record<string, unknown>;
  new Function(`${bundle}\nglobalThis.__bench = __bench;`)();
  g.__export = JSON.parse(raw);
  g.__keep = !!process.env.OUT;
  new Function(ROUND)();
  for (let i = 0; i < reps; i++) {
    await (g.__round as () => Promise<void>)();
    rounds.push(g.__last as Round);
  }
  if (process.env.OUT) writeFileSync(process.env.OUT, g.__kept as string);
} else {
  const require = createRequire(`${process.env.QUICKJS_DIR ?? process.cwd()}/`);
  const { getQuickJS } = require("quickjs-emscripten") as {
    getQuickJS(): Promise<{ newRuntime(): QuickJsRuntime }>;
  };
  const runtime = (await getQuickJS()).newRuntime();
  runtime.setMemoryLimit(-1);
  runtime.setMaxStackSize(0);
  const vm = runtime.newContext();
  const evaluate = (code: string): unknown => {
    const result = vm.evalCode(code);
    if (result.error) throw new Error(JSON.stringify(vm.dump(result.error)));
    const value = result.value && vm.dump(result.value);
    result.value?.dispose();
    const jobs = runtime.executePendingJobs();
    if (jobs.error) throw new Error(JSON.stringify(vm.dump(jobs.error)));
    return value;
  };
  evaluate(`${bundle}\nglobalThis.__bench = __bench;`);
  evaluate(`globalThis.__export = JSON.parse(${JSON.stringify(raw)});`);
  evaluate(ROUND);
  evaluate(`globalThis.__keep = ${!!process.env.OUT};`);
  for (let i = 0; i < reps; i++) {
    evaluate("void __round()");
    rounds.push(evaluate("globalThis.__last") as Round);
  }
  if (process.env.OUT) writeFileSync(process.env.OUT, evaluate("globalThis.__kept") as string);
}

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
for (const phase of ["decodeMs", "reshapeMs", "simplifyMs"] as const) {
  const values = rounds.map((round) => round[phase]);
  console.log(`${phase.padEnd(12)} median ${median(values)}  [${values.join(", ")}]`);
}
