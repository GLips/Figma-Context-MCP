import { describe, expect, it } from "vitest";
import { CssValueError, parseCssPxInput } from "../../src/css-values/index.js";
import { parseCssComponentValues } from "../../src/css-values/lexer.js";

describe("the CSS value lexer", () => {
  it("reads numbers, units, keywords and nested functions the way CSS does", () => {
    const values = parseCssComponentValues(
      "Linear-Gradient(/* c */ +.5E1DEG, RGB(0 0 0 / 50%) -1e-1PX) #fff 'a b' 2 calc((1))",
    );
    expect(values).toEqual([
      {
        kind: "function",
        offset: 0,
        name: "linear-gradient",
        args: [
          { kind: "dimension", offset: 24, value: 5, unit: "deg" },
          { kind: "comma", offset: 32 },
          {
            kind: "function",
            offset: 34,
            name: "rgb",
            args: [
              { kind: "number", offset: 38, value: 0 },
              { kind: "number", offset: 40, value: 0 },
              { kind: "number", offset: 42, value: 0 },
              { kind: "delim", offset: 44, value: "/" },
              { kind: "percentage", offset: 46, value: 50 },
            ],
          },
          { kind: "dimension", offset: 51, value: -0.1, unit: "px" },
        ],
      },
      { kind: "hash", offset: 60, value: "fff" },
      { kind: "string", offset: 65, value: "a b" },
      { kind: "number", offset: 71, value: 2 },
      {
        kind: "function",
        offset: 73,
        name: "calc",
        args: [{ kind: "block", offset: 78, contents: [{ kind: "number", offset: 79, value: 1 }] }],
      },
    ]);
  });

  it("refuses the whole text at the first character it cannot read", () => {
    const failures = [
      ["blur(4px", 8, "a ) closing the ( at character 1"],
      ["4px)", 3, "a value, not an unmatched )"],
      ["4px /* open", 4, "*/ closing this comment"],
      ['"open', 0, 'a closing " for this string'],
      ["1e999px", 0, "a finite number"],
      ["a\\62 c", 1, "a value; escapes are not supported"],
      ["[a]", 0, "a value, not ["],
    ] as const;
    for (const [text, offset, expected] of failures) {
      const failure = (() => {
        try {
          parseCssComponentValues(text);
        } catch (error) {
          return error;
        }
      })();
      expect(failure, text).toBeInstanceOf(CssValueError);
      expect(failure, text).toMatchObject({ text, offset, expected });
    }
  });
});

describe("a px length through the lexer", () => {
  it("reads px in any case and number spelling, and a unitless zero", () => {
    const lengths = ["24px", "24PX", ".5px", "-2px", "+1.5px", "1e2px", " 8px ", "0", "-0.0"];
    expect(lengths.map(parseCssPxInput)).toEqual([24, 24, 0.5, -2, 1.5, 100, 8, 0, 0]);
  });

  it("refuses anything else, unreadable text included", () => {
    const others = [
      "8",
      "8em",
      "50%",
      "12foo",
      "8 px",
      "8px 4px",
      "",
      "#fff",
      "blur(4px",
      "1e999px",
    ];
    for (const text of others) expect(() => parseCssPxInput(text), text).toThrow(CssValueError);
  });
});
