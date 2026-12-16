/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.video's server half: a clip under the asset root reaches the plugin byte-for-byte, and a file
// of the other kind is refused naming the verb that takes it.
import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJimp } from "@jimp/core";
import png from "@jimp/js-png";
import { createContainedFileReader } from "~/commercial/plugin-bridge/contained-file.js";
import { IMAGE_MEDIA } from "~/commercial/plugin-bridge/images.js";
import { createMediaSourceFetcher } from "~/commercial/plugin-bridge/media-sources.js";
import { NO_RUN_CONTEXT } from "~/commercial/plugin-bridge/run-ledger.js";
import { createVideosCapability, VIDEO_MEDIA } from "~/commercial/plugin-bridge/videos.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "flcm-videos-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = () => ({ ...NO_RUN_CONTEXT, readAssetFile: createContainedFileReader(root) });
const ascii = (text: string) => [...new TextEncoder().encode(text)];

// Each container's leading bytes, then filler: the server reads no further than that.
const CLIPS = {
  "clip.mp4": [0, 0, 0, 0x14, ...ascii("ftypisom"), 0, 0, 2, 0, ...ascii("isom")],
  "clip.mov": [0, 0, 0, 0x14, ...ascii("ftypqt  "), 0, 0, 2, 0, ...ascii("qt  ")],
  "clip.webm": [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, ...ascii("webm")],
};

test("videos.fetch hands an MP4, MOV or WebM under the asset root to the plugin untouched", async () => {
  const videos = createVideosCapability(createMediaSourceFetcher(VIDEO_MEDIA, { uploads: null }));
  for (const [name, head] of Object.entries(CLIPS)) {
    const clip = new Uint8Array([...head, ...new Array(64).fill(7)]);
    await writeFile(join(root, name), clip);
    const base64 = await videos(name, { signal: new AbortController().signal, run: run() });
    expect(Buffer.from(base64 as string, "base64")).toEqual(Buffer.from(clip));
  }
});

test("a still passed as a video, or a clip passed as an image, is refused naming the right verb", async () => {
  const Jimp = createJimp({ formats: [png] });
  await writeFile(
    join(root, "still.png"),
    await new Jimp({ width: 4, height: 4 }).getBuffer("image/png"),
  );
  await writeFile(join(root, "clip.mp4"), new Uint8Array(CLIPS["clip.mp4"]));
  const fetchVideo = createMediaSourceFetcher(VIDEO_MEDIA, { uploads: null });
  const fetchImage = createMediaSourceFetcher(IMAGE_MEDIA, { uploads: null });
  await expect(fetchVideo("still.png", run())).rejects.toThrow(
    'the video "still.png" could not be loaded: the file is an image, not a video. Place it with flcm.image instead.',
  );
  await expect(fetchImage("clip.mp4", run())).rejects.toThrow(
    'the image "clip.mp4" could not be loaded: the file is a video, not an image. Place it with flcm.video instead.',
  );
});

test("an iPhone photo (HEIC) is no video, though it opens with ftyp like an MP4", async () => {
  await writeFile(
    join(root, "photo.heic"),
    new Uint8Array([0, 0, 0, 0x18, ...ascii("ftypheic"), 0, 0, 0, 0, ...ascii("mif1heic")]),
  );
  const fetchVideo = createMediaSourceFetcher(VIDEO_MEDIA, { uploads: null });
  const fetchImage = createMediaSourceFetcher(IMAGE_MEDIA, { uploads: null });
  await expect(fetchVideo("photo.heic", run())).rejects.toThrow(/not an MP4, MOV or WebM video/);
  await expect(fetchImage("photo.heic", run())).rejects.not.toThrow(/flcm\.video/);
});
