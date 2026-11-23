/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// land-tree — the one path a compiled tree's root takes into its parent, for every verb that lands
// one (render and the insert verbs in structure.ts, flcm.component).

import { attachBuiltChild, liveParentAttachFacts, settleApplySpan, type RenderCtx } from "./bridge.js";
import { settlePageRootLanding } from "./page-root-landing.js";
import { landPlacedLiveOperations } from "./edit-apply.js";
import type { WriteNode } from "./ir.js";

/**
 * Land a compiled tree's root in `parent` and settle it: attach it through the same attach-then-size
 * entry the build walk gives every child, then fold every percent into pixels now that each parent's
 * realized size is readable. Every tree-placing verb lands through here — render and the insert
 * verbs into their destination, flcm.component onto the page (or a live root where it stands, with a
 * `place` that leaves it there) — so a root lands the same way whichever verb placed it.
 *
 * `pageRootSubject` names the verb when a root landing on a page takes the page-root rule
 * (page-root-landing.ts): it moves clear when the agent gave it no `left`/`top`, and is noted when
 * its authored spot covers something. Undefined for replace, whose root takes its target's spot on
 * purpose. A live root never takes the rule: it keeps the position the agent can already see.
 */
export function landTree(parent: any, place: (node: any) => void, tree: WriteNode, ctx: RenderCtx, path: string, pageRootSubject: string | undefined): any {
  const root = attachBuiltChild(parent, tree, ctx, liveParentAttachFacts(parent, path), place);
  // The live nodes the walk placed land their geometry and children in the tree's schedule.
  landPlacedLiveOperations(ctx);
  settleApplySpan(ctx.span);
  if (pageRootSubject !== undefined && tree.liveId === undefined) {
    // From the settled geometry: the root's realized size decides what it covers.
    const authored = tree.layout?.left !== undefined || tree.layout?.top !== undefined;
    settlePageRootLanding(root, pageRootSubject, authored ? "authored" : "default");
  }
  return root;
}
