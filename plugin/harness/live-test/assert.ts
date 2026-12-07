/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// `node:assert/strict` for a live test file, which runs inside Figma's QuickJS sandbox where Node's
// assert can't be bundled. A live bundle aliases the import here (bundle.ts), so a test reads the
// same as one Node runs. Only the strict members the suite uses exist; a missing one fails the
// bundle, not a run.

export class AssertionError extends Error {
  override name = "AssertionError";
  constructor(message: string, readonly actual?: unknown, readonly expected?: unknown) {
    super(message);
  }
}

type Matcher = RegExp | ((error: unknown) => boolean) | (new (...args: never[]) => unknown) | Record<string, unknown>;

function show(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value instanceof RegExp) return String(value);
  try {
    const seen = new WeakSet();
    const text = JSON.stringify(value, (_, inner) => {
      if (typeof inner === "bigint") return `${inner}n`;
      if (typeof inner === "number" && !Number.isFinite(inner)) return String(inner);
      if (inner === undefined) return "<undefined>";
      if (inner && typeof inner === "object") {
        if (seen.has(inner)) return "<cycle>";
        seen.add(inner);
        if (inner instanceof Map) return { "<Map>": [...inner] };
        if (inner instanceof Set) return { "<Set>": [...inner] };
      }
      return inner;
    });
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function fail(message: string | Error | undefined, fallback: string, actual?: unknown, expected?: unknown): never {
  if (message instanceof Error) throw message;
  throw new AssertionError(message ?? fallback, actual, expected);
}

// Node's isDeepStrictEqual, for the values a test compares: primitives by Object.is, then
// prototypes, own enumerable keys, arrays, dates, regexps, maps and sets.
function deepStrictEqual(a: unknown, b: unknown, seen = new Map<object, object>()): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (seen.get(a) === b) return true;
  seen.set(a, b);
  if (a instanceof Date) return a.getTime() === (b as Date).getTime();
  if (a instanceof RegExp) return String(a) === String(b);
  if (a instanceof Map) {
    const other = b as Map<unknown, unknown>;
    if (a.size !== other.size) return false;
    for (const [key, value] of a) if (!other.has(key) || !deepStrictEqual(value, other.get(key), seen)) return false;
    return true;
  }
  if (a instanceof Set) {
    const other = b as Set<unknown>;
    if (a.size !== other.size) return false;
    for (const value of a) {
      if (other.has(value)) continue;
      if (![...other].some((candidate) => deepStrictEqual(value, candidate, seen))) return false;
    }
    return true;
  }
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) =>
    Object.prototype.hasOwnProperty.call(b, key) &&
    deepStrictEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], seen),
  );
}

// node:assert's partialDeepStrictEqual: every key `expected` names matches, extra keys are allowed.
function partialMatch(actual: unknown, expected: unknown): boolean {
  if (typeof expected !== "object" || expected === null) return Object.is(actual, expected);
  if (typeof actual !== "object" || actual === null) return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    let from = 0;
    return expected.every((item) => {
      const at = actual.findIndex((candidate, index) => index >= from && partialMatch(candidate, item));
      if (at < 0) return false;
      from = at + 1;
      return true;
    });
  }
  return Object.keys(expected).every((key) =>
    partialMatch((actual as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key]),
  );
}

function matches(error: unknown, matcher: Matcher | undefined): boolean {
  if (matcher === undefined) return true;
  if (matcher instanceof RegExp) return matcher.test(error instanceof Error ? String(error) : String(error));
  if (typeof matcher === "function") {
    if (matcher.prototype !== undefined && (matcher === Error || matcher.prototype instanceof Error))
      return error instanceof (matcher as new () => unknown);
    return (matcher as (error: unknown) => boolean)(error) === true;
  }
  return Object.entries(matcher).every(([key, expected]) => {
    const actual = (error as Record<string, unknown>)?.[key];
    return expected instanceof RegExp && typeof actual === "string" ? expected.test(actual) : deepStrictEqual(actual, expected);
  });
}

function equal(actual: unknown, expected: unknown, message?: string | Error): void {
  if (!Object.is(actual, expected)) fail(message, `Expected values to be strictly equal:\n  actual:   ${show(actual)}\n  expected: ${show(expected)}`, actual, expected);
}

function notEqual(actual: unknown, expected: unknown, message?: string | Error): void {
  if (Object.is(actual, expected)) fail(message, `Expected "actual" to be strictly unequal to: ${show(expected)}`, actual, expected);
}

function deepEqual(actual: unknown, expected: unknown, message?: string | Error): void {
  if (!deepStrictEqual(actual, expected))
    fail(message, `Expected values to be strictly deep-equal:\n  actual:   ${show(actual)}\n  expected: ${show(expected)}`, actual, expected);
}

function notDeepEqual(actual: unknown, expected: unknown, message?: string | Error): void {
  if (deepStrictEqual(actual, expected)) fail(message, `Expected "actual" not to be strictly deep-equal to: ${show(expected)}`, actual, expected);
}

function partialDeepStrictEqual(actual: unknown, expected: unknown, message?: string | Error): void {
  if (!partialMatch(actual, expected))
    fail(message, `Expected values to be partially and strictly deep-equal:\n  actual:   ${show(actual)}\n  expected: ${show(expected)}`, actual, expected);
}

function ok(value: unknown, message?: string | Error): void {
  if (!value) fail(message, `The expression evaluated to a falsy value: ${show(value)}`, value, true);
}

function match(actual: string, pattern: RegExp, message?: string | Error): void {
  if (typeof actual !== "string" || !pattern.test(actual))
    fail(message, `The input did not match the regular expression ${pattern}. Input:\n  ${show(actual)}`, actual, pattern);
}

function doesNotMatch(actual: string, pattern: RegExp, message?: string | Error): void {
  if (typeof actual !== "string" || pattern.test(actual))
    fail(message, `The input was expected to not match the regular expression ${pattern}. Input:\n  ${show(actual)}`, actual, pattern);
}

const NOTHING_THROWN = Symbol("nothing thrown");

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return NOTHING_THROWN;
}

async function rejectionOf(promiseOrFn: Promise<unknown> | (() => Promise<unknown>)): Promise<unknown> {
  try {
    await (typeof promiseOrFn === "function" ? promiseOrFn() : promiseOrFn);
  } catch (error) {
    return error;
  }
  return NOTHING_THROWN;
}

function expectFailure(error: unknown, matcher: Matcher | string | undefined, message: string | undefined, what: string): void {
  if (typeof matcher === "string") [message, matcher] = [matcher, undefined];
  if (error === NOTHING_THROWN) fail(message, `Missing expected ${what}.`);
  if (!matches(error, matcher))
    fail(message, `The ${what} did not match ${show(matcher)}:\n  ${show(error)}`, error, matcher);
}

function throws(fn: () => unknown, matcher?: Matcher | string, message?: string): void {
  expectFailure(thrownBy(fn), matcher, message, "exception");
}

function doesNotThrow(fn: () => unknown, message?: string): void {
  const error = thrownBy(fn);
  if (error !== NOTHING_THROWN) fail(message, `Got unwanted exception: ${show(error)}`, error);
}

async function rejects(promiseOrFn: Promise<unknown> | (() => Promise<unknown>), matcher?: Matcher | string, message?: string): Promise<void> {
  expectFailure(await rejectionOf(promiseOrFn), matcher, message, "rejection");
}

async function doesNotReject(promiseOrFn: Promise<unknown> | (() => Promise<unknown>), message?: string): Promise<void> {
  const error = await rejectionOf(promiseOrFn);
  if (error !== NOTHING_THROWN) fail(message, `Got unwanted rejection: ${show(error)}`, error);
}

const assert = Object.assign((value: unknown, message?: string | Error) => ok(value, message), {
  AssertionError,
  equal,
  strictEqual: equal,
  notEqual,
  notStrictEqual: notEqual,
  deepEqual,
  deepStrictEqual: deepEqual,
  notDeepEqual,
  notDeepStrictEqual: notDeepEqual,
  partialDeepStrictEqual,
  ok,
  match,
  doesNotMatch,
  throws,
  doesNotThrow,
  rejects,
  doesNotReject,
  fail: (message?: string | Error): never => fail(message, "Failed"),
});

export default assert;
