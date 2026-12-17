/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyDistributionLicenses, licenseBanner } from "../scripts/distribution-licenses.mjs";

const pluginRoot = fileURLToPath(new URL("./", import.meta.url));
const repoRoot = resolve(pluginRoot, "..");

/**
 * The plugin's release is the figma-developer-mcp version that ships it, stamped into both bundles,
 * so its HELLO report, its panel and the installed folder's version.json all read one number.
 */
export function figmaPluginVersion() {
  return JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;
}

/**
 * The wire protocol the host speaks, read from protocol.ts's source: this script is plain Node and
 * can't import TypeScript.
 */
function figmaPluginProtocolVersion() {
  const source = readFileSync(join(pluginRoot, "src/protocol.ts"), "utf8");
  const match = /^export const PROTOCOL_VERSION = (\d+);$/m.exec(source);
  if (!match) throw new Error("plugin/src/protocol.ts no longer declares PROTOCOL_VERSION as a literal");
  return Number(match[1]);
}

// Stands in for the build hash while the bundles are built and hashed; buildShippedFigmaPlugin
// then writes the hash over it in code.js, so the plugin can report which build it is running.
const PLUGIN_BUILD_PLACEHOLDER = "@@FRAMELINK_PLUGIN_BUILD@@";

/**
 * A hash of every file in `dir` but version.json, which carries it, paths included, so any change to
 * what Figma loads changes it. Taken before the hash is stamped into code.js.
 */
function hashPluginFolder(dir) {
  const hash = createHash("sha256");
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split("\\").join("/"))
    .filter((file) => file !== "version.json")
    .sort();
  for (const file of files) hash.update(`${file}\0`).update(readFileSync(join(dir, file))).update("\0");
  return hash.digest("hex").slice(0, 16);
}

/** Both bundles into `outDir` (code.js and ui.html) with the distribution's license documents. */
async function buildFigmaPluginBundles(outDir) {
  const define = {
    FRAMELINK_PLUGIN_VERSION: JSON.stringify(figmaPluginVersion()),
    FRAMELINK_PLUGIN_BUILD: JSON.stringify(PLUGIN_BUILD_PLACEHOLDER),
  };
  mkdirSync(outDir, { recursive: true });
  // Figma's plugin sandbox loads a single classic script as `main`. Bundle code.ts into an IIFE so it
  // runs there directly. Neither the agent's code NOR the flcm std-lib is bundled here — both travel
  // from the server as raw strings and are eval'd at runtime (ADR-0010), which is what keeps a DSL
  // change from needing a plugin update at all. Only the host shell is built.
  await esbuild.build({
    entryPoints: [join(pluginRoot, "src/code.ts")],
    bundle: true,
    outfile: join(outDir, "code.js"),
    platform: "browser",
    format: "iife",
    target: "es2017",
    logLevel: "warning",
    banner: { js: licenseBanner },
    legalComments: "inline",
    define,
  });

  // A plugin's UI is one HTML document with no loadable siblings, so the relay iframe's script is
  // bundled and inlined into it. Its own bundle: it shares only types with the host, and the
  // protocol's values.
  const ui = await esbuild.build({
    entryPoints: [join(pluginRoot, "src/ui.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    target: "es2017",
    logLevel: "warning",
    legalComments: "inline",
    define,
  });
  const UI_SCRIPT = "<script>/* UI_SCRIPT: build.mjs inlines the ui.ts bundle here */</script>";
  const template = readFileSync(join(pluginRoot, "src/ui.html"), "utf8");
  if (!template.includes(UI_SCRIPT)) throw new Error("src/ui.html lost its UI_SCRIPT marker");
  // A function replacement, so `$` sequences in the bundle are never read as replacement patterns.
  writeFileSync(
    join(outDir, "ui.html"),
    template.replace(UI_SCRIPT, () => `<script>\n${ui.outputFiles[0].text}</script>`),
  );

  copyDistributionLicenses(repoRoot, outDir);
}

/**
 * The plugin as the npm package ships it and the server installs it (installFigmaPlugin in
 * src/commercial/plugin-bridge/plugin-folder.ts): one flat folder whose manifest names its siblings,
 * and version.json, which says which build the folder holds: its release, its protocol, and a hash
 * of its files. The hash is what tells two builds of one release apart (a protocol bump before the
 * version moves, or a dev build), so the server replaces a folder whenever its code differs.
 */
export async function buildShippedFigmaPlugin(outDir) {
  await buildFigmaPluginBundles(outDir);
  // plugin/manifest.json is this folder's manifest as written: its main and ui name the siblings
  // built above. It is the only plugin anyone imports, from where the server installs it.
  writeFileSync(join(outDir, "manifest.json"), readFileSync(join(pluginRoot, "manifest.json")));
  const build = hashPluginFolder(outDir);
  const codePath = join(outDir, "code.js");
  const code = readFileSync(codePath, "utf8");
  if (code.split(PLUGIN_BUILD_PLACEHOLDER).length !== 2)
    throw new Error("code.js must carry the plugin build placeholder exactly once (plugin-version.ts)");
  writeFileSync(codePath, code.replace(PLUGIN_BUILD_PLACEHOLDER, build));
  writeFileSync(
    join(outDir, "version.json"),
    JSON.stringify({ version: figmaPluginVersion(), protocol: figmaPluginProtocolVersion(), build }) +
      "\n",
  );
}

// Negative space, both deliberate: this build asserts nothing about the bundle afterwards.
//
// No zod check — the preamble isn't in here anymore, so grepping this output for it would be
// vacuous. It moved to the seam that PRODUCES the preamble (src/preamble/index.mjs).
//
// No `__flcmHost` check either. code.ts calls the std-lib factory positionally and never names that
// identifier; the wrapper that binds it and the bundle that reads it are both emitted by
// index.mjs, which asserts they agree. A grep here could only re-check one end of a seam whose ends
// no longer live apart.
