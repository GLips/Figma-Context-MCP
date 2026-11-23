/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Long plugin work hands Figma its thread back now and then, so the canvas keeps repainting and
// taking input while it runs. Only a task boundary does that: awaiting a resolved or native promise
// is a microtask and keeps the thread. So the work asks `due()` per item, and once WORK_MS has gone
// by since the last pause, everything waits on one setTimeout(0).
//
// One pause at a time, shared: work that reads siblings concurrently asks from many branches, and a
// branch that didn't wait would keep the thread busy on microtasks while the others paused.
//
// A leaf both bundles import: the preamble paces reads, the host paces the reply it sends them in.

/** Work this long, then pause. */
const WORK_MS = 50;
/**
 * A hidden window can slow chained timers to one tick a second, or a minute (figma-pause.ts). Nobody
 * watches a hidden window repaint, so a pause this late ends pausing for the rest of the work. With
 * no pause, no message reaches the plugin either: a cancel then lands when the work ends.
 */
const PAUSE_OVERRUN_MS = 250;

export interface ThreadPaceStats {
  pauses: number;
  /** Wall time spent paused, Figma's own work in it included. */
  pausedMs: number;
  /** The longest the work held the thread between pauses, the stretch still running included. */
  longestStretchMs: number;
}

export interface ThreadPacer {
  /**
   * The pause to await when one is due; otherwise undefined, so the caller awaits nothing. Ask again
   * after awaiting it, in the same continuation as the work that follows (`for (let pause =
   * pace.due(); pause; pause = pace.due()) await pause;`): thousands of waiting branches resume one
   * after another, and those behind must wait out the next pause the ones ahead used the time up for.
   */
  readonly due: () => Promise<void> | undefined;
  /** A pause now, however long the work has run; undefined once pausing has stopped. */
  pauseNow(): Promise<void> | undefined;
  stats(): ThreadPaceStats;
  /** When the latest pause that has ended began; undefined before the first one ends. */
  lastPauseStartedAt(): number | undefined;
}

/**
 * A pacer for one piece of work. `interrupt` wraps each pause, for work that must stop at a pause
 * (a cancelled run): a rejection rejects every branch waiting on it.
 */
export function createThreadPacer(interrupt?: (pause: Promise<void>) => Promise<void>): ThreadPacer {
  let resumedAt = Date.now();
  let pending: Promise<void> | undefined;
  let stopped = false;
  let lastPauseStartedAt: number | undefined;
  const stats: ThreadPaceStats = { pauses: 0, pausedMs: 0, longestStretchMs: 0 };
  const pause = (): Promise<void> | undefined => {
    if (pending || stopped) return pending;
    const pausedAt = Date.now();
    stats.longestStretchMs = Math.max(stats.longestStretchMs, pausedAt - resumedAt);
    const timer = new Promise<void>((resolve) => setTimeout(resolve, 0));
    pending = (interrupt ? interrupt(timer) : timer).finally(() => {
      resumedAt = Date.now();
      lastPauseStartedAt = pausedAt;
      stats.pauses++;
      stats.pausedMs += resumedAt - pausedAt;
      if (resumedAt - pausedAt > PAUSE_OVERRUN_MS) stopped = true;
      pending = undefined;
    });
    return pending;
  };
  const due = (): Promise<void> | undefined => (pending || Date.now() - resumedAt >= WORK_MS ? pause() : undefined);
  return {
    due,
    pauseNow: pause,
    stats: () => ({ ...stats, longestStretchMs: Math.max(stats.longestStretchMs, pending ? 0 : Date.now() - resumedAt) }),
    lastPauseStartedAt: () => lastPauseStartedAt,
  };
}

/**
 * Work written once for two callers: one that must finish it now, synchronously (a console line,
 * captured as it is logged), and one that can wait (a reply). It yields each pause its pacer asks for,
 * and a pacer is given only by the caller that waits.
 */
export type PausableWork<T> = Generator<Promise<void>, T, void>;

/**
 * Inside pausable work, before each item: `if (pace?.due()) yield* pausesDue(pace);`. The check
 * first, so an item with no pause due makes no generator. Asks again after each pause.
 */
export function* pausesDue(pace: ThreadPacer | undefined): Generator<Promise<void>, void, void> {
  for (let pause = pace?.due(); pause; pause = pace?.due()) yield pause;
}

/** Finish work now. Work given no pacer yields nothing, so nothing is skipped. */
export function finishWorkNow<T>(work: PausableWork<T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** Finish work, waiting out each pause it yields. */
export async function finishWorkPaced<T>(work: PausableWork<T>): Promise<T> {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    await step.value;
  }
}
