/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import type {
  ExecuteCodeResult,
  NotGrantedReason,
  ScreenshotResult,
} from "@framelink/plugin/protocol";
import type { PluginBridgeRuntime } from "./index.js";
import {
  BridgeRequestError,
  type CallDocument,
  type ChannelRunContext,
  type PluginLink,
} from "./bridge.js";
import type { RunWatch } from "./run-ledger.js";
import type { ExecutionId } from "~/commercial/execution-id.js";
import type { CallIntent } from "./call-intent.js";
import { flcmSandboxPreamble } from "./sandbox-preamble.js";
import { FigmaPausedError } from "./figma-paused.js";
import { mintSessionHandle, type SessionHandle } from "./session-handle.js";
import { uploadHandlesNamedIn } from "./media-intake.js";
import { writeRefusalText, type WriteRefusal } from "../entitlement/write-authorization.js";

// A script executes exactly once — images arrive mid-run (PluginBridge.serveChannelRequest) — and
// its reply is the whole story. `documentChanged` is the server's to meter, never a field the agent
// reads: it reaches the agent only as the sentence a failed run ends with (FAILED_RUN_KEPT_CHANGES).

/**
 * What a failed run that changed the file left there. The one place a run's leftovers are worded:
 * a verb's own error speaks only of its call, since it can't see raw `figma.*` writes or siblings
 * that land after it. Said only when the plugin saw a change: no change seen is no proof of none.
 */
export const FAILED_RUN_KEPT_CHANGES =
  "This run changed the file, and those changes stay. Re-read what it touched before you retry: " +
  "running the whole script again repeats them.";

/**
 * Where a call runs: the document it was bound to, the link that is in it, the session the call
 * named (null: the run gets a fresh one), the execution id it was targeted and will run under, and
 * the intent the plugin panel shows for it.
 */
export interface PluginCallTarget {
  executionId: ExecutionId;
  intent: CallIntent;
  link: PluginLink;
  document: CallDocument;
  session: SessionHandle | null;
}

export type ExecutionOutcome =
  | {
      kind: "executed";
      reply: Omit<ExecuteCodeResult, "type" | "documentChanged">;
      /** The session the run used, for the agent to pass back. */
      session: SessionHandle;
    }
  | { kind: "not-granted"; reason: NotGrantedReason }
  // The plugin no longer holds the named session: it closed, or evicted it, since the call was bound.
  | { kind: "session-not-found"; session: SessionHandle }
  | { kind: "refused"; refusal: WriteRefusal; message: string };

/**
 * A run's reply lost after the plugin may have admitted it, naming the session it was admitted
 * under: a fresh one exists nowhere else, and its session.last is how the agent learns what ran.
 */
export class ExecutionReplyLostError extends BridgeRequestError {
  constructor(
    lost: BridgeRequestError,
    readonly session: SessionHandle,
  ) {
    super(
      `${lost.message} The run was submitted in session ${session}: continue that session to read ` +
        `its session.last and see what the run did.`,
      lost.outcome,
    );
    this.name = "ExecutionReplyLostError";
  }
}

// A freshly minted handle collides with one the plugin holds about once in 2^44 mints; a few retries
// are already beyond any real collision, so running out means a plugin that refuses every handle.
const SESSION_MINT_ATTEMPTS = 4;

/**
 * Shared MCP/CLI submission and accounting boundary: one call is one execution, under one execution
 * id, metered to the link's owner. The call was bound to its document and grant before this; the
 * plugin checks the grant again on arrival and may still refuse.
 */
export async function executePluginCode(
  {
    bridge,
    writeMeter,
    readAssetFile,
  }: Pick<PluginBridgeRuntime, "bridge" | "writeMeter" | "readAssetFile">,
  { executionId, intent, link, document, session: namedSession }: PluginCallTarget,
  code: string,
  // The caller's waiting policy (what to do behind a blocker) rides through untouched.
  { figma, ...watch }: Pick<ChannelRunContext, "figma"> & { signal?: AbortSignal } & RunWatch = {
    figma: null,
  },
): Promise<ExecutionOutcome> {
  // The upload grant comes from the code as submitted here, by the trusted caller — never from the
  // plugin, which executes the code and so could otherwise name any handle it has seen.
  const runContext: ChannelRunContext = {
    figma,
    fileKey: document.fileKey,
    uploadHandles: uploadHandlesNamedIn(code),
    readAssetFile,
  };
  const admission = await writeMeter.authorize(link, executionId);
  if (admission.kind === "refused")
    return {
      kind: "refused",
      refusal: admission.refusal,
      message: writeRefusalText(admission.refusal, writeMeter.framelinkApiUrl),
    };
  const { charge } = admission;
  // A taken handle is refused before the plugin admits the run, so resubmitting this execution id
  // with a fresh handle never runs the code twice. Every other refusal is final: NOT_GRANTED can
  // arrive after the plugin queued the run.
  for (let attempt = 1; ; attempt++) {
    const session = namedSession
      ? { handle: namedSession, create: false }
      : { handle: mintSessionHandle(), create: true };
    const reply = await bridge
      .submitRun(
        link,
        {
          type: "EXECUTE_CODE",
          code,
          intent,
          documentId: document.documentId,
          session,
          preamble: flcmSandboxPreamble(),
        },
        executionId,
        { ...watch, runContext },
      )
      .catch((error: unknown) => {
        // Only the bridge's proof that the run never started clears it. The last phase heard is no
        // proof: a run can start executing while its "running" status is held behind a blocked thread.
        if (error instanceof BridgeRequestError && error.outcome === "unconfirmed") {
          charge.lost({ mayHaveRun: true });
          throw new ExecutionReplyLostError(error, session.handle);
        }
        charge.lost({ mayHaveRun: false });
        throw error;
      });
    if (reply.type === "EXECUTE_CODE_RESULT") {
      const { documentChanged, console } = reply;
      charge.replied(documentChanged);
      const errors =
        reply.errors !== null && documentChanged
          ? `${reply.errors}\n${FAILED_RUN_KEPT_CHANGES}`
          : reply.errors;
      // `result` stays absent when the run returned nothing: undefined isn't JSON.
      return {
        kind: "executed",
        reply: "result" in reply ? { result: reply.result, console, errors } : { console, errors },
        session: session.handle,
      };
    }
    if (reply.type === "SESSION_HANDLE_TAKEN" && attempt < SESSION_MINT_ATTEMPTS) continue;
    charge.lost({ mayHaveRun: false });
    if (reply.type === "NOT_GRANTED") return { kind: "not-granted", reason: reply.reason };
    if (reply.type === "FIGMA_PAUSED")
      throw new FigmaPausedError(reply.pausedMs, document.fileName);
    if (reply.type === "SESSION_NOT_FOUND")
      return { kind: "session-not-found", session: session.handle };
    throw new Error(
      `The Figma plugin refused ${SESSION_MINT_ATTEMPTS} fresh session handles in a row as already taken, so nothing ran. Reopen the Framelink plugin, then retry.`,
    );
  }
}

/**
 * A capture by node id needs no session. A key, or the whole page, is resolved on a session's working
 * page: the call's own, or a fresh one minted here, which starts on the page the person is viewing
 * and which the outcome names so the agent can keep working there. A reply lost after sending drops a
 * fresh handle unnamed; that session holds only its working page, so nothing of the agent's is lost.
 */
export async function capturePluginScreenshot(
  bridge: PluginBridgeRuntime["bridge"],
  { executionId, intent, link, document, session: namedSession }: PluginCallTarget,
  {
    nodeId,
    key,
    ...options
  }: { nodeId?: string; key?: string; scale?: number; context?: boolean; margin?: number },
  watch: { signal?: AbortSignal } & RunWatch = {},
): Promise<
  | { kind: "captured"; reply: ScreenshotResult; session: SessionHandle | null }
  | { kind: "not-granted"; reason: NotGrantedReason; session: SessionHandle | null }
  | { kind: "session-not-found"; session: SessionHandle }
> {
  // A taken fresh handle is refused before the plugin queues the capture, so retrying is safe.
  for (let attempt = 1; ; attempt++) {
    const session =
      nodeId !== undefined
        ? null
        : namedSession
          ? { handle: namedSession, create: false }
          : { handle: mintSessionHandle(), create: true };
    const capture = session
      ? { session, ...(key === undefined ? {} : { key }) }
      : { nodeId: nodeId! };
    const reply = await bridge.submitRun(
      link,
      { type: "SCREENSHOT", intent, documentId: document.documentId, capture, ...options },
      executionId,
      watch,
    );
    if (reply.type === "SESSION_HANDLE_TAKEN" && attempt < SESSION_MINT_ATTEMPTS) continue;
    if (reply.type === "FIGMA_PAUSED")
      throw new FigmaPausedError(reply.pausedMs, document.fileName);
    if (reply.type === "SESSION_NOT_FOUND") {
      if (!session)
        throw new Error(
          "The Figma plugin answered a screenshot by node id as if it named a session, so nothing was captured. Retry; if it repeats, reopen the Framelink plugin.",
        );
      return { kind: "session-not-found", session: session.handle };
    }
    // Refused at dequeue, a fresh session was already created: named, so the agent can still use it.
    if (reply.type === "NOT_GRANTED")
      return { kind: "not-granted", reason: reply.reason, session: session?.handle ?? null };
    if (reply.type === "SESSION_HANDLE_TAKEN")
      throw new Error(
        `The Figma plugin refused ${SESSION_MINT_ATTEMPTS} fresh session handles in a row as already taken, so no screenshot was taken. Reopen the Framelink plugin, then retry.`,
      );
    return { kind: "captured", reply, session: session?.handle ?? null };
  }
}
