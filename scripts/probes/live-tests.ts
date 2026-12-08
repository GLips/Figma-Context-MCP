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
import { defineLiveProbe } from "./live-probe.js";
import { recordLiveTestTimings, type LiveTestTimings } from "./live-test-timings.js";

const LIVE_TEST_ROOT = resolve(import.meta.dirname, "../../plugin/src");
const TEST_TIMEOUT_MS = 60_000;

const { values, positionals } = parseArgs({
  options: { name: { type: "string" }, "bundle-only": { type: "boolean" } },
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

function indent(text: string, spaces: number): string {
  return text.replace(/^/gm, " ".repeat(spaces));
}

function printConsole(lines: string[]): void {
  if (lines.length) console.log(`  console:\n${indent(lines.join("\n"), 4)}`);
}
