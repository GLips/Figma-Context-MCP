/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { specNode } from "../../harness/spec-node.js";
// Override keys by layer-name path. What must not regress silently: one name-path override bag
// lands on every variant of a set though their ids differ, a name never guesses between two layers,
// and an id path read off one variant refuses on another with the name path to write instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { render } from "./structure.js";
import { edit } from "./edit.js";

// A "Verdict Card" set. Take holds two Titles (one in a Header, one in Copy) and a hidden store
// link; Calm holds one Title, in Copy. The two variants share no ids.
async function verdictCard() {
  const figma = createFigmaMock();
  const variant = async (name: string, children: unknown[]) => {
    const built = await render({ type: "FRAME", key: "root", layout: { mode: "column" }, children });
    const component = figma.createComponentFromNode(await figma.getNodeByIdAsync(specNode(built, "root").id));
    component.name = name;
    return component;
  };
  const copy = { type: "FRAME", name: "Copy", layout: { mode: "column" }, children: [{ type: "TEXT", name: "Title", text: "Title" }, { type: "TEXT", name: "Body", text: "Body" }] };
  const take = await variant("Verdict=Take", [
    { type: "FRAME", name: "Header", layout: { mode: "row" }, children: [{ type: "TEXT", name: "Title", text: "Header" }] },
    copy,
    { type: "TEXT", name: "Store link", text: "Get it", visible: false },
  ]);
  const calm = await variant("Verdict=Calm", [copy]);
  const set = figma.combineAsVariants([take, calm], figma.currentPage);
  set.name = "Verdict Card";
  const layer = (component: any, path: string[]) => path.reduce((node, name) => node.children.find((c: any) => c.name === name), component);
  return { figma, take, calm, layer };
}

test("one name-path bag lands on two variants, and on a live edit, with no id read", async () => {
  const { figma, take, calm } = await verdictCard();
  const overrides = { "Copy/Title": { text: "Cauliflower" }, Body: { text: "Low FODMAP" } };
  for (const component of [take, calm]) {
    const out = await render({ type: "INSTANCE", componentId: component.id, overrides });
    const inst = await figma.getNodeByIdAsync(out.id);
    const copy = inst.children.find((c: any) => c.name === "Copy");
    assert.deepEqual(copy.children.map((c: any) => c.characters), ["Cauliflower", "Low FODMAP"]);
  }
  // A hidden layer is reachable by name, and an edit that keeps the variant resolves on the live instance.
  const out = await render({ type: "INSTANCE", componentId: take.id });
  await edit(out.id, { overrides: { "Store link": { visible: true }, "Header/Title": { text: "Take it" } } });
  const inst = await figma.getNodeByIdAsync(out.id);
  assert.equal(inst.children.find((c: any) => c.name === "Store link").visible, true);
  assert.equal(inst.children[0].children[0].characters, "Take it");
});

test("a name that matches two layers, or none, is refused with zero writes, naming the keys to use", async () => {
  const { figma, take, layer } = await verdictCard();
  const header = layer(take, ["Header", "Title"]).id;
  const copy = layer(take, ["Copy", "Title"]).id;
  const before = figma.currentPage.children.length;
  await assert.rejects(
    render({ type: "INSTANCE", componentId: take.id, overrides: { Title: { text: "x" } } }),
    (err: Error) => err.message.includes(`"Title" matches 2 layers in Verdict Card (Verdict=Take): "Header/Title" (${header}), "Copy/Title" (${copy}). Use one of these keys.`),
  );
  await assert.rejects(
    render({ type: "INSTANCE", componentId: take.id, overrides: { "Copy/Titel": { text: "x" } } }),
    /no layer in Verdict Card \(Verdict=Take\) matches "Copy\/Titel", hidden layers included\..*Its layers are named "Header", "Title", "Copy", "Body", "Store link"\./s,
  );
  await assert.rejects(
    render({ type: "INSTANCE", componentId: take.id, overrides: { Link: { visible: true } } }),
    /Did you mean "Store link" \(/,
  );
  assert.equal(figma.currentPage.children.length, before);
});

test("an id path from a sibling variant refuses with the name path to write on this one", async () => {
  const { take, calm, layer } = await verdictCard();
  const calmTitle = layer(calm, ["Copy", "Title"]).id;
  const takeTitle = layer(take, ["Copy", "Title"]).id;
  await assert.rejects(
    render({ type: "INSTANCE", componentId: take.id, overrides: { [calmTitle]: { text: "x" } } }),
    (err: Error) => /has no sublayer at that path/.test(err.message) &&
      err.message.includes(`That path is "Copy/Title" in Verdict=Calm; on this variant write "Copy/Title" (or "${takeTitle}").`),
  );
});

test("an id key and a name key on one layer merge where they agree and refuse where they differ", async () => {
  const { figma, calm, layer } = await verdictCard();
  const title = layer(calm, ["Copy", "Title"]).id;
  const out = await render({ type: "INSTANCE", componentId: calm.id, overrides: { [title]: { text: "Same" }, Title: { text: "Same", opacity: 0.5 } } });
  const live = (await figma.getNodeByIdAsync(out.id)).children[0].children[0];
  assert.deepEqual([live.characters, live.opacity], ["Same", 0.5]);
  await assert.rejects(
    render({ type: "INSTANCE", componentId: calm.id, overrides: { [title]: { text: "One" }, "Copy/Title": { text: "Two" } } }),
    (err: Error & { path?: string }) => err.message.includes(`"${title}" and "Copy/Title" name the same layer ("${title}") and give different values for text.`) &&
      /overrides\["Copy\/Title"\]\.text$/.test(err.path ?? ""),
  );
});
