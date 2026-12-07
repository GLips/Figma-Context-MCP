import { defineConfig } from "tsup";
import type { Plugin } from "esbuild";
// @ts-expect-error — plain .mjs generator with no declarations; this config is outside tsconfig's `include`.
import { buildSandboxPreambleModule } from "./plugin/src/preamble/index.mjs";
// @ts-expect-error — plain .mjs build script with no declarations.
import { buildFigmaPluginBundles, buildShippedFigmaPlugin } from "./plugin/build.mjs";
// @ts-expect-error — shared build helper is plain .mjs.
import { copyDistributionLicenses, licenseBanner } from "./scripts/distribution-licenses.mjs";

const isDev = (process.env.npm_lifecycle_event ?? "").startsWith("dev");
const packageVersion = process.env.npm_package_version;

export default defineConfig({
  clean: true,
  entry: ["src/index.ts", "src/bin.ts", "src/read.ts"],
  // @framelink/core, @framelink/rest-decode and @framelink/plugin are private, unpublished workspace members: the shared
  // read transform and the flcm write-surface SSOT must both be BUNDLED into dist, never left as
  // runtime imports the npm package can't resolve. The plugin's zod import stays external and
  // resolves to the root zod (v4).
  noExternal: ["@framelink/core", "@framelink/rest-decode", "@framelink/plugin"],
  format: ["esm"],
  minify: !isDev,
  banner: { js: licenseBanner },
  esbuildOptions(options) {
    options.legalComments = "inline";
  },
  target: "esnext",
  outDir: "dist",
  outExtension: ({ format: _format }) => ({
    js: ".js",
  }),
  onSuccess: isDev ? "node dist/bin.js" : undefined,
  // Watching is configured HERE, and the dev scripts deliberately do NOT pass `--watch`. The CLI
  // flag sets `watch: true`, and on that exact value tsup (8.5.1) discards any changed file missing
  // from the outer bundle's metafile inputs — nothing in the server's entry graph reaches
  // plugin/src/preamble, so every DSL edit would wake the watcher and be thrown away. A path LIST
  // skips that filter, which is what makes `pnpm dev` actually pick up a new verb. Left undefined
  // outside dev, since any truthy value turns `pnpm build` into a watch build.
  watch: isDev
    ? ["src/**/*", "plugin/src/**/*", "core/src/**/*", "rest-decode/src/**/*"]
    : undefined,
  define: {
    "process.env.NPM_PACKAGE_VERSION": JSON.stringify(packageVersion),
  },
  esbuildPlugins: [
    {
      // ADR-0010: the plugin is a dumb host — the flcm std-lib ships from the SERVER with every
      // EXECUTE_CODE, so a DSL change reaches a running plugin on a server update alone, with no
      // manual manifest re-import. Generate it here and swap it into sandbox-preamble.ts, whose
      // on-disk body is a fail-loud placeholder.
      //
      // An onLoad hook rather than a `define` constant: `define` is captured once when this config
      // is evaluated, and tsup loads the config a single time — so under watch a preamble edit
      // would keep shipping the string as it was at startup, silently, the DSL change simply not
      // appearing in Figma. This hook re-runs the generator on every rebuild.
      //
      // What TRIGGERS that rebuild is the explicit `watch` list above. Not esbuild's own watchFiles
      // signal — tsup drives its own chokidar and never reads it, which is why this hook doesn't
      // bother returning one.
      name: "flcm-preamble",
      setup(build) {
        let injected = false;
        build.onLoad(
          { filter: /[/\\]commercial[/\\]plugin-bridge[/\\]sandbox-preamble\.ts$/ },
          async () => {
            injected = true;
            return { contents: await buildSandboxPreambleModule(), loader: "ts" };
          },
        );
        // The failure this exists for is SILENT: if the filter above stops matching — the module
        // moves, the path separators differ, tsup reorders its plugins — esbuild happily loads the
        // on-disk placeholder, the build succeeds, every test stays green (vitest runs its own
        // injection), and the published package throws on the first execute_code a user makes.
        // Nothing downstream of here can tell the two builds apart, so say it at the only moment
        // that can.
        build.onEnd(async () => {
          if (!injected) {
            throw new Error(
              "the flcm std-lib was never injected — the onLoad filter above matched nothing, so " +
                "dist ships the fail-loud placeholder in src/commercial/plugin-bridge/sandbox-preamble.ts " +
                "and every execute_code would die on it. Check that the module still lives at that path.",
            );
          }
          copyDistributionLicenses(process.cwd(), "dist");
          // The package carries the Figma plugin, built from this checkout with this version, for
          // the server to install (src/commercial/plugin-bridge/plugin-folder.ts). Dev builds it on
          // every rebuild too, so the dev server installs the current code into the real folder;
          // its build hash differs from the release's, so a release server replaces it in turn.
          // Dev also refreshes plugin/dist, for a plugin imported from plugin/manifest.json.
          await buildShippedFigmaPlugin("dist/figma-plugin");
          if (isDev) await buildFigmaPluginBundles("plugin/dist");
        });
      },
    } satisfies Plugin,
  ],
});
