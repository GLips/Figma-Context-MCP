/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The instance write policy, through the public verbs. What must not regress silently: a write
// Figma would ignore or throw on inside an instance refuses the SAME way on every route that can
// reach the layer (edit, editMany, a live override, render's overrides, a retargeting edit), with
// zero writes; restating the value the layer already has is never refused; and the instance root
// and slot content stay open. What Figma itself does is plugin/scenarios/live/instance-write-matrix's evidence.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { specNode } from "../../harness/spec-node.js";
import * as flcm from "./runtime.js";
import { EMPTY_WARNING_CHECKPOINT, warnings as diagnostics } from "./warnings.js";
import { createLiveVariables } from "./test-support/live-tokens.js";

beforeEach(() => {
  diagnostics.discardFrom(EMPTY_WARNING_CHECKPOINT);
});

// A "Card" column holding a locked auto-layout Row, a nested Badge instance (18px tall), and a
// slot bound frame with inherited content — the matrix scenario's fixture in flcm words. `inst` is
// a live Card instance; `outgoing` is an instance of another component, for the retargeting route;
// `bystander` is an unrelated frame an editMany batch writes beside the refused entry.
async function cardFixture() {
  const badge = await flcm.component({
    type: "FRAME", name: "Badge", width: 40, height: 18, layout: { mode: "row" },
    children: [{ type: "RECTANGLE", name: "Dot", width: 8, height: 8 }],
  });
  const card = await flcm.component(
    {
      type: "FRAME", name: "Card", left: 200, width: 320, height: 240, layout: { mode: "column", gap: 8 },
      children: [
        {
          type: "FRAME", name: "Row", width: 280, height: 40, layout: { mode: "row", gap: 2 },
          children: [{ type: "RECTANGLE", name: "RowRect", width: 24, height: 24 }],
        },
        { type: "INSTANCE", name: "NestedBadge", componentId: badge.id },
        {
          type: "FRAME", name: "Slot", width: 280, height: 80, layout: { mode: "column" },
          componentPropertyReferences: { slot: "Slot" },
          children: [{ type: "FRAME", name: "Inherited", width: 120, height: 30, layout: { mode: "row" } }],
        },
      ],
    } as never,
    { propertyDefinitions: { Slot: { type: "slot" } } },
  );
  const other = await flcm.component({ type: "FRAME", name: "Other", left: 700, width: 50, height: 50 });
  const inst = await live(await flcm.render({ type: "INSTANCE", componentId: card.id, left: 600 }));
  const outgoing = await live(await flcm.render({ type: "INSTANCE", componentId: other.id, left: 1000 }));
  const bystander = await live(await flcm.render({ type: "FRAME", name: "Bystander", left: 1400, width: 10, height: 10 }));
  const definition = await live(card);
  const pathOf = (name: string): string => definition.findOne((n: any) => n.name === name).id;
  return { badge, card, definition, inst, outgoing, bystander, pathOf };
}
type Fixture = Awaited<ReturnType<typeof cardFixture>>;

const live = (handle: { id?: string }) => figma.getNodeByIdAsync(handle.id!) as Promise<any>;
const layerOf = (root: any, name: string) => root.findOne((n: any) => n.name === name);

// Every node on the page, by the fields any route could write. Equal snapshots mean zero writes.
async function pageSnapshot(): Promise<string> {
  const of = async (n: any): Promise<unknown> => [
    n.id, n.type, n.name, n.width, n.height, n.opacity, n.layoutMode, n.itemSpacing,
    n.type === "INSTANCE" ? (await n.getMainComponentAsync())?.id : undefined,
    await Promise.all((n.children ?? []).map(of)),
  ];
  return JSON.stringify(await Promise.all(figma.currentPage.children.map(of)));
}

// The three locked-layer changes the parity tests drive: a nested instance's explicit height, a
// locked auto-layout frame's direction, and the direction of the instance's SLOT node itself.
const LOCKED_CASES = [
  { what: "a nested instance's height", layer: "NestedBadge", change: { height: 48 }, rule: /\(instance\.explicit-resize\)/, restate: { height: 18, opacity: 0.5 } },
  { what: "a locked frame's direction", layer: "Row", change: { layout: { mode: "column" } }, rule: /\(instance\.layout-mode-change\)/, restate: { layout: { mode: "row", gap: 6 } } },
  { what: "a slot's direction", layer: "Slot", change: { layout: { mode: "row" } }, rule: /\(instance\.layout-mode-change\)/, restate: { layout: { mode: "column", gap: 6 } } },
] as const;

// Each route writes `delta` to the named layer and resolves to the instance whose layer it wrote.
const ROUTES: Record<string, (fx: Fixture, layer: string, delta: object) => Promise<any>> = {
  "flcm.edit": async (fx, layer, delta) => { await flcm.edit(layerOf(fx.inst, layer).id, delta as never); return fx.inst; },
  "flcm.editMany": async (fx, layer, delta) => {
    await flcm.editMany([{ id: fx.bystander.id, name: "Changed" }, { id: layerOf(fx.inst, layer).id, ...delta }] as never);
    return fx.inst;
  },
  "live override": async (fx, layer, delta) => {
    await flcm.edit(fx.inst.id, { opacity: 0.5, overrides: { [fx.pathOf(layer)]: delta } } as never);
    return fx.inst;
  },
  "render overrides": async (fx, layer, delta) =>
    live(await flcm.render({ type: "INSTANCE", componentId: fx.card.id, overrides: { [fx.pathOf(layer)]: delta } } as never)),
  "retargeting edit": async (fx, layer, delta) => {
    await flcm.edit(fx.outgoing.id, { componentId: fx.card.id, opacity: 0.5, overrides: { [fx.pathOf(layer)]: delta } } as never);
    return fx.outgoing;
  },
};

for (const { what, layer, change, rule } of LOCKED_CASES) {
  for (const [route, write] of Object.entries(ROUTES)) {
    test(`${what} refuses through ${route}, naming the rule, with zero writes`, async () => {
      const fx = await cardFixture();
      const before = await pageSnapshot();
      const pageChildren = figma.currentPage.children.length;
      await assert.rejects(write(fx, layer, change), rule);
      assert.equal(await pageSnapshot(), before);
      assert.equal(figma.currentPage.children.length, pageChildren);
      assert.equal(fx.bystander.name, "Bystander");
      assert.equal((await fx.outgoing.getMainComponentAsync()).name, "Other");
    });
  }
}

// A pasted read restates the locked value; only the open word beside it is written. Two paths:
// judged on the live layer, and judged first against the definition (a render's overrides).
for (const { what, layer, restate } of LOCKED_CASES.slice(0, 2)) {
  for (const route of ["flcm.edit", "render overrides"]) {
    const write = ROUTES[route];
    test(`restating ${what} through ${route} writes only the open word`, async () => {
      const fx = await cardFixture();
      const target = layerOf(await write(fx, layer, restate), layer);
      if (layer === "NestedBadge") {
        assert.equal(target.height, 18);
        assert.equal(target.opacity, 0.5);
      } else {
        assert.equal(target.layoutMode, layer === "Row" ? "HORIZONTAL" : "VERTICAL");
        assert.equal(target.itemSpacing, 6);
      }
    });
  }
}

// A number compiles with "fixed" beside it, so on a hugging axis it is a sizing change even when
// the px matches: refused, and the axis keeps hugging.
test("a px matching a hugging locked axis is refused, not restated", async () => {
  const hug = await flcm.component({ type: "FRAME", name: "HugBadge", layout: { mode: "row" }, children: [{ type: "RECTANGLE", width: 8, height: 8 }] });
  const holder = await flcm.component({ type: "FRAME", name: "Holder", width: 100, height: 40, layout: { mode: "row" }, children: [{ type: "INSTANCE", name: "Hugging", componentId: hug.id }] });
  const inst = await live(await flcm.render({ type: "INSTANCE", componentId: holder.id, left: 400 }));
  const nested = layerOf(inst, "Hugging");
  assert.equal(nested.layoutSizingVertical, "HUG");
  await assert.rejects(flcm.edit(nested.id, { height: nested.height, opacity: 0.5 }), /height \(a fixed size where the layer hugs\).*\(instance\.explicit-resize\)/);
  assert.equal(nested.layoutSizingVertical, "HUG");
  assert.equal(nested.opacity, 1);
});

// A read spells a bound fixed size as its variable. Pasted back, that names the binding the layer
// already has: no change, so it is stripped, while another variable is a real resize.
test("a locked layer's bound size, read and pasted back, restates; another variable is refused", async () => {
  const { "icon/size": iconSize } = await createLiveVariables({
    collection: "Sizes",
    variables: [{ name: "icon/size", type: "FLOAT", values: { Default: 24 } }, { name: "icon/large", type: "FLOAT", values: { Default: 32 } }],
  });
  const card = await flcm.component({
    type: "FRAME", name: "IconCard", width: 100, height: 60, layout: { mode: "row" },
    children: [{ type: "RECTANGLE", name: "Icon", width: { variable: "icon/size" }, height: 24 }],
  });
  const inst = await live(await flcm.render({ type: "INSTANCE", componentId: card.id, left: 400 }));
  const icon = layerOf(inst, "Icon");
  assert.equal(icon.boundVariables.width.id, iconSize.id);
  const read = (await flcm.get(inst)).node as any;
  assert.deepEqual(read.children[0].width, { variable: "icon/size", value: 24 });

  await flcm.render({ ...read, opacity: 0.5 });
  await flcm.edit(icon.id, { width: { variable: "icon/size" }, fill: "#00ff00" } as never);
  const { id: _id, ...template } = read;
  await flcm.render({ ...template, left: 600 });
  assert.equal(inst.opacity, 0.5);
  assert.deepEqual(icon.fills[0].color, { r: 0, g: 1, b: 0 });
  assert.equal(icon.boundVariables.width.id, iconSize.id);

  await assert.rejects(flcm.edit(icon.id, { width: { variable: "icon/large" } } as never), /width: Figma silently ignores.*\(instance\.explicit-resize\)/);
  const path = (await live(card)).children[0].id;
  await assert.rejects(
    flcm.render({ type: "INSTANCE", componentId: card.id, overrides: { [path]: { width: { variable: "icon/large" } } } } as never),
    /\(instance\.explicit-resize\)/,
  );
  assert.equal(icon.boundVariables.width.id, iconSize.id);
});

// A read of a resized instance states its constrained layers where the resize put them, in
// `overrides` and in the echo alike. Those are measurements, so a render of that read as a
// template resizes the copy and moves nothing; a real move on the same layer is still refused.
test("a resized instance's read renders as a template despite its reflowed layers", async () => {
  const card = await flcm.component({
    type: "FRAME", name: "Pinned", width: 320, height: 100,
    children: [
      { type: "RECTANGLE", name: "Corner", left: 280, top: 10, width: 20, height: 20, constraints: { x: "right" } },
      { type: "RECTANGLE", name: "Bar", left: 10, top: 50, width: 300, height: 20, constraints: { x: "stretch" } },
    ],
  } as never);
  const inst = await live(await flcm.render({ type: "INSTANCE", componentId: card.id, left: 400, width: 400 }));
  const { id: _id, ...template } = (await flcm.get(inst)).node as any;
  assert.deepEqual(Object.values(template.overrides), [{ left: 360 }, { width: 380 }]);
  const copy = await live(await flcm.render({ ...template, left: 900 }));
  assert.equal(layerOf(copy, "Corner").x, 360);
  assert.equal(layerOf(copy, "Bar").width, 380);

  const corner = (await live(card)).children[0].id;
  await assert.rejects(
    flcm.render({ type: "INSTANCE", componentId: card.id, overrides: { [corner]: { left: 100 } } } as never),
    /left: Figma throws on this inside an instance.*\(instance\.transform\)/,
  );
});

test("fill and hug land on a locked layer, where an explicit resize would not", async () => {
  const fx = await cardFixture();
  const rowRect = layerOf(fx.inst, "RowRect");
  await flcm.edit(rowRect.id, { width: "fill", fill: "#00ff00" });
  assert.equal(rowRect.layoutSizingHorizontal, "FILL");
  assert.deepEqual(rowRect.fills[0].color, { r: 0, g: 1, b: 0 });
  const row = layerOf(fx.inst, "Row");
  await flcm.edit(row.id, { height: "hug" });
  assert.equal(row.layoutSizingVertical, "HUG");
});

// Figma throws on a locked layer's transform, so rotation there is never written: one that already
// holds lands the rest of the call, a different one refuses before any write.
test("a rotation on a locked layer refuses before any write; restating its rotation lands the rest", async () => {
  const fx = await cardFixture();
  const rowRect = layerOf(fx.inst, "RowRect");
  const before = await pageSnapshot();
  await assert.rejects(
    flcm.edit(rowRect.id, { rotation: 45, opacity: 0.5 }),
    /rotation: Figma throws on this inside an instance.*\(instance\.transform\)/,
  );
  assert.equal(await pageSnapshot(), before);
  await flcm.edit(rowRect.id, { rotation: 0, opacity: 0.5 });
  assert.equal(rowRect.opacity, 0.5);
  // Figma reads an unrotated layer's rotation as -0 here, which strict equality tells from 0.
  assert.ok(rowRect.rotation === 0);
});

test("the instance root takes size, bounds and aspect", async () => {
  const fx = await cardFixture();
  await flcm.edit(fx.inst.id, { width: 360 });
  assert.equal(fx.inst.width, 360);
  await flcm.edit(fx.inst.id, { minWidth: 300 });
  assert.equal(fx.inst.minWidth, 300);
  await flcm.edit(fx.inst.id, { aspectRatio: 1.5 });
  assert.ok(fx.inst.targetAspectRatio);
  assert.equal(fx.definition.width, 320); // the component is untouched
});

// The root's direction follows its component on every route that can set it: matching restates,
// a different one refuses with zero writes.
const ROOT_DIRECTION_ROUTES: Record<string, (fx: Fixture, mode: string) => Promise<unknown>> = {
  "flcm.edit": (fx, mode) => flcm.edit(fx.inst.id, { opacity: 0.5, layout: { mode, gap: 20 } } as never),
  "flcm.editMany": (fx, mode) => flcm.editMany([{ id: fx.bystander.id, name: "Changed" }, { id: fx.inst.id, layout: { mode } }] as never),
  render: (fx, mode) => flcm.render({ type: "INSTANCE", componentId: fx.card.id, layout: { mode } } as never),
  "live-tree placement": (fx, mode) => flcm.append(fx.bystander.id, { id: fx.inst.id, layout: { mode } } as never),
  clone: (fx, mode) => flcm.clone(fx.inst.id, { layout: { mode } } as never),
};

for (const [route, write] of Object.entries(ROOT_DIRECTION_ROUTES)) {
  test(`an instance root's direction follows its component through ${route}`, async () => {
    const fx = await cardFixture();
    const before = await pageSnapshot();
    await assert.rejects(write(fx, "row"), /\(instance\.root-layout-mode\)/);
    assert.equal(await pageSnapshot(), before);
    await write(fx, "column");
    assert.equal(fx.inst.layoutMode, "VERTICAL");
  });
}

for (const retarget of ["swap", "variant"] as const) {
  test(`a ${retarget}'s root direction is judged against the incoming component, with zero writes on refusal`, async () => {
    const variants = ["Size=Small, State=Default", "Size=Large, State=Default", "Size=Large, State=Hover"].map((name) => {
      const c = figma.createComponent();
      c.name = name;
      figma.currentPage.appendChild(c);
      return c;
    });
    figma.combineAsVariants(variants, figma.currentPage).name = "Button";
    variants[1].layoutMode = "HORIZONTAL";
    variants[2].layoutMode = "VERTICAL";
    const inst = await live(await flcm.render({ type: "INSTANCE", componentId: variants[1].id }));
    const changes = retarget === "swap" ? { componentId: variants[2].id } : { componentProperties: { State: "Hover" } };
    const before = await pageSnapshot();
    await assert.rejects(
      flcm.edit(inst.id, { ...changes, opacity: 0.5, layout: { mode: "row", gap: 20 } } as never),
      /\(instance\.root-layout-mode\)/,
    );
    assert.equal(await pageSnapshot(), before);
    await flcm.editMany([{ id: inst.id, ...changes, layout: { mode: "column", gap: 20 } }] as never);
    assert.equal((await inst.getMainComponentAsync()).id, variants[2].id);
    assert.equal(inst.itemSpacing, 20);
  });
}

test("own and inherited slot content take resize and direction; an instance placed there locks its own layers", async () => {
  const fx = await cardFixture();
  const filled = await flcm.render({
    type: "INSTANCE", componentId: fx.card.id, left: 2000,
    overrides: {
      [fx.pathOf("Slot")]: {
        children: [
          { type: "FRAME", key: "own", width: 60, height: 20, layout: { mode: "row" } },
          { type: "INSTANCE", key: "slotBadge", componentId: fx.badge.id },
        ],
      },
    },
  } as never);
  const own = await live(specNode(filled, "own"));
  await flcm.edit(own.id, { width: 90, rotation: 15, layout: { mode: "column" } });
  assert.equal(own.width, 90);
  // Figma reads rotation back from a float32 transform.
  assert.ok(Math.abs(own.rotation + 15) < 0.001);
  assert.equal(own.layoutMode, "VERTICAL");
  const inherited = layerOf(fx.inst, "Inherited");
  await flcm.edit(inherited.id, { width: 150, layout: { mode: "column" } });
  assert.equal(inherited.width, 150);
  assert.equal(inherited.layoutMode, "VERTICAL");
  const slotBadge = await live(specNode(filled, "slotBadge"));
  await flcm.edit(slotBadge.id, { width: 44 });
  assert.equal(slotBadge.width, 44);
  const dot = layerOf(slotBadge, "Dot");
  await assert.rejects(flcm.edit(dot.id, { width: 14 }), /\(instance\.explicit-resize\)/);
  assert.equal(dot.width, 8);
});
