# Plugin test harness

Plugin tests come in two kinds, split by whether Figma decides the answer.

- **`*.test.ts`** — pure logic (compilers, validation, the warning registry, egress projection, wire
  parsing, planners). Node runs them with no Figma and nothing standing in for it: `pnpm test:plugin`,
  part of `pnpm validate` and CI.
- **`*.live.ts`** — anything that touches Figma. They run inside the Framelink plugin, against the
  real Figma file it is open in: `pnpm test:live [path filter…] [--name <regex>]`. There is no
  headless Figma, so they run on demand and never in CI. Run them before merging a branch into the
  project branch. `pnpm validate` only checks that every live file still bundles
  (`pnpm check:live-tests`).

Where logic is tangled with Figma calls, split the logic out (functional core, imperative shell) and
test it pure, rather than faking Figma.

## How a live run works

`live-test/bundle.ts` bundles one live file with the preamble modules it imports, pointing
`node:test` and `node:assert/strict` at sandbox stand-ins (`live-test/node-test.ts`,
`live-test/assert.ts`). `scripts/probes/live-tests.ts` sends each bundle as one plugin run through the probe
driver (`scripts/probes/live-probe.ts`: pairing, Allow, document targeting, and a sweep of the run's
prefixed pages and top-level layers). Each run returns every test's outcome.

Inside a run:

- Each test starts on an empty scratch page, which is the current page. Whatever it adds (pages,
  nodes, local variable collections, local styles, annotation categories) is removed after it, pass
  or fail. A test that times out ends its file, since it may still be running.
- A file that dies partway (the plugin crashed or closed) leaves what its test made. It also leaves
  its starting baseline in the document's plugin data, so the next `pnpm test:live` lists everything
  the file has gained since and stops; `--remove-leftovers` removes that list. The list includes
  anything the person made since, so read it first.
- `figma` is the run's own: after a cancel (Ctrl-C), every access throws, so the file stops at its
  next Figma call instead of writing on the person's page.
- `figma` also refuses a replaced method: the plugin shares that object, so a test can't
  replace a `figma.*` member to inject a fault. Test the logic behind it pure instead.
- Never call `figma.triggerUndo()`: it could pop the person's own steps. Undo behaviour is checked by
  the probes in `scripts/probes/`.
- Local tokens come from `test-support/live-tokens.ts`; library tokens can't be made from a plugin.

Runbook: open the Framelink plugin in a scratch Figma file, run `pnpm test:live`, and click Allow.
`FIGMA_DOCUMENT` / `FIGMA_FILE_KEY` pick the file when more than one is open.
