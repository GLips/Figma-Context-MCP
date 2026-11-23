# Agent DX: one vetting list, ranked by expected value

Built for fig-75 on 2026-09-30. It merges all 13 `AGENT-DX-*.md` files: six raw note files, the two grid test-drive files, and the triage, recommendations, open-questions, overnight-progress and slot-resolution files. The source notes are unchanged. Approved entries become tickets after you vet them; once an entry's approved scope ships, it moves to `AGENT-DX-VETTING-SOLVED.md` with its A-number intact.

## Summary

**Tiers:** 🔴 **before 10/4** · 🟡 **soon after launch** · ⚪ **someday**

| Section                                          |  🔴 |  🟡 |  ⚪ | Total |
| ------------------------------------------------ | --: | --: | --: | ----: |
| A. Open or partly open, ranked                   |   0 |  15 |   3 |    18 |
| B. Likely fixed: confirm and close               |   — |   — |   — |    30 |
| C. Already accepted by you as existing behaviour |   — |   — |   — |     4 |

26 A entries, including all ten 🔴, have shipped or closed and moved to `AGENT-DX-VETTING-SOLVED.md`; the counts above are what remains.

**Where the remaining 18 stand (2026-11-22).** Most were walked with you on 11-22 and now carry a verdict and tickets in p.fig-5; fig-40 waits on every one due before launch. Six have no verdict yet:

- Proposed closes, which need only your confirmation: A-16, A-19, A-22 and A-33.
- Proposed small fixes, not filed: A-29 (`edit` takes `d`) and A-34 (the out-of-root image error).

A-21 is tracked outside this project (fig-141).

B and C are untiered. Each B entry names any residual, and where a residual exists it has its own entry in A. The A entries were ranked, not filtered, so nothing is dropped.

**Launch rule used for 🔴.** fig-40 says anything that is only cheap _before_ users hold a build must land first. The DSL ships from the server (ADR-0010), so preamble and doc changes stay cheap after launch. The 🔴 items are of three kinds:

- plugin-host or protocol changes (`plugin/src`, `FlcmHost`), which force a manifest re-import once users have a build;
- public renames;
- silent-damage or false-statement bugs a first-week user is likely to hit, when they cost XS–S.

**fig-31 status: not shipped.** I did a light read only, at HEAD `bcc3439`:

- `src/services/errors/rate-limit.ts` still says nothing about the plugin.
- `src/mcp/index.ts:62-72` still passes `pluginBridge` only to `registerCodeModeTools`. `registerTools` and `get-figma-data-tool.ts` never see it.
- `get_figma_data`'s description (`get-figma-data-tool.ts:115`) mentions the plugin only for annotations.
- No commit since the 9/4 foreman check touches the 429 path.

Nothing in the notes duplicates fig-31, but A-17 (compact outline) and fig-31 both ask what the plugin read door should look like.

**Commit messages consulted.** I read every commit message since 9/1 wherever the code alone was ambiguous. `43bd428` lists the six component-surgery fixes it made. Several of the later batch commits (`6491609`, `2713b86`, `e472128`) have subject lines only, so for those the code is the only evidence.

**Branches checked.** `data-trees-phases-0-2` (HEAD) is the most advanced branch; `canonicalize-convergence` and `plugin/data-first` are behind it. Two items sit off HEAD:

- `codex/saved-script-cli` has one unmerged commit, `ce61b37`. It adds an `execute <file>` CLI, which is relevant to A-3.
- The detached worktree at `2ad6d94` adds only slot-validity test scenarios.

**Top 5 by expected value**

1. **A-1: `find({ within: undefined })` searches the whole page and edits the wrong node.** Silent, and the edit lands on the user's frame. Trivial fix.
2. **A-2: Components docs push agents toward text properties instead of overrides.** Reproduced in every component session so far. It is a paragraph of docs. `[HUMAN REVIEWED]`
3. **A-3: A script has no address, so every validation error is paid for by resending the whole script.** You raised this; about a third of one session's write tokens were resends. `[HUMAN REVIEWED]`
4. **A-4: Enumerated sets read as closed, so agents file capabilities that exist as missing.** The predicate on `find` is the main case. It led to confident false statements to you. `[HUMAN REVIEWED]`
5. **A-5: A new node whose spec includes live children silently moves them out of the source.** This takes apart existing work. `[HUMAN REVIEWED]`

**Stale claims found while checking.** Triage 29 lists "persistent promotion aliases implemented", but `e472128` deleted `promotion-aliases.ts`. The docs now say the replaced root id stops resolving (`flcm.md:684`). `fromRead`, which product-design §15 discusses at length, no longer exists (last seen in `0a76043`). Both are noted below where relevant.

### How to read an entry

- **Sources** use short names: `NOTES` (componentize), `slots`, `mobile`, `CS` (component-surgery), `PD` (product-design), `SE` (site-exploration), `GTD1`/`GTD2` (grid test drives), and `T#` (a triage entry number).
- **Fix** is labelled _(note)_ when it is the note's proposal, _(mine)_ when it is my own, and _(note, amended)_ when I changed the note's proposal.
- **Confidence** covers two things: that the problem is real and current, and that the fix is right.
- **Size** runs XS (under an hour of agent time), S, M, L.
- **Status**:
  - _open_: I found no trace of a fix.
  - _partly_: some of it landed; the residual is named.
  - _likely fixed_: the code clearly shows the fix. These are all in section B.
- `[HUMAN REVIEWED]` means the item was discussed with you and the note records that you shaped the solution. It still wants your check.
- **Tickets** (on every entry with a verdict) lists the tickets carrying it, follow-ups included: _shipped_ (ticket closed), _in progress_, _open_ (filed, not started), or `none (approved, not filed)`.

---

## A. Open or partly open, ranked

### A-13. Overflow warnings: noise from clipping parents, and false positives from mid-run states 🟡

**Verdict (Graham, 2026-11-22): approve, folded with A-15 into one diagnostics rework.** Warnings describe the final canvas: condition records keyed by rule and node, re-checked at run end and dropped when the final state clears them. Unclipped overflow keeps one full line per child. Crops under a clipping parent fold into one line with the count, the largest crop and up to ~5 ids. Cut-off or spilling text is a warning.

**Tickets:** fig-163 (open, planner rewriting the plan), fig-164 (superseded by fig-163)

**Status:** partly.

- The message now names child, parent, axis, amount and "and N more" (B-8).
- A clipping parent still gets a full line; only the wording changes.
- Diagnostics still run per verb (`mutation-lock.ts:229`). The GTD2 §3 quick choice, to re-check final geometry once at end of run, is unapplied.

**Problem:**

- 24 lines of intentional bleeds under clipping parents buried a real 742px bug that the agent then misdiagnosed.
- 14 transient per-verb warnings made a clean dashboard look like the wrecked gallery.
- Agents learn to skim the warning, so it misses when it is right.

**Fix (note):**

- Collapse clipped overflow to one line per parent with a count, and keep full lines for unclipped overflow.
- Re-check touched containers once on final geometry at end of run.
- Keep the 0.01px tolerance.

**Confidence:** high · **Size:** S · **Sources:** SE §7, SE §10, GTD2 §3, PD §7, CS §15

### A-15. No signal when a text node wraps 🟡

**Verdict (Graham, 2026-11-22): no automatic wrap reporting.** A `lines: 2` on every result reads as authored and deterministic, and wraps are mostly intended. `flcm.measure` on a TEXT returns `lines` and its one-line width, on demand only. Cut-off text is A-13's warning. The missing `lineClamp` read gets fixed alongside. If wrap pain comes back, gather the evidence then.

**Tickets:** fig-163 (open, planner rewriting the plan), fig-164 (superseded by fig-163)

**Status:** open. There is no wrap warning and no `lines` count.

**Problem:** A headline wrapped at 34px, then at 29px. Each attempt cost a render, a screenshot and a human looking at it broken. Content wider than its container is invisible in reads.

**Fix (note):** Add `lines` on text handles and a warning when an authored text node wraps unexpectedly, in the same warning channel as overflow. Measuring text without creating a node (PD §9b) is a separate question; see A-41.

**Confidence:** medium-high · **Size:** S · **Sources:** PD §9a, mobile §11

### A-16. Named reference sections don't carry the mental model: likely fixed by a different route ⚪ `[HUMAN REVIEWED]`

**Recommendation (proposal, 10-02; no verdict yet):** close as fixed. `mental-model` is a named section listed first, a blank call is refused with the menu, and two later drives fetched it unprompted.

**Tickets:** none

**Status:** likely fixed by a different route. `43bd428`'s message names this as the chosen fix: "mental-model is a named section and blank calls are refused with the section list, so the identity/copy/session rules reach section callers instead of only the full dump." The tool description repeats the pointer. The note's own proposal, prepending a compressed model to every section, was not built. I've kept the entry in A, rather than B, only because that residual is a live alternative.

**Problem:** The rules on identity, copying and what `session` is for reached only a no-argument caller, and a working agent names specific sections.

**Fix (note):** Put a compressed mental model at the head of every section response.
**Fix (mine):** Close this unless a later drive shows agents skipping `mental-model`. GTD2's agent fetched it unprompted.

**Confidence:** medium-high that the chosen route suffices · **Size:** XS · **Sources:** CS §1, CS §23

### A-17. No bounded "outline" for orienting in an unfamiliar file 🟡

**Verdict (Graham, 2026-11-22): approve as a depth limit on `get`, inside the S3 read rework.** `get(target, { depth })` cuts below the depth with `elided: { children, descendants }` counts, so orienting costs a bounded read. No separate `outline` verb. REST parity of the marker is being settled with Codex.

**Tickets:** fig-176 (open, planner rewriting the plan), fig-165 (superseded by fig-176)

**Status:** open. You explicitly deferred this design (T31), and dropped the oversized-output confirmation gate.

**Problem:** A cautious first scan returned 102k characters on a 114-page file. A "summarize this subtree" read is the most re-written helper across agents.

**Fix (note):** `flcm.outline(target?, { depth })`: id, name, type and size, with counts instead of children past the depth. It should also report incomplete coverage (see A-19).

**Confidence:** medium-high · **Size:** M · **Sources:** PD §11, NOTES §26.7, slots §8, T31, OPEN-QUESTIONS "Compact hierarchy inspection"

### A-18. Address slot content by slot name 🟡 `[HUMAN REVIEWED]`

**Verdict:** approved as noted (`slots: { Content: [...] }`); built on 2026-11-22. fig-178 waits on it because both regenerate `flcm.md`.

**Tickets:** fig-161 (in progress)

**Status:** open. Slot content still goes through `overrides[path].children`, keyed by an id path.

**Problem:** Each variant has its own slot id, so agents parse `Axis=Value` names and assume the slot is child 0. Both are fragile.

**Fix (note, confirmed with you):** `slots: { Content: [...] }`. Figma slot names are unique within a component and required. Keep the id path for cases that genuinely need an id.

**Confidence:** high · **Size:** S · **Sources:** PD §4

### A-19. Audits and scans silently skip what they can't read 🟡

**Recommendation (proposal, 10-02; no verdict yet):** close the count as fixed: flcm's reads throw on an unreadable node rather than skip it, and the cited `catch {}` falls back to a marked instance body. Defer `flcm.audit` until a post-launch session asks again.

**Tickets:** none

**Status:** open. There is no "N unreadable" count anywhere. One silent `catch {}` drops unreadable component definitions (`read.ts:222`).

**Problem:** An audit reported "zero FIT remaining" while 36 nodes had been skipped. A skipped node must never look like a clean one.

**Fix (note):**

- Any read, find or audit path reports an explicit unreadable count.
- Optionally add `flcm.audit(node)`: children past their parent's bounds, text wider than its box, fill nodes collapsed below a threshold.

**Confidence:** medium. Most slot unreadability is fixed, so this may be rare now · **Size:** S (count) / M (audit) · **Sources:** NOTES §26.2b, NOTES §23, mobile §11, mobile §2, T3, T18

### A-21. `flcm.variants` can't extend an existing set, and returns a bare handle 🟡

**Status update (11-22):** the return-shape half is moot (`render`, `component` and `variants` all return the tree with `.id` at the root). Extending a set is tracked outside this project, so it doesn't gate launch.

**Tickets:** fig-141 (open, unstaffed, not in p.fig-5), fig-166 (superseded by fig-141)

**Status:** open.

- `variants` refuses set members (`component.ts:678`).
- It returns a handle, not `{ node }`.
- You explicitly deferred the extension design (T25), pending an axis/value contract.

**Problem:** Adding a `Breakpoint` axis to existing components means rebuilding the set and re-pointing every instance. In surgery work, this is the more common direction.

**Fix (note):** `variants` accepts an existing set as a target, per the open questions (destination and axis values, validation, preservation).
**Fix (mine):** Settle the return shape at the same time.

**Confidence:** high on need · **Size:** M–L · **Sources:** NOTES §4, NOTES §13, CS §17, T25, T29, OPEN-QUESTIONS "Extending existing variant sets"

### A-22. A VECTOR can't be read back into authoring input 🟡 `[HUMAN REVIEWED]`

**Recommendation (proposal, 10-02; no verdict yet):** close as fixed. `b1e0335` made in-call reads carry `d`/`vectorPaths` that paste back into `render`/`append`; on the wire they show as `elided: { d: N }`.

**Tickets:** none

**Status:** open. I saw no read→author path for VECTOR, and `flcm.md:78` says REST reads can't supply paths.

**Problem:** Every icon was re-emitted from the agent's own context on every version. What is already in the file can't be reused through flcm.

**Fix (note):** Make VECTOR readable as `d`/`svg` input on the plugin read path.

**Confidence:** medium; fidelity may have changed this since · **Size:** M · **Sources:** PD §3.2, PD §18 #5

### A-24. Radial gradient's 100% stop sits outside the shape 🟡

**Verdict (Graham, 2026-11-22): folded into the CSS value codec (S1).** Paint moves into `core/src/css-values/`, one codec for REST and plugin reads and plugin writes, with plain stop-for-stop conversion and the radial edge placed as CSS does. Matching CSS's colour blending between stops is backlog.

**Tickets:** fig-188 (in progress), fig-168 (superseded by fig-188), fig-190 (backlog: gradient colour blending)

**Status:** open. `radialTransform` still uses 0.5 scale (`paint.ts:44-46`), and the docs don't say where the stop lands.

**Problem:** A soft glow renders as a hard disc. Every CSS glow idiom assumes the last stop is at or inside the edge.

**Fix (note):** Map 100% to the box edge or to CSS farthest-corner, or document the current behaviour next to `at`.

**Confidence:** high · **Size:** XS–S · **Sources:** SE §4

### A-26. Responsive residuals: verification and docs 🟡

**Verdict (Graham, 2026-11-22): ship the two live checks and the doc passage; `alignItems: "stretch"` drops nothing silently and works the CSS way.** The layout-flip half became fig-183, which keeps authored fill and hug through a row/column/grid/free-form flip (live-verified). The fig-170 live check also found that create specs can't set `minWidth` on new children (fig-187).

**Tickets:** fig-170 (in progress), fig-183 (shipped), fig-187 (in progress)

**Status:** partly. The approved vocabulary landed (B-19, B-20). Still open:

- Wrapped-row equal-height check.
- Row↔column transition check with fixed and fill children.
- The "Responsive by default" heading rename.
- A short "adapting to a narrower frame" passage.

All are settled scope per REMAINING §2.

**Fix (note):** Run the two targeted live checks. Rename the heading to "Constraints on positioned children". Correct any stale capability statements.

**Confidence:** high · **Size:** S · **Sources:** mobile §4, mobile §7, mobile §12, T12, T21, T35, REMAINING §2

### A-29. `edit` refuses `d` on a VECTOR without naming the route that works 🟡

**Recommendation (proposal, 10-02; no verdict yet):** approve, 🟡 XS–S: `edit`/`editMany` accept `d` and `vectorPaths` on a path VECTOR and share `render`'s geometry code, so the refusal goes away.

**Tickets:** none (no verdict, not filed)

**Status:** partly. The placement-verb route works and is documented (`flcm.md:467`). `edit`'s refusal lists 40 words and doesn't name that route.

**Problem:** The agent used `replace` instead, which minted a new id and orphaned its handles.

**Fix (note):** Accept `d`/`vectorPaths` in `edit` for path-born vectors, or end the refusal with "geometry edits go through render or append with the node's id".

**Confidence:** high · **Size:** XS · **Sources:** SE §5

### A-30. Gradient stops as tuples fail with a hex-colour error 🟡

**Verdict (Graham, 2026-11-22): delete `flcm.gradient` and `flcm.effects`; CSS strings are the one spelling.** Figma-native paint and effect objects stay accepted as silent input aliases (ADR 0015), never documented. A tuple stop then fails with the codec's shape error.

**Tickets:** fig-188 (in progress), fig-172 (superseded by fig-188)

**Status:** open. `gradientStops` (`flcm.ts:1207-1215`) still produces "bad hex color undefined".

**Fix (note):** Use a shape error instead: "stops[0] must be a color string or { color, pos }, got an array". Or accept the tuple.

**Confidence:** high · **Size:** XS · **Sources:** PD §6, PD §15 (the CSS-string form was the one guessed right)

### A-33. LINE's read emits `strokeAlign`, but its write refuses it 🟡

**Recommendation (proposal, 10-02; no verdict yet):** close as fixed by `e96b8cc` (LINE no longer emits `strokeAlign: "center"`). A read-words ⊆ write-words guard test per node type is optional.

**Tickets:** none

**Status:** open. `LINE_KEYS` lacks `strokeAlign` (`flcm.ts:84`). The omission looks deliberate: `9211b62` made `strokeAlign` an authoring word on "frame/rect/ellipse/path and edit" only. The read side was never narrowed to match, which is what GTD2 reproduced when re-authoring a read spec failed.

**Fix (note):** Accept it on write, or stop emitting it for LINE. Either way, a read must re-author.
**Fix (mine, given `9211b62`):** Stop emitting it for LINE, where inside/outside has no meaning, rather than widen the write.

**Confidence:** high · **Size:** XS · **Sources:** GTD2 §4

### A-34. Pasted images always land outside the asset root 🟡

**Recommendation (proposal, 10-02; no verdict yet):** approve, ⚪ XS: the out-of-root refusal tells the agent to copy the file under the asset root and pass the new path, naming `--asset-root` only as the user's setting. The trust boundary stays.

**Tickets:** none (no verdict, not filed)

**Status:** open. The asset-root rule is documented (`flcm.md:519`); "copy pasted images into the repo" isn't.

**Fix (note):** One sentence in `images`, or allow the session temp dir. The second is a trust-boundary decision for you.

**Confidence:** high · **Size:** XS · **Sources:** SE §8

### A-35. Unscoped page-wide `find({ hasAnnotations: true })` times out 🟡

**Verdict (Graham, 2026-11-22): approve, as S3.** `find` and `selection` read only their hits; nothing builds `simplifiedIndex` over the whole scope. Each node type reads only its own properties (from Figma's typings), plus child-layout properties for every type. Old and new reads must match on the goldens, the parity snapshots and the Website and FODMAP pages. Waits on fig-162, which settles root placement first.

**Tickets:** fig-176 (open, planner rewriting the plan), fig-162 (open, planner rewriting the plan), fig-165 (superseded by fig-176)

**Status:** open. The 5,000-node cap covers only the predicate path (`read.ts:359`). `hasAnnotations` has no cap; the docs only suggest `within`.

**Fix (mine):** Apply the same materialization cap and scoping message to `hasAnnotations`.

**Confidence:** medium · **Size:** XS · **Sources:** CS §16 (last para)

### A-36. Unpositioned render roots land at 0,0 🟡

**Verdict (Graham, 2026-11-22): revisits T36.** A new root with no position lands clear, right of existing content. An explicit position is honoured, and an overlap only gets the existing note.

**Tickets:** fig-177 (shipped)

**Status:** solved (fig-177). A root or copy with no `left`/`top` lands clear of page content; an authored overlap is kept and noted (`page-root-landing.ts`). No placement helper.

**Problem:** It hit about 8 times in one design session. Comparison boards are the core loop of design work, and your "stop deleting versions" instruction makes it worse.

**Fix (note):** Given T36, show the placement loop in the docs. If you revisit, `render({ …, beside: handle })` is the only semantics agents asked for.

**Confidence:** high on frequency · **Size:** XS (doc) / S (beside) · **Sources:** PD §8, slots "What's working", T36

### A-37. Reference granularity: `components` is one huge section ⚪

**Verdict (Graham, 2026-11-22): don't split five ways; add one `instances` section after `components`.** Lands after fig-161, since both regenerate `flcm.md`.

**Tickets:** fig-178 (open, waits on fig-161)

**Status:** partly. The banner is now approval-aware (B-18); `components` is still one section (`reference.ts:292`), though `e2a226b` halved it.

**Fix (note):** Split it into create, properties, variants, slots and instances.
**Fix (mine):** Check sizes first. The trimmed section may be fine, and splitting adds more lists that read as closed.

**Confidence:** low-medium · **Size:** S · **Sources:** NOTES §17, T34

### A-38. Variables and styles: authoring collections, modes and styles ⚪ `[HUMAN REVIEWED]`

**Verdict (Graham, 2026-11-22): approve defining tokens and setting frame modes.** Builds on the S1 codec. Layout grids matter only to human designers in the UI, so emitting them in reads is backlog.

**Tickets:** fig-179 (open, waits on fig-188), fig-189 (backlog: layout grids in reads)

**Status:** open.

**Fix (note):** Collections, variables, modes, and styles of every kind Figma supports, plus discovery. This is the second half of A-9. Porting a codebase's tokens into Figma is exactly agent work.

**Confidence:** high on value · **Size:** L · **Sources:** PD §2

---

## B. Likely fixed: confirm and close

The code clearly shows each of these. Every entry is from a read of HEAD `bcc3439`; nothing was run. Residuals, where any exist, are open entries in A.

**Re-vetted 2026-11-22 at `data-trees-phases-0-2`** (`.scratch/agent-dx-proposals/B-vet-{1,2,3}.md`). No row regressed, and every row but one is confirmed fixed. The proof was code reads plus the nearby tests; B-3 and B-27 still lack a live check. Three rows changed:

- **B-17:** the probe drift B-vet found is gone, because fig-181 deleted `probe-link.mjs` and moved every probe onto `scripts/probes/live-probe.ts`.
- **B-20:** the exception. Its layout-flip half was still broken; fig-183 has since fixed it and verified it live.
- **B-18:** fixed in a changed form.

The evidence cells below are updated where files moved.

| #    | Item                                                                                                     | Evidence                                                                                                                                                                                           | Sources                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| B-1  | Writes outlive the reply                                                                                 | Queue drained before reply, plus a "N write(s) finished after your code returned" warning (`plugin/src/code.ts:1011,1034-1040`, `43bd428`)                                                         | CS §4 `[HR]`                                                                               |
| B-2  | Instance read-modify-write drops nested edits                                                            | Echoed children lifted into `overrides[path]`; conflicts refused (`compile-tree.ts:57-61,245-295`). Numeric sizes on the echo are deliberately dropped                                             | CS §5 `[HR]`                                                                               |
| B-3  | `pin: "stretch"` resizes the authored node                                                               | `43bd428` ("covers the parent after the parent's own size settles, on both axes"); `scripts/probes/constraints-stretch.ts`. Not re-verified live                                                   | CS §6 `[HR]`                                                                               |
| B-4  | Stale per-request runtime bypasses cancellation (run-binding)                                            | Stored runtimes refused after the run settles (`code.ts:966-976`, `mutation-lock.ts:113-124`). The full redesign and function storage were judged not worth building (CS §8)                       | CS §8 `[HR]`                                                                               |
| B-5  | No authored paint stack                                                                                  | `d006833`, top-first arrays                                                                                                                                                                        | CS §7 `[HUMAN APPROVED]`                                                                   |
| B-6  | `d` + width/height rescales the path; `svg` not themeable                                                | `1a2f2d1`                                                                                                                                                                                          | CS §10 `[HR]`                                                                              |
| B-7  | Returned values echo authored input, so divergence is invisible                                          | Node-attached warning records carry authored/realized (`3deeac0`); clamp feedback in `sizing-diagnostics.ts:113-120`                                                                               | CS §11, CS §24, mobile §2 (intent vs realized), mobile §9 (echo realized), NOTES §26.1, T7 |
| B-8  | Overflow warning names only the container                                                                | Names child, parent, axis, amount, "and N more" (`sizing-diagnostics.ts:139-143`)                                                                                                                  | CS §15, PD §7                                                                              |
| B-9  | Queued call reported as though it may have written                                                       | Definitive CANCEL_RESULT (`c7a76b3`, `bridge.ts:1363`)                                                                                                                                             | CS §16a `[HR]`                                                                             |
| B-10 | `editMany` entry shape; repeated identical errors                                                        | `{ id, …changes }` (`fe4c800`); identical failures collapsed (`edit-many.ts:113-127`)                                                                                                              | CS §13                                                                                     |
| B-11 | Refusal words differ per verb; `alignSelf`                                                               | One disposition path; grid-only `alignSelf` plus stretch aliases (`c4924e5`, `e5025e7`, `2e5b9cc`, `04c2195`)                                                                                      | CS §14 (1–2), GTD2 §5                                                                      |
| B-12 | Multi-child append undocumented                                                                          | Render row: "With an id and children, it adds several children to that live node in one call" (`flcm.md:92`)                                                                                       | CS §9                                                                                      |
| B-13 | Instance/component `children` absent in the read; `readOnlySource` bloat                                 | Full-fidelity runtime reads, lean wire projection with sized elision markers; `readOnlySource` stripped on the wire (`4a5fdad`, `b1e0335`, `7678004`; `core/src/project.ts`)                       | PD §3 `[HR]`, PD §3.2 `[HR]`, CS §12, NOTES §3, T28                                        |
| B-14 | Grid: mandatory rows, percent docs, LINE fill, grid container losing `fill`, rotated-LINE fill, doc gaps | `4b6cac4`, `b3f5c07`, `9bb7608`                                                                                                                                                                    | GTD1 §1, GTD1 §2, GTD1 §3, GTD1 §5; GTD2 §1, GTD2 §2, GTD2 §6                              |
| B-15 | `text: ""` reads back with no `text`                                                                     | `b92a61e`                                                                                                                                                                                          | GTD2 §4 (first half)                                                                       |
| B-16 | False overflow warning on `replace`                                                                      | `562ad7e`                                                                                                                                                                                          | GTD1 §4                                                                                    |
| B-17 | Probe stale pairing shape; silent exit on a held port                                                    | `43bd428`, `c7a76b3`; port advance in `relay-listener.ts`. Probes now run through `scripts/probes/live-probe.ts` (fig-181)                                                                         | GTD1 §7, GTD1 §8                                                                           |
| B-18 | Pairing banner on every reference call                                                                   | Changed form: each `get_flcm_reference` call leads with a short note (where an unnamed call runs, or why it's unlinked) and never repeats pairing text once linked (`reference-documents-note.ts`) | NOTES §2, T34                                                                              |
| B-19 | No wrap, gap or min/max vocabulary                                                                       | `wrap`, `gap: "row col"`, min/max sizes (`schema.ts:165-190`)                                                                                                                                      | NOTES §12, NOTES §26.3, mobile §1, T15                                                     |
| B-20 | Layout-mode flip leaves stale sizing; instance-root `layout.mode` silently ignored                       | Flip keeps authored fill and hug per axis, live-verified (fig-183, `fillAxesLostToPlacement` in `bridge.ts`); instance-root refusal (`instance-write-policy.ts`, rule `instance.root-layout-mode`) | mobile §12, NOTES §21, slots §5, T5, T12 (part)                                            |
| B-21 | Instances moved into a slot have unreadable sublayers                                                    | `4a295eb`, live-verified per SLOT-ACCESS-RESOLUTION                                                                                                                                                | NOTES §26.2, T2                                                                            |
| B-22 | Clone drops component-property bindings                                                                  | `4e0829a`; overnight live verification                                                                                                                                                             | slots §6, T9                                                                               |
| B-23 | No `replace` verb                                                                                        | `flcm.replace` inherits placement and size (`schema.ts:830`). `detach` residual is in A-23                                                                                                         | NOTES §10, T23                                                                             |
| B-24 | No way to reuse an image already in the file                                                             | A read-shape fill carrying `imageRef` is accepted as a hash paint (`css.ts:118-133`). `flcm.image` itself still takes url or path only                                                             | NOTES §11, T24                                                                             |
| B-25 | `editMany` serial font loads                                                                             | Parallel preload shared across the batch (`fonts.ts:145-150`). Doc residual is in A-25                                                                                                             | NOTES §1 (suggestion 1)                                                                    |
| B-26 | Timeout blames the user's internet connection                                                            | That string no longer exists in `src`, `plugin/src` or the docs                                                                                                                                    | slots §2 (second half)                                                                     |
| B-27 | Approval doesn't survive plugin reopen                                                                   | Grants persist per project and document in plugin clientStorage (`plugin/src/grant-store.ts`); a late Allow carries to the next call. Not re-checked live                                          | mobile §5c, T38                                                                            |
| B-28 | Nested-instance exposure undocumented                                                                    | Documented via the `exposed` prop (`flcm.md:438,597,698`); the reference never says `isExposedInstance`                                                                                            | NOTES §26.5, T27                                                                           |
| B-29 | Promoted root's new id undocumented                                                                      | `flcm.md:737` says the replaced root id no longer resolves. **Note:** T29's "persistent promotion aliases" were removed in `e472128`, so T29's disposition text is stale                           | NOTES §5, T29                                                                              |
| B-30 | `fromRead` verbs row contradicts the structure section on INSTANCE                                       | Moot: `fromRead` no longer exists. `get`'s node goes straight to placement verbs                                                                                                                   | PD §15 (doc bug), PD §18 #10                                                               |

The overnight report listed three more as fixed. The 11-22 re-vet confirmed all three in code:

- **T16:** a new TEXT with no authored width, in a width-bounded column, fills it (`defaultTextFill`, `bridge.ts`).
- **T26:** an instance root's `layout.mode` is judged against its component's mode (`instance-write-authorization.ts`). The selected-variant/slot case still has no live check; that risk is low now that B-21 is fixed.
- **T32:** `clipsContent` → `clip` and `baseline` writes work. The `fontSize` alias it cites is gone since fig-175 (A-32).

## C. Already accepted as existing behaviour (kept for completeness)

| #   | Behaviour                                                                           | Your disposition                                                                                     | Sources                       |
| --- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------- |
| C-1 | A clone used for auditing may settle to different geometry than its source          | Accepted; no clone fix                                                                               | slots §4, T4                  |
| C-2 | Binding applies the property default; deleting the property keeps the current text  | Accepted; no change. A-20 still carries the _invented_-default warning, which is a separate question | NOTES §7, T10, OPEN-QUESTIONS |
| C-3 | A text property flattens mixed-style runs                                           | Accepted                                                                                             | NOTES §19, T11                |
| C-4 | Component children are reported in the components map; render handles omit children | Docs judged sufficient. B-13 has since removed the in-sandbox gap                                    | NOTES §3, slots §7, T28       |
