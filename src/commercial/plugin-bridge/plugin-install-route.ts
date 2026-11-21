/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// How an agent gets the Framelink plugin installed: the one text every pointer to installing it
// gives, so the get_figma_data pitch, its read recovery and the blocked-call replies never drift.
// There is deliberately no install command or tool: the agent copies the path with the OS's own
// clipboard tool and opens the walkthrough in the user's browser.
import { figmaPluginManifestPath } from "./plugin-folder.js";

/** The walkthrough page: steps, screenshots and a copy button for the path. */
export const FRAMELINK_PLUGIN_INSTALL_URL = "https://www.framelink.ai/docs/figma-plugin";

/**
 * The install route: the manifest's absolute path on this machine, the command that puts it on this
 * OS's clipboard, the walkthrough URL, and the steps in Figma desktop.
 */
export function pluginInstallRouteText(platform: NodeJS.Platform = process.platform): string {
  const manifest = figmaPluginManifestPath();
  const pick =
    platform === "darwin"
      ? "press ⌘⇧G, paste and press Enter, then click Open"
      : "paste it into the File name box, then click Open";
  return (
    `To install the Framelink Figma plugin (once: updating this MCP server updates it), put its ` +
    `manifest path on the user's clipboard with ${clipboardCommandText(manifest, platform)}, open ` +
    `${FRAMELINK_PLUGIN_INSTALL_URL} in their browser for the walkthrough, and tell them the path is ` +
    `on their clipboard. In Figma desktop, in any design file, they choose Plugins → Development → ` +
    `Import plugin from manifest…, ${pick}. Then they run it (Plugins → Development → Framelink) and ` +
    `leave it open: your next plugin call shows a pairing code in its panel for them to confirm, ` +
    `then asks them to Allow your project in that file.`
  );
}

/** The shell command that puts `text` on this OS's clipboard, as an agent would run it. */
function clipboardCommandText(text: string, platform: NodeJS.Platform): string {
  const posix = `'${text.replaceAll("'", `'\\''`)}'`;
  if (platform === "darwin") return `\`printf '%s' ${posix} | pbcopy\``;
  if (platform === "win32")
    return (
      `\`Set-Clipboard -Value '${text.replaceAll("'", "''")}'\` in PowerShell ` +
      `(or \`printf '%s' ${posix} | clip\` in a POSIX shell)`
    );
  return (
    `\`printf '%s' ${posix} | wl-copy\` on Wayland ` +
    `(or \`printf '%s' ${posix} | xclip -selection clipboard\` on X11)`
  );
}
