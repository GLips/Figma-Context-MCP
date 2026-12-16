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

export interface ScreenshotTarget {
  nodeId?: string;
  key?: string;
}

/**
 * At most one target (the server rejects both at once), so: nodeId, else key, else the whole page.
 *
 * Scans the current page only: under `documentAccess: dynamic-page` that's the one page guaranteed
 * loaded, and a whole-document scan would have to load every page just to take a picture.
 *
 * A key that matches nothing, or more than one node, THROWS. It must never fall through to a whole-page
 * capture — that silent substitution is the shape of the original bug this surface exists to close. The
 * page default fires only when no target was passed at all.
 */
export async function resolveScreenshotTarget({ nodeId, key }: ScreenshotTarget): Promise<BaseNode> {
  if (nodeId !== undefined) {
    const node = await figma.getNodeByIdAsync(nodeId);
    if (!node) throw new FlcmError("authoring", `no node has the id ${JSON.stringify(nodeId)}: it may have been deleted. Find it again with flcm.find in figma_execute_code.`);
    return node;
  }
  if (key === undefined) {
    // [verified] @figma/plugin-typings 1.133.0 on ExportMixin.exportAsync: under
    // `documentAccess: dynamic-page` — which this plugin's manifest declares — exporting a PageNode
    // requires loadAsync() first. currentPage is always loaded, so this is very likely a no-op, but
    // the typing states the requirement unconditionally and loadAsync on a loaded page costs nothing.
    // Cheaper to call it than to leave the whole-page default resting on an untested exemption.
    await figma.currentPage.loadAsync();
    return figma.currentPage;
  }
  const matches = figma.currentPage.findAll((n) => readKey(n) === key);
  if (!matches.length) {
    throw new FlcmError(
      "authoring",
      `no node on the page the person is viewing carries the key ${JSON.stringify(key)}. A key comes from a node's \`key\` prop ` +
        `when it is rendered, and a screenshot looks for it only on that page, not your session's working page: ` +
        `screenshot by nodeId instead.`,
    );
  }
  if (matches.length > 1) {
    throw new FlcmError(
      "authoring",
      `${matches.length} nodes on the page the person is viewing carry the key ${JSON.stringify(key)}, so the target is ` +
        `ambiguous (duplicating a node copies its key). Screenshot by nodeId instead, or re-render with ` +
        `unique keys.`,
    );
  }
  return matches[0];
}
