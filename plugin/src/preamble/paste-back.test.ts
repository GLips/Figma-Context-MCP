/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A read pasted back is the standard agent move, so every word it echoes must state no change: the
// read of a component, an instance and a slot each place back unchanged, whether pasted within the
// call or as the JSON an earlier call's output carried. An echoed binding is the risk: read as a new
// one, it has no declaring component and the paste is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock, seedStyle, seedVariables } from "../../harness/figma-mock.mjs";
import { stableStringify } from "@framelink/core";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost, overTheWire, restatableWords, PAINT_ROUND_TRIP_FIXTURES, EFFECT_ROUND_TRIP_FIXTURES, LENGTH_ROUND_TRIP_FIXTURES } from "./test-support/paste-back.js";

async function chipOnHolder() {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  seedVariables({ collection: "Brand", variables: [{ name: "color/brand", type: "COLOR", values: { Default: { r: 0, g: 0, b: 1, a: 1 } } }] });
  const holder = await flcm.render({ type: "FRAME", width: 400, height: 400 });
  const comp = await flcm.component(
    {
      type: "FRAME",
      fill: { variable: "color/brand" },
      layout: { mode: "row", gap: 4, padding: 8 },
      children: [
        { type: "RECTANGLE", width: 12, height: 12, fill: "#ffffff", componentPropertyReferences: { visible: "Icon" } },
        { type: "TEXT", text: "Label", componentPropertyReferences: { text: "Label" } },
        { type: "FRAME", width: "fill", height: 20, componentPropertyReferences: { slot: "Trailing" } },
      ],
    },
    { name: "Chip", propertyDefinitions: { Icon: { type: "boolean" }, Label: { type: "text" }, Trailing: { type: "slot" } } },
  );
  await flcm.append(holder, comp);
  const slotPath = comp.children![2].id!;
  const inst = await flcm.append(holder, {
    type: "INSTANCE",
    componentId: comp.id,
    componentProperties: { Label: "Hi" },
    overrides: { [slotPath]: { children: [{ type: "TEXT", text: "Inside" }] } },
  });
  const live = (target: { id: string }) => figma.getNodeByIdAsync(target.id) as Promise<any>;
  // Everything a paste could disturb: the whole read, plus the live bindings and declarations a
  // read spells by bare name.
  const state = async () => stableStringify({
    read: (await flcm.get(holder)).node,
    definitions: (await live(comp)).componentPropertyDefinitions,
    references: (await live(comp)).children.map((child: any) => child.componentPropertyReferences),
  });
  return { comp, inst, holder, live, state, wire: (value: unknown) => overTheWire(figma, value) };
}

test("a component, an instance and a slot pasted back from their own reads are no-ops", async () => {
  const { comp, inst, holder, live, state, wire } = await chipOnHolder();
  const slot = (await live(comp)).children[2];
  const before = await state();
  for (const paste of [async (read: unknown) => read, wire]) {
    // Each is its parent's last child, so appending it there again is placing it where it is.
    await flcm.insertBefore(inst, await paste((await flcm.get(comp)).node) as any);
    await flcm.append(comp, await paste((await flcm.get(slot.id)).node) as any);
    await flcm.append(holder, await paste((await flcm.get(inst)).node) as any);
    assert.equal(await state(), before);
  }
});

test("a component moves by its own read, and its bindings come along intact", async () => {
  const { comp, live } = await chipOnHolder();
  const staging = await flcm.render({ type: "FRAME", width: 400, height: 400 });
  const references = stableStringify((await live(comp)).children.map((child: any) => child.componentPropertyReferences));
  await flcm.append(staging, (await flcm.get(comp)).node);
  assert.equal((await live(comp)).parent.id, staging.id);
  assert.equal(stableStringify((await live(comp)).children.map((child: any) => child.componentPropertyReferences)), references);
  // Changed words in the same paste still land.
  await flcm.append(staging, { ...(await flcm.get(comp)).node, opacity: 0.5 });
  assert.equal((await live(comp)).opacity, 0.5);
});

test("a read spread with one word changed writes only that word, inside a bag too", async () => {
  const figma = createFigmaMock();
  const column = await flcm.render({
    type: "FRAME",
    width: 300,
    layout: { mode: "column", alignItems: "center", gap: 4 },
    children: [{ type: "FRAME", width: "fill", height: 10 }, { type: "FRAME", width: 20, height: 10 }],
  });
  const live = await figma.getNodeByIdAsync(column.id) as any;
  const sizing = () => live.children.map((child: any) => child.layoutSizingHorizontal);
  const before = sizing();
  const read = (await flcm.get(column)).node;
  // Re-sent, the restated alignItems would un-stretch the fill child.
  await flcm.render({ ...read, layout: { ...read.layout!, gap: "6px" } });
  assert.equal(live.itemSpacing, 6);
  assert.deepEqual(sizing(), before);
});

// A restated word is no change only while the call leaves alone what the read described it against.
test("a word equal to the read still lands when the same call changes its context", async () => {
  const figma = createFigmaMock();
  const live = (target: { id: string }) => figma.getNodeByIdAsync(target.id) as Promise<any>;

  // The parent re-flows: the child's fill was a share of the column, and the row reads it afresh.
  const column = await flcm.render({ type: "FRAME", width: 300, height: 400, layout: { mode: "column" }, children: [{ type: "FRAME", width: "fill", height: 10 }] });
  const child = column.children![0];
  await flcm.render({ id: column.id, layout: { mode: "row" }, children: [{ id: child.id, width: "fill" }] });
  assert.equal((await live(child)).layoutSizingHorizontal, "FILL");

  // The instance swaps: its read described the component it is leaving.
  const faded = await flcm.component({ type: "FRAME", width: 20, height: 20, opacity: 0.5 });
  const solid = await flcm.component({ type: "FRAME", width: 20, height: 20 });
  const inst = await flcm.render({ type: "INSTANCE", componentId: faded.id });
  await flcm.render({ id: inst.id, componentId: solid.id, opacity: 0.5 });
  assert.equal((await live(inst)).opacity, 0.5);

  // A restated family anchors a new weight across mixed runs.
  const text = await flcm.render({ type: "TEXT", text: "a **b**" });
  await flcm.render({ id: text.id, textStyle: { fontFamily: "Inter", fontWeight: 700 } });
  assert.deepEqual((await live(text)).fontName, { family: "Inter", style: "Bold" });
});

test("edit and editMany given words copied from a read change nothing", async () => {
  const { inst, state } = await chipOnHolder();
  const before = await state();
  const read = (await flcm.get(inst)).node as any;
  const words = restatableWords(read);
  // The Label sublayer: its echoed binding would be refused as a new one, and its echoed values
  // would pin inherited values as overrides.
  const label = read.children[1].id;
  const echoed = restatableWords(read.children[1]);
  await flcm.edit(inst, words);
  await flcm.edit(label, echoed);
  await flcm.editMany([{ id: label, ...echoed }]);
  assert.equal(await state(), before);
});

// A written textStyle sets the whole node, so on run-styled text a base word restates only beside
// the runs it is the base of: alone, or beside new text, it is a reset.
test("a run-styled text's base style restates only beside its own runs", async () => {
  const figma = createFigmaMock();
  const live = (target: { id: string }) => figma.getNodeByIdAsync(target.id) as Promise<any>;
  const text = await flcm.render({ type: "TEXT", text: "Hello **World**" });
  const { textStyle, text: runs } = (await flcm.get(text)).node as any;
  await flcm.edit(text, { text: runs, textStyle });
  assert.equal((await live(text)).fontName, figma.mixed);
  await flcm.edit(text, { textStyle: { fontFamily: textStyle.fontFamily, fontWeight: textStyle.fontWeight } });
  assert.deepEqual((await live(text)).fontName, { family: "Inter", style: "Regular" });
});

// No word is skipped on a pre-call comparison: each lands at its write point, and the finalizer
// checks it after. So a paste must leave bindings, style ids, annotations and run fonts exactly.
test("a pasted read changes nothing semantic, and a deliberate change lands without disturbing the rest", async () => {
  const figma = createFigmaMock();
  seedVariables({ collection: "Brand", variables: [
    { name: "color/brand", type: "COLOR", values: { Default: { r: 0, g: 0, b: 1, a: 1 } } },
    { name: "size/card", type: "FLOAT", values: { Default: 240 } },
  ] });
  seedStyle({ type: "PAINT", name: "Surface", paints: [{ type: "SOLID", color: { r: 0, g: 1, b: 0 }, opacity: 1, visible: true, blendMode: "NORMAL" }] });
  const comp = await flcm.component(
    {
      type: "FRAME", fill: { variable: "color/brand" }, width: { variable: "size/card" }, height: 120,
      children: [
        { type: "TEXT", text: ["Hello ", ["World", { fontWeight: 700 }], " again"], textStyle: { fontSize: 14 } },
        { type: "RECTANGLE", width: 20, height: 20, fill: { style: "Surface" }, annotations: [{ text: "Note", category: "Agent" }] },
        { type: "RECTANGLE", width: 12, height: 12, componentPropertyReferences: { visible: "Icon" } },
      ],
    },
    { name: "Card", propertyDefinitions: { Icon: { type: "boolean" } } },
  );
  const card = await figma.getNodeByIdAsync(comp.id!) as any;
  const [title, swatch, icon] = card.children;
  const segments = () => title.getStyledTextSegments(["fontName", "fills"]).map((s: any) => [s.characters, s.fontName.style, s.fills[0].color]);
  const live = () => ({
    bound: [card.boundVariables, card.fills[0].boundVariables],
    style: swatch.fillStyleId,
    annotations: swatch.annotations,
    references: icon.componentPropertyReferences,
  });
  const state = async () => stableStringify({ read: (await flcm.get(comp)).node, live: live(), segments: segments() });
  const before = await state();
  const read = (await flcm.get(comp)).node as any;
  for (const child of read.children) await flcm.edit(child.id, restatableWords(child));
  await flcm.editMany(read.children.map((child: any) => ({ id: child.id, ...restatableWords(child) })));
  await flcm.render(read);
  assert.equal(await state(), before);

  const untouched = stableStringify(live());
  const [head, [word, style], tail] = read.children[0].text;
  await flcm.editMany([{ id: title.id, text: [head, [word, { ...style, color: "#ff0000" }], tail], textStyle: read.children[0].textStyle }]);
  assert.deepEqual(segments(), [["Hello ", "Regular", { r: 0, g: 0, b: 0 }], ["World", "Bold", { r: 1, g: 0, b: 0 }], [" again", "Regular", { r: 0, g: 0, b: 0 }]]);
  assert.equal(stableStringify(live()), untouched);

  // A literal is a deliberate value, so it unbinds even where it equals the variable's.
  await flcm.edit(card.id, { width: 240 });
  assert.equal(card.boundVariables.width, undefined);
  assert.equal(card.width, 240);
});

// What a paint draws, sampled across its box: raw matrices overstate a difference (a linear's
// second row and its stop spacing trade off against each other), so the comparison is of colours.
const GRADIENT_T: Record<string, (x: number, y: number) => number> = {
  GRADIENT_LINEAR: (x) => x,
  GRADIENT_RADIAL: (x, y) => Math.hypot(x - 0.5, y - 0.5) / 0.5,
  GRADIENT_DIAMOND: (x, y) => (Math.abs(x - 0.5) + Math.abs(y - 0.5)) / 0.5,
  GRADIENT_ANGULAR: (x, y) => (((Math.atan2(y - 0.5, x - 0.5) / (2 * Math.PI)) % 1) + 1) % 1,
};

function colourAt(paint: any, x: number, y: number): number[] {
  const opacity = paint.opacity ?? 1;
  if (paint.type === "SOLID") return [paint.color.r, paint.color.g, paint.color.b, opacity];
  const [[a, b, tx], [c, d, ty]] = paint.gradientTransform;
  const t = GRADIENT_T[paint.type](a * x + b * y + tx, c * x + d * y + ty);
  const stops = paint.gradientStops;
  const rgba = (s: any) => [s.color.r, s.color.g, s.color.b, s.color.a];
  const next = stops.findIndex((s: any) => s.position >= t);
  if (next <= 0) return [...rgba(stops[next === 0 ? 0 : stops.length - 1])].map((v, i) => (i === 3 ? v * opacity : v));
  const [lo, hi] = [stops[next - 1], stops[next]];
  const f = hi.position === lo.position ? 1 : (t - lo.position) / (hi.position - lo.position);
  return rgba(lo).map((v, i) => (v + (rgba(hi)[i] - v) * f) * (i === 3 ? opacity : 1));
}

// Off the half-way lines, where an angular's seam can fall.
const SAMPLES = [0.13, 0.31, 0.47, 0.71, 0.89];
const paintedField = (paint: any): number[] => SAMPLES.flatMap((x) => SAMPLES.flatMap((y) => colourAt(paint, x, y)));

// A gradient is written against its box and read back against the same box, so a read pasted onto
// a node of that size prints the same string and paints the same field: no radial doubles, no
// angle drifts on a wide box.
for (const fixture of PAINT_ROUND_TRIP_FIXTURES) {
  test(`${fixture.name}: a read pasted back prints and paints the same`, async () => {
    const figma = createFigmaMock();
    installIdleFlcmHost();
    const live = (target: { id: string }) => figma.getNodeByIdAsync(target.id) as Promise<any>;
    const { type, width, height } = fixture;
    const seeded = await flcm.render({ type, width, height, ...(fixture.native ? {} : { fill: fixture.fill as never }) });
    if (fixture.native) (await live(seeded)).fills = fixture.fill;
    const first = await overTheWire(figma, (await flcm.get(seeded)).node);
    const pasted = await flcm.render({ type, width, height, fill: first.fill });
    const second = await overTheWire(figma, (await flcm.get(pasted)).node);
    assert.deepEqual(second.fill, first.fill);
    const fields = async (target: { id: string }) => (await live(target)).fills.map(paintedField);
    const [held, repasted] = [await fields(seeded), await fields(pasted)];
    assert.equal(repasted.length, held.length);
    held.forEach((field: number[], i: number) => field.forEach((n, k) => assert.ok(Math.abs(n - repasted[i][k]) < 2 / 255, `paint ${i} value ${k}: ${n} vs ${repasted[i][k]}`)));
  });
}

// An effects bag is read and written by one codec, so a read pasted onto a fresh node prints the
// same bag and lands the same visible Figma effects. A hidden effect isn't read, so it isn't pasted.
// Only order within a kind renders, and the bag groups by kind, so effects compare grouped by type.
for (const fixture of EFFECT_ROUND_TRIP_FIXTURES) {
  test(`${fixture.name}: a read pasted back prints and writes the same effects`, async () => {
    const figma = createFigmaMock();
    installIdleFlcmHost();
    const spec = (effects: unknown) => ({ type: fixture.type, width: 200, height: 100, ...(fixture.type === "TEXT" ? { text: "Shadowed" } : {}), effects }) as never;
    const visibleEffects = async (target: { id?: string }) => ((await figma.getNodeByIdAsync(target.id!)) as any).effects.filter((e: any) => e.visible !== false).sort((x: any, y: any) => x.type.localeCompare(y.type));
    const seeded = await flcm.render(spec(fixture.effects));
    const first = await overTheWire(figma, (await flcm.get(seeded)).node);
    const pasted = await flcm.render(spec(first.effects));
    const second = await overTheWire(figma, (await flcm.get(pasted)).node);
    assert.deepEqual(second.effects, first.effects);
    assert.deepEqual(await visibleEffects(pasted), await visibleEffects(seeded));
  });
}

// A length is read and written by one codec, so a read pasted onto a fresh node prints the same
// words and lands the same native lengths: a lineHeight multiplier stays a percent of the font
// size, never px, and px stays px.
const NATIVE_LENGTHS = [
  "lineHeight", "letterSpacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "itemSpacing", "counterAxisSpacing",
  "topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius", "strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight",
];
for (const fixture of LENGTH_ROUND_TRIP_FIXTURES) {
  test(`${fixture.name}: a read pasted back prints and writes the same lengths`, async () => {
    const figma = createFigmaMock();
    installIdleFlcmHost();
    // Lossy by design: the read prints letter spacing in em whatever unit set it (REST carries only
    // px), so a px spacing pastes back as a percent of the same font size. Compared as px.
    const natives = async (target: { id?: string }) => {
      const node = (await figma.getNodeByIdAsync(target.id!)) as any;
      const spacing = node.letterSpacing && (node.letterSpacing.unit === "PERCENT" ? (node.letterSpacing.value * node.fontSize) / 100 : node.letterSpacing.value);
      return { ...Object.fromEntries(NATIVE_LENGTHS.map((key) => [key, node[key]])), letterSpacing: spacing && Math.round(spacing * 1e4) / 1e4 };
    };
    const seeded = await flcm.render(fixture.spec as never);
    const first = await overTheWire(figma, (await flcm.get(seeded)).node);
    if (fixture.expect) assert.partialDeepStrictEqual(first, fixture.expect);
    // Warnings describe the node read (a text with no font loaded here), not words it restates.
    const words = (read: Record<string, any>) => { const { warnings: _warnings, ...rest } = restatableWords(read); return rest; };
    const pasted = await flcm.render({ type: fixture.spec.type, ...words(first) } as never);
    const second = await overTheWire(figma, (await flcm.get(pasted)).node);
    assert.deepEqual(words(second), words(first));
    assert.deepEqual(await natives(pasted), await natives(seeded));
  });
}

test("a clamped text reads back its lineClamp, and the read renders a text clamped the same", async () => {
  const figma = createFigmaMock();
  const text = await flcm.render({ type: "TEXT", text: "A long title", width: 200, textStyle: { lineClamp: 2 } });
  const { id: _id, readOnlySource: _source, ...read } = (await flcm.get(text)).node as any;
  assert.equal(read.textStyle.lineClamp, 2);
  await flcm.edit(text, read);
  const copy = await figma.getNodeByIdAsync((await flcm.render(read)).id!) as any;
  assert.deepEqual([copy.maxLines, copy.textTruncation], [2, "ENDING"]);
});

test("a depth-cut read pasted back keeps every live child it didn't read", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  // Read from the page at depth 1, the component's children are read in full while its instance,
  // in the holder, sits one level past the cut: the sandbox read stops there and counts its children.
  const comp = await flcm.component(
    { type: "FRAME", layout: { mode: "row", gap: 4 }, children: [{ type: "RECTANGLE", width: 8, height: 8 }, { type: "TEXT", text: "Label" }] },
    { name: "Chip" },
  );
  const holder = await flcm.render({ type: "FRAME", left: 300, layout: { mode: "column" }, children: [{ type: "INSTANCE", componentId: comp.id }] });
  const state = async () => stableStringify((await flcm.get(holder)).node);
  const before = await state();
  for (const paste of [async (read: unknown) => read, (value: unknown) => overTheWire(figma, value)]) {
    const page = (await flcm.get((await flcm.page.current()).page.id, { depth: 1 })).node;
    await flcm.render(await paste(page.children!.find((node) => node.id === holder.id)) as any);
    assert.equal(await state(), before);
  }
});

test("a depth cut through nested instances states no override, and pastes back unchanged", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  // Shapes alone with no auto-layout: read in full, the definition's copy collapses to an SVG.
  const inner = await flcm.component(
    { type: "FRAME", width: 8, height: 8, children: [{ type: "RECTANGLE", width: 8, height: 8 }] },
    { name: "Dot" },
  );
  const outer = await flcm.component(
    { type: "FRAME", layout: { mode: "row" }, children: [{ type: "INSTANCE", componentId: inner.id }] },
    { name: "Pair" },
  );
  const holder = await flcm.render({ type: "FRAME", left: 300, layout: { mode: "column" }, children: [{ type: "INSTANCE", componentId: outer.id }] });
  // The file's warning registry outlives each test's mock, so an earlier test's ids can raise
  // warnings here; the structure is what a paste-back must keep.
  const state = async () => JSON.stringify(JSON.parse(stableStringify((await flcm.get(holder)).node), (key, value) => (key === "warnings" ? undefined : value)));
  const before = await state();
  // Depth 1 cuts at the outer instance, depth 2 at the inner one, whose definition still has children.
  for (const depth of [1, 2]) {
    const wired = await overTheWire(figma, (await flcm.get(holder, { depth })).node);
    assert.doesNotMatch(JSON.stringify(wired), /"overrides"/, `depth ${depth}`);
    await flcm.render(wired as any);
    assert.equal(await state(), before, `depth ${depth}`);
  }
});

// A card nesting an exposed Badge (its Label a text property) beside a slot with a placeholder,
// and a Tag a nested Badge can be swapped to.
async function cardWithNestedBadge() {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const holder = await flcm.render({ type: "FRAME", width: 4000, height: 4000 });
  const badge = await flcm.component(
    { type: "FRAME", layout: { mode: "row" }, fill: "#ff0000", children: [{ type: "TEXT", text: "Badge", componentPropertyReferences: { text: "Label" } }] },
    { name: "Badge", propertyDefinitions: { Label: { type: "text" } } },
  );
  const tag = await flcm.component({ type: "FRAME", layout: { mode: "row" }, fill: "#ff0000", children: [{ type: "TEXT", text: "Tag" }] }, { name: "Tag" });
  const card = await flcm.component(
    {
      type: "FRAME",
      layout: { mode: "column", gap: 4 },
      children: [
        { type: "INSTANCE", componentId: badge.id, exposed: true },
        { type: "FRAME", width: 100, height: 20, layout: { mode: "column" }, componentPropertyReferences: { slot: "Content" }, children: [{ type: "TEXT", text: "Placeholder" }] },
      ],
    },
    { name: "Card", propertyDefinitions: { Content: { type: "slot" } } },
  );
  const nested = card.children![0].id!;
  const live = (id: string) => figma.getNodeByIdAsync(id) as Promise<any>;
  // The read is the document as a paste could disturb it. Warnings are not: they are re-judged on
  // every node a call touches, written or not.
  const state = async () => stableStringify((await flcm.get(holder)).node, ).replace(/,?"warnings":\[[^\]]*\]/g, "");
  return { holder, badge, tag, card, nested, live, state, wire: (value: unknown) => overTheWire(figma, value) };
}

test("an instance nesting instances pastes back from its own read as a no-op: as defined, a value changed, swapped, a slot filled", async () => {
  const { holder, tag, card, nested, live, state, wire } = await cardWithNestedBadge();
  const cases: Record<string, () => Promise<{ id: string }>> = {
    "as defined": () => flcm.append(holder, { type: "INSTANCE", componentId: card.id }),
    "a nested value changed": () => flcm.append(holder, { type: "INSTANCE", componentId: card.id, overrides: { [nested]: { componentProperties: { Label: "Hi" } } } }),
    "a nested instance swapped": () => flcm.append(holder, { type: "INSTANCE", componentId: card.id, overrides: { [nested]: { componentId: tag.id } } }),
    "a slot filled beside its placeholder": async () => {
      const inst = await flcm.append(holder, { type: "INSTANCE", componentId: card.id });
      const placeholder = (await flcm.get(inst)).node.children![1].children![0];
      await flcm.edit(inst, { slots: { Content: [placeholder, { type: "TEXT", text: "More" }] } });
      return inst;
    },
  };
  for (const [name, make] of Object.entries(cases)) {
    for (const paste of [async (read: unknown) => read, wire]) {
      const inst = await make();
      const before = await state();
      // Neither nested write may run: each would pin as an override what the instance inherits.
      const badge = (await live(inst.id)).children[0];
      const writes: string[] = [];
      for (const verb of ["setProperties", "swapComponent"]) {
        const write = badge[verb].bind(badge);
        badge[verb] = (...args: unknown[]) => { writes.push(verb); return write(...args); };
      }
      // The instance is the holder's last child, so appending it there again places it where it is.
      await flcm.append(holder, await paste((await flcm.get(inst)).node) as any);
      assert.equal(await state(), before, name);
      assert.deepEqual(writes, [], name);
    }
  }
});

test("an instance's read with its id removed creates one with the same nested values, swap and slot", async () => {
  const { holder, tag, card, nested, live } = await cardWithNestedBadge();
  const source = await flcm.append(holder, {
    type: "INSTANCE", componentId: card.id, overrides: { [nested]: { componentId: tag.id } },
  });
  const valued = await flcm.append(holder, {
    type: "INSTANCE", componentId: card.id, overrides: { [nested]: { componentProperties: { Label: "Hi" } } },
  });
  const placeholder = (await flcm.get(source)).node.children![1].children![0];
  await flcm.edit(source, { slots: { Content: [placeholder, { type: "TEXT", text: "More" }] } });
  const texts = async (inst: { id: string }) => (await live(inst.id)).children[1].children.map((child: any) => child.characters);
  const filled = await texts(source);
  for (const from of [source, valued]) {
    const { id: _id, ...template } = (await flcm.get(from)).node as any;
    const created = await flcm.append(holder, template);
    const [badge] = (await live(created.id)).children;
    const [fromBadge] = (await live(from.id)).children;
    assert.equal((await badge.getMainComponentAsync()).id, (await fromBadge.getMainComponentAsync()).id);
    assert.equal(badge.children[0].characters, fromBadge.children[0].characters);
    if (from === source) assert.deepEqual(await texts(created), filled);
  }
  // The source keeps its placeholder (its own content, a plain layer, moved), and the copy shows
  // exactly one placeholder, its own.
  assert.deepEqual((await live(source.id)).children[1].children.map((child: any) => child.id), [placeholder.id]);
  // An edit on the placeholder's echo lands on the copy's own.
  await flcm.edit(source, { slots: { Content: [placeholder, { type: "TEXT", text: "Extra" }] } });
  const { id: _source, ...edited } = (await flcm.get(source)).node as any;
  edited.slots.Content[0].text = "Edited";
  const copy = await flcm.append(holder, edited);
  assert.deepEqual((await live(copy.id)).children[1].children.map((child: any) => child.characters), ["Edited", "Extra"]);
  assert.equal((await live(source.id)).children[1].children[0].characters, "Placeholder");
});

test("a batch entry inside a nested instance another entry swaps is refused, pointing at that entry's overrides", async () => {
  const { holder, tag, card, nested } = await cardWithNestedBadge();
  const inst = await flcm.append(holder, { type: "INSTANCE", componentId: card.id });
  const text = (await flcm.get(inst)).node.children![0].children![0].id!;
  await assert.rejects(
    flcm.editMany([{ id: inst.id, overrides: { [nested]: { componentId: tag.id } } }, { id: text, text: "Lost" }]),
    /which entry \[0\] re-points at overrides\[".*"\] — that swap rebuilds its sublayers/,
  );
});

test("a nested instance's value set through the outer instance, in read words either way", async () => {
  const { holder, card, nested, live } = await cardWithNestedBadge();
  const inst = await flcm.append(holder, { type: "INSTANCE", componentId: card.id });
  const label = async () => (await live(inst.id)).children[0].children[0].characters;
  const read = (await flcm.get(inst)).node as any;
  read.children[0].componentProperties.Label = "X";
  await flcm.append(holder, read);
  assert.equal(await label(), "X");
  await flcm.edit(inst, { overrides: { [nested]: { componentProperties: { Label: "Y" } } } });
  assert.equal(await label(), "Y");
});

test("a nested swap and an edit of a layer the incoming component brings land in one call", async () => {
  const { holder, tag, card, nested, live } = await cardWithNestedBadge();
  const inst = await flcm.append(holder, { type: "INSTANCE", componentId: card.id });
  const tagText = tag.children![0].id!;
  await flcm.edit(inst, { overrides: { [nested]: { componentId: tag.id }, [nested + ";" + tagText]: { text: "Swapped" } } });
  const badge = (await live(inst.id)).children[0];
  assert.equal((await badge.getMainComponentAsync()).id, tag.id);
  assert.equal(badge.children[0].characters, "Swapped");
});
