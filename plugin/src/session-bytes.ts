/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What a session's data costs, counted one way on both sides of the sandbox: the host measuring a
// store (agent-sessions.ts) and the preamble copying a return into `session.last` (preamble/session.ts),
// so the two can't disagree about what fits. An estimate, not a heap size, and in its own unit:
// elision counts JSON characters, which this never is.
import { pausesDue, type PausableWork, type ThreadPacer } from "./thread-pacer.js";

export const SESSION_BUDGET_BYTES = 4 * 1024 * 1024;
// Charged to every session, empty or not, so many small sessions still meet the total budget.
export const SESSION_ENTRY_OVERHEAD_BYTES = 1024;

/**
 * What `value` costs on its own, not counting what it holds: a string by its characters, an object by
 * a fixed overhead and its keys, anything else a fixed size. `counted`: met before, so a reference.
 */
export function sessionValueBytes(value: unknown, counted = false): number {
  if (typeof value === "string") return 16 + value.length * 2;
  if (counted || value === null || typeof value !== "object") return 8;
  let bytes = 32;
  for (const key of Object.keys(value)) bytes += 16 + key.length * 2;
  return bytes;
}

/**
 * A session store's size: its plain data (session.ts makes it plain), an object stored twice counted
 * once, plus the entry overhead. Counting stops once past `stopAbove`, so a store over it measures as
 * just over it.
 */
export function* measureSessionBytes(store: unknown, pace: ThreadPacer | undefined, stopAbove: number): PausableWork<number> {
  const seen = new Set<object>();
  const unmeasured: unknown[] = [store];
  let bytes = SESSION_ENTRY_OVERHEAD_BYTES;
  while (unmeasured.length && bytes <= stopAbove) {
    const value = unmeasured.pop();
    const repeat = value !== null && typeof value === "object" && seen.has(value);
    bytes += sessionValueBytes(value, repeat);
    if (repeat || value === null || typeof value !== "object") continue;
    if (pace?.due()) yield* pausesDue(pace);
    seen.add(value);
    for (const key of Object.keys(value)) unmeasured.push((value as Record<string, unknown>)[key]);
  }
  return bytes;
}
