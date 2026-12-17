/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.image, flcm.video and the paint compiler: plain values, judged before Figma is asked anything. What an
// image paint becomes in a document is checked in image.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { image, video } from "./value-sugar.js";
import { compilePaintWord } from "./compile-nodes.js";
import { decodeScenePaint } from "./node-to-snapshot.js";

test("flcm.image builds an image WritePaint with FILL/placeholder defaults", () => {
  const paint = image("https://cdn.example.com/a.jpg");
  assert.deepEqual(paint, {
    kind: "image",
    url: "https://cdn.example.com/a.jpg",
    scaleMode: "FILL",
    placeholder: false,
  });
});

test("flcm.image carries scaleMode + placeholder overrides", () => {
  const paint = image("https://cdn.example.com/a.jpg", { scaleMode: "CROP", placeholder: true });
  assert.equal(paint.scaleMode, "CROP");
  assert.equal(paint.placeholder, true);
});

test("flcm.image rejects a non-string/empty url and a bad scaleMode (fail loud)", () => {
  assert.throws(() => image(42), /expected an image url, local file path, or upload handle/);
  assert.throws(() => image("   "), /expected an image url, local file path, or upload handle/);
  assert.throws(
    () => image("https://x/y.jpg", { scaleMode: "STRETCH" } as never),
    /opts\.scaleMode: must be one of/,
  );
});

test("paint adjustments Figma can't realize fail loud by name", () => {
  assert.equal(image("https://cdn.example.com/a.jpg", { rotation: 180, blendMode: "plus-lighter" }).blendMode, "LINEAR_DODGE");
  assert.throws(() => image("https://cdn.example.com/a.jpg", { rotation: 45 as 90 }), /opts\.rotation: must be 0, 90, 180 or 270/);
  assert.throws(() => image("https://cdn.example.com/a.jpg", { filters: { exposure: 2 } }), /opts\.filters\.exposure: must be a number -1–1/);
  assert.throws(
    () => compilePaintWord({ type: "IMAGE", imageRef: "x", scaleMode: "FILL", filters: { blur: 1 } } as never, "fill"),
    /fill\.filters: unknown filter "blur" — the filters here are "exposure", /,
  );
  assert.throws(() => compilePaintWord({ type: "SOLID", color: "#000", blendMode: "pass-through" }, "fill"), /fill\.blendMode: .*"pass-through".*a CSS mix-blend-mode keyword/);
});

test("flcm.video builds a video paint a fill takes, with the image paint's options but no placeholder", () => {
  const paint = video(" clips/demo.mp4 ", { scaleMode: "FIT", opacity: 0.5 });
  assert.deepEqual(paint, { kind: "video", url: "clips/demo.mp4", scaleMode: "FIT", opacity: 0.5 });
  assert.deepEqual(compilePaintWord(paint, "fill", true), [paint]);
  assert.throws(() => compilePaintWord(paint, "stroke"), /stroke: a video plays only as the fill of a frame or shape/);
  assert.throws(() => video("clips/demo.mp4", { placeholder: true } as never), /opts: unknown .*"placeholder"/);
  assert.throws(() => video(""), /expected a video url, local file path, or upload handle/);
});

test("a read video fill decodes with its clip hash and pastes back as that clip, never hidden or cropped", () => {
  const read = decodeScenePaint({ type: "VIDEO", videoHash: "abc", scaleMode: "TILE", scalingFactor: 0.5, opacity: 0.4, visible: true });
  assert.deepEqual(read, { type: "IMAGE", videoRef: "abc", scaleMode: "TILE", scalingFactor: 0.5, crop: undefined, opacity: 0.4, blendMode: undefined, rotation: undefined, filters: undefined, visible: true });
  // The read form `fill` prints carries videoRef the same way.
  assert.deepEqual(compilePaintWord({ type: "IMAGE", videoRef: "abc", scaleMode: "TILE", scalingFactor: 0.5, opacity: 0.4 } as never, "fill", true), [
    { kind: "video", hash: "abc", scaleMode: "TILE", scalingFactor: 0.5, opacity: 0.4 },
  ]);
  assert.throws(() => compilePaintWord({ type: "IMAGE", videoRef: "abc", scaleMode: "FILL", visible: false } as never, "fill", true), /hidden, and flcm can't place a hidden video/);
  assert.throws(() => compilePaintWord({ type: "IMAGE", videoRef: "abc", scaleMode: "STRETCH" } as never, "fill", true), /cropped video fill/);
});
