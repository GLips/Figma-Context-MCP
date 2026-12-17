/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The agents' `session` stores, one per server-minted handle. Each lives under one grant scope
// (installation, owner, project, document) and only in this plugin run's memory: closing the plugin
// loses every one, and a later call naming an old handle is refused, never handed a fresh store.
//
// Bounded by size, never by idle time: each session's measured size (its data, `last`, and a fixed
// entry overhead) against a per-session budget, and their sum against a total, evicting the least
// recently used. A session with a queued or running execution is pinned and never evicted.
import type { SessionRequest } from "./protocol.js";
import { grantKey, type GrantScope } from "./grant-store.js";
import { finishWorkPaced, type ThreadPacer } from "./thread-pacer.js";
import { measureSessionBytes, SESSION_BUDGET_BYTES, SESSION_ENTRY_OVERHEAD_BYTES } from "./session-bytes.js";
import type { PageSummary } from "./preamble/ir.js";

export interface AgentSession {
  readonly handle: string;
  /** The grant scope the session was created under (grant-store.ts grantKey). */
  readonly scope: string;
  /** Built by the server-shipped preamble on the session's first run (FlcmHost.getSession). */
  store: Record<string, unknown> | undefined;
  /**
   * The page the session works on: where its runs render and search by default, and where a
   * screenshot naming it looks (preamble/working-page.ts). The page showing when it was created,
   * until a page verb points it elsewhere; never the page the person moves on to.
   */
  workingPage: PageSummary;
  /** Executions admitted with this session that haven't settled. */
  pins: number;
  /** Measured when its last execution settled. */
  bytes: number;
}

export type SessionAdmission =
  | { kind: "admitted"; session: AgentSession }
  | { kind: "not-found" }
  | { kind: "taken" };

export { SESSION_BUDGET_BYTES, SESSION_ENTRY_OVERHEAD_BYTES };
export const TOTAL_SESSION_BUDGET_BYTES = 32 * 1024 * 1024;

export function createAgentSessions({
  sessionBudgetBytes = SESSION_BUDGET_BYTES,
  totalBudgetBytes = TOTAL_SESSION_BUDGET_BYTES,
}: { sessionBudgetBytes?: number; totalBudgetBytes?: number } = {}) {
  // Insertion order is recency: admitting a session moves it to the end, and eviction starts at
  // the front.
  const sessions = new Map<string, AgentSession>();

  // Past the budget, the size no longer matters, only that it is over.
  function measure(session: AgentSession, pace: ThreadPacer | undefined): Promise<number> {
    return finishWorkPaced(measureSessionBytes(session.store, pace, sessionBudgetBytes));
  }

  function evict(session: AgentSession): void {
    if (sessions.get(session.handle) === session) sessions.delete(session.handle);
  }

  return {
    /** Whether `handle` names a session under `scope`. A session under another scope is not held. */
    holds(scope: GrantScope, handle: string): boolean {
      return sessions.get(handle)?.scope === grantKey(scope);
    },

    /**
     * Drop every session: the file's stamp changed, so the document they were bound to isn't this
     * one any more. A run still holding one finishes with it; its handle resumes nothing after.
     */
    clear(): void {
      sessions.clear();
    },

    /**
     * Pin the session a call arriving under `grantScope` names, creating it if the server minted it,
     * working on `showing()`, the page the person is viewing now. Asked only when creating.
     */
    admit(grantScope: GrantScope, { handle, create }: SessionRequest, showing: () => PageSummary): SessionAdmission {
      const scope = grantKey(grantScope);
      const held = sessions.get(handle);
      if (create) {
        // Checked against every scope: one handle names one session in this plugin run.
        if (held) return { kind: "taken" };
        const session: AgentSession = { handle, scope, store: undefined, workingPage: showing(), pins: 1, bytes: SESSION_ENTRY_OVERHEAD_BYTES };
        sessions.set(handle, session);
        return { kind: "admitted", session };
      }
      if (!held || held.scope !== scope) return { kind: "not-found" };
      held.pins++;
      sessions.delete(handle);
      sessions.set(handle, held);
      return { kind: "admitted", session: held };
    },

    /**
     * A screenshot admitted with `session` settled. It never changes the store, so nothing is measured
     * and its own budget is a run's to enforce, where the agent can be told. The total is checked on
     * stored sizes, so screenshots that only ever create sessions still can't grow past it.
     */
    unpin(session: AgentSession): void {
      session.pins--;
      evictOverTotalBudget();
    },

    /**
     * One execution admitted with `session` settled, ran or not. Enforces the budgets now that the
     * session's size can't change under a run, and returns what the agent must be told, if anything.
     * `last` was copied in only if it fit (preamble/session.ts storeLast), so measuring stops at the
     * budget either way; given `pace`, it pauses.
     */
    async release(session: AgentSession, pace?: ThreadPacer): Promise<string | null> {
      session.bytes = await measure(session, pace);
      // Unpinned only now: while measuring paused, another release's budget pass could have evicted it unseen.
      session.pins--;
      if (session.bytes > sessionBudgetBytes && session.pins === 0) {
        evict(session);
        return sessionClearedNotice(`it held more than the ${megabytes(sessionBudgetBytes)} a session may keep`);
      }
      if (evictOverTotalBudget().includes(session))
        return sessionClearedNotice(`the plugin's sessions outgrew their ${megabytes(totalBudgetBytes)} together`);
      return null;
    },
  };

  /** Evict the least recently admitted unpinned sessions until the rest fit the total; returns them. */
  function evictOverTotalBudget(): AgentSession[] {
    let total = 0;
    for (const each of sessions.values()) total += each.bytes;
    const evicted: AgentSession[] = [];
    for (const oldest of [...sessions.values()]) {
      if (total <= totalBudgetBytes) break;
      if (oldest.pins > 0) continue;
      evict(oldest);
      total -= oldest.bytes;
      evicted.push(oldest);
    }
    return evicted;
  }
}

/** Told when a run's return didn't fit the session beside what it already held (storeLast). */
export const SESSION_LAST_DROPPED_NOTICE =
  `session.last was dropped: with it, this session held more than the ${megabytes(SESSION_BUDGET_BYTES)} a session may keep.`;

export type AgentSessions = ReturnType<typeof createAgentSessions>;

function sessionClearedNotice(why: string): string {
  return `this session was cleared after the run because ${why}. Its handle no longer resumes: start a new session, and keep ids and small specs in session rather than whole reads.`;
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
