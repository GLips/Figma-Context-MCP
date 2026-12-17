/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The server↔plugin wire contract, declared once: the protocol version and its changelog, every frame
// each side may send, the parsers that admit them, and the numbers both processes reason against.
// The server's relay (src/commercial/plugin-bridge), the plugin host (code.ts), its relay iframe
// (ui.ts) and every test peer import it, so a wire word is a compile error on both sides or neither.
//
// LEAF-ONLY, and that is load-bearing: code.ts value-imports this file, and anything it imported would
// ride into the installed host bundle. ADR-0010 keeps the std-lib out of that bundle, so this file
// imports nothing — no preamble module, no zod, no figma typings. The preamble imports it too, which
// costs nothing: the preamble ships from the server, built from this same file.
//
// Parsing stays hand-rolled. JSON off a socket is untrusted however each end is typed, so the
// receiving side admits a frame through these parsers and handles the typed result, never the raw
// object. A field a frame doesn't need is dropped here, not carried.

// ---- Version ----

/**
 * The wire contract version: the envelope below plus the FlcmHost interface the host hands the
 * preamble (preamble/host.ts). Bump it on any change an installed plugin can't absorb; the server
 * refuses a plugin that reports any version but the one it was built with (version.ts).
 */
export const PROTOCOL_VERSION = 31;

// The changelog. Nothing has ever shipped at any version, so there is deliberately no compat path:
// the fix for skew is to close and reopen the plugin, which loads the files the newer server
// installed (plugin-folder.ts), or to update the server; the refusal names which.
/*
 * v2: mid-run image requests in the reverse direction, and the run-scoped CANCEL.
 * v3: EXECUTE_CODE carries the flcm std-lib; the plugin holds none of its own (ADR-0010).
 * v4: APPROVAL_STATUS polling, Reject, and connection-owned run states.
 * v5: read registration projects egress; getSession keeps preamble-owned data for one plugin run.
 * v6: FlcmHost.isRunFinished and the verb-queue drain; every CANCEL is answered by CANCEL_RESULT.
 * v7: FlcmHost.callServer and the opaque CHANNEL_REQUEST/CHANNEL_RESPONSE.
 * v8: writes are metered — documentChanged and RUN_CHANGED, the Authorizing User on SESSION_TOKEN,
 *     SESSION_INFO's Framelink origin, WRITE_ACCESS / WRITE_ACCESS_SIGN_IN.
 * v9: RUN_STATE carries `at`, and FlcmHost.runStartedAt, so the inactivity deadline counts from one
 *     instant on both sides.
 * v10: this module owns the wire. Every reply is typed (PING → PONG, GET_VERSION → VERSION, …) and
 *     parsed once at each seam. Read egress leaves the host: FlcmHost.registerRead is gone and the
 *     preamble's factory exports projectForEgress. FlcmHost.runCancellation() names why a run was
 *     cancelled, and revoking a session cancels its runs. EXECUTE_CODE carries the late-change window,
 *     and a clean late watch ends in RUN_SETTLED. NOTIFY carries {serverProtocol}, not text,
 *     and the server refuses a newer plugin as it does an older one.
 * v11: links are paired and authenticated. HELLO replaces GET_VERSION, NOTIFY and PING; AUTHENTICATE
 *     challenges for the installation credential and carries the owner; PAIRING_OFFER, PAIRING_CLOSED
 *     and PAIR_CONFIRMED provision it. SESSION_INFO loses its pairing code and reaches authenticated
 *     links only; SESSION_TOKEN loses its Authorizing User.
 * v12: documents and grants. INTRODUCE replaces SESSION_INFO and answers the plugin's document claim;
 *     PROVE_DOCUMENT and PROOF_SETTLED prove which file a link is in; GRANT_STATUS replaces
 *     APPROVAL_STATUS, and the plugin alone stores grants per installation, owner, project and
 *     document. EXECUTE_CODE and SCREENSHOT name their document and may be answered NOT_GRANTED.
 *     SESSION_TOKEN, SESSION_CLAIM and REVOKE_SESSION are gone; GRANT_CHANGED carries grant changes
 *     between plugin instances, and DOCUMENT_CLAIMED a file key for a server to prove: a link the
 *     human pasted, or the file another server just proved.
 * v13: per-agent sessions. EXECUTE_CODE names the session it runs in, created or resumed, and may be
 *     answered SESSION_NOT_FOUND or SESSION_HANDLE_TAKEN; SESSION_LOOKUP asks which plugin holds one.
 *     FlcmHost.getSession keeps the run's session rather than one store per plugin run.
 * v14: one execution id. A run's request id is its execution id, minted by the server once per call
 *     and never resubmitted once admitted; every run-scoped frame names it as `executionId`.
 * v15: stamped documents. The plugin stamps each file with a document id and reports it, with the
 *     file's name, page names and (where the build has one) file key, in INTRODUCED and
 *     DOCUMENT_REPORTED. PROVE_DOCUMENT, PROOF_SETTLED and DOCUMENT_CLAIMED are gone. Runs, grants and
 *     grant prompts name the document id; prompts are per call, keyed by execution id, and a "pick"
 *     prompt lets the human choose between two open copies of one document.
 * v16: intent. EXECUTE_CODE, SCREENSHOT and every prompting GRANT_STATUS carry the call's intent, one
 *     line the panel shows in the call's prompt and in its activity feed.
 * v17: Figma pauses. A plugin whose timers have stopped firing answers a run FIGMA_PAUSED and says so
 *     on CANCEL_RESULT as `figmaPausedMs`. RUN_TRACE reports each flcm verb's steps and when the
 *     agent's code returned; FlcmHost.traceNative is FlcmHost.trace.
 * v18: annotation watching. ANNOTATION_CHANGES asks a granted plugin which nodes' annotations changed
 *     after a cursor, held until one does or the hold ends, and is answered with their annotations now.
 * v19: ANNOTATION_CHANGES answers at once (no `holdMs`); the plugin says when its log moved with the
 *     ANNOTATIONS_CHANGED event, so a watcher asks when told rather than holding an ask open.
 * v20: run status. RUN_STATUS replaces RUN_STATE and RUN_TRACE: the plugin's latest word about a
 *     run, sent on every change and on the plugin's own timer, so any fresh one is the sign of
 *     life. A queued run's status names what it waits behind; a running one's, what it has settled
 *     and is pending on. The preamble's factory returns the agent's `figma` (agentFigma), checked like
 *     every verb. FlcmHost reports calls (callStarted/callSettled) and its runCancellation latches an
 *     unresponsive run; runStartedAt and trace are gone. WITHDRAW drops a run only if it hasn't
 *     started. CANCEL_RESULT names a queued run's blocker.
 * v21: the server paces the heartbeat. It sends RUN_STATUS_REQUEST to a link on a timer while it has
 *     runs there, and the plugin answers each with its runs' RUN_STATUS: a hidden Figma window
 *     throttles the plugin's chained timers to about one tick a minute but still delivers messages.
 * v22: a run's documentChanged is final. RUN_CHANGED, RUN_SETTLED and EXECUTE_CODE's
 *     lateChangeWindowMs are gone: the plugin no longer watches the document past its reply.
 * v23: link-up. INTRODUCED names the reporting plugin instance and every instance this plugin's
 *     shared storage says is open, so a new server waits for exactly those before an unnamed call
 *     picks its document. The plugin redials the lowest empty port fast and the rest rarely.
 * v24: silence ends no run. A run ends at its reply, a CANCEL, a revocation or its socket closing;
 *     the "unresponsive" RunCancelCause is gone from FlcmHost.
 * v25: open files. OPEN_INSTANCES asks, at call time, for every open instance's file: its name, file
 *     key, current page, page count, selection summary, whether its window is showing, and whether
 *     the asking project is granted there. INTRODUCED names only the reporting instance, and a
 *     DocumentReport carries no page names.
 * v26: Allow prompts outlive their calls. One per project on a document, which every call of that
 *     project asking there waits on; GRANT_PROMPT_CLOSED and a closed socket leave it showing as
 *     stopped waiting, and an Allow on it grants the project's next call. Pick prompts stay per call.
 * v27: warnings about the canvas describe the run's final state. The preamble's factory exports
 *     settleCanvasConditions, which the host calls once the verb queue drains, before the summary.
 *     FlcmHost.scratchNodeCreated/scratchNodeRemoved name a text's measuring copy, whose events
 *     metering ignores.
 * v28: a long reply hands Figma its thread back as it is built. The preamble's factory exports
 *     projectResultForEgress, an async, pausing projectForEgress for the result channel, and
 *     FlcmHost.isFigmaShowing tells a long read whether Figma is showing, which sets how it paces,
 *     and FlcmHost.yieldThread is its pause, a round trip through the relay iframe.
 * v29: a result leaves the preamble as JSON text, forwarded untouched. The factory's resultForEgress
 *     (value, pace, isFigmaNode) replaces projectResultForEgress and returns that text, which
 *     EXECUTE_CODE_RESULT carries as resultJson; the server parses it once. The factory's storeLast
 *     keeps the return as session.last only while it fits the session's budget.
 * v30: a session's working page. The plugin keeps it on the session, the page showing as the session
 *     is created, and the preamble reads and points it through FlcmHost.workingPage/setWorkingPage.
 *     SCREENSHOT may name a session it resolves a key or the whole-page capture against, and is
 *     answered SESSION_NOT_FOUND when the plugin doesn't hold it.
 * v31: every screenshot of a key or a whole page runs in a session. SCREENSHOT carries `capture`,
 *     either a node id, which needs no session, or a session request with an optional key, created
 *     like EXECUTE_CODE's when the server minted it and answered SESSION_HANDLE_TAKEN or
 *     SESSION_NOT_FOUND as EXECUTE_CODE is. The person's page is never a screenshot's fallback.
 *     HELLO_RESULT also names the plugin's build hash, `pluginBuild`.
 */

// ---- Transport ----

const PORT_BLOCK_BASE = 9876;
const PORT_BLOCK_COUNT = 16;
/**
 * The localhost ports a server may bind (the first free one) and the plugin dials (all of them), so N
 * concurrent sessions land on N ports the panel lists. Clear of common dev ports (3000, 5173, 8080,
 * 9222, 9229). plugin/manifest.json's devAllowedDomains must list every one as `ws://localhost:<port>`
 * — Figma has no port wildcard and rejects IP literals — and the contract harness pins that mirror.
 */
export const WS_PORT_BLOCK: readonly number[] = Array.from(
  { length: PORT_BLOCK_COUNT },
  (_, i) => PORT_BLOCK_BASE + i,
);

// ---- Timing both processes reason against ----

/**
 * How often the server sends a link RUN_STATUS_REQUEST while it has runs there. A run's status goes
 * quiet only while Figma's main thread is held (a large export or render), so silence is shown as
 * Figma busy and never ends the run: a plugin that is gone closes its socket. The server paces the
 * heartbeat because Figma can't: a hidden window throttles a plugin's chained timer to about one tick
 * a minute (measured live, 2026-10-27) while it still handles each message within milliseconds.
 */
export const RUN_STATUS_INTERVAL_MS = 2_000;

/**
 * How often the plugin redials the lowest port in the block it has no open socket on. A new server
 * binds the lowest free port, so a visible plugin dials it within this; a hidden window's timers crawl
 * (measured: up to ~6 s), which is why a server never infers a file closed from a late link.
 */
export const PLUGIN_LEAD_REDIAL_MS = 1_000;

/** The most changed nodes one ANNOTATION_CHANGES reply reads out; the rest come on the next ask. */
export const ANNOTATION_CHANGES_MAX_NODES = 50;

/** How often a call waiting on the human polls GRANT_STATUS. */
export const GRANT_POLL_MS = 750;
/** How long after its last poll a call still counts as waiting on its prompt: four missed polls. */
export const GRANT_PROMPT_GRACE_MS = 4 * GRANT_POLL_MS;

// ---- Limits enforced on one side and documented or pre-checked on the other ----

/** The largest screenshot export scale. The server rejects input past it; the plugin re-checks. */
export const MAX_SCREENSHOT_SCALE = 4;

/**
 * The most query survivors `flcm.find`'s predicate is offered before the call fails loud. A
 * predicate-only find makes every rendered node a candidate, so without a ceiling it would silently
 * churn a whole design. Deliberately high: if materialization is slow at this scale, fix the algorithm.
 */
export const FIND_MATERIALIZE_CAP = 5000;

// ---- Shared vocabulary ----

/**
 * What the plugin knew about a run the instant a CANCEL for it landed:
 *   • never-executed — still queued; the dequeue will skip it, canvas untouched.
 *   • was-running — executing, so verbs before the cancel already landed.
 *   • unknown — not tracked: it settled before the CANCEL arrived, or was never a run. The server
 *     also reads a CANCEL_RESULT that never came as unknown.
 */
export const CANCEL_DISPOSITIONS = ["never-executed", "was-running", "unknown"] as const;
export type CancelDisposition = (typeof CANCEL_DISPOSITIONS)[number];

export const RUN_PHASES = ["queued", "running"] as const;
export type RunPhase = (typeof RUN_PHASES)[number];

/**
 * A call a run's status names, as the agent writes it: an flcm verb (`flcm.edit`) or a top-level
 * Figma method (`figma.loadFontAsync`). The name comes from agent-controlled property keys, so the
 * host checks it on the way in and the server again off the wire.
 */
export type CallOperation = `flcm.${string}` | `figma.${string}`;
const CALL_OPERATION = /^(flcm|figma)\.[A-Za-z]{1,40}$/;

export function isCallOperation(value: unknown): value is CallOperation {
  return typeof value === "string" && CALL_OPERATION.test(value);
}

/**
 * What a running run has visibly done: diagnostic only. Nothing decides liveness or completion from
 * it; a slow Figma call and a hung one look the same here, so the agent reading it decides.
 */
export interface RunActivity {
  /** Calls the run has made that have returned or thrown, flcm verbs and figma.* alike. */
  callsSettled: number;
  /** The oldest named call still pending, and how long it had waited when the status was stamped. */
  oldestPending?: { operation: CallOperation; sinceMs: number };
}

/**
 * The run at the front of the plugin's queue, which every run behind it waits on: the one running,
 * or the one being admitted.
 */
export interface QueueBlocker {
  executionId: string;
  /** A screenshot has no agent code: it stops at its export's own cancellation check. */
  kind: "code" | "screenshot";
  /** Whether the blocker came over the link this status goes to. */
  sameLink: boolean;
  /** Only for a blocker from the same link: a handle resumes its session anywhere under the same grant scope. */
  session?: string;
  intent: string;
  runningForMs: number;
  /** How long ago the blocker was cancelled (by its server, a disconnect, a revoke or its own deadline). */
  cancelledForMs?: number;
  /** Absent before the blocker's code starts, and for a screenshot. */
  activity?: RunActivity;
}

/**
 * Where a queued run stands. `ahead` counts every run in front of it, the blocker included, so a run
 * whose only obstacle is the running one has ahead 1. No blocker: it is next and about to be admitted.
 */
export interface QueueWait {
  ahead: number;
  blocker?: QueueBlocker;
}

/** What a person watching a queued run would see change: its place, its blocker, or the blocker's cancellation. */
export function queueWaitKey({ ahead, blocker }: QueueWait): string {
  return `${ahead}|${blocker?.executionId ?? ""}|${blocker?.cancelledForMs !== undefined}`;
}

// Clamped, never refused: the durations a status reports grow with exactly the runs it exists to
// describe, and dropping the report for a run that has gone on for days would leave its callers blind.
const DAY_MS = 86_400_000;
const clampMs = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(value, DAY_MS) : null;
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function parseRunActivity(value: unknown): RunActivity | null {
  const callsSettled = isRecord(value) ? count(value.callsSettled) : null;
  if (!isRecord(value) || callsSettled === null) return null;
  const activity: RunActivity = { callsSettled };
  const call = value.oldestPending;
  const sinceMs = isRecord(call) ? clampMs(call.sinceMs) : null;
  if (isRecord(call) && isCallOperation(call.operation) && sinceMs !== null) activity.oldestPending = { operation: call.operation, sinceMs };
  return activity;
}

function parseQueueBlocker(value: unknown): QueueBlocker | undefined {
  if (!isRecord(value) || !isExecutionId(value.executionId)) return undefined;
  const runningForMs = clampMs(value.runningForMs);
  if (runningForMs === null || (value.kind !== "code" && value.kind !== "screenshot") || typeof value.sameLink !== "boolean") return undefined;
  const intent = parseIntent(value.intent);
  if (intent.kind !== "intent") return undefined;
  const blocker: QueueBlocker = { executionId: value.executionId, kind: value.kind, sameLink: value.sameLink, intent: intent.intent, runningForMs };
  // A handle is bearer-like within its grant scope: another link's never crosses, whatever was sent.
  if (value.sameLink && isSessionHandle(value.session)) blocker.session = value.session;
  const cancelledForMs = clampMs(value.cancelledForMs);
  if (cancelledForMs !== null) blocker.cancelledForMs = cancelledForMs;
  const activity = parseRunActivity(value.activity);
  if (activity) blocker.activity = activity;
  return blocker;
}

function parseQueueWait(value: unknown): QueueWait | null {
  const ahead = isRecord(value) ? count(value.ahead) : null;
  if (!isRecord(value) || ahead === null) return null;
  const blocker = parseQueueBlocker(value.blocker);
  return blocker ? { ahead, blocker } : { ahead };
}

/**
 * The owner of a plugin link: the Figma user signed in to the plugin (`figma.currentUser`), reported
 * when the link authenticates. Writes through the link are charged to `figmaUserId`; `name` is
 * display-only.
 */
export interface AuthorizingUser {
  figmaUserId: string;
  name: string;
}

/** A link's Authorizing User off untrusted JSON; anything without a Figma user id is none. */
export function parseAuthorizingUser(value: unknown): AuthorizingUser | null {
  if (!isRecord(value)) return null;
  const { figmaUserId, name } = value;
  if (typeof figmaUserId !== "string" || figmaUserId.length === 0) return null;
  return { figmaUserId, name: typeof name === "string" ? name : "" };
}

// ---- Link setup: hello, authentication, pairing ----

/**
 * What a link proof signs, beside the credential id and the server's nonce. Versioned so a proof
 * minted for one scheme can never verify under another.
 */
export const LINK_PROOF_CONTEXT = "framelink-plugin-link-v1";

/** The message a link proof is an HMAC-SHA256 of, keyed by the credential's secret. */
export function linkProofMessage(credentialId: string, nonce: string): string {
  return `${LINK_PROOF_CONTEXT}:${credentialId}:${nonce}`;
}

// Credential ids, secrets and nonces are server-minted base64url. Bounded here because the plugin
// stores the id as part of a clientStorage key and both sides hash the rest.
const LINK_TOKEN = /^[A-Za-z0-9_-]{8,128}$/;
const LINK_PROOF = /^[0-9a-f]{64}$/;

/**
 * A pairing code: 8 Crockford base32 characters split by a dash (`7QKM-X2D9`), so it can't be
 * mistaken for a session handle. It names one pairing attempt and is never a credential.
 */
export const PAIRING_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

// ---- Documents and grants ----

/** Figma file keys are alphanumeric. Bounded here because the plugin reports one. */
const WIRE_FILE_KEY = /^[A-Za-z0-9]{1,128}$/;

export function isWireFileKey(value: unknown): value is string {
  return typeof value === "string" && WIRE_FILE_KEY.test(value);
}

/**
 * A document id: the stamp the plugin writes into a file's root the first time it needs one, 16
 * lowercase Crockford base32 characters. It tells open files apart and keys grants; it proves nothing,
 * and a duplicated file carries its original's.
 */
const DOCUMENT_ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const DOCUMENT_ID_LENGTH = 16;
const DOCUMENT_ID_PATTERN = new RegExp(`^[${DOCUMENT_ID_ALPHABET}]{${DOCUMENT_ID_LENGTH}}$`);

/**
 * Where the plugin keeps the stamp: the root's private plugin data, readable only by this plugin.
 * Never on the wire; here so the whole definition of a document id is in one figma-free place.
 */
export const DOCUMENT_ID_KEY = "framelink-document-id";

// Math.random, because QuickJS has no crypto. The id only tells open files apart, so it needs to be
// unlikely to collide, not unguessable.
export function mintDocumentId(): string {
  let id = "";
  for (let i = 0; i < DOCUMENT_ID_LENGTH; i++)
    id += DOCUMENT_ID_ALPHABET[Math.floor(Math.random() * DOCUMENT_ID_ALPHABET.length)];
  return id;
}

export function isDocumentId(value: unknown): value is string {
  return typeof value === "string" && DOCUMENT_ID_PATTERN.test(value);
}

// The longest project path either side accepts. A project is a directory path, never free text.
const MAX_PROJECT_LENGTH = 4096;
// Names are display text an agent chooses by. Bounded so a huge file can't flood a reply.
const MAX_NAME_LENGTH = 512;

/**
 * What a plugin says about the file it is in. `identified`: the file's stamp, with the names an agent
 * or human chooses by, and `fileKey` only where the build exposes `figma.fileKey`. `unidentified`:
 * the stamp couldn't be written (a viewer, say), so the link executes nothing.
 */
export type DocumentReport =
  | { kind: "identified"; documentId: string; fileName: string; fileKey?: string }
  | { kind: "unidentified"; problem: string };

/** The most selected-node names an open instance reports: enough to recognise a selection. */
export const MAX_SELECTION_NAMES = 3;
/** Names in an open instance's summary are cut to this: it describes a file, it doesn't list it. */
export const MAX_SUMMARY_NAME_LENGTH = 80;

/**
 * One open plugin instance's file, as an agent chooses between files: every field bounded whatever
 * the file's size. `active`: its window or tab is showing. `granted`: the asking server's project may
 * edit it, under that server's credential and the plugin's owner; other credentials' grants never
 * cross.
 */
export interface OpenInstance {
  instance: string;
  documentId: string;
  fileName: string;
  fileKey?: string;
  currentPage: string;
  pageCount: number;
  selection: { count: number; names: string[] };
  active: boolean;
  granted: boolean;
}

/** The most instances one OPEN_INSTANCES_RESULT lists: more open Figma files than anyone works in at once. */
export const MAX_OPEN_INSTANCES = 64;

function summaryName(value: unknown): string | null {
  return typeof value === "string" ? value.slice(0, MAX_SUMMARY_NAME_LENGTH) : null;
}

function parseOpenInstance(value: unknown): OpenInstance | null {
  if (!isRecord(value) || !isDocumentId(value.instance) || !isDocumentId(value.documentId)) return null;
  const fileName = summaryName(value.fileName);
  const currentPage = summaryName(value.currentPage);
  const selection = value.selection;
  if (fileName === null || currentPage === null || !isRecord(selection)) return null;
  if (!isCount(value.pageCount) || !isCount(selection.count) || !Array.isArray(selection.names)) return null;
  if (typeof value.active !== "boolean" || typeof value.granted !== "boolean") return null;
  if (value.fileKey !== undefined && !isWireFileKey(value.fileKey)) return null;
  const names = selection.names.slice(0, MAX_SELECTION_NAMES).map(summaryName);
  if (names.some((name) => name === null)) return null;
  return {
    instance: value.instance,
    documentId: value.documentId,
    fileName,
    ...(value.fileKey !== undefined ? { fileKey: value.fileKey } : {}),
    currentPage,
    pageCount: value.pageCount,
    selection: { count: selection.count, names: names as string[] },
    active: value.active,
    granted: value.granted,
  };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseOpenInstances(value: unknown): OpenInstance[] | null {
  if (!Array.isArray(value)) return null;
  return value.slice(0, MAX_OPEN_INSTANCES).flatMap((entry) => parseOpenInstance(entry) ?? []);
}

function parseDocumentReport(value: unknown): DocumentReport | null {
  if (!isRecord(value)) return null;
  if (value.kind === "unidentified")
    return { kind: "unidentified", problem: typeof value.problem === "string" ? value.problem.slice(0, MAX_NAME_LENGTH) : "" };
  if (value.kind !== "identified" || !isDocumentId(value.documentId) || typeof value.fileName !== "string") return null;
  const report: DocumentReport = {
    kind: "identified",
    documentId: value.documentId,
    fileName: value.fileName.slice(0, MAX_NAME_LENGTH),
  };
  if (value.fileKey !== undefined) {
    if (!isWireFileKey(value.fileKey)) return null;
    report.fileKey = value.fileKey;
  }
  return report;
}

/**
 * What a GRANT_STATUS poll asks the panel to show while the answer isn't final: nothing, the Allow
 * prompt for this call, or the pick between copies of one document for this call.
 */
export const GRANT_PROMPTS = ["none", "allow", "pick"] as const;
export type GrantPrompt = (typeof GRANT_PROMPTS)[number];

/**
 * A plugin's answer to GRANT_STATUS:
 *   • granted — this project may edit the named document.
 *   • absent — no grant, and nothing was asked (`none`), or no Figma user is signed in to grant one.
 *   • pending — the prompt is showing: this call's pick, or its project's Allow prompt, which an
 *     earlier call may have raised and which stays when this call stops waiting.
 *   • denied — the human said no to this call.
 *   • picked — the human chose this panel's copy for this call (`pick`); grants are untouched.
 *   • other-document — the file this plugin is in isn't stamped with the named document id (now).
 */
export const GRANT_STATES = ["granted", "absent", "pending", "denied", "picked", "other-document"] as const;
export type GrantState = (typeof GRANT_STATES)[number];

// ---- Intent ----

/** The longest intent, in characters, once trimmed. */
export const MAX_INTENT_LENGTH = 80;

/** Why an intent was refused. */
export type IntentProblem = "missing" | "empty" | "not-one-line" | "too-long";

// Line breaks, every other control character, and the Unicode line and paragraph separators: an
// intent is one line of plain text wherever it is shown.
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * A call's intent: one short line saying what the call is for, shown to the human in the panel.
 * Display text only — it never selects a target or grants anything. Checked the same way by the
 * MCP tools, the CLI and both ends of the wire.
 */
export function parseIntent(raw: unknown): { kind: "intent"; intent: string } | { kind: "invalid"; problem: IntentProblem } {
  if (typeof raw !== "string") return { kind: "invalid", problem: "missing" };
  const intent = raw.trim();
  if (!intent) return { kind: "invalid", problem: "empty" };
  if (NOT_ONE_LINE.test(intent)) return { kind: "invalid", problem: "not-one-line" };
  // Code points, so an emoji counts once.
  if ([...intent].length > MAX_INTENT_LENGTH) return { kind: "invalid", problem: "too-long" };
  return { kind: "intent", intent };
}

function wireIntent(raw: unknown): string | null {
  const parsed = parseIntent(raw);
  return parsed.kind === "intent" ? parsed.intent : null;
}

/**
 * One GRANT_STATUS question. A prompting one carries the intent of the call it asks for, which the
 * prompt shows; a prompt-free one (a status read for the open-document list) belongs to no call.
 * The server narrows the id, document and intent to its branded types.
 */
export type GrantStatusAsk<Id = string, Document = string, Intent = string> = {
  executionId: Id;
  documentId: Document;
} & ({ prompt: "none" } | { prompt: Exclude<GrantPrompt, "none">; intent: Intent });

/** Why a run was refused before anything executed: no grant, or not the document it names. */
export const NOT_GRANTED_REASONS = ["no-grant", "other-document"] as const;
export type NotGrantedReason = (typeof NOT_GRANTED_REASONS)[number];

// ---- Agent sessions ----

/**
 * A session handle: four lowercase words joined by dashes (`maple-orbit-velvet-quarry`), minted by
 * the server. It names one agent's `session` store in one plugin run. Not a credential: two agents
 * passing the same handle share that store.
 */
export const SESSION_HANDLE_PATTERN = /^[a-z]{3,8}(?:-[a-z]{3,8}){3}$/;

export function isSessionHandle(value: unknown): value is string {
  return typeof value === "string" && SESSION_HANDLE_PATTERN.test(value);
}

/**
 * What a screenshot captures. A node id names its node on any page, so it needs no session, and a
 * cleared one can't refuse it. A key, or no key for the whole page, is looked up on the session's
 * working page, where its runs render, never on the page the person happens to be viewing.
 */
export type ScreenshotCapture = { nodeId: string } | { session: SessionRequest; key?: string };

function parseScreenshotCapture(value: unknown): ScreenshotCapture | null {
  if (!isRecord(value)) return null;
  if (typeof value.nodeId === "string") return value.session === undefined && value.key === undefined ? { nodeId: value.nodeId } : null;
  const session = parseSessionRequest(value.session);
  if (!session) return null;
  if (value.key === undefined) return { session };
  return typeof value.key === "string" ? { session, key: value.key } : null;
}

/**
 * Which session a run uses. `create`: a handle the server just minted, refused as taken if this
 * plugin already holds it. Otherwise the plugin must already hold it, or the run is refused.
 */
export interface SessionRequest {
  handle: string;
  create: boolean;
}

/** What the plugin panel shows about write access, pushed from the server. */
export type WriteAccessNotice =
  | { kind: "allowance-exhausted"; allowance: number; resetsAt: string; signedIn: boolean }
  | { kind: "sign-in-pending"; userCode: string; verificationUri: string }
  // `seat: null` — signed in, but the seat check that followed didn't get an answer yet.
  | { kind: "signed-in"; seat: boolean | null }
  | { kind: "sign-in-failed"; message: string };

function parseWriteAccessNotice(value: unknown): WriteAccessNotice | null {
  if (!isRecord(value)) return null;
  const n = value;
  if (n.kind === "allowance-exhausted" && typeof n.allowance === "number" && typeof n.resetsAt === "string")
    return { kind: n.kind, allowance: n.allowance, resetsAt: n.resetsAt, signedIn: n.signedIn === true };
  if (n.kind === "sign-in-pending" && typeof n.userCode === "string" && typeof n.verificationUri === "string")
    return { kind: n.kind, userCode: n.userCode, verificationUri: n.verificationUri };
  if (n.kind === "signed-in") return { kind: n.kind, seat: typeof n.seat === "boolean" ? n.seat : null };
  // eslint-disable-next-line no-restricted-syntax -- a wire field, not an error's text
  if (n.kind === "sign-in-failed" && typeof n.message === "string") return { kind: n.kind, message: n.message };
  return null;
}

/**
 * Where an annotation watcher has read up to in one plugin's change log. `epoch` names the plugin run
 * that kept the log: a cursor from another run (the plugin was closed or reloaded since) is read from
 * the start of this one's log.
 */
export interface AnnotationCursor {
  epoch: string;
  seq: number;
}

const MAX_EPOCH_LENGTH = 64;

/** A cursor, or undefined when the value isn't one. */
function parseAnnotationCursor(value: unknown): AnnotationCursor | undefined {
  if (!isRecord(value)) return undefined;
  const { epoch, seq } = value;
  if (typeof epoch !== "string" || !epoch || epoch.length > MAX_EPOCH_LENGTH) return undefined;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return undefined;
  return { epoch, seq };
}

// ---- Server → plugin ----

/**
 * Every request the server sends, each answered by exactly one reply carrying its `id` (ReplyFor).
 * Closed, so an EXECUTE_CODE without its std-lib is a compile error on the sending side. `id` is not
 * part of the payload: the bridge appends it last, so no field can overwrite it. For a run
 * (RUN_REQUEST_TYPES) the id is its execution id, which every run-scoped frame names.
 */
export type ServerRequest =
  // FROZEN: every plugin build, past and future, must parse this frame and answer HELLO_RESULT, so a
  // mismatched build is still told which side to update. The plugin words that notice itself from
  // the number.
  | { type: "HELLO"; serverProtocol: number }
  // Prove possession of the credential `credentialId` names, by signing `nonce` (linkProofMessage).
  | { type: "AUTHENTICATE"; credentialId: string; nonce: string }
  // Show this code in the panel until the attempt closes or expires. Acked, never acted on.
  | { type: "PAIRING_OFFER"; code: string; expiresInMs: number }
  | { type: "PAIRING_CLOSED"; code: string }
  // The human confirmed `code`: store this installation credential. Sent only to the link showing it.
  | { type: "PAIR_CONFIRMED"; code: string; credentialId: string; secret: string }
  // Who this server is: the project grants key on (its canonical working directory), and the origin
  // of FRAMELINK_API_URL, the only origin the plugin opens sign-in pages on. Answered with the
  // document this plugin is in; later changes arrive as DOCUMENT_REPORTED.
  | { type: "INTRODUCE"; project: string; framelinkOrigin: string }
  // Is this project granted `documentId`, for the call `executionId`, prompting as `prompt` says? A
  // pick is the call's own: polls keep it open, and GRANT_PROMPT_CLOSED or silence ends it. An Allow
  // prompt is the project's: polls mark the call waiting on it, and it outlives them.
  | ({ type: "GRANT_STATUS" } & GrantStatusAsk)
  // The call `executionId` stopped waiting: its pick goes, and its project's Allow prompt stays.
  | { type: "GRANT_PROMPT_CLOSED"; executionId: string }
  // Another plugin instance changed this grant: re-read it. A hint; storage is the record.
  | { type: "GRANT_CHANGED_ELSEWHERE"; project: string; documentId: string }
  // Does this plugin hold session `handle` for this server's project, in the document it is in?
  | { type: "SESSION_LOOKUP"; handle: string }
  // Which plugin instances are open on this machine, this one included, and in which files.
  | { type: "OPEN_INSTANCES" }
  | {
      type: "EXECUTE_CODE";
      code: string;
      preamble: string;
      // What the call is for, as the panel shows it (parseIntent).
      intent: string;
      // The document this run is for. The plugin runs it only while its file carries this stamp,
      // and only under a grant.
      documentId: string;
      // The agent session the run's `session` binding is, scoped to the grant it runs under.
      session: SessionRequest;
    }
  // What the panel shows about write access. Acked, never acted on.
  | { type: "WRITE_ACCESS"; notice: WriteAccessNotice }
  | {
      type: "SCREENSHOT";
      intent: string;
      documentId: string;
      capture: ScreenshotCapture;
      scale?: number;
      context?: boolean;
      margin?: number;
    }
  // Which nodes' annotations changed after `after` (null: none yet, only the cursor now) in
  // `documentId`. A read, granted like a run, but never queued.
  | { type: "ANNOTATION_CHANGES"; documentId: string; after: AnnotationCursor | null };

export type ServerRequestType = ServerRequest["type"];

/**
 * The only requests a link is sent before it authenticates (bridge.ts), and the only ones the plugin
 * answers on one (code.ts). A mismatched build is sent only the first. Deny-by-default: adding a type here asserts it is
 * safe to send to a page posing as the plugin, which is anyone who can open a socket with `Origin: null`.
 */
export const LINK_SETUP_REQUEST_TYPES = [
  "HELLO",
  "AUTHENTICATE",
  "PAIRING_OFFER",
  "PAIRING_CLOSED",
  "PAIR_CONFIRMED",
] as const satisfies readonly ServerRequestType[];

/** The requests the plugin tracks as runs: queued, then running, and answerable by CANCEL_RESULT and WITHDRAW_RESULT. */
export const RUN_REQUEST_TYPES = ["EXECUTE_CODE", "SCREENSHOT"] as const satisfies readonly ServerRequestType[];

/** The server's one-way frames: none is a request, and none is answered by a reply. */
export type ServerOneWay =
  // The server gave up on a run: run-scoped and id-less. Answered by the CANCEL_RESULT event.
  | { type: "CANCEL"; executionId: string }
  // The caller no longer wants a run that hasn't started: drop it if still queued, else leave it
  // running. Separate from CANCEL so a run that started a moment ago is never cut off by a stale
  // view of the queue. Answered by the WITHDRAW_RESULT event.
  | { type: "WITHDRAW"; executionId: string }
  // The server's heartbeat: answered at once by a RUN_STATUS for every run the plugin tracks on this
  // link, running or queued.
  | { type: "RUN_STATUS_REQUEST" }
  // The answer to a plugin-issued CHANNEL_REQUEST, in the PLUGIN's id namespace. Payload and error
  // cross opaquely: a capability can change its shapes with no plugin release.
  | { type: "CHANNEL_RESPONSE"; id: string; ok: true; payload: unknown }
  | { type: "CHANNEL_RESPONSE"; id: string; ok: false; error: unknown };

/**
 * Whose failure an flcm error is, which is what decides the agent's next move:
 *
 *   authoring        the call asked for something wrong; fixing the call fixes it
 *   figma            Figma can't or won't do it here — flcm detected the limit, or Figma refused a write
 *   concurrent-edit  the file was edited in Figma (by a person or another plugin) while this call ran
 *   run-ended        the run was cancelled or already replied, or this plugin can't run it, so nothing more starts
 *   internal         flcm's own bug: the call was fine and flcm got it wrong
 *
 * Listed here because a server capability names one on its failure's `kind` field, the plugin host
 * names "run-ended" on a call it abandons, and the preamble reads either back. A new kind the host
 * never sets ships with the server and needs no protocol bump.
 */
export const FLCM_ERROR_KINDS = ["authoring", "figma", "concurrent-edit", "run-ended", "internal"] as const;
export type FlcmErrorKind = (typeof FLCM_ERROR_KINDS)[number];

export type ServerFrame = (ServerRequest & { id: string }) | ServerOneWay;

/**
 * Admit one server frame, or null when it isn't one this plugin understands — an unknown type, or a
 * known one missing what it needs. An id-carrying null is still owed an ERROR reply (code.ts).
 */
export function parseServerFrame(value: unknown): ServerFrame | null {
  if (!isRecord(value)) return null;
  const f = value;
  if (f.type === "CANCEL" || f.type === "WITHDRAW") return typeof f.executionId === "string" ? { type: f.type, executionId: f.executionId } : null;
  if (f.type === "RUN_STATUS_REQUEST") return { type: f.type };
  if (typeof f.id !== "string") return null;
  const id = f.id;
  switch (f.type) {
    case "CHANNEL_RESPONSE":
      return f.ok === true
        ? { type: "CHANNEL_RESPONSE", id, ok: true, payload: f.payload }
        : { type: "CHANNEL_RESPONSE", id, ok: false, error: f.error };
    case "HELLO":
      return typeof f.serverProtocol === "number" ? { type: "HELLO", id, serverProtocol: f.serverProtocol } : null;
    case "AUTHENTICATE":
      return isLinkToken(f.credentialId) && isLinkToken(f.nonce)
        ? { type: "AUTHENTICATE", id, credentialId: f.credentialId, nonce: f.nonce }
        : null;
    case "PAIRING_OFFER":
      return isPairingCode(f.code) && typeof f.expiresInMs === "number" && f.expiresInMs > 0
        ? { type: "PAIRING_OFFER", id, code: f.code, expiresInMs: f.expiresInMs }
        : null;
    case "PAIRING_CLOSED":
      return isPairingCode(f.code) ? { type: "PAIRING_CLOSED", id, code: f.code } : null;
    case "PAIR_CONFIRMED":
      return isPairingCode(f.code) && isLinkToken(f.credentialId) && isLinkToken(f.secret)
        ? { type: "PAIR_CONFIRMED", id, code: f.code, credentialId: f.credentialId, secret: f.secret }
        : null;
    case "INTRODUCE":
      return isProject(f.project) && typeof f.framelinkOrigin === "string"
        ? { type: "INTRODUCE", id, project: f.project, framelinkOrigin: f.framelinkOrigin }
        : null;
    case "GRANT_STATUS": {
      if (!isExecutionId(f.executionId) || !isDocumentId(f.documentId) || !isOneOf(GRANT_PROMPTS, f.prompt)) return null;
      const ask = { type: "GRANT_STATUS" as const, id, executionId: f.executionId, documentId: f.documentId };
      if (f.prompt === "none") return { ...ask, prompt: "none" };
      const intent = wireIntent(f.intent);
      return intent === null ? null : { ...ask, prompt: f.prompt, intent };
    }
    case "GRANT_PROMPT_CLOSED":
      return isExecutionId(f.executionId) ? { type: f.type, id, executionId: f.executionId } : null;
    case "GRANT_CHANGED_ELSEWHERE":
      return isProject(f.project) && isDocumentId(f.documentId)
        ? { type: "GRANT_CHANGED_ELSEWHERE", id, project: f.project, documentId: f.documentId }
        : null;
    case "SESSION_LOOKUP":
      return isSessionHandle(f.handle) ? { type: "SESSION_LOOKUP", id, handle: f.handle } : null;
    case "OPEN_INSTANCES":
      return { type: "OPEN_INSTANCES", id };
    case "EXECUTE_CODE": {
      // No std-lib, document, session or intent means a server that predates this plugin:
      // refused, never defaulted.
      if (typeof f.preamble !== "string" || !f.preamble) return null;
      if (!isDocumentId(f.documentId)) return null;
      const session = parseSessionRequest(f.session);
      const intent = wireIntent(f.intent);
      if (!session || intent === null) return null;
      return {
        type: "EXECUTE_CODE",
        id,
        code: typeof f.code === "string" ? f.code : "",
        preamble: f.preamble,
        intent,
        documentId: f.documentId,
        session,
      };
    }
    case "WRITE_ACCESS": {
      const notice = parseWriteAccessNotice(f.notice);
      return notice ? { type: "WRITE_ACCESS", id, notice } : null;
    }
    case "SCREENSHOT": {
      const intent = wireIntent(f.intent);
      if (!isDocumentId(f.documentId) || intent === null) return null;
      const capture = parseScreenshotCapture(f.capture);
      if (!capture) return null;
      return {
        type: "SCREENSHOT",
        id,
        intent,
        documentId: f.documentId,
        capture,
        scale: typeof f.scale === "number" ? f.scale : undefined,
        context: f.context === true,
        margin: typeof f.margin === "number" ? f.margin : undefined,
      };
    }
    case "ANNOTATION_CHANGES": {
      if (!isDocumentId(f.documentId)) return null;
      const after = f.after === null ? null : parseAnnotationCursor(f.after);
      if (after === undefined) return null;
      return { type: "ANNOTATION_CHANGES", id, documentId: f.documentId, after };
    }
    default:
      return null;
  }
}

// ---- Plugin → server: replies ----

/** A run refused before anything executed. Nothing about the canvas changed. */
export type NotGrantedReply = { type: "NOT_GRANTED"; reason: NotGrantedReason };

/**
 * A run refused before anything executed because Figma has paused this plugin: no timer has fired
 * for `pausedMs`, so no await in a run could complete. Seen while the file's window is in the
 * background; messages are still delivered, which is what lets the plugin say so.
 */
export type FigmaPausedReply = { type: "FIGMA_PAUSED"; pausedMs: number };

/**
 * A run refused for its session before anything executed: a resumed handle this plugin doesn't hold
 * in the run's scope, or a created one it already holds (the server mints another and resubmits).
 */
export type SessionRefusedReply = { type: "SESSION_NOT_FOUND" } | { type: "SESSION_HANDLE_TAKEN" };

/**
 * What a run reported. `result` is absent when the code returned nothing or threw (undefined isn't
 * JSON). `documentChanged` is whether the document changed while the run executed, writes that landed
 * after the code returned included, and final: a change Figma reports after the reply goes unmetered.
 * It is the server's to meter, never the agent's to read.
 */
/** An EXECUTE_CODE_RESULT as the server reads it: the result parsed from the frame's text. */
export type ExecuteCodeResult = {
  type: "EXECUTE_CODE_RESULT";
  result?: unknown;
  console: string[];
  errors: string | null;
  documentChanged: boolean;
};

/**
 * An EXECUTE_CODE_RESULT as the plugin sends it: the result as the preamble's JSON text, absent when
 * the code returned nothing, so the plugin never parses or copies it.
 */
export type ExecuteCodeResultFrame = Omit<ExecuteCodeResult, "result"> & { resultJson?: string };

/** Exactly one of a base64 PNG or the failure. */
export type ScreenshotResult = { type: "SCREENSHOT_RESULT"; image: string } | { type: "SCREENSHOT_RESULT"; errors: string };

/** One annotation as a read shows it: flcm's own vocabulary (see the `annotations` reference). */
export interface WireAnnotation {
  text?: string;
  category?: string;
  properties?: string[];
}

/**
 * A node whose annotations changed, read when the reply was made: what they say now, not what
 * changed. `annotations: []` means they were all removed. `path` is the page and the ancestors above
 * the node, as get_figma_comments names nodes.
 */
export type AnnotationChange =
  | { id: string; name: string; type: string; path: string; annotations: WireAnnotation[] }
  | { id: string; removed: true };

/**
 * `cursor` covers every change reported here. `restarted`: the asked cursor came from an earlier
 * plugin run, so changes made while the plugin was closed are missing. `overflowed`: more nodes
 * changed than the log keeps, so some since the asked cursor were dropped.
 */
export type AnnotationChangesResult = {
  type: "ANNOTATION_CHANGES_RESULT";
  cursor: AnnotationCursor;
  changes: AnnotationChange[];
  restarted: boolean;
  overflowed: boolean;
};

/** FROZEN, like HELLO. Both optional: a plugin that can't name them reads as the protocol floor. */
// pluginBuild is the hash of the build the plugin runs (plugin-version.ts): informational, never a gate
// for a server, only for a live probe checking the plugin reloaded the build it just installed.
export type HelloReply = { type: "HELLO_RESULT"; pluginVersion?: string; pluginBuild?: string; protocolVersion?: number };

/** The answer to AUTHENTICATE: a proof under the named credential, or that this plugin holds none. */
export type AuthenticateReply =
  | { type: "LINK_PROOF"; proof: string; owner: AuthorizingUser | null }
  | { type: "LINK_UNPAIRED" };

/** The one reply each request is owed, by request type. An ERROR may stand in for any of them. */
export interface ReplyByRequest {
  HELLO: HelloReply;
  AUTHENTICATE: AuthenticateReply;
  PAIRING_OFFER: { type: "PAIRING_OFFER_ACK" };
  PAIRING_CLOSED: { type: "PAIRING_CLOSED_ACK" };
  PAIR_CONFIRMED: { type: "CREDENTIAL_STORED" };
  // `instance` is this plugin run, minted like a document id: what OPEN_INSTANCES names it by.
  INTRODUCE: { type: "INTRODUCED"; document: DocumentReport; instance: string };
  GRANT_STATUS: { type: "GRANT"; state: GrantState };
  GRANT_PROMPT_CLOSED: { type: "GRANT_PROMPT_CLOSED_ACK" };
  GRANT_CHANGED_ELSEWHERE: { type: "GRANT_CHANGED_ELSEWHERE_ACK" };
  SESSION_LOOKUP: { type: "SESSION_LOOKUP_RESULT"; held: boolean };
  // Every instance whose presence is fresh, this one included while its file is stamped.
  OPEN_INSTANCES: { type: "OPEN_INSTANCES_RESULT"; openInstances: OpenInstance[] };
  // Runs pass the grant check first, on arrival and again at dequeue; the session check on arrival.
  EXECUTE_CODE: ExecuteCodeResult | NotGrantedReply | SessionRefusedReply | FigmaPausedReply;
  WRITE_ACCESS: { type: "WRITE_ACCESS_ACK" };
  SCREENSHOT: ScreenshotResult | NotGrantedReply | SessionRefusedReply | FigmaPausedReply;
  ANNOTATION_CHANGES: AnnotationChangesResult | NotGrantedReply;
}
export type ReplyFor<T extends ServerRequestType> = ReplyByRequest[T];

/**
 * The reply to any request the plugin can't serve — an unknown type, or a malformed one — so a newer
 * server against an older plugin fails fast and readably instead of at its deadline.
 */
export type ErrorReply = { type: "ERROR"; error: string };

export type PluginReply = ReplyByRequest[ServerRequestType] | ErrorReply;

/** A reply as the plugin sends it: every one as read, but a result as its text. */
export type PluginReplyFrame = Exclude<PluginReply, ExecuteCodeResult> | ExecuteCodeResultFrame;

/**
 * Admit the reply to a request of `requestType`, or null when it isn't the shape that request is
 * owed. An ERROR is admitted for any request.
 */
export function parseReply<T extends ServerRequestType>(requestType: T, value: unknown): ReplyFor<T> | ErrorReply | null {
  const reply = parseAnyReply(requestType, value);
  return reply as ReplyFor<T> | ErrorReply | null;
}

function parseAnyReply(requestType: ServerRequestType, value: unknown): PluginReply | null {
  if (!isRecord(value)) return null;
  const f = value;
  if (f.type === "ERROR") return typeof f.error === "string" ? { type: "ERROR", error: f.error } : null;
  switch (requestType) {
    case "HELLO":
      if (f.type !== "HELLO_RESULT") return null;
      return {
        type: "HELLO_RESULT",
        pluginVersion: typeof f.pluginVersion === "string" ? f.pluginVersion : undefined,
        pluginBuild: typeof f.pluginBuild === "string" ? f.pluginBuild : undefined,
        protocolVersion: typeof f.protocolVersion === "number" ? f.protocolVersion : undefined,
      };
    case "AUTHENTICATE":
      if (f.type === "LINK_UNPAIRED") return { type: "LINK_UNPAIRED" };
      return f.type === "LINK_PROOF" && typeof f.proof === "string" && LINK_PROOF.test(f.proof)
        ? { type: "LINK_PROOF", proof: f.proof, owner: parseAuthorizingUser(f.owner) }
        : null;
    case "PAIRING_OFFER":
      return f.type === "PAIRING_OFFER_ACK" ? { type: "PAIRING_OFFER_ACK" } : null;
    case "PAIRING_CLOSED":
      return f.type === "PAIRING_CLOSED_ACK" ? { type: "PAIRING_CLOSED_ACK" } : null;
    case "PAIR_CONFIRMED":
      return f.type === "CREDENTIAL_STORED" ? { type: "CREDENTIAL_STORED" } : null;
    case "INTRODUCE": {
      if (f.type !== "INTRODUCED" || !isDocumentId(f.instance)) return null;
      const document = parseDocumentReport(f.document);
      return document ? { type: "INTRODUCED", document, instance: f.instance } : null;
    }
    case "OPEN_INSTANCES": {
      const openInstances = f.type === "OPEN_INSTANCES_RESULT" ? parseOpenInstances(f.openInstances) : null;
      return openInstances ? { type: "OPEN_INSTANCES_RESULT", openInstances } : null;
    }
    case "GRANT_STATUS":
      return f.type === "GRANT" && isOneOf(GRANT_STATES, f.state) ? { type: "GRANT", state: f.state } : null;
    case "GRANT_PROMPT_CLOSED":
      return f.type === "GRANT_PROMPT_CLOSED_ACK" ? { type: "GRANT_PROMPT_CLOSED_ACK" } : null;
    case "GRANT_CHANGED_ELSEWHERE":
      return f.type === "GRANT_CHANGED_ELSEWHERE_ACK" ? { type: "GRANT_CHANGED_ELSEWHERE_ACK" } : null;
    case "WRITE_ACCESS":
      return f.type === "WRITE_ACCESS_ACK" ? { type: "WRITE_ACCESS_ACK" } : null;
    case "SESSION_LOOKUP":
      return f.type === "SESSION_LOOKUP_RESULT" && typeof f.held === "boolean"
        ? { type: "SESSION_LOOKUP_RESULT", held: f.held }
        : null;
    case "EXECUTE_CODE":
      if (f.type === "SESSION_NOT_FOUND" || f.type === "SESSION_HANDLE_TAKEN") return { type: f.type };
      return parseNotGranted(f) ?? parseFigmaPaused(f) ?? parseExecuteCodeResult(f);
    case "SCREENSHOT":
      if (f.type === "SESSION_NOT_FOUND" || f.type === "SESSION_HANDLE_TAKEN") return { type: f.type };
      if (f.type === "NOT_GRANTED") return parseNotGranted(f);
      if (f.type === "FIGMA_PAUSED") return parseFigmaPaused(f);
      if (f.type !== "SCREENSHOT_RESULT") return null;
      if (typeof f.image === "string" && f.errors === undefined) return { type: "SCREENSHOT_RESULT", image: f.image };
      if (typeof f.errors === "string" && f.image === undefined) return { type: "SCREENSHOT_RESULT", errors: f.errors };
      return null;
    case "ANNOTATION_CHANGES":
      return parseNotGranted(f) ?? parseAnnotationChangesResult(f);
  }
}

function parseAnnotationChangesResult(f: Record<string, unknown>): AnnotationChangesResult | null {
  if (f.type !== "ANNOTATION_CHANGES_RESULT") return null;
  const cursor = parseAnnotationCursor(f.cursor);
  if (!cursor || typeof f.restarted !== "boolean" || typeof f.overflowed !== "boolean") return null;
  if (!Array.isArray(f.changes) || f.changes.length > ANNOTATION_CHANGES_MAX_NODES) return null;
  const changes: AnnotationChange[] = [];
  for (const raw of f.changes) {
    const change = parseAnnotationChange(raw);
    if (!change) return null;
    changes.push(change);
  }
  return { type: "ANNOTATION_CHANGES_RESULT", cursor, changes, restarted: f.restarted, overflowed: f.overflowed };
}

function parseAnnotationChange(value: unknown): AnnotationChange | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  if (value.removed === true) return { id: value.id, removed: true };
  const { id, name, type, path, annotations } = value;
  if (typeof name !== "string" || typeof type !== "string" || typeof path !== "string") return null;
  if (!Array.isArray(annotations)) return null;
  const read: WireAnnotation[] = [];
  for (const entry of annotations) {
    if (!isRecord(entry)) return null;
    const annotation: WireAnnotation = {};
    if (entry.text !== undefined) {
      if (typeof entry.text !== "string") return null;
      annotation.text = entry.text;
    }
    if (entry.category !== undefined) {
      if (typeof entry.category !== "string") return null;
      annotation.category = entry.category;
    }
    if (entry.properties !== undefined) {
      if (!Array.isArray(entry.properties) || !entry.properties.every((p) => typeof p === "string")) return null;
      annotation.properties = entry.properties as string[];
    }
    read.push(annotation);
  }
  return { id, name, type, path, annotations: read };
}

/** An EXECUTE_CODE_RESULT, or null. Also read off a reply whose caller already gave up (bridge.ts). */
export function parseExecuteCodeResult(value: unknown): ExecuteCodeResult | null {
  if (!isRecord(value)) return null;
  const f = value;
  if (f.type !== "EXECUTE_CODE_RESULT") return null;
  if (!Array.isArray(f.console) || !f.console.every((line) => typeof line === "string")) return null;
  if (f.errors !== null && typeof f.errors !== "string") return null;
  if (typeof f.documentChanged !== "boolean") return null;
  if (f.resultJson !== undefined && typeof f.resultJson !== "string") return null;
  const result: ExecuteCodeResult = {
    type: "EXECUTE_CODE_RESULT",
    console: f.console as string[],
    errors: f.errors,
    documentChanged: f.documentChanged,
  };
  if (f.resultJson !== undefined) {
    try {
      result.result = JSON.parse(f.resultJson);
    } catch {
      return null;
    }
  }
  return result;
}

// ---- Plugin → server: events ----

/** Frames the plugin sends unprompted. None is a reply; CHANNEL_REQUEST carries the plugin's own id. */
export type PluginEvent =
  // This plugin instance granted or revoked `project` on `documentId`. The server passes it on to its
  // other links, so instances of the plugin with that document open re-read the grant.
  | { type: "GRANT_CHANGED"; project: string; documentId: string; granted: boolean }
  // The file's stamp or name changed since INTRODUCED: this is the report now.
  | { type: "DOCUMENT_REPORTED"; document: DocumentReport }
  // The human clicked the panel's sign-in button.
  | { type: "WRITE_ACCESS_SIGN_IN" }
  // A mid-run call to a server capability, tagged with the run it serves.
  | { type: "CHANNEL_REQUEST"; id: string; executionId: string; capability: string; payload: unknown }
  // The plugin's latest word about a run: sent when it queues, whenever what it waits behind changes,
  // on entering running, and in answer to each RUN_STATUS_REQUEST. `at` is the
  // plugin's stamp: a frame leaves only once the thread goes idle, so arrival can be seconds late,
  // and a late status must not buy a fresh deadline.
  | RunStatus
  | ({ type: "CANCEL_RESULT"; executionId: string } & CancelAnswer)
  | ({ type: "WITHDRAW_RESULT"; executionId: string } & WithdrawAnswer)
  // This plugin's annotation log moved to `cursor`, once edits went quiet. Sent to every link, granted
  // or not, and says only that: what changed is an ANNOTATION_CHANGES read, which checks the grant.
  | { type: "ANNOTATIONS_CHANGED"; cursor: AnnotationCursor };

export type PluginEventType = PluginEvent["type"];

export type RunStatus =
  | { type: "RUN_STATUS"; executionId: string; at: number; phase: "queued"; wait: QueueWait }
  | { type: "RUN_STATUS"; executionId: string; at: number; phase: "running"; activity: RunActivity };

/** The answer to a CANCEL. A never-executed one names the run it was queued behind, when there was one. */
export interface CancelAnswer {
  disposition: CancelDisposition;
  figmaPausedMs?: number;
  blocker?: QueueBlocker;
}

/**
 * The answer to a WITHDRAW: dropped before it ran, already running (and left alone), or not tracked
 * (settled first, or never a run). A withdrawn one names its blocker, when there was one.
 */
export interface WithdrawAnswer {
  outcome: WithdrawOutcome;
  blocker?: QueueBlocker;
}
export const WITHDRAW_OUTCOMES = ["withdrawn", "running", "unknown"] as const;
export type WithdrawOutcome = (typeof WITHDRAW_OUTCOMES)[number];

/** Admit an unsolicited plugin frame, or null. */
export function parsePluginEvent(value: unknown): PluginEvent | null {
  if (!isRecord(value)) return null;
  const f = value;
  switch (f.type) {
    case "GRANT_CHANGED":
      return isProject(f.project) && isDocumentId(f.documentId) && typeof f.granted === "boolean"
        ? { type: "GRANT_CHANGED", project: f.project, documentId: f.documentId, granted: f.granted }
        : null;
    case "DOCUMENT_REPORTED": {
      const document = parseDocumentReport(f.document);
      return document ? { type: "DOCUMENT_REPORTED", document } : null;
    }
    case "WRITE_ACCESS_SIGN_IN":
      return { type: f.type };
    case "CHANNEL_REQUEST":
      return typeof f.id === "string" && typeof f.executionId === "string" && typeof f.capability === "string"
        ? { type: "CHANNEL_REQUEST", id: f.id, executionId: f.executionId, capability: f.capability, payload: f.payload }
        : null;
    case "RUN_STATUS": {
      if (typeof f.executionId !== "string" || typeof f.at !== "number" || !Number.isFinite(f.at)) return null;
      if (f.phase === "queued") {
        const wait = parseQueueWait(f.wait);
        return wait ? { type: "RUN_STATUS", executionId: f.executionId, at: f.at, phase: "queued", wait } : null;
      }
      const activity = f.phase === "running" ? parseRunActivity(f.activity) : null;
      return activity ? { type: "RUN_STATUS", executionId: f.executionId, at: f.at, phase: "running", activity } : null;
    }
    case "CANCEL_RESULT": {
      if (typeof f.executionId !== "string") return null;
      // An unrecognized word reads as "the plugin cannot say", which is what `unknown` means.
      const event: PluginEvent = {
        type: "CANCEL_RESULT",
        executionId: f.executionId,
        disposition: isOneOf(CANCEL_DISPOSITIONS, f.disposition) ? f.disposition : "unknown",
      };
      if (isPausedMs(f.figmaPausedMs)) event.figmaPausedMs = f.figmaPausedMs;
      const blocker = parseQueueBlocker(f.blocker);
      if (blocker) event.blocker = blocker;
      return event;
    }
    case "WITHDRAW_RESULT": {
      if (typeof f.executionId !== "string") return null;
      const event: PluginEvent = {
        type: "WITHDRAW_RESULT",
        executionId: f.executionId,
        outcome: isOneOf(WITHDRAW_OUTCOMES, f.outcome) ? f.outcome : "unknown",
      };
      const blocker = parseQueueBlocker(f.blocker);
      if (blocker) event.blocker = blocker;
      return event;
    }
    case "ANNOTATIONS_CHANGED": {
      const cursor = parseAnnotationCursor(f.cursor);
      return cursor ? { type: "ANNOTATIONS_CHANGED", cursor } : null;
    }
    default:
      return null;
  }
}

/** Everything the plugin sends: a reply, carrying its request's id, or an event. */
export type PluginFrame = (PluginReplyFrame & { id: string }) | PluginEvent;

// ---- Narrowing helpers ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(words: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (words as readonly string[]).includes(value);
}

function isLinkToken(value: unknown): value is string {
  return typeof value === "string" && LINK_TOKEN.test(value);
}

function isPairingCode(value: unknown): value is string {
  return typeof value === "string" && PAIRING_CODE_PATTERN.test(value);
}

function isProject(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PROJECT_LENGTH;
}

// Execution ids are server-minted UUIDs; bounded because the plugin keys prompts on them.
function isExecutionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

function parseSessionRequest(value: unknown): SessionRequest | null {
  if (!isRecord(value) || !isSessionHandle(value.handle) || typeof value.create !== "boolean") return null;
  return { handle: value.handle, create: value.create };
}

function isPausedMs(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 86_400_000;
}

function parseFigmaPaused(f: Record<string, unknown>): FigmaPausedReply | null {
  return f.type === "FIGMA_PAUSED" && isPausedMs(f.pausedMs) ? { type: "FIGMA_PAUSED", pausedMs: f.pausedMs } : null;
}

function parseNotGranted(f: Record<string, unknown>): NotGrantedReply | null {
  return f.type === "NOT_GRANTED" && isOneOf(NOT_GRANTED_REASONS, f.reason)
    ? { type: "NOT_GRANTED", reason: f.reason }
    : null;
}
