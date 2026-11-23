/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { addVariants } from "./component.js";
import { edit } from "./edit.js";
import { get } from "./read.js";
import { EMPTY_WARNING_CHECKPOINT, warnings } from "./warnings.js";

let figma: any;
beforeEach(() => { figma = createFigmaMock(); warnings.discardFrom(EMPTY_WARNING_CHECKPOINT); });

// A card set as baa-213 had it: each variant's title, badge, image slot and icon bound to the set's
// properties. Its members' native clone drops every binding, as live does before placement.
function cardSet() {
  const icons = [figma.createComponent(), figma.createComponent()];
  for (const icon of icons) figma.currentPage.appendChild(icon);
  const member = (state: string, x: number) => {
    const card = figma.createComponent(); card.name = "State=" + state; card.x = x; card.y = 20;
    card.resize(100, 80);
    const title = figma.createText(); title.name = "Title"; title.characters = "Headline";
    const badge = figma.createRectangle(); badge.name = "Badge";
    const image = figma.createFrame(); image.name = "Image";
    const icon = icons[0].createInstance(); icon.name = "Icon";
    for (const layer of [title, badge, image, icon]) card.appendChild(layer);
    return card;
  };
  const members = [member("Default", 20), member("Hover", 140)];
  const set = figma.combineAsVariants(members, figma.currentPage);
  set.resize(260, 120);
  const ids = {
    text: set.addComponentProperty("Title", "TEXT", "Headline"),
    visible: set.addComponentProperty("Badge", "BOOLEAN", true),
    slot: set.addComponentProperty("Image", "SLOT", ""),
    swap: set.addComponentProperty("Icon", "INSTANCE_SWAP", icons[0].id),
  };
  for (const card of members) {
    card.children[0].componentPropertyReferences = { characters: ids.text };
    card.children[1].componentPropertyReferences = { visible: ids.visible };
    card.children[2].componentPropertyReferences = { slotContentId: ids.slot };
    card.children[3].componentPropertyReferences = { mainComponent: ids.swap };
    const nativeClone = card.clone.bind(card);
    card.clone = () => {
      const copy = nativeClone();
      for (const layer of copy.findAll()) layer.componentPropertyReferences = {};
      return copy;
    };
  }
  return { set, members, ids, icons };
}

test("a set grows a new axis by copying its own variants, every binding kept and nothing overlapping", async () => {
  const { set, members, ids, icons } = cardSet();
  const placed = members[1].createInstance();
  const added = await addVariants(set.id, [
    { from: members[0].id, variant: { Shape: "Round" } },
    { from: members[1].id, variant: { Shape: "Round" } },
  ]);

  assert.deepEqual(set.children.map((n: any) => n.name), [
    "State=Default, Shape=Default", "State=Hover, Shape=Default", "State=Default, Shape=Round", "State=Hover, Shape=Round",
  ]);
  // The reply says what was guessed, with the one call that renames it.
  assert.ok(warnings.summary().some((line) => line.includes('added axis "Shape"; the 2 existing variants are Shape=Default') &&
    line.includes("flcm.edit(" + JSON.stringify(set.id) + ', { propertyDefinitions: { "Shape": { variantOptions: ["Default","Round"] } } }), "Default" replaced by its name')));
  const copies = await Promise.all(added.map((handle) => figma.getNodeByIdAsync(handle.id)));
  for (const copy of copies) {
    assert.deepEqual(copy.children.map((n: any) => n.componentPropertyReferences), [
      { characters: ids.text }, { visible: ids.visible }, { slotContentId: ids.slot }, { mainComponent: ids.swap },
    ]);
    // The properties drive the copy's instances, not just its references.
    const instance = copy.createInstance();
    instance.setProperties({ [ids.text]: "Sale", [ids.visible]: false, [ids.swap]: icons[1].id });
    assert.equal(instance.children[0].characters, "Sale");
    assert.equal(instance.children[1].visible, false);
    assert.equal(instance.children[3].mainComponent.id, icons[1].id);
    assert.equal(instance.children[2].type, "SLOT");
  }
  // A row below the originals, inside a set grown to hold it.
  assert.ok(copies.every((copy) => copy.y >= 120));
  assert.notEqual(copies[0].x, copies[1].x);
  assert.ok(set.height >= Math.max(...copies.map((copy) => copy.y + copy.height)));
  assert.equal(placed.mainComponent, members[1]);
  assert.equal((await get(set.id)).node.warnings, undefined, "no variant is left unbound, and the axis note isn't pinned to the set");
});

test("an entry the set can't hold is refused before anything is written", async () => {
  const { set, members } = cardSet();
  const before = set.children.map((n: any) => n.name);
  await assert.rejects(addVariants(set.id, [{ from: members[0].id, variant: { Shape: "Default" } }]),
    { kind: "authoring", message: /"State=Default, Shape=Default", the same combination as the existing variant.*Every existing variant takes Shape=Default/ });
  await assert.rejects(addVariants(set.id, [{ from: members[0].id, variant: { State: "Hover" } }]),
    { kind: "authoring", message: /"State=Hover", the same combination as the existing variant "State=Hover"/ });
  await assert.rejects(addVariants(set.id, [
    { from: members[0].id, variant: { State: "Pressed" } },
    { from: members[1].id, variant: { State: "Pressed" } },
  ]), { kind: "authoring", message: /same combination as entries\[0\]/ });
  const stray = figma.createComponent(); figma.currentPage.appendChild(stray);
  await assert.rejects(addVariants(set.id, [{ from: stray.id, variant: { State: "Pressed" } }]), { kind: "authoring", message: /flcm\.clone/ });
  assert.deepEqual(set.children.map((n: any) => n.name), before);
});

test("a read of a set names the layers a raw clone left unbound", async () => {
  const { set, members } = cardSet();
  const raw = members[0].clone(); set.appendChild(raw); raw.name = "State=Pressed";
  const read = await get(set.id);
  const [warning] = read.node.warnings ?? [];
  assert.ok(warning, "the set's read carries the gap");
  for (const layer of ["Title", "Badge", "Image", "Icon"]) assert.match(warning.message, new RegExp('"' + layer + '" is unbound from property "' + layer + '"'));
  assert.match(warning.message, new RegExp("in 1 variant\\(s\\) of .* while 2 bind it.*: " + raw.children[0].id));
  assert.match(warning.message, /flcm\.edit\(id, \{ componentPropertyReferences: \{ text: "Title" \} \}\)/);
});

test("variantOptions renames a set axis's values by name, so a reorder renames nothing", async () => {
  const { set, members } = cardSet();
  const placed = members[1].createInstance();
  await edit(set.id, { propertyDefinitions: { State: { variantOptions: ["Hover", "Default"] } } } as any);
  assert.deepEqual(set.children.map((n: any) => n.name), ["State=Default", "State=Hover"]);

  // A read's own spelling, type included, renames too.
  await edit(set.id, { propertyDefinitions: { State: { type: "variant", variantOptions: ["Rest", "Hover"] } } } as any);
  assert.deepEqual(set.children.map((n: any) => n.name), ["State=Rest", "State=Hover"]);
  assert.equal(placed.mainComponent, members[1], "an instance stays on its variant");

  await assert.rejects(edit(set.id, { propertyDefinitions: { State: { variantOptions: ["Rest", "Pressed", "Focus"] } } } as any),
    { kind: "authoring", message: /drops "Hover" and adds "Pressed", "Focus"/ });
  assert.deepEqual(set.children.map((n: any) => n.name), ["State=Rest", "State=Hover"]);
});
