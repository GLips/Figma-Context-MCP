/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The one way a live probe runs and ends. Each run targets the probe's document through the shared
// driver (pairing at this terminal first if needed, then Allow) and executes under the execution id
// that targeting minted, uncharged, with the preamble built from this checkout. However the probe
// ends, every root it made is swept in a separate run before the process exits, and the harness
// alone owns the exit code.
//
// Every node or page a probe creates at the top level must be named through `nodeName`: the name carries
// this run's cleanup identity, and the sweep removes exactly those. A name, not "whatever is new on
// the page": the probe file may be a person's scratch file, and the sweep must never take their work.
//
// FIGMA_DOCUMENT names the file by the document id the plugin stamped (a refusal lists them);
// FIGMA_FILE_KEY by its key, where the plugin build reports one. With neither, the one open file.
// FRAMELINK_STATE_DIR keeps the probe's pairing apart from your normal server's.
//
// Before it connects, a probe builds this checkout's plugin and installs it in the state dir's
// figma-plugin folder, the one Figma loads (under FRAMELINK_STATE_DIR, that dir's own copy instead),
// then refuses any plugin still running another build: reopen the plugin and rerun. A worktree that
// bumps the protocol takes that shared folder over, as intended for testing it, and the install
// never replaces a newer one. To go back: pull the branch with the newer protocol, or delete the
// folder and rerun.

import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { WS_PORT_BLOCK, type ExecuteCodeResult } from "../../plugin/src/protocol.js";
import { buildSandboxPreamble } from "../../plugin/src/preamble/index.mjs";
import { PluginBridge } from "../../src/commercial/plugin-bridge/bridge.js";
import {
  describeFigmaPluginInstall,
  figmaPluginDir,
  installFigmaPlugin,
} from "../../src/commercial/plugin-bridge/plugin-folder.js";
import { buildShippedFigmaPlugin } from "../../plugin/build.mjs";
import { parseCallIntent } from "../../src/commercial/plugin-bridge/call-intent.js";
import { callWaitLine } from "../../src/commercial/plugin-bridge/call-wait.js";
import {
  parseDocumentId,
  type DocumentId,
} from "../../src/commercial/plugin-bridge/document-id.js";
import {
  targetForPluginCall,
  type PluginCallPairing,
} from "../../src/commercial/plugin-bridge/plugin-call-link.js";
import { BridgeRequestError } from "../../src/commercial/plugin-bridge/run-ledger.js";
import {
  mintSessionHandle,
  type SessionHandle,
} from "../../src/commercial/plugin-bridge/session-handle.js";
import { terminalPairingCodeAsker } from "../../src/commercial/commands/terminal-pairing.js";
import { figmaFileKey } from "../../src/utils/figma-url.js";
import { exitProcessAfterFlush } from "../../src/process-exit.js";

// A person may be finding the plugin window: long enough not to rush them.
const PROBE_GRANT_WAIT_MS = 10 * 60_000;
// How long the sweep may wait, behind a cancelled run still finishing, before it gives up and the
// probe prints what to delete by hand.
const SWEEP_WAIT_MS = 2 * 60_000;

/** A probe's own failed check: reported as the probe's verdict, never as a crash. */
export class ProbeFailure extends Error {}

/** The session a run binds: a fresh one is created, an existing one resumed. */
export interface ProbeSession {
  handle: SessionHandle;
  create: boolean;
}

export interface LiveProbe {
  log(message: string): void;
  /** The name for a node the probe creates at the top level; the sweep removes every such node. */
  nodeName(label: string): string;
  /**
   * Run code in the probe's document, under its own targeting and execution id, in a fresh session
   * unless one is given. A plugin refusal throws; it means nothing ran. A sandbox error is returned.
   * Aborting `signal` cancels the run, as Ctrl-C does.
   */
  execute(
    code: string,
    options?: { session?: ProbeSession; signal?: AbortSignal },
  ): Promise<ExecuteCodeResult>;
  /** `execute`, failing the probe on a sandbox error: the run's result, as the probe's code shaped it. */
  evaluate<T>(code: string): Promise<T>;
  /**
   * Remove this run's nodes now, for a probe that must not carry one phase's nodes into the next
   * (the bench's timings). The harness still sweeps when the probe ends.
   */
  sweep(): Promise<number>;
  /** End the probe as failed. The harness still sweeps before it exits. */
  fail(reason: string): never;
}

export interface LiveProbeDefinition {
  /** Short and stable: it names the probe in the plugin panel and in every node it creates. */
  name: string;
  /** Printed while waiting for the plugin to connect. */
  banner: string;
  /** The bridge's options, for a probe that stubs a server capability; given the probe's log. */
  bridge?: (log: (message: string) => void) => ConstructorParameters<typeof PluginBridge>[0];
  /** The probe. Resolves with a one-line summary of what passed; a failed check calls `fail`. */
  run(probe: LiveProbe): Promise<string>;
}

/** One check a probe's sandbox code made, as `check(name, actual, expected)` records it. */
export interface ProbeCheck {
  name: string;
  actual: unknown;
  expected: unknown;
  pass: boolean;
}

/** Print each check, failing the probe when any failed or the count isn't what the code makes. */
export function reportProbeChecks(probe: LiveProbe, checks: ProbeCheck[], expected: number): void {
  if (checks.length !== expected)
    probe.fail(`expected ${expected} checks, got ${JSON.stringify(checks)}`);
  for (const check of checks)
    console.log(
      `${check.pass ? "PASS" : "FAIL"} ${check.name}: ${JSON.stringify(check.actual)} (expected ${JSON.stringify(check.expected)})`,
    );
  const failed = checks.filter((check) => !check.pass).length;
  if (failed) probe.fail(`${failed} of ${expected} checks failed.`);
}

type Verdict = { pass: true; summary: string } | { pass: false; reason: string };

/** Start the probe once the plugin connects; it ends the process itself. */
export async function defineLiveProbe(definition: LiveProbeDefinition): Promise<void> {
  const preamble = await buildSandboxPreamble();
  const parsedIntent = parseCallIntent(`Live probe: ${definition.name}`);
  if (parsedIntent.kind === "invalid")
    throw new Error(`the probe name "${definition.name}" makes no valid intent`);
  const intent = parsedIntent.intent;
  // Unique per run, so a sweep never takes a node another run (or a person) is still using.
  const cleanupPrefix = `flcm-probe:${definition.name}:${randomBytes(4).toString("hex")}`;
  const t0 = Date.now();
  const log = (message: string) =>
    console.log(`[probe +${((Date.now() - t0) / 1000).toFixed(1)}s] ${message}`);
  const expectedPluginBuild = await installThisCheckoutsPlugin(log);
  const bridge = new PluginBridge({ ...definition.bridge?.(log), expectedPluginBuild });
  const fail = (reason: string): never => {
    throw new ProbeFailure(reason);
  };

  // Ctrl-C cancels the run in flight, which the plugin answers before the sweep is sent.
  const interrupted = new AbortController();
  // Set once the first targeting chose a file: every later run, the sweep included, goes there.
  let probeDocument: DocumentId | null = null;
  // False until a run may have reached the document: a refused run made nothing to sweep.
  let mayHaveWritten = false;

  async function target(
    session: SessionHandle | null,
    signal: AbortSignal,
    { waitMs, pairing }: { waitMs: number; pairing: "offer" | "refuse" },
  ) {
    const { FIGMA_DOCUMENT, FIGMA_FILE_KEY } = process.env;
    const named = probeDocument ?? (FIGMA_DOCUMENT ? parseDocumentId(FIGMA_DOCUMENT) : null);
    if (FIGMA_DOCUMENT && !named)
      fail("FIGMA_DOCUMENT must be a document id exactly as Framelink listed it.");
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    // A terminal readline takes Ctrl-C for itself; the probe's own handler must still hear it.
    lines.on("SIGINT", () => process.emit("SIGINT"));
    // The sweep refuses: it runs as the probe ends, with nobody asked to confirm a code.
    const offer: PluginCallPairing =
      pairing === "offer"
        ? { kind: "offer", ask: terminalPairingCodeAsker(lines) }
        : { kind: "refuse" };
    try {
      const targeted = await targetForPluginCall(bridge, {
        intent,
        document: named,
        fileKey: !probeDocument && FIGMA_FILE_KEY ? figmaFileKey(FIGMA_FILE_KEY) : null,
        session,
        pairing: offer,
        signal,
        surface: "cli",
        deadline: Date.now() + waitMs,
        onWaiting: (wait) => {
          log(callWaitLine(wait, Date.now()));
          return async () => {};
        },
      });
      if (targeted.kind === "blocked") return fail(targeted.text);
      if (!probeDocument)
        log(
          `granted on "${targeted.document.fileName}" (document ${targeted.document.documentId})`,
        );
      probeDocument = targeted.document.documentId;
      return targeted;
    } finally {
      lines.close();
    }
  }

  async function submit(
    code: string,
    session: ProbeSession,
    signal: AbortSignal,
    targeting: { waitMs: number; pairing: "offer" | "refuse" },
  ): Promise<ExecuteCodeResult> {
    const targeted = await target(session.create ? null : session.handle, signal, targeting);
    const run = { type: "EXECUTE_CODE", code, preamble, intent, session } as const;
    signal.throwIfAborted();
    // Set before sending: a Ctrl-C while the run is out must still say what to delete by hand.
    const wroteBefore = mayHaveWritten;
    mayHaveWritten = true;
    let reply;
    try {
      // The id targeting minted: the run's Allow prompt was keyed by it, and the run is the same call.
      reply = await bridge.submitRun(
        targeted.link,
        { ...run, documentId: targeted.document.documentId },
        targeted.executionId,
        { signal },
      );
    } catch (error) {
      if (error instanceof BridgeRequestError && error.outcome === "not-submitted")
        mayHaveWritten = wroteBefore;
      throw error;
    }
    if (reply.type !== "EXECUTE_CODE_RESULT") {
      mayHaveWritten = wroteBefore;
      fail(
        `the plugin refused the run (${reply.type === "NOT_GRANTED" ? reply.reason : reply.type}); nothing executed.`,
      );
    }
    return reply as ExecuteCodeResult;
  }

  const probe: LiveProbe = {
    log,
    nodeName: (label) => `${cleanupPrefix} ${label}`,
    execute: (code, { session = { handle: mintSessionHandle(), create: true }, signal } = {}) =>
      submit(
        code,
        session,
        signal ? AbortSignal.any([interrupted.signal, signal]) : interrupted.signal,
        {
          waitMs: PROBE_GRANT_WAIT_MS,
          pairing: "offer",
        },
      ),
    async evaluate<T>(code: string) {
      const reply = await probe.execute(code);
      if (reply.errors) fail(`the probe script errored in the sandbox:\n${reply.errors}`);
      return reply.result as T;
    },
    sweep: () => sweep(),
    fail,
  };

  // The plugin runs one write at a time, and a cancelled run has answered before the sweep is sent.
  // Its leftover code is refused at its next figma.* access or flcm verb, so it can't make a node
  // the sweep misses, unless it writes through a node it already holds after an await (held.clone()).
  // Probe code must not.
  async function sweep(): Promise<number> {
    const removed = await submit(
      `
const prefix = ${JSON.stringify(cleanupPrefix)};
let removed = 0;
// Every page: a probe that switches pages (the bench does) leaves its roots where it was.
for (const page of figma.root.children) {
  await page.loadAsync();
  for (const node of page.children.filter((n) => n.name.startsWith(prefix))) { node.remove(); removed++; }
}
// A page the probe made (the live tests' scratch page) goes whole; the current page can't be removed.
const pages = figma.root.children.filter((page) => page.name.startsWith(prefix));
if (pages.includes(figma.currentPage)) {
  const other = figma.root.children.find((page) => !pages.includes(page));
  if (other) await figma.setCurrentPageAsync(other);
}
for (const page of pages) { page.remove(); removed++; }
figma.commitUndo(); // seal the removals, so the next Undo can't bring the probe's nodes back
return removed;`,
      { handle: mintSessionHandle(), create: true },
      AbortSignal.timeout(SWEEP_WAIT_MS),
      { waitMs: SWEEP_WAIT_MS, pairing: "refuse" },
    );
    if (removed.errors) throw new Error(removed.errors);
    return removed.result as number;
  }

  const byHand = () =>
    `Delete every top-level layer whose name starts with "${cleanupPrefix}" by hand.`;

  let started = false;
  let sweeping = false;
  async function begin(): Promise<void> {
    if (started) return; // a reconnect must not start the probe twice
    started = true;
    let verdict: Verdict;
    try {
      verdict = { pass: true, summary: await definition.run(probe) };
    } catch (error) {
      verdict = { pass: false, reason: error instanceof Error ? error.message : String(error) };
    }
    // The finding first: a sweep that can't run must never hide it.
    if (verdict.pass) console.log(`\n✅ PASS — ${verdict.summary}`);
    else console.error(`\n❌ FAIL — ${verdict.reason}`);
    let swept = !mayHaveWritten;
    if (mayHaveWritten) {
      sweeping = true;
      try {
        log(`cleanup removed ${await sweep()} probe node(s)`);
        swept = true;
      } catch (error) {
        console.error(
          `⚠️ cleanup could not run (${error instanceof Error ? error.message : String(error)}). ${byHand()}`,
        );
      }
    }
    bridge.stop();
    // Litter left in the file fails the exit even after a PASS; the printed verdict stays the finding.
    await exitProcessAfterFlush(verdict.pass && swept ? 0 : 1);
  }

  process.on("SIGINT", () => {
    if (started && !sweeping && !interrupted.signal.aborted) {
      log("interrupted: cancelling the run in flight, then cleaning up (Ctrl-C again to quit now)");
      interrupted.abort(new ProbeFailure("interrupted"));
      return;
    }
    if (mayHaveWritten) console.error(`\nQuit before cleanup. ${byHand()}`);
    void exitProcessAfterFlush(130);
  });

  console.log(
    `${definition.banner}\nWaiting for the Framelink plugin to connect… (Ctrl-C to abort)\n`,
  );
  bridge.start(WS_PORT_BLOCK, () => void begin());
}

/**
 * Build this checkout's plugin and install it where Figma loads it, as a server start does, and
 * return its build. Run from source, the bridge has no built plugin beside it to install. A newer
 * build already there is kept, so the probe stops: it could only meet a plugin it can't drive.
 */
async function installThisCheckoutsPlugin(log: (message: string) => void): Promise<string> {
  const shippedDir = fileURLToPath(new URL("../../dist/figma-plugin/", import.meta.url));
  await buildShippedFigmaPlugin(shippedDir);
  const pluginDir = figmaPluginDir();
  const install = await installFigmaPlugin({ shippedDir, pluginDir });
  if (install.kind === "nothing-shipped")
    throw new Error(`the plugin build in ${shippedDir} has no version.json`);
  const line = describeFigmaPluginInstall(install);
  if (line) log(line);
  if (install.kind === "newer-kept") {
    console.error(
      `\n❌ FAIL — ${pluginDir} holds a newer plugin build than this checkout's, so this probe can't drive ` +
        `the plugin Figma loads from it. Pull the branch with the newer build, or delete ${pluginDir} ` +
        `and rerun to install this checkout's.`,
    );
    await exitProcessAfterFlush(1);
  }
  return install.shipped.build;
}
