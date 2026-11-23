/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE: does a long read let Figma breathe (thread-pacer.ts), stop at a cancel, and say what
// changed under it (read-changes.ts)? A heavy page in a real file answers what the mock can't: what a
// pause costs, whether a hidden window's timers stall, and when Figma delivers change events.
//
// Each whole-page read runs twice, unpaced (the before, through the pacer's diagnostic switch) and
// paced, foreground and then background. A timer chained inside the run measures the longest the
// thread went unanswered; the read's own phases and pause counts come from __flcmReadPhases.
//
// Runbook: run it on a plugin of its own, so a protocol bump here never locks out the shared one.
//   1. `pnpm build:plugin`, then copy plugin/dist/{code.js,ui.html} into <dir>/dist beside a copy of
//      plugin/manifest.json with its own `id` and `name`; import that manifest in Figma once.
//   2. Open that plugin in the file, then run, with a state dir of its own for pairing:
//      FRAMELINK_STATE_DIR=<dir> PROBE_PAGE=Website pnpm probe:read-pacing
//   3. Follow the prompts: one asks you to put Figma in the background, one to edit a layer mid-read.

import { createInterface } from "node:readline/promises";
import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

const PAGE = process.env.PROBE_PAGE ?? "Website";
const CANCEL_AFTER_MS = 3_000;
const BACKGROUND_LEAD_MS = 5_000;

interface ReadTiming {
  readMs: number;
  ticks: number;
  longestUnansweredMs: number;
  phases: Record<string, number>[];
  warnings: string[];
  nodes: number;
}

// Agent code: switch to the page, time one read of it with a timer ticking beside it. The read is
// returned whole, so the reply path is timed too, by the probe's round trip.
function pageReadCode(paced: boolean, read: string): string {
  return `
globalThis.__flcmThreadPacingOff = ${!paced};
globalThis.__flcmReadPhases = [];
const page = figma.root.children.find((p) => p.name === ${JSON.stringify(PAGE)});
if (!page) throw new Error("no page named ${PAGE}");
await figma.setCurrentPageAsync(page);
let ticks = 0, last = Date.now(), longest = 0, ticking = true;
const tick = () => { if (!ticking) return; const now = Date.now(); longest = Math.max(longest, now - last); last = now; ticks++; setTimeout(tick, 0); };
setTimeout(tick, 0);
const started = Date.now();
const read = await ${read};
const readMs = Date.now() - started;
ticking = false;
longest = Math.max(longest, Date.now() - last);
const count = (n) => 1 + (n.children ?? []).reduce((sum, c) => sum + count(c), 0);
return { timing: { readMs, ticks, longestUnansweredMs: longest, phases: globalThis.__flcmReadPhases.slice(), nodes: count(read.node), warnings: [] }, read };`;
}

async function timePageRead(probe: LiveProbe, label: string, paced: boolean) {
  const started = Date.now();
  const reply = await probe.execute(pageReadCode(paced, "flcm.get(page.id)"));
  const roundTripMs = Date.now() - started;
  if (reply.errors) probe.fail(`${label}: ${reply.errors}`);
  const { timing, read } = reply.result as { timing: ReadTiming; read: unknown };
  timing.warnings = reply.console.filter((line) => line.startsWith("[warn]"));
  probe.log(
    `${label}: read ${timing.readMs} ms, round trip ${roundTripMs} ms (reply ≈ ${roundTripMs - timing.readMs} ms), ` +
      `${timing.nodes} nodes, timer ticked ${timing.ticks}× with the longest gap ${timing.longestUnansweredMs} ms`,
  );
  probe.log(`${label}: phases ${JSON.stringify(timing.phases)}`);
  if (timing.warnings.length) probe.log(`${label}: warnings ${JSON.stringify(timing.warnings)}`);
  return { roundTripMs, timing, read: JSON.stringify(read) };
}

async function prompt(question: string): Promise<void> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  await lines.question(`\n${question} [Enter] `);
  lines.close();
}

// Two probe frames on the page: one big enough that its read pauses, one apart from it.
function ownWriteCode(probe: LiveProbe, unrelated: boolean): string {
  return `
globalThis.__flcmThreadPacingOff = false;
const page = figma.root.children.find((p) => p.name === ${JSON.stringify(PAGE)});
await figma.setCurrentPageAsync(page);
const read = figma.createFrame();
read.name = ${JSON.stringify(probe.nodeName("read"))};
for (let i = 0; i < 3000; i++) read.appendChild(figma.createRectangle());
const apart = figma.createFrame();
apart.name = ${JSON.stringify(probe.nodeName("apart"))};
apart.x = -10000;
const target = ${unrelated ? "apart" : "read.children[1500]"};
// Unawaited on purpose: the write lands at one of the read's pauses.
await Promise.all([flcm.get(read.id), flcm.edit(target.id, { width: 321 })]);
return target.id;`;
}

void defineLiveProbe({
  name: "read-pacing",
  banner: `Read pacing on the page "${PAGE}": before/after, background, cancel, and changes mid-read.`,
  async run(probe) {
    // Figma loads the page and warms its caches on the first read; neither side of the comparison pays that.
    await timePageRead(probe, "warm-up", true);
    const before = await timePageRead(probe, "foreground unpaced", false);
    const after = await timePageRead(probe, "foreground paced", true);
    const same = before.read === after.read;
    probe.log(`paced and unpaced reads ${same ? "match" : "DIFFER"}`);

    await prompt(
      `Press Enter, then within ${BACKGROUND_LEAD_MS / 1000} s switch Figma to another tab or app and leave it there until the next prompt.`,
    );
    await new Promise((resolve) => setTimeout(resolve, BACKGROUND_LEAD_MS));
    const backgroundBefore = await timePageRead(probe, "background unpaced", false);
    const backgroundAfter = await timePageRead(probe, "background paced", true);

    await prompt(
      "Bring Figma back to the front, then press Enter: a read starts and is cancelled 3 s in.",
    );
    const cancel = new AbortController();
    const cancelStarted = Date.now();
    setTimeout(() => cancel.abort(new Error("probe cancel")), CANCEL_AFTER_MS);
    let cancelOutcome: string;
    try {
      const reply = await probe.execute(pageReadCode(true, "flcm.get(page.id)"), {
        signal: cancel.signal,
      });
      cancelOutcome = reply.errors ? `errors: ${reply.errors}` : "the read finished uncancelled";
    } catch (error) {
      cancelOutcome = `rejected: ${error instanceof Error ? error.message : String(error)}`;
    }
    probe.log(
      `cancel: ${cancelOutcome}, ${Date.now() - cancelStarted - CANCEL_AFTER_MS} ms after the cancel`,
    );

    for (const unrelated of [false, true]) {
      const reply = await probe.execute(ownWriteCode(probe, unrelated));
      const warned = reply.console.filter(
        (line) => line.includes("while it ran") || line.includes("while this read ran"),
      );
      probe.log(
        `own unawaited write on ${unrelated ? "an unrelated frame" : "a node the read took"} (${String(reply.result)}): ${reply.errors ?? JSON.stringify(warned)}`,
      );
      await probe.sweep();
    }

    await prompt(
      `Press Enter, then while the read runs (~${Math.round(after.timing.readMs / 1000)} s) move or rename any layer on "${PAGE}".`,
    );
    const byHand = await timePageRead(probe, "edited by hand", true);

    const row = (label: string, run: { roundTripMs: number; timing: ReadTiming }) =>
      `| ${label} | ${run.timing.readMs} | ${run.roundTripMs} | ${run.timing.longestUnansweredMs} | ${run.timing.phases.map((p) => `${p.pauses}/${p.pausedMs}`).join(", ")} |`;
    console.log(
      [
        "\n| read | read ms | round trip ms | longest gap ms | pauses/paused ms |",
        "|---|---|---|---|---|",
        row("foreground unpaced", before),
        row("foreground paced", after),
        row("background unpaced", backgroundBefore),
        row("background paced", backgroundAfter),
      ].join("\n"),
    );
    // Leave the diagnostic switch off for whatever runs next.
    await probe.execute("globalThis.__flcmThreadPacingOff = false; return null;");
    return `reads ${same ? "match" : "differ"}; by hand: ${JSON.stringify(byHand.timing.warnings)}; cancel: ${cancelOutcome}`;
  },
});
