/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// screenshot-target — which node a get_screenshot call actually captures.
//
// Kept apart from run-executor.ts's screenshot() so the resolution RULES (which fail loud) are separable from the
// export/reply plumbing (which needs a live sandbox). This is the sandbox side of the read-back surface:
// key→node resolution can only live here, since `pluginData('flcm/key')` is unreachable from the server.

import { readKey } from "./preamble/identity.js";
import { FlcmError } from "./preamble/flcm-error.js";
import type { PageSummary } from "./preamble/ir.js";

export interface ScreenshotTarget {
  nodeId?: string;
  key?: string;
}

/**
 * At most one target (the server rejects both at once), so: nodeId, else key, else the whole page.
 *
 * The page is the session's working page when the call names a session (`workingPage`), else the page
 * the person is viewing: the same page the session's own key lookups search (preamble/working-page.ts),
 * so a key an agent authored resolves however the person has navigated. One page only: under
 * `documentAccess: dynamic-page` a whole-document scan would load every page just to take a picture.
 *
 * A key that matches nothing, or more than one node, THROWS. It must never fall through to a whole-page
 * capture — that silent substitution is the shape of the original bug this surface exists to close. The
 * page default fires only when no target was passed at all.
 */
export async function resolveScreenshotTarget({ nodeId, key }: ScreenshotTarget, workingPage: PageSummary | null): Promise<BaseNode> {
  if (nodeId !== undefined) {
    const node = await figma.getNodeByIdAsync(nodeId);
    if (!node) throw new FlcmError("authoring", `no node has the id ${JSON.stringify(nodeId)}: it may have been deleted. Find it again with flcm.find in figma_execute_code.`);
    return node;
  }
  const { page, described } = screenshotPage(workingPage);
  // [verified] @figma/plugin-typings 1.133.0 on ExportMixin.exportAsync and PageNode.children: under
  // dynamic-page access a page must be loaded before it is exported or walked.
  await page.loadAsync();
  if (key === undefined) return page;
  const matches = page.findAll((n) => readKey(n) === key);
  if (!matches.length) {
    throw new FlcmError(
      "authoring",
      `no node on ${described} carries the key ${JSON.stringify(key)}. A key comes from a node's \`key\` prop ` +
        `when it is rendered: check the spelling, or screenshot by nodeId instead.`,
    );
  }
  if (matches.length > 1) {
    throw new FlcmError(
      "authoring",
      `${matches.length} nodes on ${described} carry the key ${JSON.stringify(key)}, so the target is ` +
        `ambiguous (duplicating a node copies its key). Screenshot by nodeId instead, or re-render with ` +
        `unique keys.`,
    );
  }
  return matches[0];
}

function screenshotPage(workingPage: PageSummary | null): { page: PageNode; described: string } {
  if (!workingPage) return { page: figma.currentPage, described: "the page the person is viewing" };
  const page = figma.root.children.find((p) => p.id === workingPage.id);
  if (!page) {
    throw new FlcmError(
      "authoring",
      `this session's working page ${JSON.stringify(workingPage.name)} (id ${JSON.stringify(workingPage.id)}) is gone from ` +
        `the file. Point the session at another with flcm.page.target(nameOrId), or screenshot by nodeId.`,
    );
  }
  return { page, described: `your working page ${JSON.stringify(page.name)}` };
}
