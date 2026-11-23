import { CssValueError } from "./errors.js";

/**
 * The CSS Syntax 3 subset every codec reads values through: tokens, then component values (nested
 * functions and parenthesised blocks). Comments and whitespace separate tokens and are dropped.
 *
 * Deliberately refused rather than half-read: escapes, `[]`/`{}` blocks and `;`, which no value
 * an flcm author writes needs. Units, function names and keywords compare ASCII-case-insensitively,
 * so each carries its lowercased form; an ident keeps its spelling too, for names that are not
 * keywords. Every number is finite: `1e999px` is an error, not Infinity pixels.
 */
export type CssComponentValue =
  | {
      readonly kind: "ident";
      readonly offset: number;
      readonly value: string;
      readonly keyword: string;
    }
  | { readonly kind: "number"; readonly offset: number; readonly value: number }
  | { readonly kind: "percentage"; readonly offset: number; readonly value: number }
  | {
      readonly kind: "dimension";
      readonly offset: number;
      readonly value: number;
      readonly unit: string;
    }
  | { readonly kind: "hash"; readonly offset: number; readonly value: string }
  | { readonly kind: "string"; readonly offset: number; readonly value: string }
  | { readonly kind: "comma"; readonly offset: number }
  | { readonly kind: "delim"; readonly offset: number; readonly value: string }
  | {
      readonly kind: "function";
      readonly offset: number;
      readonly name: string;
      readonly args: readonly CssComponentValue[];
    }
  | {
      readonly kind: "block";
      readonly offset: number;
      readonly contents: readonly CssComponentValue[];
    };

type CssToken =
  | Exclude<CssComponentValue, { kind: "function" | "block" }>
  | { readonly kind: "function-open"; readonly offset: number; readonly name: string }
  | { readonly kind: "paren-open"; readonly offset: number }
  | { readonly kind: "paren-close"; readonly offset: number };

/** The whole of `text` as component values, or the first place it stops being CSS. */
export function readCssComponentValues(text: string): CssComponentValue[] | CssValueError {
  const tokens = tokenizeCssValue(text);
  if (tokens instanceof CssValueError) return tokens;
  return nestCssTokens(text, tokens);
}

/** readCssComponentValues for a codec that refuses what it cannot read. */
export function parseCssComponentValues(text: string): CssComponentValue[] {
  const values = readCssComponentValues(text);
  if (values instanceof CssValueError) throw values;
  return values;
}

type Frame = {
  open: CssToken & { kind: "function-open" | "paren-open" };
  values: CssComponentValue[];
};

function nestCssTokens(
  text: string,
  tokens: readonly CssToken[],
): CssComponentValue[] | CssValueError {
  const root: CssComponentValue[] = [];
  const stack: Frame[] = [];
  const into = () => (stack.length ? stack[stack.length - 1].values : root);
  for (const token of tokens) {
    if (token.kind === "function-open" || token.kind === "paren-open") {
      stack.push({ open: token, values: [] });
    } else if (token.kind === "paren-close") {
      const frame = stack.pop();
      if (!frame) return new CssValueError(text, token.offset, "a value, not an unmatched )");
      const { open, values } = frame;
      into().push(
        open.kind === "function-open"
          ? { kind: "function", offset: open.offset, name: open.name, args: values }
          : { kind: "block", offset: open.offset, contents: values },
      );
    } else {
      into().push(token);
    }
  }
  const unclosed = stack.pop();
  return unclosed
    ? new CssValueError(
        text,
        text.length,
        "a ) closing the ( at character " + (unclosed.open.offset + 1),
      )
    : root;
}

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isNameStart = (c: string | undefined) =>
  c !== undefined &&
  ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c >= "\u0080");
const isNameChar = (c: string | undefined) => isNameStart(c) || isDigit(c) || c === "-";
const isWhitespace = (c: string) =>
  c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
const lowerAscii = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

function tokenizeCssValue(text: string): CssToken[] | CssValueError {
  const tokens: CssToken[] = [];
  let i = 0;

  const startsIdent = (at: number) =>
    text[at] === "-" ? isNameStart(text[at + 1]) || text[at + 1] === "-" : isNameStart(text[at]);
  const startsNumber = (at: number) => {
    const c = text[at];
    if (c === "+" || c === "-") at++;
    return isDigit(text[at]) || (text[at] === "." && isDigit(text[at + 1]));
  };
  const consumeName = () => {
    const start = i;
    while (isNameChar(text[i])) i++;
    return text.slice(start, i);
  };
  const consumeDigits = () => {
    while (isDigit(text[i])) i++;
  };

  while (i < text.length) {
    const c = text[i];
    const offset = i;
    if (c === "\\") return new CssValueError(text, offset, "a value; escapes are not supported");
    if (isWhitespace(c)) {
      i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return new CssValueError(text, offset, "*/ closing this comment");
      i = end + 2;
    } else if (startsNumber(i)) {
      if (text[i] === "+" || text[i] === "-") i++;
      consumeDigits();
      if (text[i] === "." && isDigit(text[i + 1])) {
        i++;
        consumeDigits();
      }
      const sign = text[i + 1] === "+" || text[i + 1] === "-" ? 1 : 0;
      if ((text[i] === "e" || text[i] === "E") && isDigit(text[i + 1 + sign])) {
        i += 1 + sign;
        consumeDigits();
      }
      const value = Number(text.slice(offset, i));
      if (!Number.isFinite(value)) return new CssValueError(text, offset, "a finite number");
      if (startsIdent(i)) {
        tokens.push({ kind: "dimension", offset, value, unit: lowerAscii(consumeName()) });
      } else if (text[i] === "%") {
        i++;
        tokens.push({ kind: "percentage", offset, value });
      } else {
        tokens.push({ kind: "number", offset, value });
      }
    } else if (startsIdent(i)) {
      const value = consumeName();
      if (text[i] === "(") {
        i++;
        tokens.push({ kind: "function-open", offset, name: lowerAscii(value) });
      } else {
        tokens.push({ kind: "ident", offset, value, keyword: lowerAscii(value) });
      }
    } else if (c === "#" && isNameChar(text[i + 1])) {
      i++;
      tokens.push({ kind: "hash", offset, value: consumeName() });
    } else if (c === '"' || c === "'") {
      i++;
      const start = i;
      while (i < text.length && text[i] !== c) {
        if (text[i] === "\\")
          return new CssValueError(text, i, "a value; escapes are not supported");
        if (text[i] === "\n") break;
        i++;
      }
      if (text[i] !== c)
        return new CssValueError(text, offset, "a closing " + c + " for this string");
      tokens.push({ kind: "string", offset, value: text.slice(start, i) });
      i++;
    } else if (c === "(" || c === ")" || c === ",") {
      i++;
      tokens.push({ kind: c === "(" ? "paren-open" : c === ")" ? "paren-close" : "comma", offset });
    } else if (c === "[" || c === "]" || c === "{" || c === "}" || c === ";") {
      return new CssValueError(text, offset, "a value, not " + c);
    } else {
      i++;
      tokens.push({ kind: "delim", offset, value: c });
    }
  }
  return tokens;
}
