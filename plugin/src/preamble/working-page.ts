/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The session's working page: the page verbs without a parent or `within` act on. Kept on the session,
// never read off `figma.currentPage`, because that is the page the PERSON is viewing and it moves
// whenever they click another page (fig-214). The page verbs (page.ts) point it; everything else reads it.
import { sceneFigma as figma } from "./scene-access.js";
import { FlcmError } from "./flcm-error.js";
import { runSession } from "./run-session.js";
import { workingPageOf } from "./session.js";
import type { PageSummary } from "./ir.js";

const working = workingPageOf(runSession);

// A page's identity as every page verb reports it — the same two fields a Figma page URL is built
// from, so an agent can hand `id` back to `use` or quote `name` to the human.
export function summarize(page: PageNode): PageSummary {
  return { id: page.id, name: page.name };
}

export function pages(): readonly PageNode[] {
  // Page STUBS are readable without loadAllPagesAsync under dynamic-page access — that call is only
  // needed to walk a non-current page's CONTENTS, which no page verb does.
  return figma.root.children;
}

export function nameList(): string {
  return pages()
    .map((p) => JSON.stringify(p.name))
    .join(", ");
}

/**
 * The page this session works on: where render and component land new roots, and what key lookups,
 * `find`, `flow` and page-used tokens search by default. A session that never named one gets the page
 * the person was viewing when it first needed one, and keeps it however they navigate after.
 *
 * Not loaded: a verb that walks or writes its children loads it (`loadPageForWrite`, `loadedWorkingPage`).
 */
export function workingPage(): PageNode {
  if (!working.page) {
    setWorkingPage(figma.currentPage);
    return figma.currentPage;
  }
  const { id, name } = working.page;
  const page = pages().find((p) => p.id === id);
  if (!page) {
    throw new FlcmError(
      "authoring",
      "this session's working page " + JSON.stringify(name) + " (id " + JSON.stringify(id) + ") is gone from the file. " +
        "Pick another with flcm.page.target(nameOrId); this file has " + nameList() + ".",
    );
  }
  working.page = summarize(page);
  return page;
}

/** The working page, loaded so its children can be walked (dynamic-page access). */
export async function loadedWorkingPage(): Promise<PageNode> {
  const page = workingPage();
  await page.loadAsync();
  return page;
}

/** Make `page` the session's working page. Never moves the person's view. */
export function setWorkingPage(page: PageNode): void {
  working.page = summarize(page);
}
