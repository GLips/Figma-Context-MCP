/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { reportCall } from "./host.js";
import { sceneFigma as figma } from "./scene-access.js";
import { FlcmError } from "./flcm-error.js";
import { nameList, pages, setWorkingPage, summarize, workingPageIfPresent } from "./working-page.js";
// page — the document-level verbs: which page this session works on, point it at another, show the
// person a page, make a new one.
//
// Why these are flcm verbs rather than "just use figma.*": every session that builds something new
// starts by making a page, so the ONE operation nobody can avoid was the one operation the DSL
// didn't cover — and the raw path is booby-trapped. Under `documentAccess: "dynamic-page"` (our
// manifest) `figma.currentPage` is read-only, so the obvious `figma.currentPage = page` throws
// AFTER `figma.createPage()` on the line above has already committed, leaving an orphan page and an
// agent that can't see the canvas holding a half-done document op. Wrapping it costs a few verbs and
// deletes that whole failure.
//
// The working page is the session's, never `figma.currentPage`: that is the page the PERSON is
// viewing, and it moves whenever they click another page. Scoping render to it made an agent's roots
// follow the person onto whatever page they opened, and an agent calling `use` to get back yanked
// their view away (fig-214). So the working page is pinned to the session, `target` repoints it
// without touching the view, and `use` is the one verb that moves the view, on purpose.
//
// Create and switch are deliberately SEPARATE words. A find-or-create `page("checkout")` would mint
// a page on a typo — silently doing the opposite of what was meant, which is the class of failure
// this DSL rejects everywhere else. `new` means new; `target` and `use` need it already there.
//
// `new` never switches: Figma can hold a switch to a page created this session for minutes (fig-139),
// while appending onto that page by id works at once.
//
// No mutation lock: the lock's apply span is synchronous by type (so nothing interleaves between an
// entry seal and its commit) and the page switch is async, and an undo scaffold around a page
// create/switch is meaningless anyway — Figma's undo doesn't step over page navigation. Page verbs
// take effect immediately: point, THEN render. A `target` racing a queued render (Promise.all) lands
// the render wherever the working page was when the render resolved it.

import type { PageCreated, PageInfo } from "./ir.js";

/**
 * How long a page switch may take before the verb gives up on it. Live switches settle in well under
 * a second, even to an unloaded page of a large file; a stalled one never settles at all, and the
 * plugin's timers keep running meanwhile (seen live, fig-139). Well inside an agent call's time
 * budget, so the run replies with this verb's own account rather than the server's cancel.
 */
export const PAGE_SWITCH_PATIENCE_MS = 5_000;

// Figma has held a switch to a just-created page for minutes, with switches to other pages still
// settling; it cleared on its own, cause unknown. The held request isn't cancelled.
function switchTo(target: PageNode): Promise<void> {
  // Read now: the page can be deleted while the switch waits, and its getters throw then.
  const name = JSON.stringify(target.name);
  const id = JSON.stringify(target.id);
  let timer!: ReturnType<typeof setTimeout>;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // A throw while composing the error must still settle the race, or the run hangs after all.
      try {
        reject(new FlcmError(
          "figma",
          "Figma didn't finish switching to page " + name + " (id " + id + ") within " + PAGE_SWITCH_PATIENCE_MS / 1000 +
            "s, so the run stops here. The person is still viewing " + JSON.stringify(figma.currentPage.name) +
            ", and the switch wasn't cancelled, so it may still finish later. " + name + " is your working page " +
            "already: render and the other verbs without a parent land there whichever page is showing.",
        ));
      } catch (failure) { reject(failure); }
    }, PAGE_SWITCH_PATIENCE_MS);
  });
  return Promise.race([figma.setCurrentPageAsync(target), stalled]).finally(() => clearTimeout(timer));
}

function assertPageName(name: unknown): string {
  if (typeof name !== "string" || !name.trim()) {
    throw new FlcmError("authoring", "the page name must be a non-empty string — got " + JSON.stringify(name) + ".");
  }
  return name;
}

/**
 * An existing page, by id or by name. A miss names every page in the file rather than creating one —
 * an agent working from a name it half-remembers gets the real list back, which is a better answer
 * than a new empty page.
 */
function findPage(target: unknown): PageNode {
  const wanted = assertPageName(target);
  const all = pages();
  const byId = all.filter((p) => p.id === wanted);
  const byName = all.filter((p) => p.name === wanted);
  const hits = byId.length ? byId : byName;
  if (!hits.length) {
    throw new FlcmError(
      "authoring",
      "no page with id or name " + JSON.stringify(wanted) + " — this file has " + nameList() + ". flcm.page.new(name) makes one.",
    );
  }
  // Figma allows duplicate page names, so a name can be ambiguous where an id never is.
  if (hits.length > 1) {
    throw new FlcmError(
      "authoring",
      hits.length + " pages are named " + JSON.stringify(wanted) +
        " — pass one of their ids instead: " + hits.map((p) => JSON.stringify(p.id)).join(", ") + ".",
    );
  }
  return hits[0];
}

/**
 * Where am I? The orientation verb: the file, the page every unqualified verb acts on, and the
 * other pages by name — one answer to "did I land in the right document", which nothing else in
 * the surface could tell an agent that can't see the canvas. `viewing` appears only when the person
 * is looking at another page, since that is the one case it changes what the agent should expect.
 *
 * The page list rides along because it is a handful of short strings and because the alternative
 * (a separate list verb) means the only way to discover a page name is to guess one and read the
 * rejection.
 */
export async function pageCurrent(): Promise<PageInfo> {
  const page = workingPageIfPresent();
  const viewing = figma.currentPage;
  return {
    fileName: figma.root.name,
    page: page && summarize(page),
    ...(viewing === page ? {} : { viewing: summarize(viewing) }),
    pages: pages().map(summarize),
  };
}

/** Make an existing page, by id or by name, this session's working page. The person's view stays put. */
export async function pageTarget(target: string): Promise<PageInfo> {
  setWorkingPage(findPage(target));
  return pageCurrent();
}

/**
 * Show the person an existing page, by id or by name, and make it the working page. The one verb that
 * moves the person's view: for when they asked to be taken there, never to get back to the agent's own
 * page while they work in the file (that is `target`).
 */
export async function pageUse(target: string): Promise<PageInfo> {
  const page = findPage(target);
  // Before the switch, so a switch Figma holds still leaves the session working where it asked to.
  setWorkingPage(page);
  await switchTo(page);
  return pageCurrent();
}

/**
 * Make a page WITHOUT working on it or showing it. The working page stays where it was, so the answer
 * says so in words as well as fields: an agent that expects `new` to move it would otherwise render
 * onto the old page.
 *
 * Refuses when the name is already taken, which is what makes a retry safe: a call that crashed
 * after creating the page (or an agent that lost track of its own earlier call) re-runs into a
 * refusal naming the existing page instead of quietly minting a second one with the same name and
 * splitting the work across both. The name check happens BEFORE the create, so a refusal leaves
 * nothing behind.
 */
export async function pageNew(name: string): Promise<PageCreated> {
  const wanted = assertPageName(name);
  const taken = pages().find((p) => p.name === wanted);
  if (taken) {
    throw new FlcmError(
      "authoring",
      "this file already has a page named " + JSON.stringify(wanted) + " (id " +
        JSON.stringify(taken.id) + ") — flcm.page.target(name) works on it, or pick another name. " +
        "Nothing was created.",
    );
  }
  const page = workingPageIfPresent();
  const created = reportCall("figma.createPage", () => figma.createPage());
  created.name = wanted;
  const id = JSON.stringify(created.id);
  const where = page
    ? "Your working page is still " + JSON.stringify(page.name) + ", so render and other verbs without a parent keep landing there."
    : "You have no working page: the one you worked on was deleted, so render and other verbs without a parent are refused.";
  return {
    created: summarize(created),
    page: page && summarize(page),
    note:
      "Created page " + JSON.stringify(wanted) + " (id " + id + ") in the background. " + where + " Call " +
      "flcm.page.target(" + id + ") to work on the new page, or write onto it with flcm.append(" + id + ", spec).",
  };
}

// The `flcm.page` namespace. A namespace rather than top-level verbs because these are the only
// words about the DOCUMENT rather than the design, and `page.new`/`page.use` read as the sentence the
// agent means. Property syntax, not method shorthand: `new(…)` in an interface is a construct
// signature, which is not what this is.
export const page = {
  current: pageCurrent,
  target: pageTarget,
  use: pageUse,
  new: pageNew,
};
