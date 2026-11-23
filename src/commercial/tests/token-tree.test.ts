/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// figma_execute_code's reply text: designTokens entries the preamble marked render as token lines, and
// everything else stays compact JSON. The marking itself is pinned plugin-side (read-egress.test.ts).
import { describe, expect, it } from "vitest";
import { TOKEN_ENTRY_MARK } from "@framelink/plugin/token-mark";
import { formatExecuteCodeReply, withoutTokenMarks } from "~/commercial/tools/token-tree.js";

const variable = (entry: Record<string, unknown>) => ({ ...entry, [TOKEN_ENTRY_MARK]: "variable" });
const style = (entry: Record<string, unknown>) => ({ ...entry, [TOKEN_ENTRY_MARK]: "style" });
const collection = (entry: Record<string, unknown>) => ({
  ...entry,
  [TOKEN_ENTRY_MARK]: "collection",
});

const brand = variable({
  reference: { variable: "color/brand" },
  collection: "Brand",
  type: "COLOR",
  values: { Light: "#2D4024", Dark: "rgba(255, 255, 255, 0.5)" },
});
const action = variable({
  reference: { variable: "color/action" },
  collection: "Brand",
  type: "COLOR",
  values: { Light: { variable: "color/brand" }, Dark: { variable: "color/brand" } },
  scopes: ["FRAME_FILL"],
});
const label = variable({
  reference: { variable: { name: "label", collection: "Copy", id: "VariableID:1:9" } },
  collection: "Copy",
  type: "STRING",
  values: { Default: "12" },
  remote: true,
});

describe("figma_execute_code reply text", () => {
  it("renders a token listing as one line per collection and token, grouped by library and collection", () => {
    const text = formatExecuteCodeReply({
      result: {
        collections: [
          collection({ name: "Brand", modes: ["Light", "Dark"] }),
          collection({ name: "Empty", modes: ["Mode 1"] }),
        ],
        variables: [brand, action, label],
        styles: [
          style({ reference: { style: "Heading/L" }, type: "TEXT", value: { fontSize: 32 } }),
        ],
        libraries: [{ name: "Brand Kit", collections: [{ name: "Colors", variables: 120 }] }],
      },
      console: ["listed"],
      errors: null,
    });
    expect(text).toBe(
      [
        "result:",
        "  collections:",
        '    [COLLECTION] "Brand" modes=["Light","Dark"]',
        '    [COLLECTION] "Empty" modes=["Mode 1"]',
        "  variables:",
        "    [LOCAL]",
        '      [COLLECTION] "Brand" modes=["Light","Dark"]',
        '        [COLOR] "color/brand" #2D4024 "rgba(255, 255, 255, 0.5)"',
        '        [COLOR] "color/action" {"variable":"color/brand"} {"variable":"color/brand"} scopes=["FRAME_FILL"]',
        "    [REMOTE]",
        '      [COLLECTION] "Copy" modes=["Default"]',
        // A string that would read as a number stays quoted.
        '        [STRING] "label" collection=Copy #VariableID:1:9 "12"',
        "  styles:",
        '    [TEXT] "Heading/L" value={"fontSize":32}',
        '  libraries: [{"name":"Brand Kit","collections":[{"name":"Colors","variables":120}]}]',
        'console: ["listed"]',
        "errors: null",
      ].join("\n"),
    );
  });

  it("keeps the returned order, and never merges same-named collections from different libraries", () => {
    const colors = (library: string, name: string, values: Record<string, unknown>) =>
      variable({
        reference: { variable: name },
        collection: "Colors",
        type: "STRING",
        values,
        library,
      });
    const text = formatExecuteCodeReply({
      result: [
        colors("Kit A", "a1", { Light: ".5" }),
        colors("Kit B", "b1", { Default: "NaN" }),
        colors("Kit A", "a2", { Light: "Bold" }),
      ],
      console: [],
      errors: null,
    });
    expect(text).toBe(
      [
        "result:",
        '  [LIBRARY] "Kit A"',
        '    [COLLECTION] "Colors" modes=["Light"]',
        '      [STRING] "a1" ".5"',
        '  [LIBRARY] "Kit B"',
        '    [COLLECTION] "Colors" modes=["Default"]',
        '      [STRING] "b1" "NaN"',
        '  [LIBRARY] "Kit A"',
        '    [COLLECTION] "Colors" modes=["Light"]',
        '      [STRING] "a2" Bold',
        "console: []",
        "errors: null",
      ].join("\n"),
    );
  });

  it("renders entries in place inside other data, and leaves unmarked look-alikes as JSON", () => {
    const lookalike = withoutTokenMarks(brand);
    const reply = {
      result: { picked: [action, "note"], mine: lookalike },
      console: [],
      errors: null,
    };
    expect(formatExecuteCodeReply(reply)).toBe(
      [
        "result:",
        "  picked:",
        '    [COLLECTION] "Brand" modes=["Light","Dark"]',
        '      [COLOR] "color/action" {"variable":"color/brand"} {"variable":"color/brand"} scopes=["FRAME_FILL"]',
        '    - "note"',
        `  mine: ${JSON.stringify(lookalike)}`,
        "console: []",
        "errors: null",
      ].join("\n"),
    );
    // The CLI keeps its JSON contract: same data, marks dropped.
    expect(JSON.stringify(withoutTokenMarks(reply))).not.toContain(TOKEN_ENTRY_MARK);
  });
});
