/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLiveStyle, createLiveVariables } from "./test-support/live-tokens.js";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost, overTheWire } from "./test-support/paste-back.js";
import { TOKEN_ENTRY_MARK } from "./token-mark.js";
import { warnings } from "./warnings.js";

function setup() {
  installIdleFlcmHost();
  return { wire: (value: unknown) => overTheWire(figma, value) };
}

test("read objects project wherever returned or logged; authored lookalikes and extracted path strings remain whole", async () => {
  const { wire } = setup();
  const authored = await flcm.render({ type: "VECTOR", d: "M0 0 L8 0 L0 8 Z", fill: "#123456" });
  const read = await flcm.get(authored);
  assert.equal(read.node.type, "VECTOR");
  // The read prints the path as Figma stores it, which spells out a closed path's return to its start.
  assert.equal(read.node.d, (await figma.getNodeByIdAsync(authored.id) as any).vectorPaths[0].data);
  const out = await wire({ nested: [read], child: read.node, own: authored, path: read.node.d });
  assert.equal(out.nested[0].node.type, "IMAGE-SVG");
  assert.equal(out.child.type, "IMAGE-SVG");
  assert.equal(out.own.type, "VECTOR");
  assert.equal(out.own.d, authored.d);
  assert.equal(out.path, read.node.d);
  assert.deepEqual((await wire(read.node)).elided, { d: JSON.stringify(read.node.d).length });
  // Edited, it is still the read's node, printed by the same rules as it is now.
  read.node.d = "M0 0 L20 20";
  assert.deepEqual((await wire(read)).node.elided, { d: JSON.stringify("M0 0 L20 20").length });
  const replacement = await flcm.get(authored);
  replacement.node = { id: "computed", type: "VECTOR", d: "mine" };
  assert.equal((await wire(replacement)).node.d, "mine");
});

test("an edited read prints as it is now: an edited fill, a removed child and an added plain child", async () => {
  const { wire } = setup();
  const card = await flcm.render({ type: "FRAME", fill: "#ff0000", children: [{ type: "TEXT", text: "A" }, { type: "TEXT", text: "B" }] });
  warnings.add({ id: card.id, message: "on the card" });
  const read = await flcm.get(card);
  const untouched = await wire(read);
  assert.equal(untouched.node.fill, "#FF0000");
  assert.deepEqual(untouched.node.children.map((child: any) => child.text), ["A", "B"]);
  assert.equal("readOnlySource" in untouched.node, false);

  read.node.fill = "#00ff00";
  read.node.children!.pop();
  read.node.children!.push({ type: "TEXT", text: "plain" } as any);
  const edited = await wire(read);
  assert.equal(edited.node.fill, "#00ff00");
  // The read's own child still projects; the agent's prints whole.
  assert.deepEqual(edited.node.children[0], untouched.node.children[0]);
  assert.deepEqual(edited.node.children[1], { type: "TEXT", text: "plain" });
  assert.equal(edited.node.warnings[0].id, card.id);
});

test("a spread copy of a read node is the agent's own data and leaves whole", async () => {
  const { wire } = setup();
  const authored = await flcm.render({ type: "VECTOR", d: "M0 0 L8 0 L0 8 Z" });
  const { node } = await flcm.get(authored);
  const copy = await wire({ ...node });
  assert.equal(copy.type, "VECTOR");
  assert.equal(copy.d, node.d);
  assert.equal(copy.readOnlySource.id, authored.id);
});

test("an undefined field the agent set on a read node is named; one under a read's field is not", async () => {
  const { wire } = setup();
  const card = await flcm.render({ type: "FRAME", children: [{ type: "TEXT", text: "A" }] });
  const read = await flcm.get(card);
  (read.node as any).name = undefined;
  (read.node.children![0] as any).textStyle.fontFamily = undefined;
  await wire({ read });
  assert.ok(warnings.events.some((record) => record.message === "1 returned field(s) were undefined and dropped from the result: read.node.name."));
});

test("VECTOR reads can move/edit or create a copy, including multiple paths and winding rules", async () => {
  setup();
  for (const geometry of [
    { d: "M0 0 L8 0 L0 8 Z" },
    { vectorPaths: [{ data: "M0 0 L8 0 L0 8 Z", windingRule: "EVENODD" as const }, { data: "M1 1 L2 2", windingRule: "NONE" as const }] },
  ]) {
    const original = await flcm.render({ type: "VECTOR", ...geometry, fill: "#123456" });
    const { node } = await flcm.get(original);
    const before = (await figma.getNodeByIdAsync(original.id)).vectorPaths;
    const moved = await flcm.render(node);
    assert.equal(moved.id, original.id);
    const template = { ...node };
    delete template.id;
    const copy = await flcm.render(template);
    assert.notEqual(copy.id, original.id);
    assert.deepEqual((await figma.getNodeByIdAsync(copy.id)).vectorPaths, before);
    assert.deepEqual((await figma.getNodeByIdAsync(original.id)).vectorPaths, before);
  }
});

test("a retyped marker preserves live children and is never created as content", async () => {
  setup();
  const parent = await flcm.render({ type: "FRAME", children: [{ type: "TEXT", text: "Keep" }] });
  const live = await figma.getNodeByIdAsync(parent.id);
  const child = live.children[0];
  const marker = { elided: { children: 42 } };
  await flcm.render({ id: parent.id, children: [marker as any] });
  assert.deepEqual(live.children.map((n: any) => n.id), [child.id]);
  await assert.rejects(flcm.render(marker as any), { kind: "authoring", path: "flcm.render.spec", message: /an `elided` marker is valid only inside a children array/ });
  await assert.rejects(flcm.render({ id: parent.id, children: [{ elided: {} } as any] }), { kind: "authoring", path: "flcm.render.spec.children[0].type", message: /must be FRAME, TEXT/ });
  assert.deepEqual(live.children.map((n: any) => n.id), [child.id]);
});

test("blend modes, constraints and clipping read back in authorable fields", async () => {
  setup();
  const original = await flcm.render({ type: "FRAME", width: 80, height: 60, clip: true, mixBlendMode: "multiply", constraints: { x: "right", y: "bottom" } });
  const { node } = await flcm.get(original);
  assert.equal(node.clip, true);
  assert.equal(node.mixBlendMode, "multiply");
  assert.deepEqual(node.constraints, { x: "right", y: "bottom" });
  assert.equal(node.readOnlySource!.blendMode, "MULTIPLY");
  const template = { ...node }; delete template.id;
  const copy = await flcm.render(template);
  const live = await figma.getNodeByIdAsync(copy.id);
  assert.equal(live.clipsContent, true);
  assert.equal(live.blendMode, "MULTIPLY");
  assert.deepEqual(live.constraints, { horizontal: "MAX", vertical: "MAX" });
});

// Figma clears a node's style id when its local style is removed, and a plugin can't make a library
// style, so a style the read can't resolve can't be set up live.
test("a paint style reads as a style reference in the authoring field", async () => {
  const { wire } = setup();
  const original = await flcm.render({ type: "RECTANGLE", fill: "#123456" });
  const live = await figma.getNodeByIdAsync(original.id);
  const style = await createLiveStyle({ type: "PAINT", name: "Brand", paints: [{ type: "SOLID", color: { r: 0x12 / 255, g: 0x34 / 255, b: 0x56 / 255 } }] });
  await live.setFillStyleIdAsync(style.id);
  const { node } = await flcm.get(original);
  assert.deepEqual(node.fill, { style: "Brand", value: "#123456" });
  assert.deepEqual((await wire(node)).fill, { style: "Brand", value: "#123456" });
});

test("inherited instance echoes survive verb copies and JSON round-trips without source metadata", async () => {
  setup();
  const component = await flcm.component({ type: "FRAME", children: [{ type: "FRAME", children: [{ type: "TEXT", text: "Before" }] }] });
  const instance = await flcm.render({ type: "INSTANCE", componentId: component.id });
  const parent = await flcm.render({ type: "FRAME" });
  const { node } = await flcm.get(instance);
  const live = await figma.getNodeByIdAsync(instance.id);
  const children = live.children.map((n: any) => n.id);
  const first = await flcm.append(parent, node);
  const copy = await flcm.append(parent, first);
  const third = await flcm.append(parent, JSON.parse(JSON.stringify(copy)));
  assert.equal(third.id, instance.id);
  assert.deepEqual(live.children.map((n: any) => n.id), children);
  const withoutSource = JSON.parse(JSON.stringify(node), (key, value) => key === "readOnlySource" ? undefined : value);
  await flcm.append(parent, withoutSource);
  assert.deepEqual(live.children.map((n: any) => n.id), children);
  for (const child of [{ type: "TEXT", text: "New" }, { id: "foreign", type: "TEXT" }, { ...node.children![0], children: [{ id: "foreign" }] }]) {
    await assert.rejects(flcm.append(parent, { ...node, children: [child] } as any), /must belong to this instance/);
    assert.deepEqual(live.children.map((n: any) => n.id), children);
  }
});

test("hidden nodes report visible false in get, predicates and slim handles", async () => {
  setup();
  const parent = await flcm.render({ type: "FRAME", children: [{ type: "TEXT", text: "Hidden", visible: false }] });
  const full = await flcm.get(parent);
  const hidden = full.node.children![0];
  assert.equal(hidden.visible, false);
  assert.equal((await flcm.get(hidden.id)).node.visible, false);
  const hits = await flcm.find({ within: parent, type: "TEXT" }, node => node.visible === false);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].visible, false);
});

test("warnings are stripped from placement specs and edit deltas", async () => {
  const { wire } = setup();
  const r = await flcm.render({ type: "FRAME", width: 100, height: 100 });
  const diagnostic = { id: r.id, message: "stale diagnostic" };
  const moved = await flcm.render({ ...r, warnings: [diagnostic] });
  assert.equal(moved.warnings, undefined);
  const edited = await flcm.edit(r, { opacity: 0.5, warnings: [diagnostic] } as any);
  assert.equal(edited.warnings, undefined);
  assert.equal((await figma.getNodeByIdAsync(r.id)).opacity, 0.5);
  assert.equal((await wire(edited)).warnings, undefined);
});

test("designTokens entries leave the run marked by identity, wherever they're returned, and stay plain in the script", async () => {
  const { wire } = setup();
  await createLiveVariables({
    collection: "Brand",
    modes: ["Light"],
    variables: [
      { name: "color/brand", type: "COLOR", values: { Light: { r: 0, g: 0, b: 0, a: 1 } } },
      { name: "space/md", type: "FLOAT", values: { Light: 12 } },
    ],
  });
  await createLiveStyle({ type: "PAINT", name: "Surface", paints: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 }, opacity: 1, visible: true, blendMode: "NORMAL" }] });
  const tokens = await flcm.designTokens();
  // The file may hold tokens of its own beside these.
  const ours = (type: string) => tokens.variables.find((v) => v.collection === "Brand" && v.type === type)!;
  const [brand, space] = [ours("COLOR"), ours("FLOAT")];
  assert.equal(TOKEN_ENTRY_MARK in brand, false);

  const out = await wire({ all: tokens, kept: tokens.variables.filter((v) => v === space), found: brand, copy: { ...brand } });
  assert.ok(out.all.variables.length >= 2);
  assert.ok(out.all.variables.every((v: any) => v[TOKEN_ENTRY_MARK] === "variable"));
  assert.ok(out.all.styles.length >= 1);
  assert.ok(out.all.styles.every((s: any) => s[TOKEN_ENTRY_MARK] === "style"));
  assert.equal(out.kept[0][TOKEN_ENTRY_MARK], "variable");
  assert.equal(out.found[TOKEN_ENTRY_MARK], "variable");
  // A copy the agent built is its own data, even though it looks exactly like an entry.
  assert.equal(TOKEN_ENTRY_MARK in out.copy, false);
  assert.deepEqual(out.copy, brand);

  // Still the same object after an in-place edit, so still marked, carrying the edit.
  (space as any).uses = 3;
  const edited = await wire(space);
  assert.equal(edited[TOKEN_ENTRY_MARK], "variable");
  assert.equal(edited.uses, 3);
});

test("a read whose children the agent mixed with null prints that list whole, not a crash", async () => {
  const { wire } = setup();
  const card = await flcm.render({ type: "FRAME", children: [{ type: "TEXT", text: "A" }] });
  const read = await flcm.get(card);
  (read.node.children as unknown[]).push(null);
  const out = await wire(read.node);
  assert.equal(out.children.length, 2);
  assert.equal(out.children[1], null);
});

test("returning one node of a read shows its own warnings, and leaves a component child's in the summary", async () => {
  const { wire } = setup();
  const component = await flcm.component({ type: "FRAME", children: [{ type: "TEXT", text: "Inside" }] });
  const frame = await flcm.render({ type: "FRAME", children: [{ type: "INSTANCE", componentId: component.id }] });
  const childId = (await figma.getNodeByIdAsync(component.id)).children[0].id;
  warnings.add({ id: childId, message: "on the component's child" });
  const read = await flcm.get(frame);
  await wire(read.node);
  assert.ok(warnings.summary().some((line) => line.includes("on the component's child")));
});

test("a child the agent added to an instance's read prints the instance's children as held", async () => {
  const { wire } = setup();
  const component = await flcm.component({ type: "FRAME", children: [{ type: "TEXT", text: "Inside" }] });
  const frame = await flcm.render({ type: "FRAME", children: [{ type: "INSTANCE", componentId: component.id }] });
  const read = await flcm.get(frame);
  const instance = read.node.children![0];
  (instance.children as unknown[]).push({ note: "mine" });
  const out = await wire(read.node);
  assert.deepEqual(out.children[0].children.at(-1), { note: "mine" });
  assert.equal(out.children[0].children.length, instance.children!.length);
});
