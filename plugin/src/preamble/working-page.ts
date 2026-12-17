/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Which page: the preamble's one home for it. The session's working page is the page verbs without
// a parent or `within` act on. The host keeps it on the session, never read off `figma.currentPage`,
// because that is the page the PERSON is viewing and it moves whenever they click another page. The
// page verbs (page.ts) point it; everything else reads it, as a screenshot does (screenshot-target.ts).
// The person's view is read here too, named as theirs; a lint rule keeps it out of everywhere else.
import { sceneFigma as figma } from "./scene-access.js";
import { FlcmError } from "./flcm-error.js";
import { hostWorkingPage, setHostWorkingPage } from "./host.js";
import type { PageSummary } from "./ir.js";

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
 * The page the person is viewing: theirs, never where a session works. Figma creates every new node
 * on it, and their selection is on it; only `page.use` moves it, on purpose (showPage).
 */
export function viewingPage(): PageNode {
  return figma.currentPage;
}

/** Show the person `page`. Only `page.use` does, because they asked to see it. */
export function showPage(page: PageNode): Promise<void> {
  return figma.setCurrentPageAsync(page);
}

/** The working page, or null when it was deleted from the file. Only the page verbs ask: they still answer then. */
export function workingPageIfPresent(): PageNode | null {
  // A host pins it as it creates the session; only a hostless run gets here unpinned.
  if (!hostWorkingPage()) setWorkingPage(viewingPage());
  const page = pages().find((p) => p.id === hostWorkingPage()!.id) ?? null;
  if (page) setWorkingPage(page);
  return page;
}

/**
 * The page this session works on: where render and component land new roots, and what key lookups,
 * `find`, `flow` and page-used tokens search by default. It is the page showing when the session
 * started until a page verb points it elsewhere, however the person navigates.
 *
 * Not loaded: a verb that walks or writes its children loads it (`loadPageForWrite`, `loadedWorkingPage`).
 */
export function workingPage(): PageNode {
  const page = workingPageIfPresent();
  if (!page) {
    const { id, name } = hostWorkingPage()!;
    throw new FlcmError(
      "authoring",
      "this session's working page " + JSON.stringify(name) + " (id " + JSON.stringify(id) + ") is gone from the file. " +
        "Pick another with flcm.page.target(nameOrId); this file has " + nameList() + ".",
    );
  }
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
  setHostWorkingPage(summarize(page));
}
