# @framelink/plugin

The Framelink Figma plugin — hosts **flcm**, the authoring DSL for the "code mode" write path. Private workspace member; never published to npm.

- `src/preamble/` — the flcm runtime, bundled by esbuild (`index.mjs`, the one seam, which also gates zod out of the graph) into an IIFE preamble. The **server** builds it and ships it with every execute request (ADR-0010); the plugin evals it ahead of the agent's code in the QuickJS sandbox. `host.ts` is the whole host↔preamble interface — the `FlcmHost` object arriving as the parameter of the factory `index.mjs` wraps the bundle in (`eval(preamble)(host)`), so the free identifier `__flcmHost` never leaves this directory. `schema.ts` is the single source of the authoring surface (the write edge of the canonical vocabulary); types, validation, and the generated authoring doc all derive from it.
- `src/protocol.ts` — the wire both sides build from (`@framelink/plugin/protocol`): the protocol version and changelog, every frame type with its parser, the reply each request is owed, the port block, and shared timing. Leaf-only and zod-free; a protocol change bumps `PROTOCOL_VERSION` here and nowhere else.
- `src/code.ts` — the plugin host (Figma main thread), a thin router; it never touches the network itself, talking to the server's WS relay (`src/commercial/plugin-bridge/` in the repo root) via postMessage to the relay iframe. The work lives beside it: `link-auth.ts` (answers each server's link challenge from a per-state-dir credential in clientStorage, and shows pairing codes), `document-identity.ts` (which file this run is in: a random document id the plugin stamps into the root's plugin data, re-read before admission and dequeue, and reported with the file's name and — where the build has one — `figma.fileKey`), `person-view.ts` and `preamble/working-page.ts` (the only readers of the page the person is viewing, host and preamble; a lint rule bans `figma.currentPage` and `setCurrentPageAsync` elsewhere, so everything else works on the session's working page), `presence.ts` (each open instance's entry in the shared clientStorage, what OPEN_INSTANCES answers from: the file's name, key, current page, page count, a selection summary, whether its window is showing, and grant keys — bounded whatever the file's size, fresh for 2 min), `grant-store.ts` (the only store of grants: one clientStorage record per credential, owner, project and document), `grant-gate.ts` (admits a run only under a grant on the stamped document, and runs the prompts servers poll for: one Allow prompt per project and document, which outlives its calls and sockets as "stopped waiting" until answered, dismissed, re-stamped or 24 h old, and a pick per call, which goes with its call), `run-executor.ts` (runs, their heartbeat and cancellation, `server-calls.ts`; each run's row and status in `run-registry.ts` and `run-status.ts`), `agent-sessions.ts` (each agent's `session` store, one per server-minted handle under a grant scope, in memory only and bounded by size), `activity-feed.ts` (what each call did in this file: its intent, session and outcome, newest first and capped), and `grant-panel.ts` (the strip).
- `src/ui.ts` — the relay iframe: owns the WS connections, relays frames without reading them, and draws the panel. `build.mjs` bundles it into the `src/ui.html` template as `ui.html` in the plugin folder (the manifest's `ui`). `src/panel.ts` types the postMessage envelopes between it and `code.ts`.
- `build.mjs` — esbuild build of the host (`code.js`) and the relay (`ui.html`) into the plugin folder, `dist/figma-plugin/` at the repo root, stamped with the root package's version and, in `code.js`, the build's hash (`src/plugin-version.ts`); the preamble is not bundled here, and nothing is asserted about the output (`index.mjs` owns both ends of the one unpinnable name). The root build, dev included, calls its `buildShippedFigmaPlugin` for the flat folder the npm package ships and the server installs (`dist/figma-plugin/`), with `manifest.json` copied as written and `version.json` stamped with the release, the protocol and a hash of the files. That installed folder is the only plugin anyone imports; the live probes build and install their checkout's copy there too.
- `harness/` — the live test harness: `*.live.ts` files run inside the plugin against real Figma (`pnpm test:live`, on demand, never in CI). See `harness/README.md`.
- `docs/authoring/flcm.md` — **generated** from the schema by the repo-root `scripts/gen-flcm-doc.ts`; never hand-edit (`pnpm docs:check` gates drift).

Tests: `pnpm test:plugin` from the repo root (node:test, not vitest) for pure logic; `pnpm test:live` for anything Figma decides. Nothing stands in for Figma.

## Private server channel (since protocol 7)

`FlcmHost.callServer(capability, payload)` carries opaque JSON. The preamble closes over the host
factory parameter; only curated `flcm` verbs reach agent code. Agent code uses indirect eval so it
cannot capture the plugin's local host or transport functions.

The wire uses `{ type: "CHANNEL_REQUEST", id, executionId, capability, payload }` and one response type:
`{ type: "CHANNEL_RESPONSE", id, ok: true, payload }` or
`{ type: "CHANNEL_RESPONSE", id, ok: false, error: { code, message, kind?, details?, ...extensions } }`. The UI routes these through its existing
server envelope without interpreting them. Keep capability-specific fields out of the frame.

Failures use an open JSON object with string `code` and `message`, optional JSON `details`, and
capability-owned JSON extension fields. Object throws retain their fields; ordinary throws receive
`COMPUTATION_FAILED`. Error instances retain their message and enumerable custom fields. Failure
properties are read once and copied to plain JSON data before encoding. Cycles, non-JSON fields,
and callable serialization hooks produce `SERIALIZATION_FAILED`; hooks are never invoked. Transport refusals have their own codes, such as
`UNKNOWN_CAPABILITY`, `INVALID_INPUT`, `RUN_INACTIVE`, and `CANCELLED`; these are examples, not a
closed catalogue. Binary data uses base64 strings.

Failures cross opaquely too: the plugin forwards the server's error value on the rejection's
`detail` rather than flattening it to prose, so a future capability can ship a structured failure
with no plugin release. Whose failure it is crosses the same way, on a `kind` field
(one of `FLCM_ERROR_KINDS` in `protocol.ts`), which a capability sets by throwing a
`CapabilityFailure` (`channel-failure.ts`), the channel sets on its own refusals, and the plugin
host sets (`run-ended`) on a call it abandons (`server-calls.ts`). The preamble's
`serverCall` (`host.ts`) reads only that field, never the rejection's class (the host bundle's
`FlcmError` is not the preamble's), and turns every rejection into an `FlcmError` of that kind, and one with no
valid kind into `internal`, so a server failure is never reported as Figma's. A capability's message
says what went wrong and what to do next, never which verb it is in: `publicVerb` names that. A handler must not await a fresh plugin request — that request queues
behind the execution suspended on the call, and both wait forever; gather evidence, compute, then
do follow-up `figma.*` work after the reply.

The server's explicit allowlist is the `capabilities` map in `src/commercial/plugin-bridge/index.ts`:
`images.fetch` (a source array in, a source-to-base64 record out), `videos.fetch` (one source in, its base64 out, so a reply carries one clip) and `comments.pins`. Media parsing and policy live in the server (`media-sources.ts`, `images.ts`, `videos.ts`); the preamble uploads the bytes to Figma before a verb writes (`media-prefetch.ts`).
The channel owns correlation, connection ownership, dead-run refusal, the four-service concurrency
cap, and the 100 MiB frame limit. A run has no time limit: it ends at its reply, a cancel, or
its link closing, and a run whose status goes quiet is Figma busy, never a reason to end it. An MCP
call that can't wait longer checks in and leaves the run running (see the root CLAUDE.md). The current caller requires an
`EXECUTE_CODE` run. The frame does not constrain future callers to that request type.

Handlers receive `(payload, { signal })`. The run aborts that signal on cancellation, disconnect,
or completion. Handlers must stop starting new work and pass the signal to interruptible I/O.
The service count remains until the handler and its cleanup settle. Uninterruptible decoding may
finish internally; its result is discarded. This is cooperative cancellation, not rollback, and
there is no aggregate admission limit. Inbound size checks use raw frame bytes before JSON parsing.
