# Agent DX: solved entries

Entries from `AGENT-DX-VETTING.md` whose approved scope has shipped. Each keeps its original A-number, verdict and `Tickets:` line, so references elsewhere still resolve. The **Status** text under each entry is the original vetting snapshot from before the fix, not the current state.

If one of these comes back, move it back to the vetting list with a fresh repro.

### A-1. `find` with an explicitly undefined `within` searches the whole page 🔴

**Verdict (Graham, 2026-10-02): approve.** Omitted scope retains the current-page default. An explicitly supplied `undefined` or `null` scope must fail before searching, with an error identifying the argument. Audit other optional target arguments for the same accidental fallback while preserving documented omitted-argument behavior.

**Tickets:** fig-98 (shipped)

**Status:** open. `read.ts:246` does `if (within == null) return figma.currentPage`.

**Problem:** A `clone` returned `{ node }`, so `v.id` was `undefined`. Three `find({ …, within: v.id })` calls then searched the page and returned the _original_ hero's nodes, and `editMany` edited your frame while you watched it.

**Fix (note):** Refuse a query whose `within` key is present but nullish, and name the key. `flcm.id(undefined)` already refuses the same way.
**Fix (mine):** Apply the same rule to every target-bearing argument, not just `within`.

**Confidence:** high · **Size:** XS · **Sources:** SE §1, SE §1.1

### A-2. The components docs push text properties; the opinion that overrides are normal never reaches agents 🔴 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-02): approve, one sentence only.** Add concise component guidance: "Use direct overrides for ordinary text and images; expose a named component property when it makes the component easier to use." No new examples or requirement that a Boolean already be used by an instance.

**Tickets:** fig-99 (shipped)

**Status:** open. There is no "most content should not be a property" paragraph. The old "prefer a property over overriding" sentence is gone.

**Problem:** Every component session reached for text properties first. One agent invented eight `Link N` properties and wrote placeholders over real content. Another told you "typed properties and nesting are mutually exclusive" and had you pick between them. The correct rule already exists in NOTES §18, but agents don't read the notes files; they read `get_flcm_reference(["components"])`.

**Fix (note):** Put a short paragraph above the `propertyDefinitions` table:

- Text and images vary by override.
- Declare a property only when the layer is hard to reach or the name carries meaning.
- A boolean earns its place when a layer is optional by design.
- Declare a boolean only if some instance uses it.

**Confidence:** high · **Size:** XS · **Sources:** PD §1, NOTES §18, NOTES §7 (the data-loss chain this triggered), T27 (watch item), OPEN-QUESTIONS "Watch: exposing every text layer"

### A-3. Scripts have no durable address, so every rejection costs a full resend 🟡 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-02): approve saved-file execution through MCP.** Add a JavaScript file-path alternative to inline code on the MCP code-execution tool, using the same FLCM runtime and shared execution path as the CLI. Document the option concisely in that tool’s own description and arguments. This approval covers file-based execution; the separate helper-source/session/eval proposal below is not included.

**Tickets:** fig-100 (shipped), fig-119 (shipped)

**Status:** partly. HEAD has no `scriptPath`. The unmerged `ce61b37` on `codex/saved-script-cli` adds a CLI `execute <file>`, but that is a CLI command, not something `figma_execute_code` accepts. `session` still refuses functions, and the store-source-then-`eval` pattern is undocumented.

**Problem:**

- A 9k-token script went out three times, once for each one-line validation fix. That is about 18k tokens of resends; roughly a third of that session's write-call tokens were repeats.
- Helper blocks and colour constants get retyped every call. They drift: the same glyph ended up authored three ways, two of them with the bbox-stretch bug.

**Fix (note):**

- `figma_execute_code({ scriptPath })`, resolved under the same asset root `flcm.image` enforces, so it adds no new trust boundary.
- A doc line setting the paradigm: "over a screenful, write it to a file and run it by path".
- Document keeping helper _source strings_ in `session` and `eval`-ing them back.

**Fix (mine):** Decide whether `ce61b37`'s shared execution path is the base for this, or whether the CLI is a separate idea.

This is server-only, so it is not launch-gated. It is ranked 3rd on value.

**Confidence:** high on the problem, medium on the shape · **Size:** S–M · **Sources:** SE §11, CS §8 (the session-constants half)

### A-4. Enumerated sets read as closed, so agents conclude documented capabilities are missing 🔴 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-02): approve, clarify through removal.** Consolidate search guidance into one authoritative reference row: the listed query keys are closed; the optional predicate can test any field in each candidate's full flcm read shape. Remove redundant surrounding explanations rather than adding another paragraph or expanding example lists. Route likely query-key misses concisely in the existing error guidance. No additional search facets in this batch. Apply the illusion-of-completeness principle; examples are optional, not the fix.

**Tickets:** fig-101 (shipped), fig-130 (shipped)

**Status:** partly.

- Landed: `name` accepts a RegExp, and the unknown-query-key refusal now carries `FIND_PREDICATE_HINT` (`read.ts:283`).
- Open:
  - The verbs row still says only "Optional predicate sees expanded read data" (`schema.ts:839`).
  - There is no `n.text?.includes(…)` example.
  - The query row doesn't say that text and `componentId` aren't query keys.
  - `n.characters` silently matches nothing.

**Problem:** Four "phantom gaps" in one draft and five in another were features that already existed and were documented. The costly one: an agent told you your designer's 30 frames were not in the file. Lists read as authoritative, and prose after a list reads as commentary.

**Fix (note):**

- Rewrite the reference, don't add to it.
- State what makes an open set open ("the predicate receives each node's full read shape; test any field").
- Put that inside the list's own row.
- Spend examples on the boundary (`n => n.text?.includes("Total")`).
- Route the predictable misses ("text is not a key; use the predicate").
- Mark closed sets as closed.

Add one line that `name` also matches a TEXT's auto-name, which is its content (SE §10).

**Open decision (T30):** keep canonical predicates only, or add `find({ text })` and `find({ componentId })` facets. PD §12 is the evidence against predicates-only.

**Confidence:** high · **Size:** S · **Sources:** PD §12, PD §16, CS §14.3, CS §23, NOTES §15, NOTES §24, SE §10, T30, REMAINING §5

### A-5. A new node with live id-bearing descendants silently moves them out of the source 🔴 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-02): defer for separate design consideration.** Claude proposed explicit copy/move intent, and a read-to-template helper was also discussed; neither is approved. Preserve the shared-tree wrapping workflow while reconsidering how copying and moving should be expressed. The historical explicit-intent proposal below is not current implementation approval.

**Verdict (Graham, 2026-10-09): approve a diagnostic plus docs; no new syntax.** This diagnoses the mistake; it doesn't prevent it. Preventing it means changing how read ids become authored references, through an explicit copy/move word or a read-side id that stops counting as identity once its root is dropped. That was declined for launch, because `clone` already copies explicitly and one incident doesn't justify a permanent change to the surface. If prevention becomes a requirement, prefer the explicit word.

- Docs: `clone` is the one documented copy route. Delete the strip-ids-to-copy recipe, but keep the sentence explaining what deleting only the root id does. Recipes show wrapping and extracting by mapping ids (`node.children.map(({ id }) => ({ id }))`), so selecting live nodes needs no selector syntax.
- Warning: after a verb succeeds, report live nodes placed directly into a node that verb created, where they ended up outside their old parent. One line per source container, saying whether it is now empty and naming `flcm.clone` for copying. Skip sources the verb removed, and slot content Figma copied rather than moved.

**Tickets:** fig-109 (shipped), fig-110 (shipped)

**Status:** open. The behaviour is documented (`flcm.md:24`); there is no intent word and no refusal.

**Problem:** Stripping only the root id is the natural way to say "make a copy". It creates a new root and _moves_ every id-bearing child into it, leaving the source empty. Nothing errors.

**Fix (note, agreed):** No new verb; a wrap verb was rejected as a false ceiling. Live descendants under a newly created node must carry an explicit intent word, and the refusal names that word. Check every new subtree, not just the outermost root.

**Confidence:** high · **Size:** S · **Sources:** CS §3, CS §1 (the documented rule that never reached the agent)

### A-6. Code mode silently drops `undefined`-valued keys from a return 🔴 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-02): approve.** Preserve successful results and add one concise warning naming explicitly returned object fields omitted because their values were undefined. Do not fail or replay the script, and do not warn simply because it returns nothing. Frequency and any recurring return-shape confusion remain evidence questions, not established causes or authorization for an API redesign.

**Live verification (2026-10-02): passed.** A read-only CLI probe traversed `g.node.children[0]` on an existing main component and an instance, returned selected child ID/name/type/count fields in custom objects, and checked ID/name against native Figma children. Both returned the fields successfully. The old missing-runtime-children failure did not reproduce; this item remains scoped to undefined-field warnings.

**Tickets:** fig-102 (shipped)

**Status:** open. `code-mode-tools.ts:34-37` only notes that the drop happens. `c5efc86` covers the failure envelope only.

**Problem:** `return { cardId, slotId, slotName, refs }` arrived as `{ cardId }`. The agent read that as "the tool returned nothing" and filed a false bug. This hides every typo'd field access in code mode.

**Fix (note):** Add `[warn] 3 returned keys were undefined and dropped: slotId, slotName, refs`.

This is tiered 🔴 because the result is serialized in plugin host code: `plugin/src/code.ts:1095` calls `safeSerialize` from `plugin/src/serialize.ts`, not the server-shipped preamble. A fix there means a re-import after launch.

**Confidence:** high · **Size:** XS · **Sources:** PD §3.1

### A-7. Targeted `get` has no parent context: fixed sizes become `"contextual"` and position is dropped 🟡 `[HUMAN REVIEWED]`

**Partial verdict (Graham, 2026-10-02): approve preserving real parent context for targeted reads of nested nodes.** A nested node should retain the same sizing intent and parent-relative position whether read directly or through its parent: fill/hug remain semantic values, and fixed dimensions remain numeric. Apply this consistently to plugin and REST reads through the shared converter. Plugin reads can obtain the live parent directly. For targeted REST reads, investigate the filtered GET file endpoint with ids, which includes ancestor chains, instead of the current isolated file-nodes response. Keep returned content scoped to the requested subtree and preserve target-relative depth semantics; verify payload cost and parity. Actual canvas-level sizing policy remains unchanged pending its separate decision. Do not add measured pixel dimensions alongside every fill/hug value; explicit measurement remains the way to request them. The representation and write semantics for actual canvas-level design frames remain under discussion. Neither removing contextual everywhere nor the proposed bare-contextual refusal is approved by this partial verdict.

**Tickets:** fig-123 (shipped), fig-162 (open, planner rewriting the plan: the canvas-level half, below)

**Canvas-level follow-up (Graham, 2026-11-22):** `"contextual"` and the `designed*` fields go everywhere, and sizes read as plain px. A read root whose parent is a page or section is flagged `artboard: true`. One line in the `get_figma_data` description carries the don't-hardcode advice. A nested node keeps reading `fill`/`hug` from its real parent.

**Status:** open.

- `read.ts:258-261` still roots the target.
- A bare `width: "contextual"` with no `designedWidth` is still silently deleted (`authoring-input.ts:48-51`). The result is "the changes object is empty".

**Problem:**

- The same node reads as `width: "contextual"` with no position when targeted, and as `402` with `position`/`left`/`top` when read as a child. That gives three size representations across `get`, child reads and `measure`.
- The positional truth sat only in `readOnlySource`, which taught the agent raw Figma: about 190 `getNodeByIdAsync` calls in one session. `readOnlySource` is now off the wire (B-13), so that half has eased.

**Fix (note, agreed direction):**

- Give targeted authoring reads their real parent context, so they return numeric sizes and position like a child read.
- Keep "don't hardcode this" as advice _beside_ the geometry.
- Refuse a bare `"contextual"` by name.

**Fix (mine):** Ship the refusal now; it is XS and ends a silent no-op. Treat the parent-context change as the M part.

**Confidence:** high · **Size:** XS + M · **Sources:** CS §2, CS §12, CS §17 (three size representations), CS §23

### A-8. Moving slot content across slots or out of a slot can leave zombie nodes 🔴

**Verdict (Graham, 2026-10-03): approve the split fix.** A live re-run (`.scratch/agent-dx-proposals/A-08-live-rerun.md`) found that moving direct slot content now works in every direction. Inherited slot content (filled inside an enclosing component's definition) behaves differently. Figma turns a move to a sibling slot into a copy with a new id. A move anywhere outside the instance produces an unrecoverable zombie that also crashes page-wide traversal, including `flcm.find`.

- Inherited content → another slot: allowed. After every placement, re-find the node at the written index, using an indexed search from the destination where handles are stale. Return the copy's new id. Remove the stale-id alias.
- Inherited content → outside its instance: refused by name before writing.
- Fix the move error's wording: no "edit the component" advice, no doubled rollback sentence, no `flcm.flcm.append.spec`.
- `flcm.find` must survive an unreadable node rather than crash page-wide.

**Tickets:** fig-103 (shipped)

**Status:** partly.

- Descendant reads after moving into a slot are fixed (`4a295eb`, B-21).
- flcm still allows cross-slot and move-out moves (`structure.ts:74-93`; "slot content remains open", `flcm.md:674`).
- A native remapped-root move-out still invalidates the node, and flcm only survives it through the generic rollback.
- The reference has nothing on the raw-API hazard.

**Problem:** This is the only thing in the notes that destroyed work outright. Nodes stayed visible but could not be read, moved or deleted. Six tiles were rebuilt by hand; one recovery took about 15 calls.

**Fix (note):**

- Hard-refuse the cross-slot move and the move-out.
- State positively in `structure`: to change slots, clear the slot, build fresh, then append; don't move.

**Fix (mine):** Do the doc table now (XS). The refusal needs one live check of exactly which moves invalidate, since triage 1 found the answer depends on context.

**Confidence:** medium; the triage called the remaining cases context-dependent · **Size:** XS doc + S refusal · **Sources:** slots §1, NOTES §26.2a, T1, T2, SLOT-ACCESS-RESOLUTION "Still open", OPEN-QUESTIONS "Slot node readability"

### A-9. Variables and styles: usage (bind by name, discover what exists) 🟡 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-09): approve tokens as ordinary values in the shared vocabulary.**

- A token reference can stand wherever a literal can, under two distinct keys: `{ variable: … }` and `{ style: … }`. Both producers emit it, so REST and plugin reads keep one shape. Compression treats it like any other value. Tokens get no sidecar and no parallel bindings field.
- A reference carries the token's id, plus its name when the producer knows it. Writes accept the same value and bind the prop. An unknown or ambiguous name fails and lists the candidates.
- One discovery read lists the tokens the file can use.
- `teamlibrary` was added to the manifest now (fig-112), so unused library variables can be discovered later without a re-import. The plugin API can't discover library styles at all; state that once in the docs.
- Out of scope: Enterprise-only REST variable names. REST emits variable ids without names.

**Tickets:** fig-112 (shipped), fig-113 (shipped), fig-114 (shipped), fig-117 (shipped), fig-118 (shipped)

**Status:** open.

- Variables are "deliberately out of v1" (`flcm.md:970`).
- Style ids are read into snapshots, but nothing binds them; there are no `set*StyleIdAsync` or `setBoundVariable` calls.

**Problem:** Every colour, space and type value an agent writes is a baked literal: about 30 hand-typed `#2D4024` in one session. The agent cannot build _with_ the system a file already has, or even discover that one exists. The note calls it "the largest missing capability for design-system work."

**Fix (note):**

- Any styleable prop accepts `{ variable: "name" }` / `{ style: "name" }`.
- Add `flcm.variables.list()` / `flcm.styles.list()`.
- If only one ships, make it variable usage by name.

**Confidence:** high on value; the plugin-API cost is unmeasured · **Size:** L · **Sources:** PD §2

### A-10. Connection and approval messages still lack a stop condition 🔴

**Verdict (Graham, 2026-10-02): approve, including asynchronous approval.** Clarify recovery messages for disconnected plugins and pending approval. After the existing wait expires, identify the blocker, state when no code was submitted, and name the action required before retrying. Use the same guidance for all callers: report the blocker to the user or coordinating agent and retry after the required state change. Apply submission-status wording only where the call is known not to have been submitted.

Include approval after the originating request has ended in this item. Retain a pending session entry that the user can approve later, allowing the same authenticated session to use that approval on its next connection. Approval must not execute or replay the expired script; the agent still retries. In the plugin UI, visually distinguish inactive/expired requests from actively waiting requests and state clearly that nothing is currently waiting to run. Determine the secure disconnected-session handoff during implementation; a matching display name or project path alone is not session identity. Existing wait lengths need not change. This scope includes plugin UI and approval lifecycle work, beyond the original messaging-only proposal.

**Tickets:** fig-104 (shipped), fig-121 (shipped)

**Status:** partly.

- The retry-forever text is gone.
- There is a 30s reconnection window (`code-mode-tools.ts:96-104`), but after it the reply still says "…then retry" with no stop.
- `bridge.ts:902` still says "No Figma plugin connected … Open the Framelink plugin … and try again", which is the false escalation on a transient blip.
- The not-approved message (`code-mode-tools.ts:128`) doesn't tell agents to escalate after one retry or say what a wait costs. The wait is now 120s (`await-approval.ts:19`), which makes that worse.
- Approvals now persist (`4604af0`).

**Problem:** Agents burned about 25 calls in one outage and about 200s of dead approval waits in another. A subagent cannot prompt the user, so an unattended run just sleeps.

**Fix (note, amended):**

- Unify the two "not connected" wordings.
- After N consecutive failures or T seconds of downtime, say so explicitly and tell the agent to escalate.
- The approval message says "costs up to 120s per attempt and cannot succeed without a human; retry once, then escalate with the code".

This is server-only, but it is part of the first-run experience.

**Confidence:** high · **Size:** XS · **Sources:** mobile §5, NOTES §26.6, T37, T38

### A-11. Screenshots: no region crop, no multi-node composite, no labels, and context capture is opt-in 🔴

**Verdict (Graham, 2026-10-02):** Reject the additional region-crop proposal for the reported section-context problem: we expect existing node-targeted contextual screenshots with adjustable margins to address it. This is a product disposition, not a claim that every visual-review case has been verified. Multi-node composition and labels are also rejected (Graham, October 2). Separate node screenshots already support inspecting multiple designs; this report establishes a presentation convenience, not a missing inspection capability.

**Updated screenshot-default decision (supersedes the earlier approval):** Keep isolated node screenshots as the default. Context is explicitly requested; when its margin is omitted, use 10% of the target's longest side, clamped to 80–160px. Explicit finite nonnegative margins remain supported, including zero. Raising the calculated minimum from 24px to 80px remains approved implementation work.

**Tickets:** fig-124 (shipped)

**Status:** partly. `context: true` plus `margin` exists as an opt-in prototype (`code-mode-tools.ts:300-323`, `plugin/src/screenshot-capture.ts`). There is no crop, no array of ids and no labels. Per the overnight notes, cleanup can leave a temporary slice behind on forced shutdown.

**Problems:**

- A transparent-background child caused a false alarm.
- A 12,757px artboard is unreadable at scale 1.
- A three-up comparison needed a full-page shot with unrelated content in it.
- Review defects that the tree can't show need pixels, and the reviewer doesn't know in advance which node to shoot.

**Fix (note):**

- A `region` argument (a y-range).
- `nodeIds: [...]` composed with a gutter.
- Opt-in `labels`.
- Historical proposal to settle the context default: now resolved by the verdict above; T19 retains the user-observed testing requirement.

**Why 🔴:** capture lives in `plugin/src`, so any change to the capture protocol is a re-import after launch. Settle the argument shape now even if the features ship later.

**Confidence:** high on need, medium on shape · **Size:** M · **Sources:** NOTES §16, NOTES §22, mobile §11, PD §14, T19, OVERNIGHT "Remaining limits"

### A-12. Rotation docs say "spins about its centre"; the live pivot is the top-left corner 🔴

**Verdict (Graham, 2026-10-02): approve center-pivot rotation as the dialect default.** Implement transform/position compensation so rotation uses the node's center, matching the demonstrated Figma UI behavior and ordinary CSS. Do not add a pivot/origin option; callers needing a different pivot can implement it in custom code. This replaces the documentation-only proposal. Anchor removal remains approved under A-14.

**Evidence and acceptance:** Fresh live comparisons confirmed that both the native rotation setter and a rotation-only FLCM edit keep the top-left fixed; center compensation works on the retained comparison board. The Figma API describes matrix transforms as the way to implement center rotation. Verify creation and edits, already-rotated nodes, repeated identical edits without drift, simultaneous size/position changes, lines, and auto-layout children. Auto-layout controls flow-child translation, so establish the correct behavior live rather than silently falling back to top-left rotation. Keep reads, authored coordinates and documentation consistent with the chosen center-pivot contract.

**Tickets:** fig-105 (shipped)

**Status:** open. The "spins about its centre" wording arrived in `9bb7608` (9/15), whose message is about _when_ rotation composes, not where it pivots. The site-exploration session that found the mismatch came later (note dated 9/21), and no commit since touches the pivot. All four rotation rows still say "centre" (`flcm.md:263,376,389,420`), and I found no left/top translation. `measure` reports the unrotated box, so nothing in a read reveals the difference.

**Problem:** A grid of rotated lines landed entirely outside its hero, and dimension lines were about 100px off. The agent rebuilt them all as rectangles.

**Fix (note):** Correct the doc word now (XS). Optionally, later, translate left/top so the centre pivot is true, which is nicer for LINE dividers.

**Confidence:** high; the agent reproduced it in isolation · **Size:** XS (doc) / S (behaviour) · **Sources:** SE §2, GTD2 §2, GTD2 §6

### A-14. Renames: `pin` → `constraints`, `anchor` → `origin` 🔴 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-02): approve `pin` → `constraints`; remove `anchor`.** Preserve pin's behavior and values under the name constraints. After reviewing the session audit, Graham chose to remove the anchor placement helper. This supersedes the conditional anchor-to-origin rename and proposed origin behavior expansion; do not introduce origin. Remove the helper from supported inputs, implementation, reference generation and examples, and reconcile affected tests. The audit found use concentrated in one July tool-ergonomics exercise plus one explicit centering probe, with no observed uses in the two client projects. See `.scratch/anchor-usage-audit/report.md` for coverage limits. A-12 now separately approves center-pivot rotation without exposing a pivot/origin option.

**Tickets:** fig-106 (shipped)

**Status:** open. Both words are still in `schema.ts:219,227`. The `fromRead` → `toSpec` half of the note is moot, because `fromRead` was removed.

**Problem:** `pin` is Figma's `constraints` with the name coined and the values borrowed. `anchor` carries a _wrong_ CSS prior (anchor positioning); what it actually does is `transform-origin`. Coined words are held only in context, and context decays.

**Fix (note):** Rename both. Keep `left|center|right` values. Do it while it is still "cheap while nothing has shipped."

**Confidence:** medium; the benefit is inferred, not measured · **Size:** S (breaking) · **Sources:** PD §15

### A-16. Named reference sections don't carry the mental model: likely fixed by a different route ⚪ `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-11-23): close as fixed by a different route.** `mental-model` is a named section listed first, and a blank call is refused with the menu; agents fetch it unprompted.

**Tickets:** none (closed without a ticket)

**Status:** likely fixed by a different route. `43bd428`'s message names this as the chosen fix: "mental-model is a named section and blank calls are refused with the section list, so the identity/copy/session rules reach section callers instead of only the full dump." The tool description repeats the pointer. The note's own proposal, prepending a compressed model to every section, was not built. I've kept the entry in A, rather than B, only because that residual is a live alternative.

**Problem:** The rules on identity, copying and what `session` is for reached only a no-argument caller, and a working agent names specific sections.

**Fix (note):** Put a compressed mental model at the head of every section response.
**Fix (mine):** Close this unless a later drive shows agents skipping `mental-model`. GTD2's agent fetched it unprompted.

**Confidence:** medium-high that the chosen route suffices · **Size:** XS · **Sources:** CS §1, CS §23

### A-19. Audits and scans silently skip what they can't read 🟡

**Verdict (Graham, 2026-11-23): close.** flcm's reads throw on an unreadable node rather than skip it, and the cited `catch {}` falls back to a marked instance body. `flcm.audit` is deferred until a session asks again.

**Tickets:** none (closed without a ticket)

**Status:** open. There is no "N unreadable" count anywhere. One silent `catch {}` drops unreadable component definitions (`read.ts:222`).

**Problem:** An audit reported "zero FIT remaining" while 36 nodes had been skipped. A skipped node must never look like a clean one.

**Fix (note):**

- Any read, find or audit path reports an explicit unreadable count.
- Optionally add `flcm.audit(node)`: children past their parent's bounds, text wider than its box, fill nodes collapsed below a threshold.

**Confidence:** medium. Most slot unreadability is fixed, so this may be rare now · **Size:** S (count) / M (audit) · **Sources:** NOTES §26.2b, NOTES §23, mobile §11, mobile §2, T3, T18

### A-20. Promoting an existing design: no worked example, and the invented-default and clone-fill traps remain 🟡 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-10-10): approve both fixes, with no worked example.**

- **Moves and clones keep their size (fig-115).** A live node landing in a frame without auto-layout freezes a `fill` carried over from its old parent at its current pixel size. A `fill` written in the same call still covers the parent.
- **Remove `defaultValue` (fig-116).** In a main component, Figma keeps a property's default and its bound layer identical: binding writes the default into the layer, and editing either updates the other (live-checked for text). So the default is always the bound layer's content.
  - Every property must be bound in the same call.
  - Binders that disagree fail, naming each one.
  - Reads and writes drop the field together.

**Tickets:** fig-115 (shipped), fig-116 (shipped), fig-125 (shipped), fig-127 (shipped), fig-129 (shipped), fig-131 (shipped)

**Status:** partly.

- `defaultValue` is derived from the bound layer when omitted (`component.ts:288-297`), which removes the forcing function.
- Clones accept fixed-size overrides (overnight notes).
- Still open:
  - No "promote an existing block" example.
  - No warning that an invented default overwrites real content.
  - Cloning a `fill` node into a free-form parent still resolves `fill` against an arbitrary height.
- T22 (close the residual complaint without a new feature) is pending your decision.

**Problem:** This is half the product's job, systematizing designs someone already made. One component came out 480×2600 and only the master was wrong, so instances hid it.

**Fix (note):**

- Refuse `fill` into a free-form parent, or fix it to current pixels.
- Add one example.
- The `flcm.library` grid helper (NOTES §9.3) stays ⚪.

**Confidence:** medium · **Size:** S · **Sources:** NOTES §6, NOTES §7, NOTES §8, NOTES §9, T8, T22

### A-22. A VECTOR can't be read back into authoring input 🟡 `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-11-23): close as fixed by `b1e0335`.** In-call reads carry `d`/`vectorPaths` that paste back into `render`/`append`.

**Tickets:** none (closed without a ticket)

**Status:** open. I saw no read→author path for VECTOR, and `flcm.md:78` says REST reads can't supply paths.

**Problem:** Every icon was re-emitted from the agent's own context on every version. What is already in the file can't be reused through flcm.

**Fix (note):** Make VECTOR readable as `d`/`svg` input on the plugin read path.

**Confidence:** medium; fidelity may have changed this since · **Size:** M · **Sources:** PD §3.2, PD §18 #5

### A-23. Instance sublayer residuals 🟡

**Verdict (2026-11-22): approve as planned in fig-167.** The silent no-op was already gone: `instance-write-policy.ts` (`fe0eeac`) refuses explicit sizes on every locked sublayer type, not only RECTANGLE. `flcm.detach` now leaves a warning naming the component (and variant values) it left and the overrides baked in. The size refusal points at a variant of the enclosing component. Live-verified. No count of other attached instances.

**Tickets:** fig-167 (shipped)

**Status:** partly.

- An inherited RECTANGLE refuses width/height, but the check is gated on `node.type === "RECTANGLE"` (`bridge.ts:759-767`), so other inherited types may still no-op silently.
- `flcm.detach` returns a handle and records nothing about what was lost.
- There is no doc line on planning a size variant axis when a component has fixed-size children.

**Problem:** Silent no-op beside applied neighbours: the "one mutation lies, the neighbouring one throws" pattern.

**Fix (note):** Widen the refusal to every inherited sublayer type. `detach` logs component, baked overrides and sibling count. Add one line on fixed-child components needing a variant axis.

**Confidence:** medium (the RECTANGLE gating is from code reading, not a live check) · **Size:** S · **Sources:** mobile §9, mobile §10, T6, T17

### A-25. Stated font-loading and raw-escape responsibilities 🟡

**Verdict (2026-11-22): approve.** flcm loads fonts once per run, raw loads are deduped, and the reference states flcm's font guarantee and the raw caller's duty. `setProperties` on a TEXT property needs no font loaded (checked live), so that path needs no change.

**Tickets:** fig-169 (shipped), fig-186 (dismissed: live check showed no fix needed)

**Status:** partly. flcm preloads fonts in parallel (`fonts.ts:145-150`). The reference only implies this, there is no "if you drop to raw, you own font loading" line, and `figma.mixed` isn't mentioned. T33 (keep these as raw responsibilities) is pending your decision.

**Problem:** A 300s hang left a half-mutated document because serial `loadFontAsync` calls ran inside a loop. The agent dropped to raw only because it wasn't sure flcm handled fonts.

**Fix (note):** Two sentences in the raw-escape section: flcm loads fonts for you, raw callers must dedupe and parallelise, and `figma.mixed` is a Symbol.

**Confidence:** high · **Size:** XS · **Sources:** NOTES §1, NOTES §19, T33

### A-27. Whole-script partial-write boundary: decided 🟡

**Verdict:** decided 2026-11-22. T14's recommendation is accepted: partial writes are the contract, and no whole-script transactions. The quick-start already says "Not a transaction… inspect before retrying". A failed run that changed the file (raw `figma.*` writes included) now ends its error with "those changes stay… re-read what it touched before you retry"; a verb's own error no longer counts earlier calls, which missed raw writes.

**Confidence:** high · **Size:** XS (decision) · **Sources:** slots §3, CS §13, T14, REMAINING §3

**Tickets:** fig-171 (shipped)

### A-28. Bare unitless `0` refused in the padding shorthand 🟡

**Verdict (2026-11-22): approve.** A unitless `0` is accepted in every CSS length, through the shared lexer that the S1 codec (fig-188) builds on.

**Tickets:** fig-174 (shipped)

**Status:** open. `css.ts:327-347`: only `box-shadow` accepts a bare 0.

**Problem:** `padding: "0 48px"` took four sheets down in one script. Unitless zero is the one bare number every CSS author writes by reflex.

**Fix (note):** Accept unitless `0` in shorthands only.

**Confidence:** high · **Size:** XS · **Sources:** SE §6

### A-31. `flcm.remove` on an absent node throws, so every cleanup is try/catch 🟡

**Verdict (2026-11-22): approve.** `flcm.remove` on an already-gone id or handle succeeds and leaves an event record saying so. A missing key still throws.

**Tickets:** fig-173 (shipped)

**Status:** open.

**Fix (note):** Add a tolerant `removeMany(ids)` that reports which ids were absent, or document swallowing as intended.
**Fix (mine):** Weigh this against fails-loud. An absent id in cleanup is usually benign, but not always.

**Confidence:** medium · **Size:** XS · **Sources:** PD §13

### A-32. `lineHeight` isn't a top-level alias while `fontSize` is 🟡

**Tickets:** fig-175 (shipped)

**Status:** resolved (fig-175). Neither is top-level now: the `fontSize` alias is gone, so every type word lives only in `textStyle`, where a read puts it. A top-level `fontSize` gets the same refusal as `lineHeight`: `"fontSize" goes in textStyle: { textStyle: { fontSize: … } }.` Aliasing all ~17 type words was rejected because it gives each one two homes that a read never produces. The rule now sits at `INPUT_ALIASES`: an alias exists only for a foreign vocabulary (Figma plugin API, CSS), never to give a flcm word a second home.

**Fix (note):** Alias it, or make neither of them top-level.

**Confidence:** high · **Size:** XS · **Sources:** CS §17

### A-33. LINE's read emits `strokeAlign`, but its write refuses it 🟡

**Verdict (Graham, 2026-11-23): close as fixed by `e96b8cc`.** LINE no longer emits `strokeAlign`, so its read re-authors.

**Tickets:** none (closed without a ticket)

**Status:** open. `LINE_KEYS` lacks `strokeAlign` (`flcm.ts:84`). The omission looks deliberate: `9211b62` made `strokeAlign` an authoring word on "frame/rect/ellipse/path and edit" only. The read side was never narrowed to match, which is what GTD2 reproduced when re-authoring a read spec failed.

**Fix (note):** Accept it on write, or stop emitting it for LINE. Either way, a read must re-author.
**Fix (mine, given `9211b62`):** Stop emitting it for LINE, where inside/outside has no meaning, rather than widen the write.

**Confidence:** high · **Size:** XS · **Sources:** GTD2 §4

### A-39. Content-review workflow: wrong tiles, stale labels and names ⚪

**Verdict (2026-11-22): close; accept T20.** The labels were in the reads the agent had, so this is a workflow error.

**Tickets:** fig-180 (dismissed)

**Status:** open decision (T20). The recommendation is to treat these as agent workflow errors using existing reads. Full-fidelity reads (B-13) now put instance property values in reach, which weakens the original complaint.

**Fix (note):** Accept the T20 recommendation.

**Confidence:** medium · **Size:** — · **Sources:** mobile §12, NOTES §22, T20

### A-40. Historical stalls and timeouts remain unexplained ⚪

**Verdict (2026-11-22): close.** The stalls are fixed or covered by fig-169's bounded font loads. Reopen with a fresh trace if one recurs.

**Tickets:** fig-182 (dismissed)

**Status:** investigation. Tracing landed (`6a869b2`). The page-switch stall, the SLOT-append timeout and the queued-read timeout are all unreproduced. The CS §16b call-count theory is unproven, so don't close T13 on it.

**Fix (note):** One controlled active-file vs inactive-file comparison when possible.

**Confidence:** low · **Size:** M · **Sources:** slots §2, CS §16b, T13, OVERNIGHT, SLOT-ACCESS-RESOLUTION

### A-41. Measure a string without creating a node ⚪

**Verdict (2026-11-22): close.** The plugin API has no text-metrics call, so measuring needs a node. On-demand `measure` of `lines` (A-15) covers the need.

**Tickets:** fig-184 (dismissed)

**Status:** open question. It may be a platform limit.

**Fix (note):** Treat it as a question. A-15 removes most of the pain.

**Confidence:** low · **Size:** ? · **Sources:** PD §9b

### A-42. `measure` has no page coordinates; `clone`'s return shape differs from its siblings ⚪

**Verdict (Graham, 2026-10-09): approve the clone fix; drop page coordinates.**

- `flcm.clone` returns the copy's handle, the same shape `edit` returns, so `(await flcm.clone(...)).id` works like every other verb. Delete `CloneResult` and its `to` field. `remove` keeps `{ removedId, from }`: a deleted node shouldn't look like a usable handle.
- No `pageX`/`pageY`. Overlays belong in the closest container, where parent-relative x/y already work, and review notes have Figma annotations.
- Correct `measure`'s docs: x/y are relative to the containing frame or page, not the immediate parent. GROUP and BOOLEAN_OPERATION parents are skipped.

**Tickets:** fig-111 (shipped)

**Status:** partly.

- `measure`'s frame of reference and `clone`'s `{ node, to? }` are now both stated in the verbs rows (`flcm.md:99,109`).
- `measure` still has no `pageX`/`pageY`.
- `clone` is still the odd shape out. It triggered A-1.

**Fix (note):** Add `pageX`/`pageY`. Make `clone` return spec-with-ids like the other creating verbs, or make `.id` resolve on its result.

**Confidence:** medium · **Size:** S · **Sources:** SE §1.1, SE §3, T8, T29

### A-43. `flcm.component` rollback blamed `get_layoutMode` on a node that "does not exist" ⚪

**Verdict (Graham, 2026-10-11): fixed by fig-128.** That fix stopped reads of the frame `createComponentFromNode` replaces, which is the same "does not exist" signature. If it recurs, get a proper repro then.

**Tickets:** fig-128 (shipped)

**Status:** unclear. I found nothing addressing it. It was seen once and not narrowed.

**Fix (note):** Reproduce first. The rollback message itself is praised; only the attribution is wrong.

**Confidence:** low · **Size:** ? · **Sources:** PD §5

### A-44. Loose ends: probe litter and one unreproduced `editMany` miss ⚪

**Tickets:** fig-181 (shipped), fig-185 (superseded by fig-181)

**Status:** fixed (fig-181).

- Failed probes still leave nodes: host-side `fail()` just exits, and three probes have no `finally`. This is dev-only.
- One `editMany` entry didn't land and couldn't be reproduced. It is recorded, and there is no action.

**Fix (note):** Look at `fail()` vs. reply ordering. Otherwise, ignore unless the `editMany` miss recurs.

**Outcome:** Every live probe now ends through one harness (`scripts/probes/live-probe.ts`). It names each probe's nodes with a prefix unique to the run and, however the probe ends, sweeps them in a separate run and commits the removal; if it can't, it prints the prefix to delete by hand. The original incident's cause stays unknown. The guess that the process exited before the plugin's cleanup landed is refuted: the plugin replies only after the run's own `finally` has finished. The `editMany` miss is closed by the call finalizer: a write that doesn't land now fails the call and rolls it back.

**Confidence:** low · **Size:** XS · **Sources:** GTD1 §9, SE §9

## N. Entries from the 10-16 to 10-22 notes

Solved or closed entries from section N of `AGENT-DX-VETTING.md`.

### N-1. Override keys by layer-name path 🟡

**Tickets:** fig-194 (shipped)

**Status:** open. Override keys are id paths, and each variant has its own (`flcm.md:923`). A-18 (fig-161, in progress) switches slot content to slot names, but leaves other overrides alone.

**Problem:** Stamping 24 screens out of fresh component sets took at least ten raw `findOne(n => n.name === …)` passes inside instances. Each pass had to load its own fonts and skipped flcm's checks. One hack packed row content into layer names (`"Ing|Garlic|Fructans"`) and fixed it up after the render. The author knows the layer names, because they wrote them minutes earlier.

**Fix (note):** Accept a name path (`"Copy/Title"`) as an override key, resolved against the selected variant. Refuse a path that matches more than one layer, and list the matching id paths. Id paths keep working.
**Fix (mine):** Follow fig-161 and reuse its slot-name resolver. Graham chose names for slots because slot names are unique; layer names aren't, so the refusal on ambiguity is what makes names safe here.

**Confidence:** high on frequency · **Size:** M · **Sources:** AP §1, PD §4, triage 28

**Outcome:** override keys accept a layer-name path, resolved against the selected variant; an ambiguous path is refused with its matches. Merged into `data-trees-phases-0-2`.

### N-3. `flcm.variants` silently merges text properties whose binders disagree 🔴

**Tickets:** none (built on `adx/small-fixes`, awaiting Graham's review)

**Status:** open. I checked the code: `variants` (`component.ts:568-617`) calls `combineAsVariants` with no check that binders agree. `component` and `editMany` already refuse binders that disagree (A-20, fig-116).

**Problem:** Five Verdict Card components each bound `Title` and `Body` to text properties with their own copy. The set merged the five bindings into one property, which took the first entry's default. As a result, four variants silently showed the wrong copy, and nothing was warned. The same thing happened to a Text Field set's `Value` property. The only sign was a screenshot (AP #35, #36).

**Fix (note):** Before the merge, apply the refusal `component` already gives. Name each entry's value and offer two ways out: make the values agree, or drop the property and give each variant its own text through overrides. This also stops agents overusing text properties at the moment they do it.

**Confidence:** high · **Size:** S · **Sources:** AP §2, triage 10

**Outcome:** `flcm.variants` refuses binders that disagree before the merge, naming each entry's value, as `component` does.

### N-5. `scriptPath` can't reach the calling project 🟡

**Tickets:** none (closed without change)

**Status:** partly.

- The asset root defaults to the server's working directory (`src/config.ts:292-298`). One HTTP server serves every project, so a client project's file is always outside it.
- The refusal's fallback, `npx figma-developer-mcp execute`, isn't in the published 0.13.2. It ships at launch, so that half fixes itself.

**Problem:** The documented way to send a long script failed twice for a project outside the server's folder.

**Fix (note):** Resolve `scriptPath` against the calling project's root too, or let a project add its root when it pairs.
**Fix (mine):** This is a trust-boundary decision for you. A cheaper option is to say in the refusal that the CLI `execute` reads any path, which fig-119 partly did.

**Confidence:** medium · **Size:** S · **Sources:** AP §3.1, fig-100, fig-119

**Outcome:** no change. The asset root stays a read boundary for `scriptPath` and `flcm.image` (Codex agreed); the refusal points at the CLI `execute`, which reads any path.

### N-6. Overflow warnings descend into component internals 🟡: fold into fig-163

**Tickets:** fig-163 (shipped)

**Status:** open. fig-163 (A-13) is reworking warnings now.

**Problem:** Every render that placed a `Photo/*` instance warned about overflow inside the designer's component, under a parent that clips. The author couldn't fix it and couldn't see it. These lines were most of the session's console output.

**Fix (note):** Don't check overflow below an instance's own sublayers; at most report it on the main component. A clipped crop is already folded into one line by the fig-163 verdict.
**Fix (mine):** Send this to fig-163's planner as one more rule for the condition checks, not as a separate ticket.

**Confidence:** high · **Size:** XS within fig-163 · **Sources:** AP §4, triage 12, triage 18

**Outcome:** folded into fig-163's diagnostics rework; overflow checks no longer descend into an instance's sublayers.

### N-9. `overflow` as the CSS word for scrolling 🟡

**Tickets:** none (built on `adx/small-fixes`, awaiting Graham's review)

**Status:** open. `overflowDirection` has no flcm word, and reads don't show it.

**Problem:** Each scrolling sheet needed a raw `overflowDirection = "VERTICAL"`. While a sheet wasn't scrolling yet, every result sheet warned that its content overflowed.

**Fix (note):** Map `overflow: "auto"` and `overflowY: "scroll"` onto `overflowDirection`, readable through `get`. Overflow warnings (fig-163) then skip a frame that scrolls.

**Confidence:** high · **Size:** S · **Sources:** AP §4, AP §6 (8)

**Outcome:** `overflow: "auto"` maps onto `overflowDirection` and reads back through `get`; `"scroll"` is refused with a pointer to `"auto"`. Overflow warnings skip a frame that both scrolls and clips.

### N-10. An `exportSettings` prop 🟡

**Tickets:** none (built on `adx/small-fixes`, awaiting Graham's review)

**Status:** open. No node type has an export word (`flcm.md` has none).

**Problem:** Every image block needed a JPG/PNG 3× preset, so every fork wrote `exportSettings` raw. Two forks copied Figma's typings and hit `Cannot set useAbsoluteBounds … not type text`. Once a fork needed one raw step, it wrote the whole script raw and lost flcm's guards (SC §2.1: three of five forks used no flcm verb at all).

**Fix (note):** `exportSettings: [{ format: "jpg", scale: 3 }]`. It reads and round-trips without the platform's extra fields.

**Confidence:** high · **Size:** S · **Sources:** SC §3, SC §2.1

**Outcome:** an `exportSettings` prop that reads and round-trips without the platform's extra fields.
