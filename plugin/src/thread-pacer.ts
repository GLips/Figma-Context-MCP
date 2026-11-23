/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Long plugin work hands Figma its thread back now and then, so the canvas keeps repainting and
// taking input while it runs. Only a task boundary does that: awaiting a resolved or native promise
// is a microtask and keeps the thread. So the work asks `due()` per item, and once its stretch has gone
// by since the last pause, everything waits on one `yieldThread` (ui-yield.ts).
//
// One pause at a time, shared: work that reads siblings concurrently asks from many branches, and a
// branch that didn't wait would keep the thread busy on microtasks while the others paused.
//
// A leaf both bundles import: the preamble paces reads, the host paces the reply it sends them in.

/**
 * Work this long between pauses while Figma is showing, whatever the pauses cost: Figma answering
 * a click or a scroll comes before a read finishing sooner (Graham, fig-197).
 */
const SHOWING_WORK_MS = 100;
/**
 * Hidden, nobody watches Figma repaint, and a pause can take longer while Figma catches up: work
 * this many times the last pause, so pausing costs at most a tenth of the work.
 */
const HIDDEN_WORK_PER_PAUSE = 10;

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
  /**
   * A pause now, however long the work has run, lasting at least `atLeastMs`: Figma gets its thread
   * back again and again until then, as one pause.
   */
  pauseNow(atLeastMs?: number): Promise<void>;
  stats(): ThreadPaceStats;
  /** When the latest pause that has ended began; undefined before the first one ends. */
  lastPauseStartedAt(): number | undefined;
}

export interface ThreadPacerOptions {
  /** Whether Figma is showing this plugin's window or tab; asked as each stretch ends. */
  isFigmaShowing: () => boolean;
  /** Resolves once Figma has had its thread: a task boundary, never a microtask. */
  yieldThread: () => Promise<void>;
  /**
   * Wraps each pause, for work that must stop at a pause (a cancelled run): a rejection rejects
   * every branch waiting on it.
   */
  interrupt?: (pause: Promise<void>) => Promise<void>;
}

/** A pacer for one piece of work. */
export function createThreadPacer({ isFigmaShowing, yieldThread, interrupt }: ThreadPacerOptions): ThreadPacer {
  let resumedAt = Date.now();
  let pending: Promise<void> | undefined;
  let lastPauseStartedAt: number | undefined;
  // What the last plain pause cost: a pause held to a minimum measures the wait, not Figma.
  let lastPauseMs = 0;
  const stats: ThreadPaceStats = { pauses: 0, pausedMs: 0, longestStretchMs: 0 };
  const pause = (atLeastMs = 0): Promise<void> => {
    if (pending) return pending;
    const pausedAt = Date.now();
    stats.longestStretchMs = Math.max(stats.longestStretchMs, pausedAt - resumedAt);
    const yielded = (async () => {
      do await yieldThread();
      while (Date.now() - pausedAt < atLeastMs);
    })();
    pending = (interrupt ? interrupt(yielded) : yielded).finally(() => {
      resumedAt = Date.now();
      lastPauseStartedAt = pausedAt;
      if (atLeastMs === 0) lastPauseMs = resumedAt - pausedAt;
      stats.pauses++;
      stats.pausedMs += resumedAt - pausedAt;
      pending = undefined;
    });
    return pending;
  };
  const stretchMs = (): number =>
    isFigmaShowing() ? SHOWING_WORK_MS : Math.max(SHOWING_WORK_MS, HIDDEN_WORK_PER_PAUSE * lastPauseMs);
  const due = (): Promise<void> | undefined => {
    if (pending) return pending;
    const worked = Date.now() - resumedAt;
    // The cheap test first: `due` is asked per node, and the host is asked only once a stretch could end.
    return worked >= SHOWING_WORK_MS && worked >= stretchMs() ? pause() : undefined;
  };
  return {
    due,
    // A pause already under way may end sooner than asked: the rest of the minimum is a pause after it.
    pauseNow: (atLeastMs = 0) => {
      if (!pending || atLeastMs === 0) return pause(atLeastMs);
      const until = Date.now() + atLeastMs;
      return pending.then(() => pause(Math.max(0, until - Date.now())));
    },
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
