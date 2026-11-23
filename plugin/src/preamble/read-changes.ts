/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Did the document change under a read? A long read hands Figma its thread back (thread-pacer.ts),
// and any read awaits, so a collaborator's edit, the human's, or this run's own unawaited verb can
// land between two nodes it reads. The result may then show some nodes before the change and some
// after. The read says which nodes; it never rereads: a reread silently doubles a long read and can
// loop forever under live collaboration, and the agent knows whether those nodes matter to it.
//
// Not document-changes.ts, the host's metering observer, which counts LOCAL changes anywhere for a
// whole run. This counts every origin (a collaborator's edit mixes states too), only on what the read
// took, only in its window: from its first document access to the end of its last.
//
// Negative space: variables have no change event, so a variable edited mid-read goes unseen.
import type { ThreadPacer } from "../thread-pacer.js";
import { committedVerbCount } from "./verb-error.js";
import { warnings } from "./warnings.js";

/** What changed under one read, among what it took. */
export interface ReadChanges {
  nodeIds: string[];
  styleIds: string[];
  /**
   * This run committed a verb in the window, and the read counted none of the run's own change
   * events by its end, so which nodes that verb changed is unknown.
   */
  unattributedWrite: boolean;
}

/** What a read took: nodes whose fields it read, nodes whose child list it read too, and styles it named. */
export interface ReadTaken {
  nodes: ReadonlySet<string>;
  lists: ReadonlySet<string>;
  styles: ReadonlySet<string>;
}

/**
 * Figma delivers a change's event at the first task boundary at least this long after the change
 * (measured live, scripts/probes/event-latency.ts: 102–105 ms). So an event delivered after a
 * boundary that began this far into the read is a change made during it; one delivered sooner may
 * predate it, such as the agent's own write just before, and is not counted.
 *
 * Negative space: a change in a read's first ~100 ms goes unseen.
 */
const FIGMA_EVENT_DELAY_MS = 100;
// Waited out as a read that could still count a change ends, so a change in its last stretch arrives.
// Through the read's pauses, never a timer: a hidden window can stop firing the plugin's timers.
const LAST_EVENTS_WAIT_MS = FIGMA_EVENT_DELAY_MS + 20;

export interface ReadChangeWatch {
  /** End the window and judge it. `taken` is asked only when something changed. */
  close(taken: () => ReadTaken): Promise<ReadChanges>;
  /** Stop listening without judging: the read failed. Safe after close. */
  stop(): void;
}

/** Start a read's window, before its first document access; `pace` is the read's. */
export function watchReadChanges(pace: ThreadPacer): ReadChangeWatch {
  const openedAt = Date.now();
  const madeDuringRead = (): boolean => (pace.lastPauseStartedAt() ?? -Infinity) - FIGMA_EVENT_DELAY_MS >= openedAt;
  // Below scene access, like the host's observer: a subscription is no scene read. Every page, since
  // a read's definitions can live on any of them; what counts is filtered by what the read took.
  const pages = [...figma.root.children];
  const nodeChanges: NodeChange[] = [];
  const styleIds = new Set<string>();
  let ownEventSeen = false;
  const committedAtStart = committedVerbCount();
  const onNodeChange = (event: NodeChangeEvent): void => {
    if (!madeDuringRead()) return;
    for (const change of event.nodeChanges) {
      nodeChanges.push(change);
      if (change.origin === "LOCAL") ownEventSeen = true;
    }
  };
  const onStyleChange = (event: StyleChangeEvent): void => {
    if (!madeDuringRead()) return;
    for (const change of event.styleChanges) styleIds.add(change.id);
  };
  for (const page of pages) page.on("nodechange", onNodeChange);
  figma.on("stylechange", onStyleChange);
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    for (const page of pages) if (!page.removed) page.off("nodechange", onNodeChange);
    figma.off("stylechange", onStyleChange);
  };
  return {
    async close(taken) {
      const wrote = committedVerbCount() !== committedAtStart;
      try {
        if (madeDuringRead()) for (const until = Date.now() + LAST_EVENTS_WAIT_MS; Date.now() < until; ) await pace.pauseNow();
      } finally {
        stop();
      }
      if (!nodeChanges.length && !styleIds.size) return { nodeIds: [], styleIds: [], unattributedWrite: wrote };
      const took = taken();
      const nodeIds = new Set<string>();
      // A node now under a parent whose child list the read took counts as well: created or moved
      // there, it is missing from a list the result shows.
      for (const { id, node } of nodeChanges) {
        if (took.nodes.has(id) || took.lists.has(id) || (!node.removed && node.parent && took.lists.has(node.parent.id))) nodeIds.add(id);
      }
      return {
        nodeIds: [...nodeIds],
        styleIds: [...styleIds].filter((id) => took.styles.has(id)),
        unattributedWrite: wrote && !ownEventSeen,
      };
    },
    stop,
  };
}

const NAMED = 5;

/** The read's warning, in the shape of the unreadable one, when anything it took changed under it. */
export function reportReadChanges(verb: string, changes: ReadChanges): void {
  const changed = [...changes.nodeIds, ...changes.styleIds.map((id) => `style ${id}`)];
  if (changed.length) {
    const named = changed.slice(0, NAMED).join(", ") + (changed.length > NAMED ? ` and ${changed.length - NAMED} more` : "");
    warnings.add({
      id: null,
      message: `flcm.${verb}: ${changed.length} node(s) or style(s) this read took changed while it ran (${named}), so the result ` +
        "may show some of them before the change and some after. If they matter, read them again.",
    });
  } else if (changes.unattributedWrite) {
    warnings.add({
      id: null,
      message: `flcm.${verb}: a write of this run's landed while this read ran (an unawaited verb), so the result may show ` +
        "what it changed partly before and partly after. Await the write before reading, or read again.",
    });
  }
}
