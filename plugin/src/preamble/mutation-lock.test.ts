/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The mutation lock's logic that runs before any Figma call: the queue and its drain, the refusals
// at a verb's turn (a finished or cancelled run, a failed preparation), the settle-both of render's
// resource loads, and how a failing verb names its call. No `figma` exists here, so a passing test
// also proves its path made no Figma call: no node, no undo step. What the lock does to the canvas
// and the undo stack is pinned against Figma in mutation-lock.live.ts.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { enterMutatingVerb, mutationQueueIdle, SettledWithoutWriting } from "./mutation-lock.js";
import { FlcmError, asFlcmError, publicVerb } from "./flcm-error.js";
import { committedVerbCount } from "./verb-error.js";
import { settleBothOrFirstFailure } from "./verb-resources.js";
import { render } from "./structure.js";

// The host normally passes its FlcmHost as the eval-wrapper parameter __flcmHost; these tests run in
// global scope, so they install it on globalThis. Seeded COMPLETE, since FlcmHost has no optional
// members: the do-nothing answers, never cancelled, each helper overriding only what it tests.
const hostSlot = (): Record<string, unknown> => {
  const g = globalThis as Record<string, unknown>;
  if (!g.__flcmHost) {
    g.__flcmHost = { callStarted: () => 0, callSettled: () => {}, callServer: async () => ({}), runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) };
  }
  return g.__flcmHost as Record<string, unknown>;
};

const installCancelFlag = (check: () => boolean): void => {
  hostSlot().runCancellation = () => (check() ? "server" : null);
};

const installRunFinished = (finished: () => boolean): void => {
  hostSlot().isRunFinished = finished;
};

afterEach(() => {
  delete (globalThis as Record<string, unknown>).__flcmHost;
});

const noPrep = async (): Promise<void> => undefined;
const noGate = (): void => undefined;
// A verb whose outcome already holds keeps its place in the queue but never reaches the seal, so it
// exercises the queue with no Figma behind it.
const settledVerb = <T,>(prepare: () => Promise<T>): Promise<T> =>
  enterMutatingVerb<never, void, T>("edit", async () => new SettledWithoutWriting(await prepare()), noGate, () => () => undefined as never);

test("a sibling of a rejected verb is still outstanding until the queue drains", async () => {
  const landed: string[] = [];
  let caught: string | null = null;
  try {
    await Promise.all([
      enterMutatingVerb("edit", async () => { throw new Error("Input must be a valid number"); }, noGate, () => () => undefined),
      // Its slot was reserved synchronously, but its prepare suspends the way a real render's font
      // and image loads do, so it cannot possibly have landed when the batch rejects.
      settledVerb(async () => {
        await new Promise((r) => setTimeout(r, 5));
        landed.push("survivor");
      }),
    ]);
  } catch (err) {
    caught = (err as Error).message;
  }
  // A reply sent here would report a canvas still about to change.
  assert.match(caught!, /valid number/);
  assert.deepEqual(landed, []);
  assert.equal(await mutationQueueIdle(), 1);
  assert.deepEqual(landed, ["survivor"]);
  // Idle on an empty queue is immediate and counts nothing.
  assert.equal(await mutationQueueIdle(), 0);
});

test("a runtime whose run has already replied refuses to write, and says so as a finished run", async () => {
  installRunFinished(() => true);
  let ran = false;
  await assert.rejects(
    enterMutatingVerb("render", async () => { ran = true; }, noGate, () => { ran = true; return () => undefined; }),
    /already finished and replied/,
  );
  assert.equal(ran, false);
});

test("gate and apply are synchronous BY TYPE: an async one is a compile error, not a runtime surprise", () => {
  // Never invoked — this pins the SyncOnly<T> teeth via tsc (pnpm validate type-checks tests):
  // an async apply would return at its first await, letting the success commit run mid-writes;
  // an async gate would let the seal land on a decision not yet made.
  const rejectedByCompiler = () =>
    // @ts-expect-error — an async apply returns a Promise, never a result builder
    enterMutatingVerb("edit", noPrep, noGate, async () => () => 42);
  const asyncBuilderRejectedByCompiler = () =>
    // @ts-expect-error — T infers to Promise<number>, which SyncOnly resolves to never
    enterMutatingVerb("edit", noPrep, noGate, () => async () => 42);
  const gateRejectedByCompiler = () =>
    // @ts-expect-error — G infers to Promise<number>, which SyncOnly resolves to never
    enterMutatingVerb("edit", noPrep, async () => 42, () => () => 1);
  void rejectedByCompiler;
  void asyncBuilderRejectedByCompiler;
  void gateRejectedByCompiler;
});

test("a preparation reject leaves ZERO undo residue — no seal, no rollback, chain unpoisoned", async () => {
  const before = committedVerbCount();
  await assert.rejects(
    enterMutatingVerb(
      "edit",
      async () => {
        throw new Error("bad delta");
      },
      noGate,
      () => {
        throw new Error("apply must never run");
      },
    ),
    /bad delta/,
  );
  assert.equal(committedVerbCount(), before);
  assert.equal(await settledVerb(async () => "next"), "next");
});

test("a cancelled run is refused at the lock, before preparation or any undo call", async () => {
  installCancelFlag(() => true);
  let ran = false;
  await assert.rejects(
    enterMutatingVerb(
      "render",
      async () => {
        ran = true;
      },
      noGate,
      () => {
        ran = true;
        return () => undefined;
      },
    ),
    /the server cancelled this run/,
  );
  assert.equal(ran, false);
});

test("cancellation arriving DURING preparation refuses before the seal — no zombie apply", async () => {
  let cancelled = false;
  installCancelFlag(() => cancelled);
  let applied = false;
  await assert.rejects(
    enterMutatingVerb(
      "edit",
      async () => {
        // The font/image awaits are the run's long suspension points; this models a CANCEL
        // landing exactly there.
        await new Promise((r) => setTimeout(r, 5));
        cancelled = true;
      },
      noGate,
      () => {
        applied = true;
        return () => undefined;
      },
    ),
    /the server cancelled this run/,
  );
  assert.equal(applied, false);
});

test("render enters the lock: a cancelled run creates no node", async () => {
  installCancelFlag(() => true);
  await assert.rejects(render({ type: "FRAME", width: 10, height: 10 }), /the server cancelled this run/);
});

// The next three pin render's settle-both of its font and image loads: both get their rejection
// handler BEFORE either is awaited, the EARLIEST failure is the one reported, and a rejection
// reason of `undefined` still counts as failure. Each failure exits prepare, so the canvas and the
// undo stack stay untouched.

test("a font failure while images are still pending wins as the FIRST failure", async () => {
  const images = new Promise((_, reject) => setTimeout(() => reject(new Error("image late")), 20));
  // Reporting "image late" here would mean the font handler attached only after the image await
  // settled, the shape that also leaves an early font rejection transiently unhandled.
  await assert.rejects(settleBothOrFirstFailure(images, Promise.reject(new Error("font index down"))), /font index down/);
});

test("an image failure while fonts are still pending rejects only once the fonts settle", async () => {
  let fontsSettled = false;
  const fonts = new Promise((resolve) => setTimeout(() => { fontsSettled = true; resolve([]); }, 20));
  await assert.rejects(settleBothOrFirstFailure(Promise.reject(new Error("image blocked")), fonts), /image blocked/);
  // The verb holds its queue slot until the sibling load settles, so no later verb's load starts beside it.
  assert.equal(fontsSettled, true);
});

test("a resource load rejecting with `undefined` still fails prepare — never a sealed apply over missing bytes", async () => {
  // Figma's own loads can reject with nothing; the server channel can't (host.ts serverCall).
  const images = new Promise((resolve) => setTimeout(() => resolve({ "https://cdn.example.com/a.jpg": "AAAA" }), 20));
  await assert.rejects(settleBothOrFirstFailure(images, Promise.reject(undefined)), (err: unknown) => err === undefined);
  // Nothing to quote, but still a failure the agent can see, and Figma's.
  const error = asFlcmError(undefined);
  assert.equal(error.kind, "figma");
  assert.ok(error.reason.includes("without saying why"));
});

test("a failing verb names the call and says only what of itself was kept, and its stack points only at the caller", async () => {
  const edit = publicVerb("flcm.edit", () =>
    enterMutatingVerb("edit", async () => { throw new FlcmError("authoring", "must be a number from 0 to 1.", { path: "opacity" }); }, noGate, () => () => undefined));
  await assert.rejects(edit(), (err: unknown) => {
    assert(err instanceof FlcmError);
    assert.equal(err.call, "flcm.edit");
    assert.match(err.message, /^flcm\.edit: /);
    assert(err.message.endsWith("Nothing from this call was kept."));
    // flcm's own frames are cut; what's left is the line that called the verb.
    assert.match(err.stack ?? "", /mutation-lock\.test\.ts/);
    assert.doesNotMatch(err.stack ?? "", /preamble\/(?!mutation-lock\.test)[\w-]+\.ts/);
    return true;
  });
});
