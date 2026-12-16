/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { FlcmError } from "./flcm-error.js";
import { isPlainData } from "./plain-data.js";
import { finishWorkNow, finishWorkPaced, pausesDue, type PausableWork, type ThreadPacer } from "../thread-pacer.js";
import { measureSessionBytes, sessionValueBytes, SESSION_BUDGET_BYTES } from "../session-bytes.js";

const MOVED_IDS = Symbol.for("framelink.flcm.movedIds");
const WORKING_PAGE = Symbol.for("framelink.flcm.workingPage");

/** Thrown out of a copy into `last` the moment it would take the session past its budget. */
class OverSessionBudget extends Error {}

/** What a copy may still spend, counted as it goes (session-bytes.ts), and when it pauses. */
interface CopyBudget { left: number; pace: ThreadPacer | undefined }

// Each session's own `last` store, for the host (storeLast): only it may copy past the data traps. On
// the session, beside MOVED_IDS, since a session outlives the preamble evaluation that built it.
const STORE_LAST = Symbol.for("framelink.flcm.storeLast");
type LastStore = (value: unknown, pace: ThreadPacer | undefined) => PausableWork<boolean>;

/**
 * Session values own their data. Copying on ingress closes the alias loophole: an agent cannot
 * retain an input object, attach a request-bound function later, and smuggle it into the store.
 * These traps close over data machinery only, never a host, flcm instance or execution context.
 */
export function createSession(): Record<string, unknown> {
  const owned = new WeakSet<object>();
  const fail = (path: string): never => {
    throw new FlcmError(
      "authoring",
      "a session value must be plain data only: strings, finite numbers, booleans, null, undefined, arrays and plain objects. " +
        "Functions, live nodes, getters, symbols, class instances and cycles are refused; store ids and specs instead.",
      { path },
    );
  };

  function* copy(value: unknown, path: string, destination?: object, retainOwned = true, budget?: CopyBudget, ancestors = new Set<object>(), copies = new WeakMap<object, object>()): PausableWork<unknown> {
    if (budget) {
      budget.left -= sessionValueBytes(value, isPlainData(value) && copies.has(value));
      if (budget.left < 0) throw new OverSessionBudget();
      if (budget.pace?.due()) yield* pausesDue(budget.pace);
    }
    if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (!isPlainData(value) || value === destination || ancestors.has(value)) return fail(path);
    const previous = copies.get(value);
    if (previous) return previous;
    const target: unknown[] | Record<string, unknown> = Array.isArray(value) ? [] : {};
    const reuse = retainOwned && owned.has(value);
    const output = reuse ? value : protect(target, path);
    copies.set(value, output);
    ancestors.add(value);
    try {
      for (const key of Reflect.ownKeys(value)) {
        // Returning the session snapshots it as `last`; flcm's memory isn't the agent's data to copy.
        if ((key === MOVED_IDS || key === WORKING_PAGE || key === STORE_LAST) && value === session) continue;
        if (typeof key !== "string") return fail(path);
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        if (!("value" in descriptor)) return fail(`${path}.${key}`);
        if (Array.isArray(value) && key === "length") {
          target.length = descriptor.value;
          continue;
        }
        if (!descriptor.enumerable) return fail(`${path}.${key}`);
        const item = yield* copy(descriptor.value, `${path}.${key}`, destination, retainOwned, budget, ancestors, copies);
        if (!reuse) Object.defineProperty(target, key, { value: item, writable: true, enumerable: true, configurable: true });
      }
    } finally { ancestors.delete(value); }
    return output;
  }

  function protect(target: object, path: string): object {
    function admit(key: string, value: unknown): unknown {
      // last is a historical snapshot, including when the agent returns session itself.
      const snapshot = proxy === session && key === "last";
      return finishWorkNow(copy(value, `${path}.${key}`, snapshot ? undefined : proxy, !snapshot));
    }
    const proxy: object = new Proxy(target, {
      set(_target, key, value) {
        if (typeof key !== "string") return fail(path);
        const data = admit(key, value);
        // Define on the private target so assignment cannot invoke an inherited setter.
        if (Array.isArray(target) && key === "length") return Reflect.set(target, key, data);
        return Reflect.defineProperty(target, key, { value: data, writable: true, enumerable: true, configurable: true });
      },
      defineProperty(_target, key, descriptor) {
        if (typeof key !== "string" || !("value" in descriptor) || descriptor.get || descriptor.set) return fail(path);
        // Fixed descriptors could trap a request's last result or prevent ordinary array edits.
        if (descriptor.configurable !== true || descriptor.enumerable !== true || descriptor.writable !== true) return fail(`${path}.${key}`);
        return Reflect.defineProperty(target, key, { ...descriptor, value: admit(key, descriptor.value) });
      },
      setPrototypeOf() { return fail(path); },
      preventExtensions() { return fail(path); },
    });
    owned.add(proxy);
    return proxy;
  }

  const root = {};
  // flcm's own memory rides on the session's lifetime but outside the agent's data: under a symbol
  // key, which no data trap admits and egress and size never walk. Hidden, not sealed: scene-access
  // bounds what it follows, so an agent tampering with it only misleads its own session.
  Object.defineProperty(root, MOVED_IDS, { value: {} });
  Object.defineProperty(root, WORKING_PAGE, { value: {} });
  const session = protect(root, "session") as Record<string, unknown>;
  // The run's return, copied only while the session stays within its budget with it: the copy counts
  // as it goes and stops there, so a whole-page read is never copied whole to be thrown away.
  const storeLast: LastStore = function* (value, pace) {
    delete session.last;
    const rest = yield* measureSessionBytes(session, pace, SESSION_BUDGET_BYTES);
    const budget: CopyBudget = { left: SESSION_BUDGET_BYTES - rest - sessionValueBytes({ last: undefined }) + sessionValueBytes({}), pace };
    let last: unknown;
    try {
      last = yield* copy(value, "session.last", undefined, false, budget);
    } catch (error) {
      if (error instanceof OverSessionBudget) return false;
      throw error;
    }
    Reflect.defineProperty(root, "last", { value: last, writable: true, enumerable: true, configurable: true });
    return true;
  };
  Object.defineProperty(root, STORE_LAST, { value: storeLast });
  return session;
}

/**
 * Keep the run's return as `session.last`, pausing when `pace` asks. False, with `last` unset, when
 * it would take the session past its budget. A value that isn't plain data is refused as on any write.
 */
export function storeLast(session: Record<string, unknown>, value: unknown, pace: ThreadPacer): Promise<boolean> {
  return finishWorkPaced((session as Record<symbol, LastStore>)[STORE_LAST](value, pace));
}

/**
 * The ids flcm retired by moving slot content as a copy, each mapped to the copy's id, kept for the
 * session so a later call naming the old id still reaches the layer (scene-access.ts).
 */
export function movedIdsOf(session: Record<string, unknown>): Record<string, string> {
  return (session as Record<symbol, Record<string, string>>)[MOVED_IDS];
}

/** The page a session works on, once it has one (page.ts workingPage). Unset until the session first needs it. */
export interface WorkingPageRecord { page?: { id: string; name: string } }

export function workingPageOf(session: Record<string, unknown>): WorkingPageRecord {
  return (session as Record<symbol, WorkingPageRecord>)[WORKING_PAGE];
}
