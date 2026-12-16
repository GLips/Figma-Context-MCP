/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.page — the document verbs. What's worth pinning is the REFUSALS: these exist because the raw
// path (createPage then `figma.currentPage = page`) throws half-way and leaves an orphan, so a page
// verb that quietly created or switched to the wrong thing would be worse than no verb at all. And
// the working page: an agent's writes stay on its own page while the person browses (fig-214).
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageCurrent, pageNew, pageTarget, pageUse } from "./page.js";
import { render } from "./structure.js";
import { find } from "./read.js";
import { component } from "./component.js";
import { edit } from "./edit.js";

const pageNames = async () => (await pageCurrent()).pages.map((p) => p.name);
const quoted = (name: string) => JSON.stringify(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("page.new creates the page without switching, and says where the agent still works", async () => {
  const here = figma.currentPage;
  const before = await pageNames();

  const made = await pageNew("pricing");
  assert.equal(made.created.name, "pricing");
  // Not switched: Figma can hold a switch to a fresh page for minutes, so new leaves navigation to use.
  assert.equal(figma.currentPage.id, here.id);
  assert.deepEqual(made.page, { id: here.id, name: here.name });
  assert.ok(made.note.includes(`in the background. Your working page is still ${JSON.stringify(here.name)}`), made.note);
  assert.ok(made.note.includes(`flcm.page.target(${JSON.stringify(made.created.id)})`), made.note);
  assert.deepEqual(await pageNames(), [...before, "pricing"]);
});

test("page.new refuses a name the file already uses, and creates nothing", async () => {
  await pageNew("pricing");

  await assert.rejects(pageNew("pricing"), /already has a page named "pricing"/);
  // The refusal is worth nothing if a twin got minted anyway — a retried call must not split the
  // work across two same-named pages.
  const { pages } = await pageCurrent();
  assert.equal(pages.filter((p) => p.name === "pricing").length, 1);
});

test("page.use switches to an existing page and never creates one", async () => {
  const home = figma.currentPage.name;
  const count = (await pageCurrent()).pages.length;
  const made = await pageNew("pricing");
  await pageUse("pricing");
  assert.equal(figma.currentPage.name, "pricing");
  await pageUse(home);
  assert.equal(figma.currentPage.name, home);

  // By id as well as by name — an id is the unambiguous address when names repeat.
  const back = await pageUse(made.created.id);
  assert.equal(back.page.name, "pricing");

  await assert.rejects(pageUse("checkout"), /no page with id or name "checkout"/);
  // A miss lists what IS there, so a half-remembered name self-corrects in one round trip.
  await assert.rejects(pageUse("checkout"), new RegExp(quoted(home) + ", " + quoted("pricing")));
  assert.equal((await pageCurrent()).pages.length, count + 1);
});

// The person, simulated: they click another page while the agent's session keeps working.
async function personViews(page: PageNode): Promise<void> {
  await figma.setCurrentPageAsync(page);
}

test("render keeps landing on the session's page after the person moves to another, and never moves them back", async () => {
  const mine = figma.currentPage;
  const first = await render({ type: "FRAME", name: "First", key: "first" });
  const theirs = figma.createPage();
  theirs.name = "the person's deck";
  await personViews(theirs);

  const second = await render({ type: "FRAME", name: "Second" });
  assert.equal(figma.currentPage, theirs);
  const landed = (await figma.getNodeByIdAsync(second.id!)) as SceneNode;
  assert.equal(landed.parent, mine);
  await theirs.loadAsync();
  assert.equal(theirs.children.length, 0);
  // A new component root lands there too, and a key the agent authored still resolves while the person is away.
  const button = await component({ type: "FRAME", name: "Button" });
  assert.equal(((await figma.getNodeByIdAsync(button.id!)) as SceneNode).parent, mine);
  assert.deepEqual((await find({ key: "first" })).map((hit) => hit.id), [first.id]);
  await edit("first", { name: "First, renamed" });
  assert.equal(((await figma.getNodeByIdAsync(first.id!)) as SceneNode).name, "First, renamed");
  const where = await pageCurrent();
  assert.deepEqual(where.page, { id: mine.id, name: mine.name });
  assert.deepEqual(where.viewing, { id: theirs.id, name: theirs.name });
});

test("page.target points the session's work at another page without moving the person's view", async () => {
  const here = figma.currentPage;
  const made = await pageNew("pricing");
  const answer = await pageTarget(made.created.id);
  assert.equal(figma.currentPage, here);
  assert.deepEqual(answer.page, made.created);
  assert.deepEqual(answer.viewing, { id: here.id, name: here.name });

  const hero = await render({ type: "FRAME", name: "Hero" });
  assert.equal(((await figma.getNodeByIdAsync(hero.id!)) as SceneNode).parent!.id, made.created.id);
  assert.equal(figma.currentPage, here);
});

test("a working page deleted under the session refuses the next render by name, and writes nothing", async () => {
  const here = figma.currentPage;
  const made = await pageNew("doomed");
  await pageTarget("doomed");
  ((await figma.getNodeByIdAsync(made.created.id)) as PageNode).remove();

  const before = here.children.length;
  await assert.rejects(render({ type: "FRAME" }), /working page "doomed" \(id "[^"]+"\) is gone from the file\. Pick another with flcm\.page\.target/);
  assert.equal(here.children.length, before);
  // Orientation still answers, so the agent can see where it is and pick a page.
  const where = await pageCurrent();
  assert.equal(where.page, null);
  assert.deepEqual(where.viewing, { id: here.id, name: here.name });
});
