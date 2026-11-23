/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { specNode } from "../../harness/spec-node.js";
// flcm.component / flcm.variants — MAKING a component. What must not regress silently: a compiled node is
// rendered exactly as flcm.render would render it and then promoted (layout, fill and keys intact,
// and the handle is the COMPONENT's, not the frame's), a live node is promoted where it stands,
// every property type lands with the right default and its binding actually drives an instance, a
// slot is a bound FRAME (never an invented 100×100 box), variants combine into a set an instance can
// select from — and every refusal fires with zero writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";

import { component, variants } from "./component.js";
import { render, append } from "./structure.js";
import { edit } from "./edit.js";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./warnings.js";

// A refusal pinned by its fields and the words that make it actionable, not by its whole sentence.
function refused(fields: { kind?: string; path?: string; node?: Record<string, unknown> }, reason: RegExp) {
  return (err: any): boolean => {
    for (const [key, value] of Object.entries(fields)) {
      if (key === "node") for (const [k, v] of Object.entries(value as object)) assert.equal(err.node?.[k], v, "node." + k);
      else assert.equal(err[key], value, key);
    }
    assert.match(err.reason, reason);
    return true;
  };
}

// A bare component to swap in — the value an `instance_swap` property points at.
function badgeComponent(figma: ReturnType<typeof createFigmaMock>, name: string) {
  const comp = figma.createComponent();
  comp.name = name;
  figma.currentPage.appendChild(comp);
  return comp;
}

// A "Chip" carrying one property of every type flcm can declare, each bound to the node it drives.
async function chipComponent() {
  const figma = createFigmaMock();
  const badge = badgeComponent(figma, "Badge A");
  const out = await component(
    {
      type: "FRAME",
      key: "chip",
      fill: "#0000ff",
      layout: { mode: "row", gap: 4, padding: 8 },
      children: [
        {
          type: "RECTANGLE",
          key: "icon",
          width: 12,
          height: 12,
          fill: "#ffffff",
          componentPropertyReferences: { visible: "Icon" },
        },
        {
          type: "TEXT",
          text: "Label",
          key: "label",
          componentPropertyReferences: { text: "Label" },
        },
        {
          type: "INSTANCE",
          componentId: badge.id,
          key: "badge",
          componentPropertyReferences: { componentId: "Badge" },
        },
        {
          type: "FRAME",
          key: "trailing",
          width: 20,
          height: 20,
          componentPropertyReferences: { slot: "Trailing" },
        },
      ],
    },
    {
      name: "Chip",
      description: "A compact labelled chip.",
      propertyDefinitions: {
        Icon: { type: "boolean" },
        Label: { type: "text" },
        Badge: { type: "instance_swap" },
        Trailing: { type: "slot" },
      },
    },
  );
  const comp = await figma.getNodeByIdAsync(out.id);
  return { figma, badge, out, comp };
}

test("a compiled node renders as render would, then becomes the COMPONENT the handle names", async () => {
  const { figma, out, comp } = await chipComponent();
  assert.equal(comp.type, "COMPONENT");
  assert.equal(comp.name, "Chip");
  assert.equal(comp.description, "A compact labelled chip.");
  // The body rendered exactly as flcm.render would have rendered it.
  assert.equal(comp.layoutMode, "HORIZONTAL");
  assert.equal(comp.itemSpacing, 4);
  assert.deepEqual(comp.fills[0].color, { r: 0, g: 0, b: 1 });
  assert.equal(comp.children.length, 4);
  // The COMPONENT is a NEW node, so the root's key had to ride across — `keyed` names the component
  // itself, not the frame that no longer exists.
  assert.equal(specNode(out, "chip").id, comp.id);
  assert.equal(out.id, comp.id);
  assert.equal(specNode(out, "label").id, comp.children[1].id);
  // The promoted frame is gone from the page; the component stands in its place.
  assert.deepEqual(
    figma.currentPage.children.map((c: any) => c.type),
    ["COMPONENT", "COMPONENT"],
  );
});

test("every property type lands with a derived default, and its binding drives an instance", async () => {
  const { figma, badge, comp } = await chipComponent();
  const definitions = comp.componentPropertyDefinitions;
  const full = (bare: string) => Object.keys(definitions).find((n) => n.split("#")[0] === bare)!;
  // Names are minted suffixed, like live; the defaults were derived from the bound nodes.
  assert.notEqual(full("Label"), "Label");
  assert.deepEqual(definitions[full("Icon")], { type: "BOOLEAN", defaultValue: true });
  assert.deepEqual(definitions[full("Label")], { type: "TEXT", defaultValue: "Label" });
  assert.deepEqual(definitions[full("Badge")], { type: "INSTANCE_SWAP", defaultValue: badge.id });
  assert.deepEqual(definitions[full("Trailing")], { type: "SLOT", defaultValue: "" });
  // The bindings themselves were written in Figma's WIRE spellings, against the suffixed names.
  assert.deepEqual(comp.children[0].componentPropertyReferences, { visible: full("Icon") });
  assert.deepEqual(comp.children[1].componentPropertyReferences, { characters: full("Label") });
  assert.deepEqual(comp.children[2].componentPropertyReferences, { mainComponent: full("Badge") });
  assert.deepEqual(comp.children[3].componentPropertyReferences, {
    slotContentId: full("Trailing"),
  });

  // An instance of it: the bound frame reads back as a SLOT, and the properties drive their layers.
  const stamped = await render({ type: "INSTANCE", componentId: comp.id, key: "chip1" });
  const inst = await figma.getNodeByIdAsync(stamped.id);
  assert.equal(inst.children[3].type, "SLOT");
  assert.equal(inst.children[3].width, 20); // the bound frame's own layout, not an invented box
  assert.equal(inst.children[1].characters, "Label");

  const other = badgeComponent(figma, "Badge B");
  await edit(inst.id, { componentProperties: { Label: "Save", Icon: false, Badge: other.id } });
  assert.equal(inst.children[1].characters, "Save");
  assert.equal(inst.children[0].visible, false);
  assert.equal(inst.children[2].mainComponent, other);
});

test("a derived instance_swap default is the variant the bound instance actually stamps", async () => {
  const figma = createFigmaMock();
  const small = await component({ type: "FRAME", width: 10, height: 10 }, { name: "Icon" });
  const large = await component({ type: "FRAME", width: 20, height: 20 }, { name: "Icon" });
  const set = await variants(
    [
      { component: small, variant: { Size: "S" } },
      { component: large, variant: { Size: "L" } },
    ],
    { name: "Icon" },
  );
  const out = await component(
    {
      type: "FRAME",
      width: 40,
      height: 40,
      children: [
        {
          type: "INSTANCE",
          componentId: set,
          componentProperties: { Size: "L" },
          componentPropertyReferences: { componentId: "Icon" },
        },
      ],
    },
    { name: "Chip", propertyDefinitions: { Icon: { type: "instance_swap" } } },
  );
  const comp = await figma.getNodeByIdAsync(out.id);
  const definitions = comp.componentPropertyDefinitions;
  const full = Object.keys(definitions).find((n: string) => n.split("#")[0] === "Icon")!;
  // The set's DEFAULT variant is "Size=S"; the bound instance stamps "Size=L", and the derived
  // default is the component the node it was derived from actually points at.
  assert.equal(comp.children[0].mainComponent.name, "Size=L");
  assert.equal(definitions[full].defaultValue, comp.children[0].mainComponent.id);
});

// The live twin: an existing instance re-pointed to another variant in the promoting call itself.
test("a live bound instance that changes variant in the promotion defaults to the variant it lands on", async () => {
  const figma = createFigmaMock();
  const small = await component({ type: "FRAME", width: 10, height: 10 }, { name: "Icon" });
  const large = await component({ type: "FRAME", width: 20, height: 20 }, { name: "Icon" });
  const set = await variants(
    [{ component: small, variant: { Size: "S" } }, { component: large, variant: { Size: "L" } }],
    { name: "Icon" },
  );
  const row = await render({ type: "FRAME", width: 40, height: 40, children: [{ type: "INSTANCE", componentId: set }] });
  const out = await component(
    { id: row.id, children: [{ id: row.children![0].id, componentProperties: { Size: "L" }, componentPropertyReferences: { componentId: "Icon" } }] },
    { propertyDefinitions: { Icon: { type: "instance_swap" } } },
  );
  const comp = await figma.getNodeByIdAsync(out.id);
  assert.equal(comp.children[0].mainComponent.name, "Size=L");
  assert.equal(Object.values<any>(comp.componentPropertyDefinitions)[0].defaultValue, comp.children[0].mainComponent.id);
});

test("several binders that show the same content share it as the default", async () => {
  const figma = createFigmaMock();
  const out = await component(
    {
      type: "FRAME",
      children: [
        { type: "TEXT", text: "Menu", componentPropertyReferences: { text: "Label" } },
        { type: "TEXT", text: "Menu", componentPropertyReferences: { text: "Label" } },
      ],
    },
    { propertyDefinitions: { Label: { type: "text" } } },
  );
  const comp = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual(Object.values(comp.componentPropertyDefinitions), [{ type: "TEXT", defaultValue: "Menu" }]);
});

test("a new component lands clear of what is on the page, exactly as render does", async () => {
  const figma = createFigmaMock();
  await render({ type: "FRAME", name: "first", width: 100, height: 100 });
  const out = await component({ type: "FRAME", name: "second", width: 100, height: 100 }, { name: "Card" });
  const comp = await figma.getNodeByIdAsync(out.id);
  assert.deepEqual([comp.x, comp.y], [200, 0]);
});

test("a live frame is promoted where it stands, keeping its keys", async () => {
  const figma = createFigmaMock();
  const built = await render({
    type: "FRAME",
    key: "card",
    name: "Card",
    width: 200,
    height: 100,
    fill: "#ff0000",
    children: [{ type: "RECTANGLE", key: "dot", width: 8, height: 8, visible: false }],
  });
  // Promoted as its own returned data, binding the live dot: its hidden state IS the default.
  const out = await component(
    { ...built, children: [{ ...built.children![0], componentPropertyReferences: { visible: "Muted" } }] },
    { name: "Card", propertyDefinitions: { Muted: { type: "boolean" } } },
  );
  const comp = await figma.getNodeByIdAsync(out.id);
  assert.equal(comp.type, "COMPONENT");
  assert.equal(comp.name, "Card");
  assert.equal(comp.width, 200);
  assert.deepEqual(comp.fills[0].color, { r: 1, g: 0, b: 0 });
  // Both keys survive the conversion — the child's on the node itself, the root's on the new node.
  assert.equal(specNode(out, "card").id, comp.id);
  assert.equal(specNode(out, "dot").id, comp.children[0].id);
  const defaults = Object.values(comp.componentPropertyDefinitions) as {
    type: string;
    defaultValue: unknown;
  }[];
  assert.deepEqual(defaults, [{ type: "BOOLEAN", defaultValue: false }]);
  assert.equal(comp.children[0].visible, false);
});

test("flcm.variants folds components into a set an instance selects from", async () => {
  const figma = createFigmaMock();
  const make = async (label: string) =>
    (
      await component(
        { type: "FRAME", width: 80, height: 24, children: [{ type: "TEXT", text: label }] },
        { name: label },
      )
    ).id;
  const small = await make("Small");
  const large = await make("Large");
  const largeHover = await make("Large hover");

  const set = await variants(
    [
      { component: small, variant: { Size: "Small", State: "Default" } },
      { component: large, variant: { State: "Default", Size: "Large" } }, // axis ORDER is free
      { component: largeHover, variant: { Size: "Large", State: "Hover" } },
    ],
    { name: "Button", description: "The button." },
  );
  const live = await figma.getNodeByIdAsync(set.id);
  assert.equal(live.type, "COMPONENT_SET");
  assert.equal(live.name, "Button");
  assert.equal(live.description, "The button.");
  // The members were renamed into Figma's axis grammar, in the FIRST entry's key order, and the set
  // took the first member's slot on the page.
  assert.deepEqual(
    live.children.map((c: any) => c.name),
    ["Size=Small, State=Default", "Size=Large, State=Default", "Size=Large, State=Hover"],
  );
  assert.equal(figma.currentPage.children.indexOf(live), 0);
  assert.deepEqual(Object.keys(live.componentPropertyDefinitions), ["Size", "State"]);

  // The set is now an INSTANCE target, and the combination selects a member as a whole.
  const out = await render({
    type: "INSTANCE",
    componentId: set.id,
    componentProperties: { Size: "Large", State: "Hover" },
  });
  assert.equal((await figma.getNodeByIdAsync(out.id)).mainComponent, live.children[2]);
});

test("a binding meets its definition on one trimmed spelling", async () => {
  createFigmaMock();
  await component(
    { type: "FRAME", width: 10, height: 10, children: [{ type: "TEXT", text: "Hi", componentPropertyReferences: { text: "Label " } }] },
    { propertyDefinitions: { " Label": { type: "text" } } },
  );
});

// Figma keeps one name for a slot frame and its property; a mismatch would silently lose the frame's.
test("a slot frame named apart from its property is refused, with zero writes", async () => {
  const figma = createFigmaMock();
  await assert.rejects(
    component(
      { type: "FRAME", width: 10, height: 10, children: [{ type: "FRAME", name: "Body", componentPropertyReferences: { slot: "Content" } }] },
      { propertyDefinitions: { Content: { type: "slot" } } },
    ),
    /a frame named "Body" can't be bound to slot "Content"/,
  );
  assert.equal(figma.currentPage.children.length, 0);
});

test("what a component call refuses, with zero writes", async () => {
  const { figma, comp } = await chipComponent();
  const before = figma.currentPage.children.length;
  const body = () => ({
    type: "FRAME",
    width: 10,
    height: 10,
    children: [{ type: "TEXT", text: "Hi", componentPropertyReferences: { text: "Label" } }],
  });

  // A variant axis is the SET's to mint, not a component's to declare.
  await assert.rejects(
    component(
      { type: "FRAME", width: 10, height: 10 },
      { propertyDefinitions: { Size: { type: "variant" } as never } },
    ),
    /a variant axis is not declared on a component — the axes come from the SET.*flcm\.variants/s,
  );
  // A binding naming a property this call doesn't declare, and one whose type doesn't match.
  await assert.rejects(
    component(body(), { propertyDefinitions: { Caption: { type: "text" } } }),
    refused({ kind: "authoring", path: "flcm.component.spec.children[0].componentPropertyReferences.text" }, /property "Label" isn't declared by this call — its propertyDefinitions are "Caption"/),
  );
  await assert.rejects(
    component(body(), { propertyDefinitions: { Label: { type: "boolean" } } }),
    refused({ path: "flcm.component.spec.children[0].componentPropertyReferences.text" }, /`text` is driven by a "text" property, and "Label" is declared "boolean"\. Bind it from `visible`/),
  );
  // A slot nobody binds would leave an unpositioned box in the component.
  await assert.rejects(
    component(
      { type: "FRAME", width: 10, height: 10 },
      { propertyDefinitions: { Trailing: { type: "slot" } } },
    ),
    /no frame is bound to it/,
  );
  await assert.rejects(
    component(
      {
        type: "FRAME",
        width: 10,
        height: 10,
        children: [
          { type: "FRAME", componentPropertyReferences: { slot: "T" } },
          { type: "FRAME", componentPropertyReferences: { slot: "T" } },
        ],
      },
      { propertyDefinitions: { T: { type: "slot" } } },
    ),
    /2 frames are bound to slot property "T" \(at flcm\.component\.spec\.children\[0\], flcm\.component\.spec\.children\[1\]\), and a slot is one hole/,
  );
  // A property nothing binds has no layer to read its default off — and none can be stated instead.
  await assert.rejects(
    component(
      { type: "FRAME", width: 10, height: 10 },
      { propertyDefinitions: { Label: { type: "text" } } },
    ),
    /nothing in this call binds "Label"\. A property's default IS its bound layer's content/,
  );
  await assert.rejects(
    component(body(), { propertyDefinitions: { Label: { type: "text", defaultValue: "Link 1" } as never } }),
    /unknown prop "defaultValue".*A property's default is its bound layer's content/,
  );
  // Two binders showing different content: whichever won, the binding would overwrite the other.
  await assert.rejects(
    component(
      {
        type: "FRAME",
        width: 10,
        height: 10,
        children: [
          { type: "TEXT", name: "Home", text: "Home", componentPropertyReferences: { text: "Link" } },
          { type: "TEXT", name: "About", text: "About", componentPropertyReferences: { text: "Link" } },
        ],
      },
      { propertyDefinitions: { Link: { type: "text" } } },
    ),
    /2 layers bind "Link" and show different text — "Home" at flcm\.component\.spec\.children\[0\] is "Home", "About" at flcm\.component\.spec\.children\[1\] is "About"/,
  );
  // The subject itself.
  await assert.rejects(component(comp.id), /is already a component — there is nothing to promote/);
  const stamped = await render({ type: "INSTANCE", componentId: comp.id });
  await assert.rejects(component(stamped.id), /Figma would WRAP it in a new component/);
  await assert.rejects(
    component(stamped.id + ";" + comp.children[1].id),
    /no live node|has no sublayer|is inside INSTANCE/,
  );
  // A component's own sublayer: live's createComponentFromNode throws on it, so flcm names it first.
  await assert.rejects(
    component(comp.children[0].id),
    refused({ kind: "figma", node: { id: comp.children[0].id } }, /is inside COMPONENT "Chip".*won't make a component out of a component's own sublayer/s),
  );
  // The compiled form gates its root the same way — a leaf root would be wrapped, not converted, and
  // the root's key would land on the wrapper rather than the node the author keyed.
  await assert.rejects(
    component({ type: "TEXT", text: "Hi", key: "t" }),
    refused({ node: { type: "TEXT" } }, /a component's root is a frame/),
  );
  await assert.rejects(
    component({ type: "INSTANCE", componentId: comp.id }),
    refused({ node: { type: "INSTANCE" } }, /can't be an instance.*WRAP/s),
  );
  // A slot and a default-less property both need the compiled form, and the target form says so rather
  // than naming a compiler word the call has no authored tree to carry.
  const plain = (await render({ type: "FRAME", key: "plain", width: 10, height: 10 })).id;
  await assert.rejects(
    component(plain, { propertyDefinitions: { T: { type: "slot" } } }),
    /slot property "T" is declared but no frame is bound/,
  );
  await assert.rejects(
    component(plain, { propertyDefinitions: { Label: { type: "text" } } }),
    /nothing in this call binds "Label".*a bare target has no layer to bind.*flcm\.editMany/s,
  );
  assert.equal(figma.currentPage.children.length, before + 2); // only the instance and the plain frame landed
});

test("what a variants call refuses, with zero writes", async () => {
  const figma = createFigmaMock();
  const make = async (name: string) =>
    (await component({ type: "FRAME", width: 10, height: 10 }, { name })).id;
  const a = await make("A");
  const b = await make("B");
  const plain = (await render({ type: "FRAME", key: "plain", width: 10, height: 10 })).id;
  const before = figma.currentPage.children.length;

  await assert.rejects(
    variants([{ component: a, variant: { Size: "Small" } }] as never, {} as never),
    refused({ path: "flcm.variants.options.name" }, /must be a non-empty string/),
  );
  await assert.rejects(
    variants(
      [
        { component: a, variant: { Size: "Small" } },
        { component: b, variant: { State: "Hover" } },
      ],
      { name: "X" },
    ),
    /every entry names the SAME axes.*first entry names "Size".*missing "Size".*adds "State"/s,
  );
  await assert.rejects(
    variants(
      [
        { component: a, variant: { Size: "Small" } },
        { component: b, variant: { Size: "Small" } },
      ],
      { name: "X" },
    ),
    refused({ path: "flcm.variants.entries[1]" }, /entries\[0\] is "Size=Small" too, and every combination in a set is unique/),
  );
  await assert.rejects(
    variants([{ component: a, variant: { Size: "Sm, Lg" } }], { name: "X" }),
    /can't contain "=" or ","/,
  );
  await assert.rejects(
    variants([{ component: plain, variant: { Size: "Small" } }], { name: "X" }),
    /is not a component\. Make it one first: flcm\.component\(target\)/,
  );
  assert.equal(figma.currentPage.children.length, before);

  // The slot the set takes is counted among the SURVIVORS: the entries name B first, and B's own
  // page index (1) is a slot that no longer exists once A and B have both left the page.
  const keeper = (await render({ type: "FRAME", key: "keeper", width: 10, height: 10 })).id;
  const set = await variants(
    [
      { component: b, variant: { Size: "L" } },
      { component: a, variant: { Size: "S" } },
    ],
    { name: "Button" },
  );
  assert.deepEqual(
    figma.currentPage.children.map((c: any) => c.id),
    [set.id, plain, keeper],
  );

  // Combined once, a component belongs to that set — a second call names the set it is in.
  await assert.rejects(
    variants([{ component: a, variant: { Size: "Small" } }], { name: "Other" }),
    refused({ node: { id: a } }, /already a variant of COMPONENT_SET "Button"/),
  );
});

test("variants refuse members whose same-named text properties hold different copy, naming each", async () => {
  const figma = createFigmaMock();
  const card = async (name: string, title: string) =>
    (
      await component(
        { type: "FRAME", children: [{ type: "TEXT", text: title, componentPropertyReferences: { text: "Title" } }] },
        { name, propertyDefinitions: { Title: { type: "text" } } },
      )
    ).id;
  const a = await card("A", "Welcome");
  const b = await card("B", "Pricing");
  const c = await card("C", "Welcome");
  const before = figma.currentPage.children.length;

  await assert.rejects(
    variants(
      [
        { component: a, variant: { Kind: "A" } },
        { component: b, variant: { Kind: "B" } },
      ],
      { name: "Card" },
    ),
    refused(
      { kind: "authoring", path: "flcm.variants.entries[0].component" },
      /"Title" with different copy.*entries\[0\] \("A"\) is "Welcome", entries\[1\] \("B"\) is "Pricing".*Make the values agree.*"Title": null.*instance overrides/s,
    ),
  );
  assert.equal(figma.currentPage.children.length, before);

  // Members that agree combine as before.
  const set = await variants(
    [
      { component: a, variant: { Kind: "A" } },
      { component: c, variant: { Kind: "C" } },
    ],
    { name: "Card" },
  );
  assert.equal((await figma.getNodeByIdAsync(set.id)).type, "COMPONENT_SET");
});

test("a binding means nothing with no declaring component behind it — every other verb refuses it by name", async () => {
  const figma = createFigmaMock();
  const bound = () => ({
    type: "FRAME",
    width: 10,
    height: 10,
    children: [{ type: "TEXT", text: "Hi", componentPropertyReferences: { text: "Label" } }],
  });
  await assert.rejects(
    render(bound()),
    /flcm\.render: `componentPropertyReferences`.*nothing here declares one/s,
  );
  await render({ type: "FRAME", key: "host", width: 100, height: 100 });
  await assert.rejects(
    append("host", bound()),
    /flcm\.append: `componentPropertyReferences`.*nothing here declares one/s,
  );
  // Under edit the word exists (it binds a component's own sublayer — see component-edit.test.ts),
  // but on a node outside every component there is nothing for it to point at.
  await assert.rejects(
    edit("host", { componentPropertyReferences: { visible: "Icon" } }),
    /is not inside a component, so no component declares a property for this to point at/,
  );
  assert.equal(figma.currentPage.children.length, 1);
});

test("component rejects binding fields that the node cannot bind", async () => {
  createFigmaMock();
  await assert.rejects(
    component({
      type: "FRAME",
      children: [{ type: "TEXT", text: "Hi", componentPropertyReferences: { slot: "T" } }],
    }),
    refused({ kind: "authoring", path: "flcm.component.spec.children[0].componentPropertyReferences" }, /a TEXT doesn't take the binding field "slot": `slot` marks the FRAME that IS the slot/),
  );
  await assert.rejects(
    component({ type: "FRAME", componentPropertyReferences: { text: "Label" } }),
    refused({ kind: "authoring", path: "flcm.component.spec.componentPropertyReferences" }, /a FRAME doesn't take the binding field "text": `text` drives a TEXT node's content, so it belongs to TEXT\. A FRAME takes only "visible", "slot"\./),
  );
  await assert.rejects(
    component({
      type: "FRAME",
      children: [{ type: "RECTANGLE", componentPropertyReferences: { visible: 3 } as never }],
    }),
    /a binding names the component property that drives this field/,
  );
  await assert.rejects(
    component({
      type: "FRAME",
      children: [{ type: "RECTANGLE", componentPropertyReferences: "Icon" as never }],
    }),
    /must be an object naming which component property drives which field/,
  );
});
