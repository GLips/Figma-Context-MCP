/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost, restatableWords } from "./test-support/paste-back.js";

test("a frame scrolls by CSS's overflow words, edits one axis at a time, and reads back the shortest form that pastes back", async () => {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  const built = await flcm.render({ type: "FRAME", width: 100, height: 100, overflowY: "auto" });
  const node = await figma.getNodeByIdAsync(built.id);
  const read = async () => (await flcm.get(built)).node as any;
  assert.equal(node.overflowDirection, "VERTICAL");
  assert.equal((await read()).overflowY, "auto");

  // The axis an edit leaves out keeps scrolling.
  await flcm.edit(built, { overflowX: "auto" });
  assert.equal(node.overflowDirection, "BOTH");
  const both = await read();
  assert.deepEqual([both.overflow, both.overflowX, both.overflowY], ["auto", undefined, undefined]);
  await flcm.edit(built, restatableWords(both));
  assert.equal(node.overflowDirection, "BOTH");

  // The axis word wins over the shorthand beside it, as CSS's longhand does.
  await flcm.edit(built, { overflow: "visible", overflowX: "auto" });
  assert.equal(node.overflowDirection, "HORIZONTAL");
  await flcm.edit(built, { overflow: "visible" });
  assert.equal(node.overflowDirection, "NONE");
  assert.equal("overflow" in (await read()), false);

  await assert.rejects(flcm.render({ type: "FRAME", overflow: "hidden" } as never), /overflow "hidden" is `clip: true`/);
  const scrolled = await flcm.render({ type: "FRAME", overflowY: "scroll" } as never);
  assert.equal(((await flcm.get(scrolled)).node as any).overflowY, "auto");
});
