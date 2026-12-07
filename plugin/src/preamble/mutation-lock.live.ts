/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The mutation lock against Figma (plan invariant 4): whole verbs serialize, preparation included,
// so a queued verb reads the canvas AFTER the running verb's writes; a verb that reaches the seal
// stamps its undo step; a failed apply pops exactly that step; a cancel mid-apply refuses the next
// verb. The stamp (root plugin data) is the observable trace of each undo step. The undo call
// SEQUENCE itself is grounded by scripts/probes/commit-undo.ts. The refusals before any Figma call
// are pinned in mutation-lock.test.ts.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { enterMutatingVerb, retargetReplacedNode } from "./mutation-lock.js";
import { recordObligations, type Obligation } from "./obligation.js";
import { FlcmError } from "./flcm-error.js";
import { committedVerbCount } from "./verb-error.js";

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

afterEach(() => {
  delete (globalThis as Record<string, unknown>).__flcmHost;
});

const noPrep = async (): Promise<void> => undefined;
// The pass-through gate: these tests pin the scaffold, and a gate that decides nothing is the
// shape every non-document verb has.
const noGate = (): void => undefined;

const stamp = (): string => figma.root.getPluginData("flcm/undo-step");

test("verbs serialize WHOLE: a queued verb's preparation never starts before the running one finishes", async () => {
  const events: string[] = [];
  const slow = enterMutatingVerb(
    "render",
    async () => {
      events.push("a:prepare");
      await new Promise((r) => setTimeout(r, 20));
    },
    () => {
      events.push("a:gate");
    },
    () => {
      events.push("a:apply");
      return () => undefined;
    },
  );
  const queued = enterMutatingVerb(
    "render",
    async () => {
      events.push("b:prepare");
    },
    () => {
      events.push("b:gate");
    },
    () => {
      events.push("b:apply");
      return () => undefined;
    },
  );
  await Promise.all([slow, queued]);
  // b:prepare after a:apply is the serialization guarantee: a queued verb's prepare resolves its
  // targets and loads its resources against the canvas as the running verb leaves it.
  assert.deepEqual(events, ["a:prepare", "a:gate", "a:apply", "b:prepare", "b:gate", "b:apply"]);
});

test("a successful verb is one sealed step: entry seal, then success commit — no trigger", async () => {
  const before = committedVerbCount();
  const unstamped = stamp();
  assert.equal(await enterMutatingVerb("edit", noPrep, noGate, () => () => 42), 42);
  // A trigger would have popped the step's first write, the stamp.
  assert.notEqual(stamp(), unstamped);
  assert.equal(committedVerbCount(), before + 1);
});

test("every sealed step carries the stamp write", async () => {
  const first = stamp();
  await enterMutatingVerb("edit", noPrep, noGate, () => () => 1);
  const second = stamp();
  assert.notEqual(second, first);
  await enterMutatingVerb("edit", noPrep, noGate, () => () => 2);
  assert.notEqual(stamp(), second);
});

test("a GATE refusal is a prepare refusal's twin: zero undo calls, no stamp, apply never runs", async () => {
  const before = committedVerbCount();
  const unstamped = stamp();
  await assert.rejects(
    enterMutatingVerb(
      "edit",
      noPrep,
      () => {
        throw new Error("the parent is free-form now");
      },
      () => {
        throw new Error("apply must never run");
      },
    ),
    /free-form now/,
  );
  // The gate runs BEFORE the seal: a refusal there must not mint a step, and must not stamp —
  // a stamped-but-empty step would be exactly the residue the phase rule exists to prevent.
  assert.equal(stamp(), unstamped);
  assert.equal(committedVerbCount(), before);
  assert.equal(await enterMutatingVerb("edit", noPrep, noGate, () => () => "next"), "next");
});

test("a failed APPLY seals its partial writes and pops exactly that step (commit-then-undo)", async () => {
  const before = committedVerbCount();
  const unstamped = stamp();
  await assert.rejects(
    enterMutatingVerb("edit", noPrep, noGate, () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  // The stamp is the step's first write, so it reverts only when the pop took this call's step.
  assert.equal(stamp(), unstamped);
  // A rolled-back verb never counts as committed — the pointer error reports only verbs that stand.
  assert.equal(committedVerbCount(), before);
  // And the chain isn't poisoned: the next verb runs.
  assert.equal(await enterMutatingVerb("edit", noPrep, noGate, () => () => "next"), "next");
});

// The lock-level half of the finalizer contract; the verbs' own obligations are pinned through them.
const opacityObligation = (node: SceneNode, literal: number): Obligation => ({
  kind: "opacity", request: { literal }, target: { node }, source: { subject: "flcm.edit", path: "opacity" },
  writePoint: "appearance", carries: [{ prop: "opacity" }], writability: "writable", concessions: [],
});

test("a word that didn't land fails before the style links are awaited, so nothing can join the step it rolls back", async () => {
  const node = figma.createRectangle();
  figma.currentPage.appendChild(node);
  await enterMutatingVerb("edit", noPrep, noGate, () => { node.name = "Kept"; return () => undefined; });
  let built = false;
  await assert.rejects(
    enterMutatingVerb("edit", noPrep, () => recordObligations([opacityObligation(node, 0.5)]), (_gated, span) => {
      node.opacity = 0.5;
      // No such style: a link tried before the finalizer would fail as Figma refusing to link it.
      span.styleLinks.push({ node, slot: "fill", styleId: "S:brand", styleName: "Brand" });
      // A later write in the same call undoes the word.
      node.opacity = 0.2;
      return () => { built = true; return "handle"; };
    }),
    // Nothing explains the miss but flcm's own write order, so it is flcm's bug.
    (err: unknown) => err instanceof FlcmError && err.kind === "internal" && /didn't come out as written.*opacity: asked 0\.5, ended 0\.2/s.test(err.message),
  );
  assert.equal(built, false);
  // The earlier verb's step is sealed before this one's; the pop takes only this call's writes.
  assert.equal(node.opacity, 1);
  assert.equal(node.name, "Kept");
});

test("an obligation follows a node the call replaced, as every per-call accumulator does", async () => {
  const frame = figma.createFrame();
  figma.currentPage.appendChild(frame);
  const result = await enterMutatingVerb("component", noPrep, () => recordObligations([opacityObligation(frame, 0.5)]), (_gated, span) => {
    frame.opacity = 0.5;
    const comp = figma.createComponentFromNode(frame);
    retargetReplacedNode(span, frame, comp);
    return () => comp.opacity;
  });
  assert.equal(result, 0.5);
});

test("cancellation arriving mid-apply lets it finish but refuses the queued next verb", async () => {
  let cancelled = false;
  installCancelFlag(() => cancelled);
  // apply is synchronous by type (the sealed span cannot suspend), so "mid-apply" is a flag set
  // inside it: the running verb completes and commits, the queued one is refused at its turn.
  const first = enterMutatingVerb("render", noPrep, noGate, () => {
    cancelled = true;
    return () => "done";
  });
  const second = enterMutatingVerb("render", noPrep, noGate, () => () => "ran");
  assert.equal(await first, "done");
  await assert.rejects(second, /the server cancelled this run/);
});
