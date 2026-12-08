/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// How long each live test took, kept per run under logs/live-tests/ (gitignored), so a run can say
// what got slower since the last one. These are points of reference, not goals: live tests build
// small fixtures, so they catch a verb that got much slower, not a big read drifting (fig-207).

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const TIMINGS_DIR = resolve(import.meta.dirname, "../../logs/live-tests");
// Slower by both: a 3 ms test doubling is noise, and so is a 2 s file gaining 100 ms.
const SLOWER_FACTOR = 2;
const SLOWER_MS = 100;
const SLOWEST_SHOWN = 5;

export interface LiveTestTimings {
  startedAt: string;
  commit: string;
  /** The run's path filters and --name; runs are compared test by test, so a filtered run still compares. */
  filters: string[];
  totalMs: number;
  files: { file: string; ms: number; tests: { name: string; outcome: string; ms: number }[] }[];
}

function currentCommit(): string {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  return git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain") ? "+dirty" : "");
}

function latestTimings(): LiveTestTimings | null {
  const runs = readdirSync(TIMINGS_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  const last = runs.at(-1);
  return last
    ? (JSON.parse(readFileSync(join(TIMINGS_DIR, last), "utf8")) as LiveTestTimings)
    : null;
}

/** Lines naming the slowest tests of this run, and each passing test now much slower than last time. */
export function describeLiveTestTimings(
  run: LiveTestTimings,
  previous: LiveTestTimings | null,
): string[] {
  const passed = (timings: LiveTestTimings) =>
    new Map(
      timings.files.flatMap(({ file, tests }) =>
        tests
          .filter((test) => test.outcome === "pass")
          .map((test) => [`${file} › ${test.name}`, test.ms] as const),
      ),
    );
  const now = passed(run);
  const lines = [`Took ${(run.totalMs / 1000).toFixed(1)}s.`, `Slowest ${SLOWEST_SHOWN}:`];
  for (const [name, ms] of [...now].sort((a, b) => b[1] - a[1]).slice(0, SLOWEST_SHOWN))
    lines.push(`  ${ms}ms ${name}`);
  if (!previous) return lines;
  const before = passed(previous);
  const slower = [...now].filter(([name, ms]) => {
    const was = before.get(name);
    return was !== undefined && ms >= was * SLOWER_FACTOR && ms - was >= SLOWER_MS;
  });
  lines.push(
    slower.length
      ? `Much slower than the run at ${previous.commit} (${previous.startedAt}):`
      : `Nothing much slower than the run at ${previous.commit} (${previous.startedAt}).`,
  );
  for (const [name, ms] of slower) lines.push(`  ${before.get(name)}ms → ${ms}ms ${name}`);
  return lines;
}

/** Record this run, and return what it says against the run before it. */
export function recordLiveTestTimings(run: Omit<LiveTestTimings, "commit">): string[] {
  mkdirSync(TIMINGS_DIR, { recursive: true });
  const timings = { ...run, commit: currentCommit() };
  const lines = describeLiveTestTimings(timings, latestTimings());
  writeFileSync(
    join(TIMINGS_DIR, `${run.startedAt.replace(/[:.]/g, "-")}.json`),
    JSON.stringify(timings, null, 1),
  );
  return lines;
}
