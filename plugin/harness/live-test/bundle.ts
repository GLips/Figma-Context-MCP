/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Turns one `*.live.ts` file into the code of one plugin run. The file is bundled with the preamble
// modules it imports, the way the preamble itself is (index.mjs), with `node:test` and
// `node:assert` pointed at their sandbox stand-ins. The run's code ends by running the file's tests
// and returning their outcomes.

import * as esbuild from "esbuild";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LiveTestFileOptions } from "./outcome.js";

const here = dirname(fileURLToPath(import.meta.url));

const STAND_INS: Record<string, string> = {
  "node:test": resolve(here, "node-test.ts"),
  "node:assert": resolve(here, "assert.ts"),
  "node:assert/strict": resolve(here, "assert.ts"),
};

const standIns: esbuild.Plugin = {
  name: "live-test-stand-ins",
  setup(build) {
    build.onResolve({ filter: /^node:/ }, ({ path, importer }) => {
      const standIn = STAND_INS[path];
      if (standIn) return { path: standIn };
      return { errors: [{ text: `${relative(process.cwd(), importer)} imports ${path}, which Figma's sandbox doesn't have. A test that needs Node is not a live test.` }] };
    });
  },
};

// The plugin's sandbox shares one realm with the plugin itself, so a test replacing a `figma.*`
// method would replace it for the plugin too. The file's `figma` refuses that (settings such as
// skipInvisibleInstanceChildren, which flcm itself sets, still pass), and a test that needs a
// failing Figma call belongs in a pure test of the logic behind it.
// Each access first reads the same key off the run's own `figma` (agent-figma.ts), which throws once
// the run is cancelled, so a file still running after a Ctrl-C stops at its next Figma call instead
// of writing onto whatever page is current by then. Calls go to the real figma, as flcm's own modules
// do in production, so a test pays none of the per-call status reporting the run's `figma` adds.
// The target is a stand-in, not the real figma: a proxy must return a non-configurable property's own
// value, and Figma's members are, which would forbid handing back a bound method.
const GUARDED_FIGMA = `const figma = (() => {
  const real = globalThis.figma;
  const bound = new Map();
  return new Proxy(Object.create(null), {
    get(_, key) {
      Reflect.get(runFigma, key);
      const value = Reflect.get(real, key, real);
      if (typeof value !== "function") return value;
      if (!bound.has(key)) bound.set(key, value.bind(real));
      return bound.get(key);
    },
    set(_, key, value) {
      Reflect.get(runFigma, key);
      if (typeof Reflect.get(real, key, real) === "function")
        throw new Error("a live test may not replace figma." + String(key) + ": the plugin shares it.");
      return Reflect.set(real, key, value, real);
    },
    has: (_, key) => Reflect.has(real, key),
  });
})();`;

/** The run code for one live test file: the bundle, then a call that runs its tests. */
export async function bundleLiveTestFile(file: string, options: LiveTestFileOptions): Promise<string> {
  const built = await esbuild.build({
    stdin: {
      contents: `import ${JSON.stringify(file)};\nexport { runLiveTestFile } from ${JSON.stringify(STAND_INS["node:test"])};`,
      resolveDir: dirname(file),
      sourcefile: "live-test-entry.ts",
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "liveTestFile",
    target: "esnext",
    platform: "neutral",
    mainFields: ["module", "main"],
    plugins: [standIns],
    logLevel: "silent",
  });
  return [
    "const runFigma = figma;",
    // A file that died before its finally leaves its stand-in host in the plugin's shared realm,
    // where every later file's preamble modules would take it for theirs.
    "delete globalThis.__flcmHost;",
    "return await (async () => {",
    GUARDED_FIGMA,
    built.outputFiles[0].text,
    `return await liveTestFile.runLiveTestFile(${JSON.stringify(options)});`,
    "})();",
  ].join("\n");
}
