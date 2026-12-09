/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { specNode } from "../../harness/spec-node.js";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { get, find, selection } from "./read.js";
import { resolveTarget } from "./target.js";
import { edit } from "./runtime.js";
import { editMany } from "./edit-many.js";
import { render, clone } from "./structure.js";
import { component } from "./component.js";
import type { FlcmError } from "./flcm-error.js";

// The file may hold categories of its own; a test counts only those it added.
let categoriesBefore = new Set<string>();
const addedCategories = async () =>
  (await figma.annotations.getAnnotationCategoriesAsync()).filter((category) => !categoriesBefore.has(category.id));
// The file may already hold a category under a common name like "Agent"; one unique to this run
// can't collide with it.
const ownLabel = `Agent ${Math.random().toString(36).slice(2, 8)}`;
beforeEach(async () => {
  categoriesBefore = new Set((await figma.annotations.getAnnotationCategoriesAsync()).map((category) => category.id));
});

test("a deeply nested task is found and completed, preserving the same-text survivor and its pins", async () => {
  const root = await render({
    type: "FRAME",
    key: "root",
    children: [
      {
        type: "FRAME",
        // Figma pins a "fills" note only to a node that has fills.
        children: [{ type: "FRAME", children: [{ type: "RECTANGLE", key: "task", fill: "#6366F1" }] }],
      },
      { type: "RECTANGLE", key: "unrendered", visible: false },
    ],
  });
  const task = await resolveTarget("task");
  task.annotations = [
    { label: "Make this the primary CTA" },
    { label: "Make this the primary CTA", properties: [{ type: "width" }, { type: "fills" }] },
  ];
  (await resolveTarget("unrendered")).annotations = [{ label: "Show this layer" }];
  const hits = await find({ within: root, hasAnnotations: true });
  assert.deepEqual(
    hits.map((h) => h.id),
    [task.id, (await resolveTarget("unrendered")).id],
  );
  const [hit] = hits;
  assert.deepEqual(hit.annotations, [
    { text: "Make this the primary CTA" },
    { text: "Make this the primary CTA", properties: ["width", "fills"] },
  ]);
  // Re-read immediately before the replacement; choose one entry's identity, never all matching text.
  const [fresh] = await find({ within: root, hasAnnotations: true });
  const completed = fresh.annotations![0];
  await edit(fresh, {
    name: "CTA",
    annotations: fresh.annotations!.filter((note) => note !== completed),
  });
  assert.equal(task.name, "CTA");
  assert.deepEqual((await get(task)).node.annotations, [
    { text: "Make this the primary CTA", properties: ["width", "fills"] },
  ]);
  await edit(task, { name: "Done" });
  assert.equal(task.annotations.length, 1);
  await edit(task, { annotations: [] });
  assert.equal("annotations" in (await get(task)).node, false);
  assert.deepEqual((await find({ within: root, hasAnnotations: true })).map(n => n.key), ["unrendered"]);
});

test("categories reuse exact trimmed names and retain their color across compilers, edits, and selection", async () => {
  const existing = await figma.annotations.addAnnotationCategoryAsync({
    label: ownLabel,
    color: "green",
  });
  await figma.annotations.addAnnotationCategoryAsync({ label: ownLabel.toLowerCase(), color: "red" });
  const note = { annotations: [{ text: "Tapping opens filters", category: ` ${ownLabel} ` }] };
  const out = await render({
    type: "FRAME",
    ...note,
    children: [
      { type: "RECTANGLE", ...note },
      { type: "TEXT", text: "Label", ...note },
      { type: "LINE", ...note },
      { type: "ELLIPSE", ...note },
      { type: "VECTOR", d: "M0 0 L10 10", ...note },
      { type: "VECTOR", svg: '<svg width="10" height="10"></svg>', ...note },
    ],
  });
  const root = await resolveTarget(out);
  await editMany(root.children.map((node: SceneNode) => ({ id: node.id, ...note })));
  assert.equal((await addedCategories()).length, 2);
  assert.equal(existing.color, "green");
  assert.equal(root.annotations[0].categoryId, existing.id);
  figma.currentPage.selection = [root];
  assert.equal((await selection())[0].annotations![0].category, ownLabel);
  for (const child of root.children) assert.equal(child.annotations[0].categoryId, existing.id);
});

test("a category is created once across a tree and later verbs; a property-only note round-trips", async () => {
  const note = { annotations: [{ text: "Intent", category: ownLabel }] };
  const out = await render({
    type: "FRAME",
    ...note,
    children: [
      { type: "RECTANGLE", ...note },
      { type: "RECTANGLE", ...note },
    ],
  });
  await edit(out, { annotations: [{ properties: ["width"] }, ...note.annotations] });
  assert.equal((await addedCategories()).length, 1);
  assert.deepEqual((await get(out)).node.annotations, [
    { properties: ["width"] },
    ...note.annotations,
  ]);
});

test("invalid edits and ambiguous categories create nothing", async () => {
  const out = await render({ type: "RECTANGLE" });
  const note = { annotations: [{ text: "Intent", category: "New" }] };
  await assert.rejects(edit(out, { ...note, opacity: "bad" } as never), /opacity/);
  await assert.rejects(
    editMany([
      { id: out.id, ...note },
      { id: "missing", name: "bad" },
    ]),
    /missing/,
  );
  await assert.rejects(edit(out, { annotations: [{ text: "bad", category: " " }] }), /non-blank/);
  await assert.rejects(edit(out, { annotations: [{ properties: ["fake"] }] }), /properties must be an array of these property names.*got \["fake"\]/);
  assert.equal((await addedCategories()).length, 0);
  const a = await figma.annotations.addAnnotationCategoryAsync({ label: ownLabel, color: "red" });
  const b = await figma.annotations.addAnnotationCategoryAsync({ label: ownLabel, color: "blue" });
  await assert.rejects(
    edit(out, { annotations: [...note.annotations, { text: "Ambiguous", category: ownLabel }] }),
    (err: Error) => err.message.includes(a.id) && err.message.includes(b.id),
  );
  assert.deepEqual((await addedCategories()).map((c) => c.id), [a.id, b.id]);
});

test("data copies and clone retain annotations throughout the subtree", async () => {
  const out = await render({
    type: "FRAME",
    annotations: [{ text: "Resize this", category: ownLabel }],
    children: [{ type: "TEXT", text: "Filters", annotations: [{ text: "Opens filters" }] }],
  });
  const { node: template } = await get(out);
  delete template.id;
  for (const child of template.children ?? []) delete child.id;
  const rebuilt = await render(template);
  assert.deepEqual((await get(rebuilt)).node.annotations, (await get(out)).node.annotations);
  assert.equal((await find({ within: rebuilt, hasAnnotations: true })).length, 1);
  const copied = await clone(out);
  assert.deepEqual((await get(copied)).node.annotations, (await get(out)).node.annotations);
  assert.equal((await find({ within: copied, hasAnnotations: true })).length, 1);
});

test("an instance inherits none of its component's notes; cloning the instance keeps its own", async () => {
  const built = await render({
    type: "FRAME",
    key: "card",
    annotations: [{ text: "Resize this", category: ownLabel }],
    children: [
      {
        type: "TEXT",
        text: "Label",
        key: "label",
        annotations: [{ text: "Opens filters", properties: ["width"] }],
      },
    ],
  });
  const comp = figma.createComponentFromNode(
    await figma.getNodeByIdAsync(specNode(built, "card").id),
  );
  const stamped = await render({
    type: "INSTANCE",
    componentId: comp.id,
    annotations: [{ text: "Wire this one up" }],
  });
  // The component's notes stay the component's: neither the instance root nor any sublayer takes them.
  assert.deepEqual((await get(stamped)).node.annotations, [{ text: "Wire this one up" }]);
  assert.deepEqual(await find({ within: stamped, hasAnnotations: true }), []);
  const copied = await clone(stamped);
  assert.deepEqual((await get(copied)).node.annotations, [{ text: "Wire this one up" }]);
  assert.deepEqual(await find({ within: copied, hasAnnotations: true }), []);
});

test("the documented node matrix admits polygon, star and SLOT but refuses group and section", async () => {
  const holder = await component(
    { type: "FRAME", children: [{ type: "FRAME", key: "slot", componentPropertyReferences: { slot: "Body" } }] },
    { propertyDefinitions: { Body: { type: "slot" } } },
  );
  // The component's own slot frame stays a FRAME; an instance shows it as a SLOT.
  const instance = (await figma.getNodeByIdAsync(holder.id)).createInstance();
  figma.currentPage.appendChild(instance);
  const slot = instance.children[0];
  assert.equal(slot.type, "SLOT");
  const admitted = [
    figma.createPolygon(),
    figma.createStar(),
    figma.createComponent(),
    figma.combineAsVariants([figma.createComponent()], figma.currentPage),
    slot,
  ];
  for (const node of admitted) await edit(node, { annotations: [{ text: "Intent" }] });
  const refused = [figma.group([figma.createRectangle()], figma.currentPage), figma.createSection()];
  for (const node of refused)
    await assert.rejects(edit(node, { annotations: [] }), (err: FlcmError) => err.kind === "authoring" && /a (GROUP|SECTION) doesn't take the prop "annotations"; drop it\. A (GROUP|SECTION) takes only /.test(err.message));
});
