/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";

function setup() {
  installIdleFlcmHost();
}

test("export presets land in Figma's shape, read back without defaults, and paste back", async () => {
  setup();
  const presets = [{ format: "png" }, { format: "png", scale: 2, suffix: "@2x" }, { format: "jpg", width: 320 }, { format: "svg" }];
  const card = await flcm.render({ type: "FRAME", exportSettings: presets, children: [{ type: "TEXT", text: "Hi", exportSettings: [{ format: "pdf" }] }] });
  const node = await figma.getNodeByIdAsync(card.id);
  // Figma stores every export setting with its defaults filled in; the read below leaves them out.
  const raster = { contentsOnly: true, colorProfile: "DOCUMENT" };
  assert.deepEqual(node.exportSettings, [
    { format: "PNG", suffix: "", ...raster, constraint: { type: "SCALE", value: 1 } },
    { format: "PNG", suffix: "@2x", ...raster, constraint: { type: "SCALE", value: 2 } },
    { format: "JPG", suffix: "", ...raster, constraint: { type: "WIDTH", value: 320 } },
    { format: "SVG", suffix: "", ...raster, svgOutlineText: true, svgIdAttribute: false, svgSimplifyStroke: true },
  ]);

  const read = (await flcm.get(card)).node as any;
  assert.deepEqual(read.exportSettings, presets);
  assert.deepEqual(read.children[0].exportSettings, [{ format: "pdf" }]);

  await flcm.edit(card, { exportSettings: read.exportSettings });
  assert.deepEqual(((await flcm.get(card)).node as any).exportSettings, presets);
  await flcm.edit(card, { exportSettings: [] });
  assert.deepEqual(node.exportSettings, []);
  assert.equal(((await flcm.get(card)).node as any).exportSettings, undefined);
});

test("a size an export can't take is refused before any write", async () => {
  setup();
  const before = figma.currentPage.children.length;
  await assert.rejects(flcm.render({ type: "FRAME", exportSettings: [{ format: "svg", scale: 2 }] }), /an svg export keeps the layer's own size, so it takes no scale/);
  await assert.rejects(flcm.render({ type: "FRAME", exportSettings: [{ format: "png", scale: 2, width: 100 }] }), /takes one size: `scale`, `width` or `height`, not scale and width/);
  await assert.rejects(flcm.render({ type: "RECTANGLE", exportSettings: [{ format: "png", useAbsoluteBounds: true }] }), /unknown prop "useAbsoluteBounds"/);
  assert.equal(figma.currentPage.children.length, before);
});
