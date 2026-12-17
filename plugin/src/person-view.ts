/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What the person is looking at: the page showing and their selection on it. The plugin host's one
// reader of `figma.currentPage` (a lint rule keeps it out of everywhere else), for presence and for
// the page a new session starts on. Never where a session works: that is its working page.
import type { PageSummary } from "./preamble/ir.js";

/** The page showing: where a session created now begins working. */
export function showingPage(): PageSummary {
  return { id: figma.currentPage.id, name: figma.currentPage.name };
}

/** The person's own selection, on the page they are viewing. */
export function personSelection(): readonly SceneNode[] {
  return figma.currentPage.selection;
}
