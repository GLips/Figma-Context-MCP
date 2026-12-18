/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The same flcm docs reach an agent two ways: as MCP tool text (figma_execute_code, get_screenshot,
// get_flcm_reference) and as CLI help (execute, screenshot, reference). Every sentence that names how
// to run code, see a screenshot, read comments or fetch more docs is spelled by the reader's channel, so
// neither reader is told to call something it doesn't have.
import { CLI_NAME } from "../../../utils/cli-help.js";

export interface DocsChannel {
  /** The request for some reference sections. */
  referenceCall(sectionIds: string[]): string;
  /** Where flcm.screenshot's PNGs reach the reader, and how to look again without a build: part of the "check what you built" recipe. */
  screenshotHowTo: string;
  /** Completes "a read's `comments: n` counts the unresolved threads pinned on that node; …". */
  commentsHowTo: string;
  /** The quick-start's line on running a script from a file; null where every run already does. */
  savedScriptHowTo: string | null;
  /** Completes "every reply names the session it ran in, and …": how the next call continues it. */
  sessionHowTo: string;
}

export const MCP_DOCS_CHANNEL: DocsChannel = {
  referenceCall: (ids) => `get_flcm_reference([${ids.map((id) => JSON.stringify(id)).join(", ")}])`,
  screenshotHowTo: `Each PNG comes back as an image beside the reply's text. To look again without rerunning the build, call \`get_screenshot\`, which runs the same verb:

\`\`\`
{ "intent": "Check the card", "nodeId": "12:345" }                    // an id you returned, on any page
{ "intent": "Check the card", "session": "<handle>", "key": "card" }  // or a key, on your working page
{ "intent": "Check the borders", "nodeId": "12:345", "scale": 3 }     // 3× resolution, for fine detail
\`\`\``,
  commentsHowTo: "the `get_figma_comments` tool reads them, given the node's id in `scope`",
  sessionHowTo:
    "passing that handle as `session` on the next figma_execute_code call gives it the same `session`, with its `last`.",
  savedScriptHowTo: `LONG SCRIPT? scriptPath: a .js in the asset root; resend once fixed. Or run \`npx ${CLI_NAME} execute <file> --intent <why> --session <handle>\`.`,
};

export const CLI_DOCS_CHANNEL: DocsChannel = {
  referenceCall: (ids) => `${CLI_NAME} reference ${ids.join(" ")}`,
  screenshotHowTo: `Each PNG is saved in \`--screenshot-dir\` (default a new temp dir), and the reply's \`screenshots\` lists the paths. To look again without rerunning the build, use \`screenshot\`, which runs the same verb:

\`\`\`sh
${CLI_NAME} execute card.js --intent "Build the pricing card" --screenshot-dir out
${CLI_NAME} screenshot --intent "Look at the card's borders" --node-id 12:345 --scale 3
${CLI_NAME} screenshot --intent "Check the card" --session <handle> --key card
\`\`\``,
  commentsHowTo: `\`${CLI_NAME} comments --file-key <fileKey> --node-id <id>\` reads them`,
  savedScriptHowTo: null,
  sessionHowTo: `passing that handle to the next run as \`${CLI_NAME} execute <file> --intent <why> --session <handle>\` gives it the same \`session\`, with its \`last\`.`,
};
