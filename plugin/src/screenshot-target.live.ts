/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Screenshot target resolution: the whole-page default must fire ONLY when no key was passed —
// never as a fallback from a key that matched nothing or several nodes. A silent page capture standing
// in for a failed lookup is the exact bug this surface exists to close.
import { test } from "node:test";
import assert from "node:assert/strict";

import { render } from "./preamble/structure.js";
import { resolveScreenshotTarget } from "./screenshot-target.js";
import { captureScreenshot } from "./screenshot-capture.js";

// The scratch page each test starts on, as a session that began there would hold it.
const scratchPage = () => ({ id: figma.currentPage.id, name: figma.currentPage.name });

test("resolves by nodeId, by key, and falls back to the page only with no key", async () => {
  const out = await render({
    type: "FRAME",
    key: "root",
    children: [{ type: "RECTANGLE", key: "card", width: 40, height: 40 }],
  });
  const workingPage = scratchPage();

  assert.equal((await resolveScreenshotTarget({ nodeId: out.children![0].id })).id, out.children![0].id);
  assert.equal((await resolveScreenshotTarget({ workingPage, key: "card" })).id, out.children![0].id);
  assert.equal((await resolveScreenshotTarget({ workingPage })).id, workingPage.id);
});

test("an unmatched key throws naming the key, rather than capturing the page", async () => {
  await render({ type: "FRAME", key: "root" });

  await assert.rejects(
    () => resolveScreenshotTarget({ workingPage: scratchPage(), key: "nope" }),
    /carries the key "nope".*check the spelling/s,
  );
});

test("a duplicated key throws naming the count, rather than picking one", async () => {
  // Two renders stamping the same key models what a user duplicating a node does: pluginData copies.
  await render({ type: "FRAME", key: "card" });
  await render({ type: "FRAME", key: "card" });

  await assert.rejects(
    () => resolveScreenshotTarget({ workingPage: scratchPage(), key: "card" }),
    /2 nodes .* the key "card".*by nodeId/s,
  );
});

test("a key and the whole page resolve on the working page while the person views another", async () => {
  const mine = figma.currentPage;
  const workingPage = scratchPage();
  const out = await render({ type: "FRAME", key: "card", width: 40, height: 40 });
  const theirs = figma.createPage();
  await figma.setCurrentPageAsync(theirs);

  assert.equal((await resolveScreenshotTarget({ workingPage, key: "card" })).id, out.id);
  assert.equal((await resolveScreenshotTarget({ workingPage })).id, mine.id);
  // A node id reaches it from any page.
  assert.equal((await resolveScreenshotTarget({ nodeId: out.id! })).id, out.id);
  // context:true frames it on its own page, leaving no slice behind and the person where they were.
  const bytes = await captureScreenshot((await figma.getNodeByIdAsync(out.id!))!, { context: true, margin: 10 });
  assert.ok(bytes.length > 0);
  assert.equal(figma.currentPage, theirs);
  assert.equal(mine.findAll((n) => n.type === "SLICE").length, 0);

  const doomed = figma.createPage();
  const doomedId = doomed.id;
  doomed.remove();
  await assert.rejects(
    () => resolveScreenshotTarget({ workingPage: { id: doomedId, name: "gone" } }),
    /working page "gone".*is gone/s,
  );
});
