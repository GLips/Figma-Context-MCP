/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The effects input and its Figma writer. The writer tests pin decisions grounded against the LIVE
// runtime, which the in-memory mock can't enforce: noise carries NO blendMode (the running runtime
// rejects it despite the typing), and each progressive blur keeps its own LAYER_BLUR /
// BACKGROUND_BLUR type. The codec's own value rules are core's tests (css-values/effects.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeEffects } from "./effects-input.js";
import { toFigmaEffects } from "./effects.js";

const write = (bag: unknown, type = "FRAME") => toFigmaEffects(normalizeEffects(bag, "effects", type)) as any[];

test("the writer: noise omits blendMode; each progressive blur keeps its kind; a stack lands bottom first", () => {
  const [noise] = write({ noise: {} });
  assert.equal(noise.type, "NOISE");
  assert.ok(!("blendMode" in noise), "noise must NOT carry blendMode — the running runtime rejects the key");

  const [blur] = write({ progressiveBlur: { startRadius: 2, endRadius: 30 } });
  assert.deepEqual([blur.type, blur.blurType, blur.radius, blur.startRadius], ["LAYER_BLUR", "PROGRESSIVE", 30, 2]);
  const [backdrop] = write({ progressiveBackgroundBlur: {} });
  assert.deepEqual([backdrop.type, backdrop.blurType], ["BACKGROUND_BLUR", "PROGRESSIVE"]);

  // CSS's first shadow is on top; Figma stores the top one last.
  const stack = write({ boxShadow: "0px 1px 2px #ff0000, 0px 8px 16px #0000ff" });
  assert.deepEqual(stack.map((e) => e.radius), [16, 2]);
});

test("a Figma effects array is an input alias: read bottom first, its hidden effects kept hidden", () => {
  const shadow = { type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 8, spread: 0, visible: true, blendMode: "NORMAL" };
  const blur = { type: "LAYER_BLUR", radius: 4, visible: false };
  const written = toFigmaEffects(normalizeEffects([shadow, blur], "effects", "FRAME")) as any[];
  assert.deepEqual(written.map((e) => [e.type, e.visible]), [["DROP_SHADOW", true], ["LAYER_BLUR", false]]);
  assert.equal(written[1].radius, 4);
});

test("a native effect flcm can't write is refused by name, before anything is decoded", () => {
  const shadow = { type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 1 }, offset: { x: 0, y: 1 }, radius: 2, spread: 0 };
  const noise = { type: "NOISE", color: { r: 0, g: 0, b: 0, a: 1 }, noiseSize: 1, density: 0.5 };
  const cases: [unknown, RegExp][] = [
    [[{ ...shadow, blendMode: "MULTIPLY" }], /effects\[0\]\.blendMode/],
    [[{ ...shadow, showShadowBehindNode: true }], /effects\[0\]\.showShadowBehindNode/],
    [[{ ...shadow, color: "#000" }], /effects\[0\]\.color/],
    [[{ ...shadow, radius: -1 }], /effects\[0\]\.radius/],
    [[{ ...noise, noiseType: "MONOTONE", opacity: 0.5 }], /effects\[0\]\.opacity/],
    [[{ ...noise, noiseType: "MULTITONE" }], /effects\[0\]\.opacity/],
    [[{ ...noise, noiseType: "DUOTONE" }], /effects\[0\]\.secondaryColor/],
    [[{ ...noise, noiseType: "GRAINY" }], /effects\[0\]\.noiseType/],
    [[{ type: "TEXTURE", noiseSize: 3, noiseSizeVector: { x: 3, y: 9 }, radius: 4, clipToShape: true }], /effects\[0\]\.noiseSizeVector/],
    [[{ type: "SHADER" }], /Figma effect objects/],
  ];
  for (const [input, path] of cases) assert.throws(() => normalizeEffects(input, "effects", "FRAME"), path, JSON.stringify(input));
});

test("textShadow belongs to a TEXT; any other node refuses it at its path", () => {
  assert.doesNotThrow(() => normalizeEffects({ textShadow: "0px 1px 2px #000000" }, "effects", "TEXT"));
  assert.throws(() => normalizeEffects({ textShadow: "0px 1px 2px #000000" }, "effects", "FRAME"), (e: any) => e.path === "effects.textShadow");
});
