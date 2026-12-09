/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clone } from "./structure.js";

async function createLiveText(characters: string) {
  const text = figma.createText();
  await figma.loadFontAsync(text.fontName as FontName);
  text.characters = characters;
  return text;
}
// A set whose one variant can't clash with the fixture's.
function otherSet() {
  const member = figma.createComponent(); member.name = "State=Other";
  return figma.combineAsVariants([member], figma.currentPage);
}
// Into its own set a copy needs values of its own (structure.ts assertCloneIsANewVariant).
const NEW_VARIANT = { name: "State=Copy" };
// Figma's native clone of a variant lands on the page without its bindings, which clone restores.
async function fixture() {
  const source = figma.createComponent();
  const text = await createLiveText("Default"); text.name = "duplicate";
  const visible = figma.createRectangle(); visible.name = "duplicate";
  const content = figma.createFrame(); content.name = "Content";
  const placeholder = figma.createRectangle(); placeholder.name = "Placeholder"; content.appendChild(placeholder);
  source.appendChild(text); source.appendChild(visible); source.appendChild(content);
  source.name = "State=Default";
  const set = figma.combineAsVariants([source], figma.currentPage);
  const t = set.addComponentProperty("Same", "TEXT", "Default");
  const b = set.addComponentProperty("Same", "BOOLEAN", true);
  const slot = set.addComponentProperty("Content", "SLOT", "");
  text.componentPropertyReferences = { characters: t };
  visible.componentPropertyReferences = { visible: b };
  content.componentPropertyReferences = { slotContentId: slot };
  return { source, set };
}
for (const context of ["same-set", "standalone", "different-set"]) {
  test("variant bindings survive " + context + " clone and control actual instance children", async () => {
    const { source, set } = await fixture();
    const before = JSON.stringify(source.children.map((n: any) => n.componentPropertyReferences));
    let destination: any = set;
    if (context === "standalone") destination = figma.currentPage;
    if (context === "different-set") {
      destination = otherSet();
      destination.addComponentProperty("Same", "TEXT", "Unrelated");
    }
    const result = context === "same-set" ? await clone(source.id, NEW_VARIANT, destination.id) : await clone(source.id, destination.id);
    const copy: any = await figma.getNodeByIdAsync(result.id);
    const owner = context === "standalone" ? copy : destination;
    const refs = copy.children.map((n: any) => n.componentPropertyReferences);
    assert.notEqual(refs[0].characters, refs[1].visible);
    const instance = copy.createInstance();
    instance.setProperties({ [refs[0].characters]: "Changed", [refs[1].visible]: false });
    assert.equal(instance.children[0].characters, "Changed"); assert.equal(instance.children[1].visible, false);
    assert.equal(owner.componentPropertyDefinitions[refs[2].slotContentId].type, "SLOT");
    assert.equal(instance.children[2].type, "SLOT"); assert.equal(instance.children[2].children[0].name, "Placeholder");
    assert.equal(owner.componentPropertyDefinitions[refs[0].characters].defaultValue, "Default");
    assert.equal(JSON.stringify(source.children.map((n: any) => n.componentPropertyReferences)), before);
    if (context === "different-set") assert.equal(Object.values(owner.componentPropertyDefinitions).filter((d: any) => d.type === "TEXT").length, 2);
  });
}
test("a variant cloned into another set brings only the properties its layers are bound to", async () => {
  const { source, set } = await fixture();
  set.addComponentProperty("Unused", "BOOLEAN", false);
  const destination = otherSet();
  await clone(source.id, destination.id);
  const names = Object.keys(destination.componentPropertyDefinitions).map(key => key.split("#")[0]);
  assert.ok(names.includes("Same") && names.includes("Content"));
  assert.ok(!names.includes("Unused"));
});
test("a clone that would duplicate a variant in its set is refused before anything is written", async () => {
  const { source, set } = await fixture();
  const before = set.children.length;
  // Same pairs in another order and spacing are the same variant to Figma.
  await assert.rejects(clone(source.id), { kind: "authoring", message: /second "State=Default".*\{ name: "State=<new value>" \}/ });
  await assert.rejects(clone(source.id, { name: " State = Default " }, set.id), { kind: "authoring" });
  assert.equal(set.children.length, before);
});
test("a variant cloned into a set with other properties needs a name in that set's terms, and carries it from the start", async () => {
  // A set holding a variant on other axes refuses every read of its properties, so the copy must
  // carry the set's own terms before it lands there.
  const { source } = await fixture();
  const member = figma.createComponent(); member.name = "Size=Small";
  const destination = figma.combineAsVariants([member], figma.currentPage);
  await assert.rejects(clone(source.id, destination.id), { kind: "authoring", message: /\(Size\).*\{ name: "Size=<value>" \}/ });
  assert.equal(destination.children.length, 1);
  const copy: any = await figma.getNodeByIdAsync((await clone(source.id, { name: "Size=Huge" }, destination.id)).id);
  assert.equal(copy.name, "Size=Huge");
  assert.ok(copy.children.some((n: any) => Object.keys(n.componentPropertyReferences ?? {}).length));
});
test("a standalone slotted component whose slot holds another slotted instance clones with both slots", async () => {
  const slotted = () => {
    const component = figma.createComponent(); figma.currentPage.appendChild(component);
    const frame = figma.createFrame(); frame.name = "Content"; component.appendChild(frame);
    frame.componentPropertyReferences = { slotContentId: component.addComponentProperty("Content", "SLOT", "") };
    return { component, frame };
  };
  const inner = slotted(); inner.frame.appendChild(figma.createRectangle());
  const outer = slotted(); outer.frame.appendChild(inner.component.createInstance());
  const copied = await clone(outer.component.id); const copy: any = await figma.getNodeByIdAsync(copied.id);
  // Live shows the copy's slot frame as SLOT: the restore must take it as the same layer.
  assert.equal(copy.children[0].type, "SLOT");
  assert.equal(copy.componentPropertyDefinitions[copy.children[0].componentPropertyReferences.slotContentId].type, "SLOT");
  const nested = copy.createInstance().children[0].children[0];
  assert.equal(nested.type, "INSTANCE"); assert.equal(nested.children[0].type, "SLOT");
  assert.equal(nested.children[0].children[0].type, "RECTANGLE");
});

test("nested component owners retain independent controls and instance-swap references", async () => {
  // Figma refuses a component inside a component, so the owners nest under a plain frame.
  const wrapper = figma.createFrame(); figma.currentPage.appendChild(wrapper);
  const inner = figma.createComponent(); wrapper.appendChild(inner);
  const label = await createLiveText("Inner"); inner.appendChild(label);
  const innerId = inner.addComponentProperty("Label", "TEXT", "Inner"); label.componentPropertyReferences = { characters: innerId };
  const outer = figma.createComponent(); wrapper.appendChild(outer);
  const a = figma.createComponent(); const b = figma.createComponent(); figma.currentPage.appendChild(a); figma.currentPage.appendChild(b);
  const nested = a.createInstance(); outer.appendChild(nested);
  const swapId = outer.addComponentProperty("Choice", "INSTANCE_SWAP", a.id); nested.componentPropertyReferences = { mainComponent: swapId };
  const copied = await clone(wrapper.id); const root: any = await figma.getNodeByIdAsync(copied.id);
  const [copiedInner, copiedOuter] = root.children;
  const copiedLabelId = copiedInner.children[0].componentPropertyReferences.characters;
  const innerInstance = copiedInner.createInstance(); innerInstance.setProperties({ [copiedLabelId]: "Independent" });
  assert.equal(innerInstance.children[0].characters, "Independent");
  assert.equal(label.characters, "Inner");
  const instance = copiedOuter.createInstance(); const copiedSwapId = copiedOuter.children[0].componentPropertyReferences.mainComponent;
  instance.setProperties({ [copiedSwapId]: b.id });
  assert.equal((await instance.children[0].getMainComponentAsync()).id, b.id);
  assert.equal((await nested.getMainComponentAsync()).id, a.id);
});

test("same-set restoration does not reread definitions while the duplicate variant exists", async () => {
  // Figma refuses to read a set's properties while two of its variants share values, which a
  // same-set copy is until it is renamed.
  const { source, set } = await fixture();
  const result = await clone(source.id, NEW_VARIANT, set.id);
  const copy: any = await figma.getNodeByIdAsync(result.id);
  assert.deepEqual(copy.children.map((n: any) => n.componentPropertyReferences), source.children.map((n: any) => n.componentPropertyReferences));
});
