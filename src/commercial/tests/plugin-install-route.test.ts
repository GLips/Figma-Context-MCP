/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkGuidance } from "~/commercial/plugin-bridge/blocked-call-guidance.js";
import {
  FRAMELINK_PLUGIN_INSTALL_URL,
  pluginInstallRouteText,
} from "~/commercial/plugin-bridge/plugin-install-route.js";
import { recordPluginSighting } from "~/commercial/plugin-bridge/plugin-sighting.js";

afterEach(() => vi.unstubAllEnvs());

it("a call with no plugin gives the install route until a plugin has ever connected, then says to open it", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "framelink-install-route-"));
  vi.stubEnv("FRAMELINK_STATE_DIR", stateDir);
  const disconnected = { kind: "disconnected", elapsedMs: null } as const;

  for (const surface of ["mcp", "cli", "reference"] as const) {
    const text = linkGuidance(disconnected, surface);
    expect(text).toContain(join(stateDir, "figma-plugin", "manifest.json"));
    expect(text).toContain(FRAMELINK_PLUGIN_INSTALL_URL);
  }

  recordPluginSighting();
  for (const surface of ["mcp", "cli", "reference"] as const) {
    const text = linkGuidance(disconnected, surface);
    expect(text).toMatch(/opens? the Framelink plugin/i);
    expect(text).not.toContain(FRAMELINK_PLUGIN_INSTALL_URL);
  }
});

it("names the clipboard command for each OS, quoting the path for its shell", () => {
  vi.stubEnv("FRAMELINK_STATE_DIR", "/Users/o'neil/state");
  const manifest = "/Users/o'neil/state/figma-plugin/manifest.json";
  expect(pluginInstallRouteText("darwin")).toContain(
    `printf '%s' '/Users/o'\\''neil/state/figma-plugin/manifest.json' | pbcopy`,
  );
  expect(pluginInstallRouteText("darwin")).toContain("⌘⇧G");
  expect(pluginInstallRouteText("win32")).toContain(
    `Set-Clipboard -Value '${manifest.replace("'", "''")}'`,
  );
  expect(pluginInstallRouteText("win32")).toContain("| clip");
  expect(pluginInstallRouteText("linux")).toContain("| wl-copy");
  expect(pluginInstallRouteText("linux")).toContain("| xclip -selection clipboard");
});
