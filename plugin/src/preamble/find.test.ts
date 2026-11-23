/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { specNode } from "../../harness/spec-node.js";
// flcm.find / findOne / selection — the locate verbs return SlimHandles: the identity core plus a cheap
// layout world-model, a sparse projection of the same canonical shape `get` emits. These pin the live-path
// plumbing (query filter → per-hit read → slim projection) over the figma mock; the shape's parity with
// `get` is pinned by the REST↔scene harness and get.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { find, findOne, get, selection } from "./read.js";
import { render } from "./structure.js";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./warnings.js";
import { FlcmError } from "./flcm-error.js";
import * as flcm from "./runtime.js";

test("find returns matching nodes as slim handles with in-context sizing intent", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "card",
    width: 200,
    height: 100,
    layout: { mode: "row", gap: 8, padding: 12 },
    children: [
      { type: "RECTANGLE", key: "chip", width: 40, height: 40 },
      { type: "TEXT", text: "hi", key: "label" },
    ],
  });

  const rects = await find({ type: "RECTANGLE" });
  assert.equal(rects.length, 1);
  const chip = rects[0];
  assert.equal(chip.type, "RECTANGLE");
  assert.equal(chip.key, "chip");
  // Authored-fixed axis → a real px number, NOT a misleading computed size.
  assert.equal(chip.width, 40);
  assert.equal(chip.height, 40);
  // A leaf in auto-layout flow: no layout mode, no out-of-flow position.
  assert.equal(chip.layout, undefined);
  assert.equal(chip.position, undefined);

  const texts = await find({ type: "TEXT" });
  // A hugging text reports sizing INTENT, never a fabricated px width.
  assert.equal(texts[0].width, "hug");
  assert.equal(texts[0].text, "hi");
});

test("find surfaces container mode + childCount, and out-of-flow position/left/top", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "card",
    width: 200,
    height: 120,
    layout: { mode: "column", gap: 8 },
    children: [{ type: "RECTANGLE", key: "floaty", left: 5, top: 7, width: 10, height: 10 }],
  });

  const [card] = await find({ key: "card" });
  assert.deepEqual(card.layout, { mode: "column" });
  assert.equal(card.childCount, 1);

  const [floaty] = await find({ key: "floaty" });
  assert.equal(floaty.position, "absolute");
  assert.equal(floaty.left, 5);
  assert.equal(floaty.top, 7);
});

test("find AND-combines facets; name is a case-insensitive substring", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "root",
    name: "Root",
    children: [
      { type: "FRAME", name: "Primary Button", width: 80, height: 30 },
      { type: "FRAME", name: "Secondary Button", width: 80, height: 30 },
      { type: "TEXT", text: "Button label", name: "Label" },
    ],
  });

  const buttons = await find({ type: "FRAME", name: "button" });
  assert.deepEqual(buttons.map((h) => h.name).sort(), ["Primary Button", "Secondary Button"]);
});

test("find returns empty for no match; an unknown query key fails loud", async () => {
  createFigmaMock();
  await render({ type: "FRAME", key: "root", children: [{ type: "RECTANGLE", key: "card" }] });

  assert.deepEqual(await find({ type: "ELLIPSE" }), []);
  // A typo'd facet must not silently match everything (ADR-0003 fail-loud).
  await assert.rejects(find({ tpye: "FRAME" } as never), /unknown query key.*"tpye"/s);
  // A REAL filter that simply isn't a query facet must not read as "flcm can't filter on that" — the
  // refusal always names the predicate, so the agent's next call is the one that works.
  await assert.rejects(
    find({ depth: 2 } as never),
    /Filter text, componentId or any other read field in the predicate, find's second argument\./,
  );
});

test("findOne returns the single hit, and throws naming the count on 0 or >1", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "root",
    children: [
      { type: "RECTANGLE", key: "only", width: 10, height: 10 },
      { type: "RECTANGLE", name: "dup" },
      { type: "RECTANGLE", name: "dup" },
    ],
  });

  const one = await findOne({ key: "only" });
  assert.equal(one.key, "only");

  await assert.rejects(findOne({ key: "ghost" }), /expected exactly one match.*found 0/s);
  await assert.rejects(findOne({ type: "RECTANGLE" }), /expected exactly one match.*found 3/s);
});

test("selection returns the current selection as slim handles; empty when nothing is selected", async () => {
  const figma = createFigmaMock();
  const out = await render({
    type: "FRAME",
    key: "card",
    width: 100,
    height: 100,
    layout: { mode: "column" },
    children: [{ type: "RECTANGLE", key: "chip", width: 20, height: 20 }],
  });

  assert.deepEqual(await selection(), []);

  const chipNode = await figma.getNodeByIdAsync(specNode(out, "chip").id);
  figma.currentPage.selection = [chipNode];
  const sel = await selection();
  assert.equal(sel.length, 1);
  assert.equal(sel[0].key, "chip");
  assert.equal(sel[0].width, 20);
});

test("find includes hidden nodes and descendants of hidden ancestors", async () => {
  const figma = createFigmaMock();
  const out = await render({
    type: "FRAME",
    key: "wrap",
    width: 100,
    height: 100,
    layout: { mode: "column" },
    children: [
      { type: "RECTANGLE", key: "shown", width: 10, height: 10 },
      { type: "RECTANGLE", key: "gone", width: 10, height: 10 },
    ],
  });
  (await figma.getNodeByIdAsync(specNode(out, "gone").id)).visible = false;

  const rects = await find({ type: "RECTANGLE" });
  assert.deepEqual(
    rects.map((h) => h.key),
    ["shown", "gone"],
  );
  // A hit whose ancestor is hidden is also unrendered.
  (await figma.getNodeByIdAsync(specNode(out, "wrap").id)).visible = false;
  assert.equal((await find({ type: "RECTANGLE" })).length, 2);
});

test("find with a predicate keeps only nodes it accepts, against inline styling values", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "wrap",
    width: 200,
    height: 100,
    layout: { mode: "row", gap: 8 },
    children: [
      { type: "RECTANGLE", key: "white", width: 40, height: 40, fill: "#ffffff" },
      { type: "RECTANGLE", key: "black", width: 40, height: 40, fill: "#000000" },
    ],
  });

  // The predicate reads the EXPANDED read shape — a fill is an inline hex value, not a "fill_…" ref.
  const whites = await find({ type: "RECTANGLE" }, (n) => n.fill === "#FFFFFF");
  assert.deepEqual(
    whites.map((h) => h.key),
    ["white"],
  );
  // Matches still come back as SlimHandles (find's contract holds) — identity + layout world-model.
  assert.equal(whites[0].type, "RECTANGLE");
  assert.equal(whites[0].width, 40);
});

// An async predicate returns a Promise, which is always truthy; find must judge what it resolves to.
test("an async predicate filters by what it resolves to, and can call flcm per candidate", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "wrap",
    width: 200,
    height: 100,
    layout: { mode: "row", gap: 8 },
    children: [
      { type: "RECTANGLE", key: "white", width: 40, height: 40, fill: "#ffffff" },
      { type: "RECTANGLE", key: "black", width: 40, height: 40, fill: "#000000" },
    ],
  });

  const whites = await find({ type: "RECTANGLE" }, async (n) => (await get(n.id)).node.fill === "#FFFFFF");
  assert.deepEqual(
    whites.map((h) => h.key),
    ["white"],
  );
});

test("a predicate-only find (no query facets) materializes every rendered candidate", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "wrap",
    width: 100,
    height: 100,
    layout: { mode: "column" },
    fill: "#112233",
    children: [
      { type: "RECTANGLE", key: "opaque", width: 10, height: 10 },
      { type: "RECTANGLE", key: "faded", width: 10, height: 10, opacity: 0.5 },
    ],
  });

  const faded = await find({}, (n) => n.opacity !== undefined && n.opacity < 1);
  assert.deepEqual(
    faded.map((h) => h.key),
    ["faded"],
  );
});

test("query pre-filter narrows what the predicate sees (hybrid filter)", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "wrap",
    width: 200,
    height: 100,
    layout: { mode: "row", gap: 8 },
    children: [
      { type: "FRAME", key: "panel", width: 40, height: 40, fill: "#ffffff" },
      { type: "RECTANGLE", key: "chip", width: 40, height: 40, fill: "#ffffff" },
    ],
  });

  // Same fill predicate, but the query facet restricts candidates to FRAMEs — the rect is never tested.
  const whiteFrames = await find({ type: "FRAME" }, (n) => n.fill === "#FFFFFF");
  assert.deepEqual(
    whiteFrames.map((h) => h.key),
    ["panel"],
  );
});

test("findOne threads the predicate and keeps its cardinality guard", async () => {
  createFigmaMock();
  await render({
    type: "FRAME",
    key: "wrap",
    width: 200,
    height: 100,
    layout: { mode: "row", gap: 8 },
    children: [
      { type: "RECTANGLE", key: "white", width: 40, height: 40, fill: "#ffffff" },
      { type: "RECTANGLE", key: "black", width: 40, height: 40, fill: "#000000" },
    ],
  });

  const one = await findOne({ type: "RECTANGLE" }, (n) => n.fill === "#FFFFFF");
  assert.equal(one.key, "white");
  // No white ellipse → 0 matches → the count-naming throw still fires.
  await assert.rejects(
    findOne({ type: "ELLIPSE" }, (n) => n.fill === "#FFFFFF"),
    /expected exactly one match.*found 0/s,
  );
});

test("a predicate-only find fails loud past the predicate cap, naming it", async () => {
  const figma = createFigmaMock();
  // Exercise the actual indexed acquisition boundary with a large candidate set.
  for (let i = 0; i < 5001; i++) figma.currentPage.appendChild(figma.createRectangle());

  await assert.rejects(
    find({}, () => true),
    /matched 5001 nodes.*at most 5000.*Narrow the query/s,
  );
});

// Figma can list a node it cannot read: moving inherited slot content out of its instance leaves one
// that renders while its getters throw "does not exist". One such node must not fail a page search
// or hide its siblings, even though Figma's indexed search disagrees with the child list about it.
test("find skips nodes Figma lists but cannot read, and names them in a warning", async () => {
  createFigmaMock();
  warnings.discardFrom(EMPTY_WARNING_CHECKPOINT);
  const built = await render({
    type: "FRAME",
    children: [
      { type: "RECTANGLE", key: "healthy", width: 10, height: 10 },
      { type: "RECTANGLE", key: "zombie", width: 10, height: 10 },
    ],
  });
  const zombieSpec = built.children![1];
  const zombie = await figma.getNodeByIdAsync(zombieSpec.id);
  Object.defineProperty(zombie, "name", { get() { throw new Error("in get_name: The node does not exist"); } });
  const frame: any = await figma.getNodeByIdAsync(built.id);
  const indexedSearch = frame.findAllWithCriteria.bind(frame);
  frame.findAllWithCriteria = (criteria: FindAllCriteria<NodeType[]>) => indexedSearch(criteria).filter((n: SceneNode) => n.id !== zombieSpec.id);

  const rects = await find({ type: "RECTANGLE" });
  assert.deepEqual(rects.map((r) => r.key), ["healthy"]);
  const [warning] = warnings.summary().filter((line) => line.includes("could not read"));
  assert.match(warning, new RegExp(zombieSpec.id));
});

test("an explicitly undefined or null within refuses, naming it; an omitted one still searches the page", async () => {
  createFigmaMock();
  await render({ type: "FRAME", key: "card", width: 100, height: 100, children: [{ type: "RECTANGLE", key: "chip", width: 10, height: 10 }] });

  assert.equal((await find({ type: "RECTANGLE" })).length, 1);
  // An unset variable (`within: copy.id` off a value with no id) must not widen the search to the page.
  for (const within of [undefined, null]) {
    for (const verb of [find, findOne]) {
      await assert.rejects(verb({ type: "RECTANGLE", within }), (err: FlcmError) =>
        err.kind === "authoring" && err.path === "within" && err.reason.includes("got " + String(within)));
    }
  }
});

// The predicate is the agent's own code: what it throws is the agent's to see as thrown, never
// prefixed with the verb or blamed on Figma, while a verb it calls still names itself.
test("a predicate's own throw reaches the agent unchanged through flcm.find, an Error or a primitive", async () => {
  createFigmaMock();
  await render({ type: "FRAME", children: [{ type: "RECTANGLE", key: "chip", width: 10, height: 10 }] });

  const own = new Error("predicate broke");
  await assert.rejects(flcm.find({ type: "RECTANGLE" }, () => { throw own; }), (err: unknown) => err === own && own.message === "predicate broke");
  await assert.rejects(flcm.find({ type: "RECTANGLE" }, async () => { throw "nope"; }), (err: unknown) => err === "nope");
  await assert.rejects(flcm.findOne({ type: "RECTANGLE" }, () => { throw own; }), (err: unknown) => err === own);
});

test("a verb that fails inside a predicate keeps its own call name, not the outer find's", async () => {
  createFigmaMock();
  await render({ type: "FRAME", children: [{ type: "RECTANGLE", key: "chip", width: 10, height: 10 }] });

  await assert.rejects(flcm.find({ type: "RECTANGLE" }, () => flcm.get("no-such-node")), (err: unknown) =>
    err instanceof FlcmError && err.call === "flcm.get" && err.message.startsWith("flcm.get: "));
});

// A slim hit is read alone under its parent; the core must still give it the words `get` gives it in place.
test("a slim hit reads the sizing and position words get reads for the same node in place", async () => {
  createFigmaMock();
  const built = await render({
    type: "FRAME", key: "screen", width: 400, height: 500, layout: { mode: "column", gap: 10 },
    children: [
      { type: "FRAME", key: "row", width: "fill", layout: { mode: "row", gap: 8 }, children: [
        { type: "TEXT", text: "hi", key: "label" },
        { type: "RECTANGLE", key: "grow", width: "fill", height: 20 },
        { type: "RECTANGLE", key: "floaty", left: 5, top: 7, width: 10, height: 10 },
      ] },
      { type: "FRAME", key: "grid", width: 300, height: 200, layout: { mode: "grid", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "100px 100px" }, children: [
        { type: "RECTANGLE", key: "cell", width: "fill", height: "fill" },
        { type: "RECTANGLE", key: "cell2", width: 30, height: 30 },
      ] },
    ],
  });
  const words = ["artboard", "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "position", "left", "top"] as const;
  for (const key of ["screen", "row", "label", "grow", "floaty", "cell", "cell2"]) {
    const [slim] = await find({ key });
    const { node } = await get(specNode(built, key).id);
    for (const word of words) assert.deepEqual(slim[word], node[word], `${key}.${word}`);
    const mode = typeof node.layout === "object" && node.layout.mode !== "none" ? node.layout.mode : undefined;
    assert.equal(slim.layout?.mode, mode, `${key}.layout`);
  }
  assert.equal((await find({ key: "screen" }))[0].artboard, true);
});

test("a slim find reads no text runs, main component or vector paths", async () => {
  const figma = createFigmaMock();
  const built = await render({
    type: "FRAME", key: "card", width: 200, height: 100,
    children: [{ type: "TEXT", text: "hi", key: "label" }, { type: "VECTOR", key: "art", d: "M0 0 L10 10" }],
  });
  const component = figma.createComponentFromNode(await figma.getNodeByIdAsync(specNode(built, "card").id));
  await render({ type: "INSTANCE", componentId: component.id, key: "copy" });
  const text = await figma.getNodeByIdAsync(specNode(built, "label").id);
  const vector = await figma.getNodeByIdAsync(specNode(built, "art").id);
  const calls: string[] = [];
  // Every mock node shares one prototype, so one spy per member sees every node.
  const spy = (name: string) => {
    const proto = Object.getPrototypeOf(text);
    const own = Object.getOwnPropertyDescriptor(proto, name)!;
    Object.defineProperty(proto, name, own.get
      ? { ...own, get() { calls.push(name); return own.get!.call(this); } }
      : { ...own, value(...args: unknown[]) { calls.push(name); return own.value.apply(this, args); } });
    return () => Object.defineProperty(proto, name, own);
  };
  const restore = ["getStyledTextSegments", "vectorPaths", "getMainComponentAsync"].map(spy);
  try {
    figma.currentPage.selection = [text, vector];
    assert.equal((await find({ type: "TEXT" })).length, 2);
    assert.equal((await find({ type: "INSTANCE" })).length, 1);
    assert.equal((await selection()).length, 2);
    assert.deepEqual(calls, []);
    await find({ type: "INSTANCE" }, () => true);
    assert.ok(calls.includes("getMainComponentAsync"), "a predicate still reads the full shape");
  } finally {
    restore.forEach((undo) => undo());
  }
});

test("a predicate sees each nested candidate as its outermost candidate's full read holds it", async () => {
  createFigmaMock();
  const built = await render({
    type: "FRAME", key: "outer", width: 300, height: 200, layout: { mode: "row", padding: 10 },
    children: [{ type: "FRAME", key: "inner", width: "fill", height: 50, fill: "#ff0000", children: [
      { type: "FRAME", key: "leaf", left: 4, top: 4, width: 10, height: 10 },
    ] }],
  });
  const seen = new Map<string, unknown>();
  await find({ type: "FRAME" }, (node) => (seen.set(node.id, JSON.parse(JSON.stringify(node))), true));
  const { node: outer } = await get(specNode(built, "outer").id);
  const plain = JSON.parse(JSON.stringify(outer));
  assert.deepEqual(seen.get(outer.id), plain);
  assert.deepEqual(seen.get(specNode(built, "inner").id), plain.children[0]);
  assert.deepEqual(seen.get(specNode(built, "leaf").id), plain.children[0].children[0]);
});
