import { describe, expect, it } from "vitest";
import path from "node:path";
import { ESLint } from "eslint";

// The CSS-value bans are spread into several flat-config blocks, and a later block's
// no-restricted-syntax list replaces an earlier one's. This lints one probe at representative
// paths, so a block that drops a ban (or the ban a file already had) fails here.
const PROBE = `
import { brandCssPxLength } from "../css-values/brand.js";
const width = parseFloat(text);
const box = value as readonly CssBox[];
const unit = /^(\\d+)px$/;
throw new Error("plain");
server.listen(0);
`;

// The opening words of each ban's message in eslint.config.js.
const CSS_VALUE_PARSE_MESSAGE = "Read CSS values through the codecs";
const CSS_VALUE_ASSERTION_MESSAGE = "Only a css-values codec makes a codec type";
const CSS_VALUE_PRIVATE_IMPORT_MESSAGE = "The CSS-value modules are private";
const FLCM_ERROR = "Throw an FlcmError";
const LOCAL_LISTENER = "Open local listeners through";

async function bansAt(file: string): Promise<string[]> {
  const eslint = new ESLint({ cwd: path.resolve(__dirname, "../..") });
  const [result] = await eslint.lintText(PROBE, { filePath: file });
  const banned = new Set<string>();
  for (const { message } of result.messages) {
    for (const ban of [
      CSS_VALUE_PARSE_MESSAGE,
      CSS_VALUE_ASSERTION_MESSAGE,
      CSS_VALUE_PRIVATE_IMPORT_MESSAGE,
      FLCM_ERROR,
      LOCAL_LISTENER,
    ]) {
      if (message.includes(ban)) banned.add(ban);
    }
  }
  return [...banned].sort();
}

describe("the CSS-value lint", () => {
  it("bans hand-read CSS, forged codec types and the private modules where it should, and keeps each block's own bans", async () => {
    const everywhere = [CSS_VALUE_ASSERTION_MESSAGE, CSS_VALUE_PRIVATE_IMPORT_MESSAGE];
    const cases: [string, string[]][] = [
      ["core/src/transformers/probe.ts", [...everywhere, CSS_VALUE_PARSE_MESSAGE]],
      ["src/adapters/rest/probe.ts", [...everywhere, CSS_VALUE_PARSE_MESSAGE, LOCAL_LISTENER]],
      ["src/services/probe.ts", [...everywhere, LOCAL_LISTENER]],
      ["plugin/src/preamble/probe.ts", [...everywhere, CSS_VALUE_PARSE_MESSAGE, FLCM_ERROR]],
      ["plugin/src/preamble/flcm-error.ts", [...everywhere, CSS_VALUE_PARSE_MESSAGE]],
      ["plugin/src/preamble/path.ts", [...everywhere, FLCM_ERROR]],
      ["core/src/css-values/probe.ts", [CSS_VALUE_PRIVATE_IMPORT_MESSAGE]],
    ];
    for (const [file, expected] of cases) expect(await bansAt(file), file).toEqual(expected.sort());
  });

  it("sees through the spellings that once slipped past it", async () => {
    const eslint = new ESLint({ cwd: path.resolve(__dirname, "../..") });
    const evasions = [
      "const color = /rgba?\\(/;",
      'import { CssPaint as Paint } from "@framelink/core";',
      "const paint = value as core.CssPaint;",
      "const geometry = value as GradientHandleGeometry;",
      'import { makeCssColor } from "../css-values/color.js";',
    ];
    const [result] = await eslint.lintText(evasions.join("\n"), {
      filePath: "core/src/transformers/probe.ts",
    });
    const flagged = result.messages
      .filter(
        ({ message }) =>
          message.includes(CSS_VALUE_PARSE_MESSAGE) ||
          message.includes(CSS_VALUE_ASSERTION_MESSAGE) ||
          message.includes(CSS_VALUE_PRIVATE_IMPORT_MESSAGE),
      )
      .map(({ line }) => line);
    expect(flagged).toEqual([1, 2, 3, 4, 5]);
  });
});
