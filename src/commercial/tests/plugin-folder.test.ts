/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareReleaseVersions,
  installFigmaPlugin,
} from "~/commercial/plugin-bridge/plugin-folder.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "figma-plugin-folder-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A plugin folder holding one release: its version.json plus files that say which release wrote them. */
function pluginFolder(name: string, version: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "licensing"), { recursive: true });
  writeFileSync(join(dir, "manifest.json"), `{"main":"code.js","release":"${version}"}`);
  writeFileSync(join(dir, "code.js"), `// v${version}`);
  writeFileSync(join(dir, "licensing", "LICENSE.md"), `license ${version}`);
  writeFileSync(join(dir, "version.json"), JSON.stringify({ version }));
  return dir;
}

const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");

it("installs into a missing folder, then updates an older one in place", async () => {
  const pluginDir = join(root, "state", "figma-plugin");
  expect(await installFigmaPlugin({ shippedDir: pluginFolder("v1", "0.13.2"), pluginDir })).toEqual(
    { kind: "installed", version: "0.13.2", replaced: null },
  );
  expect(read(pluginDir, "code.js")).toBe("// v0.13.2");
  expect(read(pluginDir, "licensing/LICENSE.md")).toBe("license 0.13.2");

  expect(await installFigmaPlugin({ shippedDir: pluginFolder("v2", "0.14.0"), pluginDir })).toEqual(
    { kind: "installed", version: "0.14.0", replaced: "0.13.2" },
  );
  for (const file of ["manifest.json", "code.js", "licensing/LICENSE.md"])
    expect(read(pluginDir, file)).toContain("0.14.0");
  expect(JSON.parse(read(pluginDir, "version.json"))).toEqual({ version: "0.14.0" });
  // No temporary file or lock is left behind beside the files Figma reads.
  expect(readdirSync(pluginDir).sort()).toEqual([
    "code.js",
    "licensing",
    "manifest.json",
    "version.json",
  ]);
  expect(readdirSync(join(root, "state"))).toEqual(["figma-plugin"]);
});

it("an older server leaves a newer folder alone", async () => {
  const pluginDir = pluginFolder("installed", "0.14.0");
  expect(
    await installFigmaPlugin({ shippedDir: pluginFolder("old", "0.13.2"), pluginDir }),
  ).toEqual({ kind: "newer-kept", installed: "0.14.0", shipped: "0.13.2" });
  expect(read(pluginDir, "code.js")).toBe("// v0.14.0");
});

it("servers of two releases starting together leave the newer release whole", async () => {
  const pluginDir = join(root, "figma-plugin");
  await Promise.all([
    installFigmaPlugin({ shippedDir: pluginFolder("old", "0.13.2"), pluginDir }),
    installFigmaPlugin({ shippedDir: pluginFolder("new", "0.14.0"), pluginDir }),
  ]);
  for (const file of ["manifest.json", "code.js", "licensing/LICENSE.md", "version.json"])
    expect(read(pluginDir, file)).toContain("0.14.0");
});

it("orders releases as npm does", () => {
  expect(compareReleaseVersions("0.13.2", "0.14.0")).toBeLessThan(0);
  expect(compareReleaseVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
  expect(compareReleaseVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
  expect(compareReleaseVersions("1.0.0-beta.2", "1.0.0")).toBeLessThan(0);
  expect(compareReleaseVersions("garbage", "0.0.1")).toBeLessThan(0);
});
