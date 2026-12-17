/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgentSessions } from "./agent-sessions.js";

const SHOWING = () => ({ id: "0:1", name: "Page 1" });
const SCOPE = { credentialId: "credential", ownerId: "owner", project: "/project", documentId: "0123456789abcdef" };
const open = (sessions: ReturnType<typeof createAgentSessions>, handle: string) => {
  const admission = sessions.admit(SCOPE, { handle, create: true }, SHOWING);
  assert.equal(admission.kind, "admitted");
  return (admission as Extract<typeof admission, { kind: "admitted" }>).session;
};

test("a session over its budget is cleared, and its handle no longer resumes", async () => {
  const sessions = createAgentSessions({ sessionBudgetBytes: 10_000, totalBudgetBytes: 1_000_000 });
  const session = open(sessions, "one");
  session.store = { ids: ["1:2"] };
  assert.equal(await sessions.release(session), null);
  assert.equal(sessions.admit(SCOPE, { handle: "one", create: false }, SHOWING).kind, "admitted");
  session.store.kept = "x".repeat(10_000);
  assert.match((await sessions.release(session)) ?? "", /this session was cleared .* no longer resumes/);
  assert.equal(sessions.admit(SCOPE, { handle: "one", create: false }, SHOWING).kind, "not-found");
});

test("past the total budget the least recently used session goes first, and a pinned one never does", async () => {
  const sessions = createAgentSessions({ sessionBudgetBytes: 10_000, totalBudgetBytes: 20_000 });
  const fill = () => ({ data: "x".repeat(4_000) });
  // Still running, and the least recently used of all: a pin outlives the budget.
  const pinned = open(sessions, "pinned");
  pinned.store = fill();
  const oldest = open(sessions, "oldest");
  oldest.store = fill();
  await sessions.release(oldest);
  const middle = open(sessions, "middle");
  middle.store = fill();
  await sessions.release(middle);
  const newest = open(sessions, "newest");
  newest.store = fill();
  assert.equal(await sessions.release(newest), null);

  assert.equal(sessions.holds(SCOPE, "oldest"), false);
  assert.equal(sessions.holds(SCOPE, "pinned"), true);
  assert.equal(sessions.holds(SCOPE, "middle"), true);
  assert.equal(sessions.holds(SCOPE, "newest"), true);
});
