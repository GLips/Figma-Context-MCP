/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The REST decode and the core's simplify as one IIFE (global `__restDecode`), for the export-read
// probe to run in Figma's sandbox and for memory.mjs to run in QuickJS offline.
import * as esbuild from "esbuild";

export async function buildDecoder(
  entry = new URL("./sandbox-decode.ts", import.meta.url).pathname,
  globalName = "__restDecode",
): Promise<string> {
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    globalName,
    platform: "neutral",
    target: "esnext",
    plugins: [
      {
        // The REST logger imports `fs`; the sandbox has none, and the decode logs nothing we need.
        name: "stub-logger",
        setup(build) {
          build.onResolve({ filter: /utils\/logger(\.js)?$/ }, () => ({
            path: "logger",
            namespace: "stub",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "export const Logger = { log() {}, error() {}, enabled: false };",
            loader: "js",
          }));
        },
      },
    ],
  });
  return built.outputFiles[0].text;
}
