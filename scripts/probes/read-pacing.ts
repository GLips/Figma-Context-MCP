/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE: does a long read let Figma breathe (thread-pacer.ts), stop at a cancel, and say what
// changed under it (read-changes.ts)? A heavy page in a real file answers what the mock can't: what a
// pause costs, whether a hidden window's timers stall, and when Figma delivers change events.
//
// The whole page is read in the foreground and then the background. A timer chained inside the run
// measures the longest the thread went unanswered; the read's phases and pauses come from
// __flcmReadPhases. Without pausing, a read takes its time less the time it spent paused: the before.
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

interface ReadPhases {
  pauses: number;
  pausedMs: number;
  longestStretchMs: number;
  [phase: string]: number;
}

interface ReadTiming {
  readMs: number;
  ticks: number;
  longestUnansweredMs: number;
  phases: ReadPhases[];
  nodes: number;
}

interface PageRead {
  label: string;
  roundTripMs: number;
  timing: ReadTiming;
  warnings: string[];
  read: string;
}

// Agent code: switch to the page, time one read of it with a timer ticking beside it. The read is
// returned whole, so the reply path is timed too, by the probe's round trip.
const PAGE_READ = `
globalThis.__flcmReadPhases = [];
const page = figma.root.children.find((p) => p.name === ${JSON.stringify(PAGE)});
if (!page) throw new Error(${JSON.stringify(`no page named ${PAGE}`)});
await figma.setCurrentPageAsync(page);
let ticks = 0, last = Date.now(), longest = 0, ticking = true;
const tick = () => { if (!ticking) return; const now = Date.now(); longest = Math.max(longest, now - last); last = now; ticks++; setTimeout(tick, 0); };
setTimeout(tick, 0);
const started = Date.now();
const read = await flcm.get(page.id);
const readMs = Date.now() - started;
ticking = false;
longest = Math.max(longest, Date.now() - last);
const count = (n) => 1 + (n.children ?? []).reduce((sum, c) => sum + count(c), 0);
return { timing: { readMs, ticks, longestUnansweredMs: longest, phases: globalThis.__flcmReadPhases.slice(), nodes: count(read.node) }, read };`;

async function readPage(probe: LiveProbe, label: string): Promise<PageRead> {
  const started = Date.now();
  const reply = await probe.execute(PAGE_READ);
  const roundTripMs = Date.now() - started;
  if (reply.errors) probe.fail(`${label}: ${reply.errors}`);
  const { timing, read } = reply.result as { timing: ReadTiming; read: unknown };
  const warnings = reply.console.filter((line) => line.startsWith("[warn]"));
  probe.log(
    `${label}: read ${timing.readMs} ms, round trip ${roundTripMs} ms, ${timing.nodes} nodes, ` +
      `timer ticked ${timing.ticks}× with the longest gap ${timing.longestUnansweredMs} ms`,
  );
  probe.log(`${label}: phases ${JSON.stringify(timing.phases)}`);
  if (warnings.length) probe.log(`${label}: warnings ${JSON.stringify(warnings)}`);
  return { label, roundTripMs, timing, warnings, read: JSON.stringify(read) };
}

async function prompt(question: string): Promise<void> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  await lines.question(`\n${question} [Enter] `);
  lines.close();
}

// A probe frame big enough that its read pauses, and one apart from it. `write` is how the edit
// meets the read: unawaited beside it, or awaited before it.
function ownWriteCode(
  probe: LiveProbe,
  target: "taken" | "apart",
  write: "beside" | "before",
): string {
  const edit = `flcm.edit(${target === "taken" ? "read.children[1500]" : "apart"}.id, { width: 321 })`;
  return `
const page = figma.root.children.find((p) => p.name === ${JSON.stringify(PAGE)});
await figma.setCurrentPageAsync(page);
const read = figma.createFrame();
read.name = ${JSON.stringify(probe.nodeName("read"))};
for (let i = 0; i < 3000; i++) read.appendChild(figma.createRectangle());
const apart = figma.createFrame();
apart.name = ${JSON.stringify(probe.nodeName("apart"))};
apart.x = -10000;
${write === "beside" ? `await Promise.all([flcm.get(read.id), ${edit}]);` : `await ${edit};\nawait flcm.get(read.id);`}
return null;`;
}

const row = ({ label, roundTripMs, timing }: PageRead) => {
  const paused = timing.phases.reduce((sum, p) => sum + p.pausedMs, 0);
  const pauses = timing.phases.reduce((sum, p) => sum + p.pauses, 0);
  const stretch = Math.max(...timing.phases.map((p) => p.longestStretchMs));
  const phases = ["snapshot", "definitions", "simplify", "register"]
    .map((phase) => timing.phases.reduce((sum, p) => sum + (p[`${phase}Ms`] ?? 0), 0))
    .join(" / ");
  return `| ${label} | ${timing.readMs} | ${timing.readMs - paused} | ${roundTripMs} | ${phases} | ${pauses} / ${paused} | ${stretch} | ${timing.longestUnansweredMs} |`;
};

void defineLiveProbe({
  name: "read-pacing",
  banner: `Read pacing on the page "${PAGE}": foreground, background, cancel, and changes mid-read.`,
  async run(probe) {
    // Figma loads the page and warms its caches on the first read; the timed reads don't pay that.
    await readPage(probe, "warm-up");
    const foreground = await readPage(probe, "foreground");

    await prompt(
      `Press Enter, then within ${BACKGROUND_LEAD_MS / 1000} s switch Figma to another tab or app, and leave it there until the next prompt.`,
    );
    await new Promise((resolve) => setTimeout(resolve, BACKGROUND_LEAD_MS));
    const background = await readPage(probe, "background");
    const same = foreground.read === background.read;
    probe.log(`foreground and background reads ${same ? "match" : "DIFFER"}`);

    await prompt(
      "Bring Figma back to the front, then press Enter: a read starts and is cancelled 3 s in.",
    );
    const cancel = new AbortController();
    const cancelStarted = Date.now();
    setTimeout(() => cancel.abort(new Error("probe cancel")), CANCEL_AFTER_MS);
    let cancelOutcome: string;
    try {
      const reply = await probe.execute(PAGE_READ, { signal: cancel.signal });
      cancelOutcome = reply.errors ? `errors: ${reply.errors}` : "the read finished uncancelled";
    } catch (error) {
      cancelOutcome = `rejected: ${error instanceof Error ? error.message : String(error)}`;
    }
    const cancelLagMs = Date.now() - cancelStarted - CANCEL_AFTER_MS;
    probe.log(`cancel: ${cancelOutcome}, answered ${cancelLagMs} ms after the cancel`);

    const writes: string[] = [];
    for (const [target, write, expected] of [
      ["taken", "beside", "a warning"],
      ["apart", "beside", "no warning"],
      ["taken", "before", "no warning"],
    ] as const) {
      const reply = await probe.execute(ownWriteCode(probe, target, write));
      const warned = reply.console.filter(
        (line) => line.includes("while it ran") || line.includes("while this read ran"),
      );
      const line = `edit ${write} the read, on ${target === "taken" ? "a node it took" : "an unrelated frame"} (expect ${expected}): ${reply.errors ?? JSON.stringify(warned)}`;
      probe.log(line);
      writes.push(line);
      await probe.sweep();
    }

    await prompt(
      `Press Enter, then while the read runs (~${Math.round(foreground.timing.readMs / 1000)} s) move or rename any layer on "${PAGE}".`,
    );
    const byHand = await readPage(probe, "edited by hand");

    console.log(
      [
        "\n| read | read ms | unpaused est. ms | round trip ms | snapshot / definitions / simplify / register ms | pauses / paused ms | longest stretch ms | longest timer gap ms |",
        "|---|---|---|---|---|---|---|---|",
        row(foreground),
        row(background),
        row(byHand),
      ].join("\n"),
    );
    console.log(
      [
        `\nforeground and background reads ${same ? "match" : "differ"}`,
        `cancel 3 s in: ${cancelOutcome}, answered ${cancelLagMs} ms later`,
        ...writes,
        `edited by hand (expect a warning): ${JSON.stringify(byHand.warnings)}`,
      ].join("\n"),
    );
    return "see the table and lines above";
  },
});
