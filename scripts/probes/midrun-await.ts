/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for protocol 2's load-bearing runtime assumption (flcm edit surface, Phase 1 step
// zero) — a standing runbook, not a one-shot: re-run it whenever the eval wrapper, the preamble's
// image await, or the plugin's WS dispatch changes shape, since no headless harness can answer this.
//
// The assumption everything in protocol 2 rests on: the QuickJS sandbox can SUSPEND on an await
// while the plugin main thread round-trips the WS bridge (postMessage → ui.ts relay → server) and
// resumes when the reply arrives — including a deliberately SLOW (multi-second) reply. This script
// drives exactly that against the REAL plugin and prints a clear PASS/FAIL. It fetches no network
// images: the server-side image handler is stubbed to wait 4s and answer with an inline 1×1 PNG,
// so the delay itself is the thing under test.
//
// Runbook (minutes, not a rebuild):
//   1. pnpm build:plugin in the checkout under test, then close and reopen the Framelink plugin in
//      any (scratch) file, so it runs the build you just made. (A plugin imported from another
//      worktree's manifest needs this worktree's plugin/manifest.json imported once first.)
//   2. pnpm probe:midrun-await               (this script)
//   3. When the plugin asks, click Allow (live-probe.ts names the env that picks the file).
// The probe renders one small frame with two image fills, verifies the suspension, and prints
// PASS/FAIL; the harness deletes the frame. Safe to re-run.
//
// First live PASS: 2026-08-07 — 4113ms suspension across a 4000ms-held reply, one execute, one
// image request, no re-execution; a second run then cleaned up (the loop survived). If a future
// run FAILS on the suspension assert, whatever changed the eval wrapper / image await / WS
// dispatch broke the suspension the whole protocol rests on — that change must be revisited.

import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

const SLOW_REPLY_MS = 4000;
// A valid 1×1 transparent PNG — figma.createImage validates real image bytes.
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let imagesRequests = 0;

const probeCode = ({ nodeName }: LiveProbe) => `
const t0 = Date.now();
const built = await flcm.render(
  { type: "FRAME", name: ${JSON.stringify(nodeName("midrun await"))}, width: 120, height: 60, layout: { mode: "row", gap: 8, padding: 8 }, children: [
    { type: "RECTANGLE", width: 40, height: 40, fill: flcm.image("https://probe.invalid/a.png") },
    { type: "RECTANGLE", width: 40, height: 40, fill: flcm.image("https://probe.invalid/b.png") },
  ] },
);
return { elapsedMs: Date.now() - t0 };
`;

void defineLiveProbe({
  name: "midrun-await",
  banner:
    "Framelink step-zero probe: mid-run await across the live WS bridge. Open the plugin in a scratch file and allow this project when it asks.",
  bridge: (log) => ({
    capabilities: new Map([
      [
        "images.fetch",
        async (payload: unknown) => {
          const urls = payload as string[];
          imagesRequests++;
          log(
            `plugin asked for ${urls.length} image url(s) MID-RUN — holding the reply ${SLOW_REPLY_MS}ms…`,
          );
          await new Promise((resolve) => setTimeout(resolve, SLOW_REPLY_MS));
          log("releasing the image reply");
          return Object.fromEntries(urls.map((url) => [url, TINY_PNG_B64]));
        },
      ],
    ]),
  }),
  async run(probe) {
    const runStart = Date.now();
    const { elapsedMs } = await probe.evaluate<{ elapsedMs: number }>(probeCode(probe));
    probe.log(
      `run completed: sandbox-side elapsed ${elapsedMs}ms, wall ${Date.now() - runStart}ms, image requests: ${imagesRequests}`,
    );
    if (elapsedMs < SLOW_REPLY_MS)
      probe.fail(
        `the sandbox did NOT suspend across the slow reply (elapsed ${elapsedMs}ms < ${SLOW_REPLY_MS}ms) — ` +
          `the render resolved without waiting for the server, which should be impossible.`,
      );
    if (imagesRequests !== 1)
      probe.fail(
        `expected exactly 1 mid-run image request, saw ${imagesRequests} — check the bridge logs above.`,
      );
    // The loop must survive the suspension: a second run has to execute.
    if ((await probe.evaluate<string>(`return "alive";`)) !== "alive")
      probe.fail("the run after the suspension did not come back alive.");
    probe.log("a second run executed — the loop survived the suspension ✓");
    return (
      `the sandbox suspended ${elapsedMs}ms on a mid-run await across a real WS round-trip ` +
      `(one execute, one image request, no re-execution), and kept working afterwards.\n` +
      `Protocol 2's load-bearing assumption is CONFIRMED live.`
    );
  },
});
