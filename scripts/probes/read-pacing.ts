/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE: does a long read let Figma breathe (thread-pacer.ts), stop at a cancel, and say what
// changed under it (read-changes.ts)? A heavy page in a real file answers what only Figma can: what a
// pause costs, whether a hidden window's timers stall, and when Figma delivers change events.
//
// The whole page is read in the foreground and then the background. A timer chained inside the run
// measures the longest the thread went unanswered; the read's phases and pauses come from
// __flcmReadPhases. Without pausing, a read takes its time less the time it spent paused: the before.
//
// Runbook: run it on a plugin of its own, so a protocol bump here never locks out the shared one.
//   1. Run it once with a state dir of its own, which installs this checkout's plugin in
//      <dir>/figma-plugin: FRAMELINK_STATE_DIR=<dir> PROBE_PAGE=Website pnpm probe:read-pacing.
//      Give that folder's manifest.json its own `id` and `name`, import it in Figma once, open
//      it in the file and run again. A plugin rebuild rewrites the manifest: rename it again.
//   3. Nothing more by hand. For the background read the probe hides Figma's app for that one read
//      (macOS, through System Events), and shows it again; elsewhere that read is skipped.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

const PAGE = process.env.PROBE_PAGE ?? "Website";
// Where the foreground read is written, to diff one acquisition against another (export-read/diff.ts).
const SAVE_READ = process.env.PROBE_SAVE_READ;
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
  for (const line of reply.console) if (line.startsWith("[info]")) probe.log(`${label}: ${line}`);
  probe.log(
    `${label}: read ${timing.readMs} ms, round trip ${roundTripMs} ms, ${timing.nodes} nodes, ` +
      `timer ticked ${timing.ticks}× with the longest gap ${timing.longestUnansweredMs} ms`,
  );
  probe.log(`${label}: phases ${JSON.stringify(timing.phases)}`);
  if (warnings.length) probe.log(`${label}: warnings ${JSON.stringify(warnings)}`);
  return { label, roundTripMs, timing, warnings, read: JSON.stringify(read) };
}

// Hide or show Figma's app: a hidden window is where Figma slows the plugin's timers.
function setFigmaVisible(visible: boolean): boolean {
  const script = `tell application "System Events" to set visible of process "Figma" to ${visible}`;
  return spawnSync("osascript", ["-e", script]).status === 0;
}

/**
 * How a write meets the read of a probe frame big enough to pause: an flcm verb unawaited beside it
 * or awaited before it, or a raw figma write landing at a pause 300 ms in, which only its change
 * event reveals, as a person's edit would be. With Figma not frontmost its timers slow, and the
 * rename can land after the read: the line says when each happened, so "no warning" can be judged.
 */
type WriteMeetsRead = "verb beside" | "verb before" | "raw beside";

function ownWriteCode(probe: LiveProbe, target: "taken" | "apart", write: WriteMeetsRead): string {
  const node = target === "taken" ? "read.children[3000]" : "apart";
  const run = {
    "verb beside": `await Promise.all([flcm.get(read.id), flcm.edit(${node}.id, { width: 321 })]);`,
    "verb before": `await flcm.edit(${node}.id, { width: 321 });\nawait flcm.get(read.id);`,
    "raw beside": `const t0 = Date.now(); let readEnd, renamed;
await Promise.all([flcm.get(read.id).then(() => (readEnd = Date.now() - t0)), new Promise((resolve) => setTimeout(resolve, 300)).then(() => { ${node}.name = ${JSON.stringify(probe.nodeName("renamed mid-read"))}; renamed = Date.now() - t0; })]);
console.info("rename landed " + renamed + " ms in, the read ended " + readEnd + " ms in");`,
  }[write];
  return `
const page = figma.root.children.find((p) => p.name === ${JSON.stringify(PAGE)});
await figma.setCurrentPageAsync(page);
const read = figma.createFrame();
read.name = ${JSON.stringify(probe.nodeName("read"))};
for (let i = 0; i < 6000; i++) read.appendChild(figma.createRectangle());
const apart = figma.createFrame();
apart.name = ${JSON.stringify(probe.nodeName("apart"))};
apart.x = -10000;
${run}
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
    if (SAVE_READ) writeFileSync(SAVE_READ, foreground.read);

    // Hidden for this one read only: the person at the machine gets Figma back as soon as it ends.
    let background: PageRead | null = null;
    if (setFigmaVisible(false)) {
      try {
        await new Promise((resolve) => setTimeout(resolve, BACKGROUND_LEAD_MS));
        background = await readPage(probe, "background");
      } finally {
        setFigmaVisible(true);
      }
    } else probe.log("background: couldn't hide Figma, so the background read is unverified");
    const same = background ? (foreground.read === background.read ? "match" : "DIFFER") : "n/a";
    probe.log(`foreground and background reads: ${same}`);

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
      ["taken", "verb beside", "a warning"],
      ["apart", "verb beside", "no warning"],
      ["taken", "verb before", "no warning"],
      ["taken", "raw beside", "a warning"],
      ["apart", "raw beside", "no warning"],
    ] as const) {
      const reply = await probe.execute(ownWriteCode(probe, target, write));
      const warned = reply.console.filter(
        (line) => line.includes("while it ran") || line.includes("while this read ran"),
      );
      const when = reply.console.find((l) => l.includes("rename landed"));
      const line = `${write} the read, on ${target === "taken" ? "a node it took" : "an unrelated frame"} (expect ${expected}): ${reply.errors ?? JSON.stringify(warned)}${when ? ` (${when.replace("[info] ", "")})` : ""}`;
      probe.log(line);
      writes.push(line);
      await probe.sweep();
    }

    console.log(
      [
        "\n| read | read ms | unpaused est. ms | round trip ms | snapshot / definitions / simplify / register ms | pauses / paused ms | longest stretch ms | longest timer gap ms |",
        "|---|---|---|---|---|---|---|---|",
        row(foreground),
        ...(background ? [row(background)] : []),
      ].join("\n"),
    );
    console.log(
      [
        `\nforeground and background reads: ${same}`,
        `cancel 3 s in: ${cancelOutcome}, answered ${cancelLagMs} ms later`,
        ...writes,
      ].join("\n"),
    );
    return "see the table and lines above";
  },
});
