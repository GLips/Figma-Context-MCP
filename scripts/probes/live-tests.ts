/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// `pnpm test:live`: runs the plugin's `*.live.ts` tests against real Figma, through the Framelink
// plugin open in a file, one plugin run per test file. Figma behaviour has no stand-in anywhere:
// what these tests check, only Figma can answer, so they run on demand (before merging into the
// project branch) and never in CI, which has no Figma.
//
// Runbook: open the Framelink plugin in a scratch file, run `pnpm test:live [path filter…]
// [--name <regex>]`, and click Allow. Run it before merging a branch into the project branch. Each
// test runs on a scratch page the run makes and removes; FIGMA_DOCUMENT / FIGMA_FILE_KEY pick the
// file as for the probes (live-probe.ts). Each run's timings go to logs/live-tests/, and the run
// prints its slowest tests and what got much slower since the last run (live-test-timings.ts).

import { readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { bundleLiveTestFile } from "../../plugin/harness/live-test/bundle.js";
import type { LiveTestOutcome } from "../../plugin/harness/live-test/outcome.js";
import { LIVE_TEST_BASELINE_KEY } from "../../plugin/harness/live-test/outcome.js";
import { defineLiveProbe } from "./live-probe.js";
import { recordLiveTestTimings, type LiveTestTimings } from "./live-test-timings.js";

const LIVE_TEST_ROOT = resolve(import.meta.dirname, "../../plugin/src");
const TEST_TIMEOUT_MS = 60_000;

const { values, positionals } = parseArgs({
  options: {
    name: { type: "string" },
    "bundle-only": { type: "boolean" },
    "remove-leftovers": { type: "boolean" },
    "keep-leftovers": { type: "boolean" },
  },
  allowPositionals: true,
});

const files = readdirSync(LIVE_TEST_ROOT, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".live.ts"))
  .map((path) => resolve(LIVE_TEST_ROOT, path))
  .filter((path) => positionals.length === 0 || positionals.some((filter) => path.includes(filter)))
  .sort();

if (files.length === 0) {
  console.error(`No live test file matches ${positionals.join(", ")}.`);
  process.exit(1);
}

const shown = (file: string) => relative(process.cwd(), file);

// Without Figma: every live file still bundles for the sandbox (validate runs this as check:live-tests).
if (values["bundle-only"]) {
  for (const file of files)
    await bundleLiveTestFile(file, {
      scratchPageName: "",
      namePattern: null,
      testTimeoutMs: TEST_TIMEOUT_MS,
    });
  console.log(`${files.length} live test file(s) bundle for the sandbox.`);
  process.exit(0);
}

await defineLiveProbe({
  name: "live-tests",
  banner: `Live tests: ${files.length} file(s) against the Figma file the Framelink plugin is open in.`,
  async run(probe) {
    const leftoverAction = values["remove-leftovers"]
      ? "remove"
      : values["keep-leftovers"]
        ? "keep"
        : "check";
    const leftovers = await probe.execute(leftoversCode(leftoverAction));
    if (leftovers.errors)
      probe.fail(`could not check for an earlier run's leftovers:\n${leftovers.errors}`);
    const left = leftovers.result as {
      scratchPageName: string;
      names: string[];
    } | null;
    if (left && leftoverAction !== "check")
      console.log(
        `${leftoverAction === "remove" ? "Removed" : "Kept"} what "${left.scratchPageName}"'s run left:\n${indent(left.names.join("\n"), 2)}`,
      );
    else if (left)
      probe.fail(
        `An earlier live test file ended without cleaning up (its scratch page was "${left.scratchPageName}"). ` +
          `Since it started, the file gained:\n${indent(left.names.join("\n"), 2)}\n` +
          `Anything you made yourself since then is in that list too. If it's all the run's, ` +
          `\`pnpm test:live --remove-leftovers\` removes it all. Otherwise delete the run's part by hand, then ` +
          `\`pnpm test:live --keep-leftovers\` keeps the rest and runs.`,
      );
    const failed: string[] = [];
    let passed = 0;
    let skipped = 0;
    const todos: string[] = [];
    const startedAt = new Date();
    const timed: LiveTestTimings["files"] = [];
    for (const file of files) {
      const code = await bundleLiveTestFile(file, {
        scratchPageName: probe.nodeName(`scratch page for ${shown(file)}`),
        namePattern: values.name ?? null,
        testTimeoutMs: TEST_TIMEOUT_MS,
      });
      const fileStarted = Date.now();
      const reply = await probe.execute(code);
      const fileMs = Date.now() - fileStarted;
      console.log(`\n${shown(file)}`);
      if (reply.errors) {
        failed.push(`${shown(file)} (the file did not run to the end)`);
        console.log(`  ✗ the file did not run to the end:\n${indent(reply.errors, 4)}`);
        printConsole(reply.console);
        continue;
      }
      const outcomes = reply.result as LiveTestOutcome[];
      timed.push({
        file: shown(file),
        ms: fileMs,
        tests: outcomes.map(({ name, outcome, ms }) => ({ name, outcome, ms })),
      });
      for (const test of outcomes) {
        if (test.outcome === "skip") {
          skipped++;
          continue;
        }
        if (test.outcome === "todo") {
          const verdict = test.failure === null ? "now passes, so its todo can go" : "still fails";
          todos.push(`${shown(file)} › ${test.name}: ${verdict} (${test.reason})`);
          console.log(`  ○ todo, ${verdict}: ${test.name} (${test.reason})`);
          continue;
        }
        if (test.outcome === "pass") {
          passed++;
          console.log(`  ✓ ${test.name} (${test.ms}ms)`);
          continue;
        }
        failed.push(`${shown(file)} › ${test.name}`);
        console.log(`  ✗ ${test.name} (${test.ms}ms)\n${indent(test.failure, 4)}`);
      }
      if (outcomes.some((test) => test.outcome === "fail")) printConsole(reply.console);
    }
    console.log(
      `\n${passed} passed, ${failed.length} failed, ${todos.length} todo, ${skipped} skipped`,
    );
    for (const todo of todos) console.log(`  ○ ${todo}`);
    const timings = recordLiveTestTimings({
      startedAt: startedAt.toISOString(),
      filters: [...positionals, ...(values.name ? [`--name ${values.name}`] : [])],
      totalMs: Date.now() - startedAt.getTime(),
      files: timed,
    });
    console.log(`\n${timings.join("\n")}`);
    if (failed.length) probe.fail(`failed:\n${failed.map((name) => `  ${name}`).join("\n")}`);
    return `${passed} live test(s) passed in ${files.length} file(s)`;
  },
});

// What a file that died mid-run added after it recorded its baseline (node-test.ts): pages, local
// variable collections, styles and annotation categories. Nodes it left sit on its scratch page.
// Removed only when asked, since the person may have made some of it since. Either answer clears the record.
function leftoversCode(action: "check" | "remove" | "keep"): string {
  return `
const recorded = figma.root.getPluginData(${JSON.stringify(LIVE_TEST_BASELINE_KEY)});
if (!recorded) return null;
const baseline = JSON.parse(recorded);
const styles = [...await figma.getLocalPaintStylesAsync(), ...await figma.getLocalTextStylesAsync(), ...await figma.getLocalEffectStylesAsync(), ...await figma.getLocalGridStylesAsync()];
const added = [
  ...figma.root.children.filter((p) => !baseline.pages.includes(p.id)).map((node) => ({ node, kind: "page" })),
  ...(await figma.variables.getLocalVariableCollectionsAsync()).filter((c) => !baseline.collections.includes(c.id)).map((node) => ({ node, kind: "variable collection" })),
  ...styles.filter((s) => !baseline.styles.includes(s.id)).map((node) => ({ node, kind: "style" })),
  ...(await figma.annotations.getAnnotationCategoriesAsync()).filter((c) => !baseline.annotationCategories.includes(c.id)).map((node) => ({ node, kind: "annotation category" })),
];
// A cancelled run's sweep may have taken all it left; its record then just goes.
if (!added.length) {
  figma.root.setPluginData(${JSON.stringify(LIVE_TEST_BASELINE_KEY)}, "");
  return null;
}
const names = added.map(({ node, kind }) => kind + " " + JSON.stringify(node.name ?? node.label));
if (${JSON.stringify(action)} === "remove") {
  const pages = added.filter(({ kind }) => kind === "page").map(({ node }) => node);
  if (pages.includes(figma.currentPage)) await figma.setCurrentPageAsync(figma.root.children.find((p) => !pages.includes(p)));
  for (const { node } of added) node.remove();
  figma.commitUndo();
}
if (${JSON.stringify(action)} !== "check") figma.root.setPluginData(${JSON.stringify(LIVE_TEST_BASELINE_KEY)}, "");
return { scratchPageName: baseline.scratchPageName, names };
`;
}

function indent(text: string, spaces: number): string {
  return text.replace(/^/gm, " ".repeat(spaces));
}

function printConsole(lines: string[]): void {
  if (lines.length) console.log(`  console:\n${indent(lines.join("\n"), 4)}`);
}
