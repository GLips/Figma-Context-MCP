/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// `node:test` for a live test file, and the runner that executes the file's tests inside Figma's
// plugin sandbox. A live bundle (bundle.ts) aliases `node:test` here, so the file's top-level
// `test(…)` calls register below, then the bundle calls `runLiveTestFile` and returns its outcomes
// as the run's result.
//
// Every test starts on an empty scratch page, current and the working page, and leaves the file as it found it: what it added
// (pages, nodes on the scratch page, local variable collections, styles and annotation categories) is removed after it,
// pass or fail. The scratch page itself goes when the file ends, or in the runner's sweep when a
// run dies partway. Negative space: a test that edits the person's own nodes is not undone, so a
// live test touches only what it made.

import { LIVE_TEST_BASELINE_KEY, type LiveTestOutcome, type LiveTestFileOptions } from "./outcome.js";
import { setWorkingPage } from "../../src/preamble/working-page.js";

type TestBody = (context: { name: string }) => unknown;
type Hook = () => unknown;

interface RegisteredTest {
  name: string;
  body: TestBody;
  skip: boolean;
  /** node:test's todo: the test runs and reports, but a failure doesn't fail the run. Its reason names the ticket. */
  todo: string | null;
  only: boolean;
}

interface TestOptions {
  skip?: boolean | string;
  only?: boolean;
  todo?: boolean | string;
}

const registered: RegisteredTest[] = [];
const hooks = { before: [] as Hook[], after: [] as Hook[], beforeEach: [] as Hook[], afterEach: [] as Hook[] };

export function test(name: string, optionsOrBody: TestOptions | TestBody, maybeBody?: TestBody): void {
  const [options, body] = typeof optionsOrBody === "function" ? [{}, optionsOrBody] : [optionsOrBody, maybeBody!];
  const todo = options.todo ? (typeof options.todo === "string" ? options.todo : "todo") : null;
  registered.push({ name, body, skip: !!options.skip, todo, only: !!options.only });
}
test.skip = (name: string, body: TestBody) => test(name, { skip: true }, body);
test.only = (name: string, body: TestBody) => test(name, { only: true }, body);
export const it = test;

export const before = (hook: Hook) => void hooks.before.push(hook);
export const after = (hook: Hook) => void hooks.after.push(hook);
export const beforeEach = (hook: Hook) => void hooks.beforeEach.push(hook);
export const afterEach = (hook: Hook) => void hooks.afterEach.push(hook);

function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return `thrown: ${String(error)}`;
  const stack = error.stack?.trim();
  return stack ? `${error.name}: ${error.message}\n${stack}` : `${error.name}: ${error.message}`;
}

class LiveTestTimeout extends Error {}

function withinTimeout<T>(work: Promise<T>, ms: number, name: string): Promise<T> {
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LiveTestTimeout(`"${name}" did not settle within ${ms / 1000}s`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Whether the run was cancelled: its `figma` then refuses every access (bundle.ts). */
function runWasCancelled(): boolean {
  try {
    void figma.root;
    return false;
  } catch {
    return true;
  }
}


/** What a test may add to the file, by id: everything absent here when it started is removed after it. */
interface FileBaseline {
  pages: Set<string>;
  collections: Set<string>;
  styles: Set<string>;
  annotationCategories: Set<string>;
}

async function localStyles(): Promise<BaseStyle[]> {
  const [paint, text, effect, grid] = await Promise.all([
    figma.getLocalPaintStylesAsync(),
    figma.getLocalTextStylesAsync(),
    figma.getLocalEffectStylesAsync(),
    figma.getLocalGridStylesAsync(),
  ]);
  return [...paint, ...text, ...effect, ...grid];
}

async function readBaseline(): Promise<FileBaseline> {
  return {
    pages: new Set(figma.root.children.map((page) => page.id)),
    collections: new Set((await figma.variables.getLocalVariableCollectionsAsync()).map((c) => c.id)),
    styles: new Set((await localStyles()).map((style) => style.id)),
    annotationCategories: new Set((await figma.annotations.getAnnotationCategoriesAsync()).map((c) => c.id)),
  };
}

// Every step is tried, whatever an earlier one threw: a step skipped here is never retried, since the
// next test's baseline would count what it left as the file's own.
async function restoreBaseline(baseline: FileBaseline, scratch: PageNode): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (step: () => unknown) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  // The current page can't be removed, and a test may have left another one current.
  await attempt(async () => {
    if (figma.currentPage !== scratch) await figma.setCurrentPageAsync(scratch);
  });
  // The file's tests share one flcm session, so its working page is reset too: a test that pointed it
  // at a page removed below would leave the next test's render refused.
  await attempt(() => setWorkingPage(scratch));
  for (const page of figma.root.children) if (!baseline.pages.has(page.id)) await attempt(() => page.remove());
  await attempt(() => emptyScratchPage(scratch));
  for (const collection of await figma.variables.getLocalVariableCollectionsAsync())
    if (!baseline.collections.has(collection.id)) await attempt(() => collection.remove());
  for (const style of await localStyles()) if (!baseline.styles.has(style.id)) await attempt(() => style.remove());
  for (const category of await figma.annotations.getAnnotationCategoriesAsync())
    if (!baseline.annotationCategories.has(category.id)) await attempt(() => category.remove());
  if (failures.length) throw new Error(failures.map((error) => describeFailure(error)).join("\n"));
}

function emptyScratchPage(scratch: PageNode): void {
  // Removing a frame can take instances of its components along, and a taken node still reads as
  // not removed, so a refused removal re-reads the page. Only then: re-reading after every removal
  // copies the whole child list each time, which a 5,000-node test turns into an out-of-memory crash.
  let children = [...scratch.children];
  while (children.length) {
    const node = children.pop()!;
    try {
      node.remove();
    } catch (error) {
      children = [...scratch.children];
      if (children.some((child) => child.id === node.id)) throw error;
    }
  }
}

function recordFileBaseline(baseline: FileBaseline, scratchPageName: string): void {
  const record = { scratchPageName, ...Object.fromEntries(Object.entries(baseline).map(([kind, ids]) => [kind, [...ids]])) };
  figma.root.setPluginData(LIVE_TEST_BASELINE_KEY, JSON.stringify(record));
}

async function runHooks(list: Hook[]): Promise<void> {
  for (const hook of list) await hook();
}

/** Run every test this file registered, each on the emptied scratch page, and report each outcome. */
export async function runLiveTestFile(options: LiveTestFileOptions): Promise<LiveTestOutcome[]> {
  const pattern = options.namePattern === null ? null : new RegExp(options.namePattern);
  const focused = registered.some((entry) => entry.only);
  const home = figma.currentPage;
  // Before the scratch page, so a run that dies leaves a record naming it too.
  recordFileBaseline(await readBaseline(), options.scratchPageName);
  const scratch = figma.createPage();
  scratch.name = options.scratchPageName;
  const outcomes: LiveTestOutcome[] = [];
  try {
    await figma.setCurrentPageAsync(scratch);
    setWorkingPage(scratch);
    await runHooks(hooks.before);
    let stopped: string | null = null;
    for (const entry of registered) {
      if (stopped !== null) {
        outcomes.push({ name: entry.name, outcome: "fail", ms: 0, failure: `not run: ${stopped}` });
        continue;
      }
      if (runWasCancelled()) {
        stopped = "the run was cancelled";
        outcomes.push({ name: entry.name, outcome: "fail", ms: 0, failure: `not run: ${stopped}` });
        continue;
      }
      if (entry.skip || (focused && !entry.only) || (pattern && !pattern.test(entry.name))) {
        outcomes.push({ name: entry.name, outcome: "skip", ms: 0 });
        continue;
      }
      const baseline = await readBaseline();
      const started = Date.now();
      let failure: string | null = null;
      try {
        await runHooks(hooks.beforeEach);
        await withinTimeout(Promise.resolve().then(() => entry.body({ name: entry.name })), options.testTimeoutMs, entry.name);
      } catch (error) {
        failure = describeFailure(error);
        // A test past its time may still be running, and nothing can stop it; a later test would
        // share the page with it, so the file ends here.
        if (error instanceof LiveTestTimeout) stopped = `"${entry.name}" timed out and may still be running`;
      }
      try {
        await runHooks(hooks.afterEach);
      } catch (error) {
        failure ??= `afterEach: ${describeFailure(error)}`;
      }
      try {
        await restoreBaseline(baseline, scratch);
      } catch (error) {
        failure ??= `cleanup: ${describeFailure(error)}`;
      }
      const ms = Date.now() - started;
      if (entry.todo !== null) outcomes.push({ name: entry.name, outcome: "todo", ms, reason: entry.todo, failure });
      else outcomes.push(failure === null ? { name: entry.name, outcome: "pass", ms } : { name: entry.name, outcome: "fail", ms, failure });
    }
    await runHooks(hooks.after);
  } finally {
    await figma.setCurrentPageAsync(home);
    scratch.remove();
    figma.root.setPluginData(LIVE_TEST_BASELINE_KEY, "");
    // A test file's stand-in host (test-support) must not outlive it in the plugin's shared realm.
    delete (globalThis as { __flcmHost?: unknown }).__flcmHost;
    figma.commitUndo();
  }
  return outcomes;
}
