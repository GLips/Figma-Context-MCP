/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.screenshot against real Figma. What must hold: a key resolves on the session's working page
// whatever page the person views, a failed lookup never falls back to a whole page, a page is
// captured only when named and never past the size limit, and a capture leaves the canvas and the
// person's view as they were.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_SCREENSHOT_SIDE_PX, MAX_SCREENSHOTS_PER_RUN } from "../protocol.js";
import { render } from "./structure.js";
import { pageCurrent } from "./page.js";
import { screenshot, takeScreenshots } from "./screenshot.js";

const pngSignature = [0x89, 0x50, 0x4e, 0x47];

test("captures by key on the working page and by id, with context, while the person views another page", async () => {
  takeScreenshots();
  const mine = figma.currentPage;
  const out = await render({ type: "FRAME", key: "card", width: 40, height: 40, fill: "#3366ff" });
  const theirs = figma.createPage();
  await figma.setCurrentPageAsync(theirs);

  const byKey = await screenshot("card");
  assert.deepEqual(byKey.node.id, out.id);
  assert.deepEqual([byKey.width, byKey.height], [40, 40]);
  const byId = await screenshot(out.id!, { scale: 2 });
  assert.deepEqual([byId.width, byId.height], [80, 80]);
  const framed = await screenshot(out, { context: true, margin: 10 });
  assert.deepEqual([framed.width, framed.height], [60, 60]);

  const pngs = takeScreenshots();
  assert.equal(pngs.length, 3);
  for (const png of pngs) assert.deepEqual([...png.slice(0, 4)], pngSignature);
  assert.equal(takeScreenshots().length, 0);
  // The person stays where they were, and the context slice is gone.
  assert.equal(figma.currentPage, theirs);
  assert.equal(mine.findAll((n) => n.type === "SLICE").length, 0);
});

test("a target is required, and a key that misses never falls back to the page", async () => {
  takeScreenshots();
  await render({ type: "FRAME", key: "root" });
  await assert.rejects(screenshot(undefined as never), /needs a target.*page\.current/s);
  await assert.rejects(screenshot("nope"), /no node found for target "nope"/);
  assert.equal(takeScreenshots().length, 0);
});

test("a page is captured whole when named, scaled down to the size limit", async () => {
  takeScreenshots();
  await render({ type: "FRAME", key: "wide", width: 6000, height: 400 });
  const page = (await pageCurrent()).page!;
  const shot = await screenshot(page, { scale: 2 });
  assert.equal(shot.node.type, "PAGE");
  assert.ok(Math.max(shot.width, shot.height) <= MAX_SCREENSHOT_SIDE_PX, `${shot.width}x${shot.height}`);
  assert.ok(shot.scale! < 1 && /longest side is at most/.test(shot.note!), JSON.stringify(shot));
  takeScreenshots();
});

test("a run returns at most the capped number of screenshots, and the refusal names the cap", async () => {
  takeScreenshots();
  await render({ type: "FRAME", key: "card", width: 20, height: 20 });
  for (let i = 0; i < MAX_SCREENSHOTS_PER_RUN; i++) await screenshot("card");
  await assert.rejects(screenshot("card"), new RegExp(`at most ${MAX_SCREENSHOTS_PER_RUN} screenshots`));
  assert.equal(takeScreenshots().length, MAX_SCREENSHOTS_PER_RUN);
});
