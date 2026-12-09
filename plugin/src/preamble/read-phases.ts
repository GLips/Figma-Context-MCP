/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * Where a plugin read spends its time, phase by phase: the plugin's counterpart of the REST read's
 * `runTaggedPhase` timings (src/utils/error-meta.ts), with the same `${phase}Ms` record shape. The
 * plugin can't import root code, so the few lines are repeated here rather than shared.
 *
 * A diagnostic, kept because it is cheap (two `Date.now()` per phase): a live profile can only see
 * the sandbox from agent code, so every read appends its split to `globalThis.__flcmReadPhases`,
 * which a live probe reads and clears.
 */

import type { ThreadPaceStats } from "../thread-pacer.js";

/**
 * A plugin read's phases, in order. `count` runs only on a read big enough to export from
 * (exported-read.ts), and `register` is the read verbs' own step after the core.
 */
export type SceneReadPhase = "count" | "snapshot" | "definitions" | "comments" | "simplify" | "register";

/**
 * Each phase's time, and the parts of `snapshot` that read exported subtrees: the exports
 * themselves, decoding and reshaping them, and patching them from live layers.
 */
export type SceneReadTimings = Record<`${SceneReadPhase}Ms` | "exportMs" | "decodeMs" | "patchMs", number>;

export function emptySceneReadTimings(): SceneReadTimings {
  return {
    countMs: 0, snapshotMs: 0, exportMs: 0, decodeMs: 0, patchMs: 0,
    definitionsMs: 0, commentsMs: 0, simplifyMs: 0, registerMs: 0,
  };
}

/** Run one phase, adding its time to the record: a phase may run in more than one stretch. */
export async function timeSceneReadPhase<T>(
  phase: SceneReadPhase,
  timings: SceneReadTimings | undefined,
  run: () => T | Promise<T>,
): Promise<T> {
  if (!timings) return run();
  const startedAt = Date.now();
  try {
    return await run();
  } finally {
    timings[`${phase}Ms`] += Date.now() - startedAt;
  }
}

/** One read's entry on `globalThis.__flcmReadPhases`, with how it shared Figma's thread (thread-pacer.ts). */
export interface SceneReadPhaseEntry extends SceneReadTimings, ThreadPaceStats {
  roots: number;
}

/**
 * The most entries kept. The sandbox global outlives each run, and nothing but a probe clears it,
 * so without a cap every read of an open plugin's lifetime would stay in memory.
 */
const READ_PHASES_KEPT = 100;

/** Append one finished read's split for a probe to collect, keeping only the latest entries. */
export function recordSceneReadPhases(roots: number, timings: SceneReadTimings, pace: ThreadPaceStats): void {
  const global = globalThis as { __flcmReadPhases?: SceneReadPhaseEntry[] };
  const entries = (global.__flcmReadPhases ??= []);
  entries.push({ roots, ...timings, ...pace });
  if (entries.length > READ_PHASES_KEPT) entries.splice(0, entries.length - READ_PHASES_KEPT);
}
