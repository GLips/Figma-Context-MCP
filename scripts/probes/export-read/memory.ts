/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// OFFLINE (fig-202): what the export path holds in QuickJS, the engine Figma's sandbox runs, the
// way fig-176 measured today's read. It loads a page's saved export (export-read.ts) into a fresh
// QuickJS heap as the object exportAsync hands the sandbox, decodes and simplifies it with the
// probe's bundle, and samples the heap after each step while every earlier step is still held.
//
// quickjs-emscripten is not a dependency: install it anywhere and name that directory.
//   QUICKJS_DIR=/tmp/fig202-qjs pnpm tsx scripts/probes/export-read/memory.ts <export.json> <page id>

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { buildDecoder } from "./build-decoder.js";

interface QuickJsHandle {
  dispose(): void;
}
interface QuickJsContext {
  evalCode(code: string): { error?: QuickJsHandle; value?: QuickJsHandle };
  dump(handle: QuickJsHandle): unknown;
  dispose(): void;
}
interface QuickJsRuntime {
  setMemoryLimit(bytes: number): void;
  newContext(): QuickJsContext;
  computeMemoryUsage(): QuickJsHandle;
  executePendingJobs(): { error?: QuickJsHandle };
}

const [exportPath, pageId] = process.argv.slice(2);
if (!exportPath || !pageId) throw new Error("usage: memory.ts <export.json> <page id>");
const require = createRequire(`${process.env.QUICKJS_DIR ?? process.cwd()}/`);
const { getQuickJS } = require("quickjs-emscripten") as {
  getQuickJS(): Promise<{ newRuntime(): QuickJsRuntime }>;
};

const runtime = (await getQuickJS()).newRuntime();
runtime.setMemoryLimit(-1);
const vm = runtime.newContext();
const mb = () => {
  const usage = runtime.computeMemoryUsage();
  const { memory_used_size } = vm.dump(usage) as { memory_used_size: number };
  usage.dispose();
  return memory_used_size / 2 ** 20;
};
const evaluate = (code: string) => {
  const result = vm.evalCode(code);
  if (result.error) throw new Error(JSON.stringify(vm.dump(result.error)));
  result.value?.dispose();
  // simplify without a scheduler is microtasks only: one drain finishes it.
  const jobs = runtime.executePendingJobs();
  if (jobs.error) throw new Error(JSON.stringify(vm.dump(jobs.error)));
};

evaluate((await buildDecoder()) + "\nglobalThis.__restDecode = __restDecode;");
const base = mb();
// The raw text crosses as a string, then becomes the object exportAsync would have handed over.
const raw = readFileSync(exportPath, "utf8");
evaluate(`globalThis.__text = ${JSON.stringify(raw)};`);
const withText = mb();
evaluate(`globalThis.__export = JSON.parse(globalThis.__text); delete globalThis.__text;`);
const exported = mb();
evaluate(
  `globalThis.__snapshots = __restDecode.parseRestResponse({ name: "p", nodes: { ${JSON.stringify(pageId)}: globalThis.__export } }).snapshots;`,
);
const snapshots = mb();
evaluate(
  `__restDecode.simplify(globalThis.__snapshots, {}).then((r) => { globalThis.__result = r; });`,
);
const simplified = mb();
evaluate(`delete globalThis.__export;`);
const withoutExport = mb();

const row = (label: string, value: number) =>
  console.log(`${label.padEnd(44)} ${value.toFixed(1)} MB`);
row("bundle loaded (baseline)", base);
row("export text as a string (not counted below)", withText - base);
row("export object", exported - base);
row("+ decoded snapshots (export still held)", snapshots - base);
row("+ simplify result: export path peak", simplified - base);
row("after dropping the export: today's walk holds", withoutExport - base);
vm.dispose();
