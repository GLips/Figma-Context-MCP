/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.page — the document verbs. What's worth pinning is the REFUSALS: these exist because the raw
// path (createPage then `figma.currentPage = page`) throws half-way and leaves an orphan, so a page
// verb that quietly created or switched to the wrong thing would be worse than no verb at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageCurrent, pageNew, pageUse } from "./page.js";

const pageNames = async () => (await pageCurrent()).pages.map((p) => p.name);
const quoted = (name: string) => JSON.stringify(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("page.new creates the page without switching, and says where the agent still is", async () => {
  const here = figma.currentPage;
  const before = await pageNames();

  const made = await pageNew("pricing");
  assert.equal(made.created.name, "pricing");
  // Not switched: Figma can hold a switch to a fresh page for minutes, so new leaves navigation to use.
  assert.equal(figma.currentPage.id, here.id);
  assert.deepEqual(made.currentPage, { id: here.id, name: here.name });
  assert.ok(made.note.includes(`in the background. The current page is still ${JSON.stringify(here.name)}`), made.note);
  assert.ok(made.note.includes(`flcm.append(${JSON.stringify(made.created.id)}, spec)`), made.note);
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
