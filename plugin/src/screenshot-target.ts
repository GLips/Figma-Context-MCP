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

/** A node by id, on any page; or a key, or with none the whole page, on a session's working page. */
export type ScreenshotTarget = { nodeId: string } | { workingPage: PageSummary; key?: string };

/**
 * The page is the session's working page, the same page its own key lookups search
 * (preamble/working-page.ts), so a key an agent authored resolves however the person has navigated.
 * One page only: under `documentAccess: dynamic-page` a whole-document scan would load every page
 * just to take a picture.
 *
 * A key that matches nothing, or more than one node, THROWS. It must never fall through to a whole-page
 * capture — that silent substitution is the shape of the original bug this surface exists to close. The
 * page default fires only when no key was passed at all.
 */
export async function resolveScreenshotTarget(target: ScreenshotTarget): Promise<BaseNode> {
  if ("nodeId" in target) {
    const node = await figma.getNodeByIdAsync(target.nodeId);
    if (!node) throw new FlcmError("authoring", `no node has the id ${JSON.stringify(target.nodeId)}: it may have been deleted. Find it again with flcm.find in figma_execute_code.`);
    return node;
  }
  const { workingPage, key } = target;
  const page = figma.root.children.find((p) => p.id === workingPage.id);
  if (!page) {
    throw new FlcmError(
      "authoring",
      `this session's working page ${JSON.stringify(workingPage.name)} (id ${JSON.stringify(workingPage.id)}) is gone from ` +
        `the file. Point the session at another with flcm.page.target(nameOrId), or screenshot by nodeId.`,
    );
  }
  // [verified] @figma/plugin-typings 1.133.0 on ExportMixin.exportAsync and PageNode.children: under
  // dynamic-page access a page must be loaded before it is exported or walked.
  await page.loadAsync();
  if (key === undefined) return page;
  const described = `the working page ${JSON.stringify(page.name)}`;
  const matches = page.findAll((n) => readKey(n) === key);
  if (!matches.length) {
    throw new FlcmError(
      "authoring",
      `no node on ${described} carries the key ${JSON.stringify(key)}. A key comes from a node's \`key\` prop ` +
        `when it is rendered: check the spelling, pass the session you rendered in, or screenshot by nodeId instead.`,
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
