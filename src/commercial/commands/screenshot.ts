/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { command } from "cleye";
import { MAX_SCREENSHOT_SCALE, MAX_SCREENSHOT_SIDE_PX } from "@framelink/plugin/protocol";
import { UsageError } from "~/config.js";
import { defineCliCommand } from "~/commands/cli-command.js";
import { FIGMA_REST_CREDENTIAL_FLAGS } from "~/commands/rest-command.js";
import { buildCommandHelp } from "~/utils/cli-help.js";
import { screenshotRequest } from "~/commercial/plugin-bridge/screenshot-request.js";
import { PLUGIN_RUN_FLAGS, SCREENSHOT_DIR_FLAG, runPluginScriptCommand } from "./execute.js";

// get_screenshot's CLI twin: a run of `return await flcm.screenshot(target, options)`, answered as
// `execute` answers any run.
export const screenshotCommand = defineCliCommand(
  command({
    name: "screenshot",
    strictFlags: true,
    help: buildCommandHelp({
      name: "screenshot",
      summary: "Save a PNG of a node in the Figma file the Framelink plugin has open",
      details: `Runs \`return await flcm.screenshot(target, options)\` as an \`execute\` script would, and replies
the same way: the JSON on stdout names the PNG's path under \`screenshots\`. Name one target:
--node-id (any page; a page's id captures the whole page) or --key (looked up on the working page
of --session, the page an earlier run worked on). A capture whose longest side would pass
${MAX_SCREENSHOT_SIDE_PX}px is taken at the scale that fits, and the result says so. To build and look in
one run, call flcm.screenshot in an \`execute\` script instead.`,
      exampleArgs: [
        `--intent "Check the pricing card" --key card --session maple-orbit-velvet-quarry --scale 2`,
        `--intent "Check the card among its neighbours" --node-id 12:34 --context --margin 120`,
      ],
    }),
    flags: {
      ...PLUGIN_RUN_FLAGS,
      nodeId: {
        type: String,
        placeholder: "<id>",
        description: "Screenshot this node; a page's id captures the whole page",
      },
      key: {
        type: String,
        placeholder: "<key>",
        description: "Screenshot the node with this authored key on the session's working page",
      },
      scale: {
        type: Number,
        placeholder: "<n>",
        description: `Resolution multiplier, above 0 and up to ${MAX_SCREENSHOT_SCALE} (default 1)`,
      },
      context: {
        type: Boolean,
        description: "Also capture the canvas around the target",
      },
      margin: {
        type: Number,
        placeholder: "<px>",
        description:
          "Pixels of surrounding canvas on each side with --context (default 10% of the target's longest side, 80-160)",
      },
      screenshotDir: SCREENSHOT_DIR_FLAG,
      output: {
        type: String,
        placeholder: "<reply.json>",
        description: "Also write the reply JSON to this file",
      },
      ...FIGMA_REST_CREDENTIAL_FLAGS,
    },
  }),
  ({ flags: { nodeId, key, scale, context, margin, ...run } }, cliContext) => {
    const request = screenshotRequest(
      { nodeId, key, scale, context, margin },
      { nodeId: "--node-id", key: "--key" },
    );
    if (typeof request === "string") throw new UsageError(request);
    return runPluginScriptCommand(run, { kind: "screenshot", request }, cliContext);
  },
);
