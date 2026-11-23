/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { specNode } from "../../harness/spec-node.js";
// flcm.editMany — the atomic batch. What must not regress silently: the SET validates before any
// entry applies (a loop over `edit` can't do that, which is the whole reason this verb exists), a
// rejection names EVERY offender, the batch is one undo step, and cross-entry ordering is the
// applier's — a parent turned auto-layout settles before a child set to "fill", in either array
// order. The per-delta vocabulary is edit.test.ts's; only what the BATCH adds is asserted here.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { image } from "./value-sugar.js";
import { render, editMany } from "./runtime.js";
import { FlcmError } from "./flcm-error.js";

let figma = createFigmaMock();

beforeEach(() => {
  figma = createFigmaMock();
});

// A free-form card holding three keyed children — the shape a batch nudge is written against.
async function renderCard() {
  const out = await render({
    type: "FRAME",
    key: "card",
    width: 300,
    height: 200,
    children: [
      { type: "RECTANGLE", key: "a", width: 40, height: 40, fill: "#ff0000" },
      { type: "RECTANGLE", key: "b", width: 40, height: 40, fill: "#00ff00" },
      { type: "TEXT", text: "hello", key: "c" },
      { type: "TEXT", text: "world", key: "c2" },
    ],
  });
  const node = async (k: string) => figma.getNodeByIdAsync(specNode(out, k).id);
  return {
    out,
    card: await node("card"),
    a: await node("a"),
    b: await node("b"),
    c: await node("c"),
    c2: await node("c2"),
  };
}

test("a batch over three nodes applies in ONE call and ONE undo step, returning a handle per entry", async () => {
  const { a, b, c } = await renderCard();
  const undosBefore = figma.undoLog.length;
  const handles = await editMany([
    { id: a.id, fill: "#0000ff" },
    { id: b.id, opacity: 0.5 },
    { id: c.id, text: "goodbye" },
  ]);
  assert.deepEqual(a.fills[0].color, { r: 0, g: 0, b: 1 });
  assert.equal(b.opacity, 0.5);
  assert.equal(c.characters, "goodbye");
  // Entry order, not apply order — the handles line up with the array the agent wrote.
  assert.deepEqual(
    handles.map((h) => h.key),
    ["a", "b", "c"],
  );
  // One verb, one boundary: the entry seal plus the success commit, exactly as a single edit.
  assert.deepEqual(figma.undoLog.slice(undosBefore), ["commit", "commit"]);
});

test("one invalid delta mutates NOTHING, and the error names every failing entry by index", async () => {
  const { a, b, c, c2 } = await renderCard();
  const logBefore = [...figma.undoLog];
  await assert.rejects(
    editMany([
      { id: a.id, fill: "#0000ff" },
      { id: b.id, colour: "#0000ff" } as never,
      { id: c.id, wat: 1 } as never,
    ]),
    (err: Error) => {
      assert.match(err.message, /2 of 3 entries were rejected/);
      assert.match(err.message, /\[1\].*unknown prop "colour"/s);
      assert.match(err.message, /\[2\].*unknown prop "wat"/s);
      return true;
    },
  );
  // Per-TYPE legality aggregates the same way, a stage later (it needs the resolved nodes).
  await assert.rejects(
    editMany([
      { id: a.id, fill: "#0000ff" },
      { id: c.id, borderRadius: 4 },
      { id: c2.id, clip: true },
    ]),
    (err: Error) => {
      assert.match(err.message, /2 of 3 entries were rejected/);
      assert.match(err.message, /\n {2}\[1\] TEXT "Text" \(id "[^"]+"\): a TEXT doesn't take the prop "borderRadius"; drop it\. Every prop a TEXT takes/);
      assert.match(err.message, /\n {2}\[2\] TEXT "Text" \(id "[^"]+"\): a TEXT doesn't take the prop "clip"; drop it\. Every prop a TEXT takes/);
      return true;
    },
  );
  // Unresolvable ids aggregate the same way, from the stage before that.
  await assert.rejects(
    editMany([
      { id: "ghost", opacity: 0.5 },
      { id: a.id, opacity: 0.5 },
      { id: "phantom", opacity: 0.5 },
    ]),
    (err: Error) => {
      assert.match(err.message, /2 of 3 entries were rejected/);
      assert.match(err.message, /\[0\].*"ghost"/s);
      assert.match(err.message, /\[2\].*"phantom"/s);
      return true;
    },
  );
  // The valid entry beside the bad one never landed: the set is atomic, not each entry.
  assert.deepEqual(a.fills[0].color, { r: 1, g: 0, b: 0 });
  assert.equal(b.opacity, 1);
  assert.deepEqual(figma.undoLog, logBefore); // rejected before the seal: no rollback
});

test("a parent turned auto-layout and a child set to fill succeed in EITHER array order", async () => {
  // A rect and a TEXT: only TEXT reaches a gate that reads PARENT facts, so a rect alone would
  // pass this test while the whole cross-entry validation class was broken.
  for (const child of ["a", "c"]) {
    for (const parentFirst of [true, false]) {
      figma = createFigmaMock();
      const nodes = await renderCard();
      const entries = [
        { id: nodes.card.id, layout: { mode: "row" as const, gap: 8 } },
        { id: (nodes as Record<string, any>)[child].id, height: "fill" as const },
      ];
      await editMany(parentFirst ? entries : [entries[1], entries[0]]);
      assert.equal(nodes.card.layoutMode, "HORIZONTAL");
      // The child's fill resolved against a parent that was already a row — the flow mark, not the
      // free-form cover path it would have taken had the entries applied in array order.
      assert.equal((nodes as Record<string, any>)[child].layoutAlign, "STRETCH");
    }
  }
});

// The other half of "order doesn't matter": the gates must answer from the canvas the batch is
// CREATING, in both directions. Refusing a legal batch is the visible failure; accepting an
// illegal one is the dangerous one, because these two rules exist precisely where Figma does not
// throw — it stores the mark and silently never honors it.
test("cross-entry layout legality is judged against the batch's own end state, not the pre-batch canvas", async () => {
  // (a) legal, and must not be refused: the parent gains a bounded width in the same batch that
  // gives its child a percent, so the hug-cycle the gate guards can never form.
  {
    const { card, a } = await renderCard();
    await editMany([
      { id: card.id, layout: { mode: "row" }, width: "hug" },
      { id: a.id, opacity: 0.5 },
    ]);
    assert.equal(card.layoutSizingHorizontal, "HUG");
    await editMany([
      { id: card.id, width: 400 },
      { id: a.id, width: "50%" },
    ]);
    assert.equal(a.width, 200);
  }
  // (b) illegal, and must be refused loud: the batch turns the parent free-form, so the TEXT's
  // height fill has no flow to fill and would silently not stick.
  {
    figma = createFigmaMock();
    const { card, c } = await renderCard();
    await editMany([
      { id: card.id, layout: { mode: "row" } },
      { id: c.id, height: "fill" },
    ]);
    assert.equal(c.layoutAlign, "STRETCH");
    await assert.rejects(
      editMany([
        { id: card.id, layout: { mode: "none" } },
        { id: c.id, height: "fill" },
      ]),
      /a TEXT can only fill its height as an in-flow child of an auto-layout parent/,
    );
  }
  // (c) illegal, and must be refused loud: the batch makes the parent hug the axis its child is
  // sizing by percent — the cycle assertPercentResolvable exists to name.
  {
    figma = createFigmaMock();
    const { card, a } = await renderCard();
    await editMany([{ id: card.id, layout: { mode: "row" }, width: 400 }]);
    await assert.rejects(
      editMany([
        { id: card.id, width: "hug" },
        { id: a.id, width: "50%" },
      ]),
      /is a cycle/,
    );
    assert.equal(a.width, 40); // nothing applied
  }
  // (d) a free-form frame turned into a row or column keeps its fixed size on every axis the delta
  // leaves unnamed (fig-183), so a sibling entry's percent resolves against that size, in BOTH
  // directions: the projection must not read a raw axis mode Figma leaves behind as a hug.
  for (const [mode, dim] of [["row", "width"], ["column", "height"]] as const) {
    figma = createFigmaMock();
    const { card, a } = await renderCard();
    await editMany([
      { id: card.id, layout: { mode } },
      { id: a.id, [dim]: "50%" },
    ]);
    assert.deepEqual([card.width, card.height], [300, 200]);
    assert.equal(a[dim], dim === "width" ? 150 : 100);
  }
  // (e) two levels: a parent filled by its GRANDparent, in a batch that re-aims the grandparent's
  // flow. The flip carries the parent's fill onto the new axes, so it never falls back to a hug and
  // the child's percent is no cycle.
  {
    figma = createFigmaMock();
    const out = await render({
      type: "FRAME",
      key: "outer",
      layout: { mode: "row" },
      width: 500,
      height: 300,
      children: [
        {
          type: "FRAME",
          key: "panel",
          layout: { mode: "row" },
          width: "fill",
          height: "fill",
          children: [{ type: "RECTANGLE", key: "kid", width: 40, height: 40 }],
        },
      ],
    });
    const [panel, kid] = await Promise.all(["panel", "kid"].map((k) => figma.getNodeByIdAsync(specNode(out, k).id)));
    const [outerId, panelId, kidId] = ["outer", "panel", "kid"].map((k) => specNode(out, k).id);
    await editMany([
      { id: outerId, layout: { mode: "column" } },
      { id: panelId, layout: { mode: "column" } },
      { id: kidId, width: "50%" },
    ]);
    assert.deepEqual([panel.layoutSizingHorizontal, panel.layoutSizingVertical], ["FILL", "FILL"]);
    assert.equal(kid.width, 250);
    // A non-stretch alignItems in the grandparent's delta clears that cross fill, and the panel
    // (whose own row runs along it) falls back to hugging: now the percent IS a cycle.
    await editMany([{ id: outerId, layout: { mode: "row" } }, { id: panelId, layout: { mode: "row" } }]);
    await assert.rejects(
      editMany([
        { id: outerId, layout: { mode: "column", alignItems: "center" } },
        { id: kidId, width: "50%" },
      ]),
      /is a cycle/,
    );
    await editMany([{ id: outerId, layout: { mode: "column", alignItems: "center" } }]);
    assert.equal(panel.layoutSizingHorizontal, "HUG"); // what the projection predicted
  }
});

test("every MEASUREMENT waits for every write: a percent position resolves against the size its parent ends at", async () => {
  const out = await render({
    type: "FRAME",
    key: "panel",
    layout: { mode: "row" },
    width: "hug",
    height: "hug",
    children: [
      { type: "TEXT", text: "x", key: "label" },
      { type: "RECTANGLE", key: "dot", width: 10, height: 10, left: 0, top: 0 },
    ],
  });
  const panel = await figma.getNodeByIdAsync(out.id);
  const dot = await figma.getNodeByIdAsync(specNode(out, "dot").id);
  // The panel HUGS, so the other entry's content change resizes it — and the percent is measured
  // against that size. Applied in entry order with no deferred measure pass, the percent resolves
  // against the pre-growth width and the dot lands short of the middle, with no error.
  await editMany([
    { id: dot.id, left: "50%" },
    { id: specNode(out, "label").id, text: "this is a much longer label" },
  ]);
  assert.ok(panel.width > 100, "the sibling edit grew the hugging panel");
  assert.equal(dot.x, panel.width / 2);
});

test("a refusal names the identity the node had BEFORE the batch's first write, not after its rename", async () => {
  const { a } = await renderCard();
  const out = await render({
    type: "FRAME",
    key: "shell",
    width: 300,
    height: 300,
    children: [{ type: "FRAME", key: "host", width: 10, height: 10, children: [] }],
  });
  const host = await figma.getNodeByIdAsync(specNode(out, "host").id);
  // The rename lands in the write pass; the refusal comes from the position pass after it. The
  // error must still point at the node the agent named, because the rollback erases the new name.
  Object.defineProperty(host, "x", {
    set: () => {
      throw new Error("in set_x: Cannot write to node");
    },
    get: () => 0,
    configurable: true,
  });
  await assert.rejects(
    editMany([
      { id: a.id, opacity: 0.5 },
      { id: host.id, name: "Renamed", left: "50%" },
    ]),
    (err: FlcmError) => {
      assert.deepEqual(err.node, { type: "FRAME", name: "Frame", id: host.id });
      assert.match(err.message, /^flcm\.editMany: FRAME "Frame" \(id "[^"]+"\) at \[1\]: Figma refused/);
      assert.doesNotMatch(err.message, /Renamed/); // the name the rollback is about to erase
      return true;
    },
  );
});

test("a node deleted during the resource round trip refuses the whole batch — no write to a detached node", async () => {
  const { a, b } = await renderCard();
  const logBefore = [...figma.undoLog];
  // The image fetch is the batch's suspension point; standing in for the user, the channel deletes
  // one entry's target before handing the bytes back. Figma keeps accepting writes to a removed
  // node, so nothing downstream would notice — it would just paint an object off the canvas.
  const g = globalThis as { __flcmHost?: unknown };
  g.__flcmHost = { callStarted: () => 0, callSettled: () => {}, callServer: async (_capability: string, urls: string[]) => {
      a.remove();
      return Object.fromEntries(urls.map((u) => [u, Buffer.from("bytes").toString("base64")]));
    },
    runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
  try {
    await assert.rejects(
      editMany([
        { id: a.id, fill: image("https://cdn.example.com/a.jpg") },
        { id: b.id, opacity: 0.5 },
      ]),
      (err: unknown) => {
        assert.ok(err instanceof FlcmError);
        assert.equal(err.kind, "concurrent-edit");
        // The entry line names its entry once, not the batch's call again.
        assert.match(err.message, /\n {2}\[0\] RECTANGLE "[^"]*" \(id "[^"]+"\): the file was edited in Figma while this call ran \(it was deleted\)/);
        return true;
      },
    );
  } finally {
    delete g.__flcmHost;
  }
  assert.equal(b.opacity, 1); // the surviving entry never landed either — the set is atomic
  assert.deepEqual(figma.undoLog, logBefore);
});

test("failures from DIFFERENT stages report together — the batch is one round trip, including its rejection", async () => {
  const { a, b, c } = await renderCard();
  await assert.rejects(
    editMany([
      { id: a.id, colour: "#fff" } as never, // document-blind: unknown word
      { id: "ghost", opacity: 0.5 }, // resolve: no such node
      { id: c.id, borderRadius: 4 }, // compile: not a TEXT word
      { id: b.id, opacity: 0.5 }, // fine
    ]),
    (err: Error) => {
      assert.match(err.message, /3 of 4 entries were rejected/);
      assert.match(err.message, /\[0\].*unknown prop "colour"/s);
      assert.match(err.message, /\[1\].*"ghost"/s);
      assert.match(err.message, /\n {2}\[2\] TEXT .*: a TEXT doesn't take the prop "borderRadius"; drop it/);
      return true;
    },
  );
});

test("two entries naming the same node reject as ambiguous — never last-wins", async () => {
  const { a } = await renderCard();
  await assert.rejects(
    editMany([
      { id: a.id, opacity: 0.5 },
      { id: a.id, opacity: 0.9 },
    ]),
    /\n {2}\[1\] RECTANGLE "[^"]*" \(id "[^"]+"\): entry \[0\] edits this layer too/,
  );
  assert.equal(a.opacity, 1);
});

test("the batch shape itself fails loud: not an array, empty, a non-entry item, no id, an empty delta, an unknown word", async () => {
  const { a } = await renderCard();
  await assert.rejects(editMany({ a: { opacity: 1 } } as never), /the first argument is an array/);
  await assert.rejects(editMany([]), /entries array is empty/);
  await assert.rejects(editMany(["a"] as never), /each entry is an object/);
  await assert.rejects(editMany([{ opacity: 1 }] as never), /an entry needs an `id`/);
  await assert.rejects(editMany([{ id: a.id }]), /changes object is empty/);
  await assert.rejects(editMany([{ id: a.id, opacity: 1, when: 1 }] as never), /unknown prop "when"/);
});

// The one near-miss worth naming: every other verb takes a positional target, so an agent reaching
// for a batch reaches for `target` — and "unknown prop" would say nothing about where the node goes.
test("an entry spelled with `target` is refused by name, pointing at `id`", async () => {
  const { a } = await renderCard();
  await assert.rejects(
    editMany([{ target: a.id, changes: { opacity: 0.5 } }] as never),
    /names its node with `id`, not `target`/,
  );
  assert.equal(a.opacity, 1);
});

// A batch is usually one generated list, so its mistake is usually one mistake repeated.
test("entries that fail the same way report as one counted, indexed line", async () => {
  const { a, b, c } = await renderCard();
  await assert.rejects(
    editMany([
      { id: a.id, colour: "#fff" },
      { id: b.id, opacity: 0.5 },
      { id: c.id, colour: "#fff" },
    ] as never),
    (err: Error) => {
      assert.match(err.message, /2 of 3 entries were rejected/);
      assert.match(err.message, /\n {2}2 entries \(0, 2\): .*unknown prop "colour"/);
      return true;
    },
  );
});

// What this proves is the BOUNDARY, not the revert: the mock records commit/undo calls without
// replaying them, so "entry 0's fill is gone" is Figma's job and only a live run can confirm it
// (it's on the plan's live checklist). What's checkable here is that the batch's writes are sealed
// as ONE step and that one step is popped — a per-entry boundary would leave entry 0's commit
// stranded outside the undo.
test("a mid-apply Figma refusal seals the WHOLE batch as one step, pops it, and names the failing entry", async () => {
  const { a, b } = await renderCard();
  // Stand in for a Figma refusal on the second entry's write, after the first has landed.
  const refuse = () => {
    throw new Error("in set_opacity: Cannot write to node");
  };
  Object.defineProperty(b, "opacity", { set: refuse, get: () => 1, configurable: true });
  await assert.rejects(
    editMany([
      { id: a.id, fill: "#0000ff" },
      { id: b.id, opacity: 0.5 },
    ]),
    (err: FlcmError) => err.kind === "figma" && err.node?.id === b.id && /^flcm\.editMany: RECTANGLE .* at \[1\]: Figma refused a change to this layer/.test(err.message),
  );
  // commit-then-undo: the batch's own writes are sealed and popped as one step (invariant 2).
  assert.deepEqual(figma.undoLog.slice(-3), ["commit", "commit", "trigger"]);
});
