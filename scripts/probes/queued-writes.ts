/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for two runtime holes no headless harness can close on its own — the reply outrunning
// the verb queue, and a runtime the agent kept past its own reply. A standing runbook: re-run it
// whenever executeCode's finally, the mutation lock's chain, or the FlcmHost surface changes shape.
//
// What it drives against the REAL plugin:
//   1. Queued write — `Promise.all([flcm.edit(<bad>), flcm.render(<good>)])`. The batch rejects on
//      the edit, but the render's slot was reserved synchronously, so the write is still coming.
//      The reply must not go out over a canvas that is still moving: it has to drain first and say
//      so. Pre-fix this FAILS — the reply arrives with no warning and the frame appears afterwards.
//   2. Stale runtime — call A stashes `flcm` on globalThis; call B writes through it. Its host
//      answers for a run nobody is waiting on (cancellation permanently false, a dead egress, its
//      own second mutation queue), so it must refuse. Pre-fix this FAILS — the write lands.
//
// Runbook (minutes, not a rebuild):
//   1. pnpm build:plugin in the checkout under test, then close and reopen the Framelink plugin in
//      any (scratch) file, so it runs the build you just made. (A plugin imported from another
//      worktree's manifest needs this worktree's plugin/manifest.json imported once first.)
//   2. pnpm probe:queued-writes              (this script)
//   3. When the plugin asks, click Allow (live-probe.ts names the env that picks the file).
// The probe creates one small frame and reads it back; the harness deletes it. Safe to re-run.

import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

// The agent's shape from the DX notes, verbatim in spirit: a batch that rejects fast while its
// sibling's slot is already reserved. `0:0` is the document node, which no edit can touch.
const queuedWrite = (survivor: string) => `
let caught = null;
try {
  await Promise.all([
    flcm.edit("0:0", { name: "nope" }),
    flcm.render({ type: "FRAME", name: ${JSON.stringify(survivor)}, width: 40, height: 40 }),
  ]);
} catch (e) { caught = String(e.message || e); }
return { caught };
`;

const stashAndFind = (survivor: string) => `
globalThis.__flcmProbeStale = flcm;
return { found: await flcm.find({ name: ${JSON.stringify(survivor)} }) };
`;

const staleWrite = (survivorId: string, staleMark: string) => `
try {
  await __flcmProbeStale.edit(${JSON.stringify(survivorId)}, { name: ${JSON.stringify(staleMark)} });
  return { wrote: true };
} catch (e) { return { refusal: String(e.message || e) }; }
`;

async function runQueuedWritesProbe(probe: LiveProbe): Promise<string> {
  const survivor = probe.nodeName("queued survivor");
  // Still the probe's name, so a stale write that lands is swept too.
  const staleMark = probe.nodeName("stale write");

  // ---- 1. The reply must not outrun the queued render. ----
  probe.log("sending the queued-write batch");
  const first = await probe.execute(queuedWrite(survivor));
  if (first.errors) probe.fail(`the probe script errored in the sandbox:\n${first.errors}`);
  const { caught } = first.result as { caught: string | null };
  if (!caught)
    probe.fail(
      "the batch did NOT reject — this probe needs the edit to fail; check that `0:0` is still unwritable.",
    );
  probe.log(`batch rejected as designed: ${caught}`);

  const warning = first.console.find((line) => line.includes("finished after your code returned"));
  if (!warning)
    probe.fail(
      `the reply carried no settled-after-return warning, so the run replied without draining its ` +
        `verb queue — the queued render is landing AFTER the agent was told the call was done ` +
        `(console: ${JSON.stringify(first.console)}).`,
    );
  probe.log(`reply names the late write: ${warning}`);

  // The write must already be on the canvas at reply time — a follow-up read is only allowed to
  // confirm what the first reply already accounted for.
  const { found } = await probe.evaluate<{ found: (string | { id: string })[] }>(
    stashAndFind(survivor),
  );
  if (found.length !== 1)
    probe.fail(
      `expected exactly one ${survivor} on the canvas after the drain, saw ${JSON.stringify(found)}.`,
    );
  const survivorId = typeof found[0] === "string" ? found[0] : found[0].id;
  probe.log(`the queued render is on the canvas and accounted for (${survivorId}) ✓`);

  // ---- 2. The stashed runtime must refuse. ----
  const stale = await probe.evaluate<{ wrote?: true; refusal?: string }>(
    staleWrite(survivorId, staleMark),
  );
  if (stale.wrote)
    probe.fail(
      `a runtime stored on globalThis in an EARLIER call still wrote — it renamed the probe frame ` +
        `to ${staleMark}. Its run is settled, so nothing can cancel or wait for that write.`,
    );
  if (!/already finished and replied/.test(stale.refusal ?? ""))
    probe.fail(
      `the stale runtime refused, but not as a finished run: ${JSON.stringify(stale.refusal)}`,
    );
  probe.log(`stale runtime refused: ${stale.refusal}`);

  return (
    `the reply waited for a write queued behind a rejected batch (and named it), and a ` +
    `runtime kept past its own reply refused to write.\n` +
    `Both holes from AGENT-DX-NOTES §4 and §8 are CLOSED live.`
  );
}

void defineLiveProbe({
  name: "queued-writes",
  banner:
    "Framelink probe: a reply outrunning its own writes, and a runtime kept past its reply. Open the plugin in a scratch file and allow this project when it asks.",
  bridge: () => ({ capabilities: new Map([["images.fetch", async () => ({})]]) }),
  run: runQueuedWritesProbe,
});
