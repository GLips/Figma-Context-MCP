/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What an image's bytes must be before they reach figma.createImage: a real PNG, JPEG or GIF by its
// magic bytes, no decompression bomb, at most 4096px a side, and a GIF that Figma will keep animated.
// Where the bytes come from (url, asset-root path, upload handle) is media-sources.ts.
//
// Ported in spirit from production figma-mcp (downloadAndProcessImage/jimp), but the guards are net-new:
// figma-mcp only ever fetches from Figma's own trusted CDN, so it has no type defense to port. jimp is
// the shared piece — the modular @jimp/* build, downscaling to Figma's 4096px createImage cap.
import { createJimp } from "@jimp/core";
import png from "@jimp/js-png";
import jpeg from "@jimp/js-jpeg";
import gif from "@jimp/js-gif";
import * as resize from "@jimp/plugin-resize";
import { readRasterDimensions } from "~/utils/raster-header.js";
import type { MediaPolicy } from "./media-sources.js";
import { detectVideoType } from "./videos.js";

const Jimp = createJimp({ formats: [png, jpeg, gif], plugins: [resize.methods] });

// Figma's createImage rejects any dimension over 4096px, so downscale the longest side to fit before the
// bytes ever leave the server — also the mitigation for the multi-MB-base64-over-loopback bridge-timeout risk.
const MAX_DIMENSION = 4096;
// Pre-downscale byte cap. Generous enough for a real photo, small enough that a hostile url can't stream us
// out of memory. Enforced by streaming, not by trusting the (spoofable, often-absent) Content-Length header.
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
// Decoded-pixel cap, enforced from the image HEADER before jimp decodes anything. MAX_IMAGE_BYTES bounds the
// COMPRESSED wire size but not the raster footprint: a highly compressible ~0.25MB PNG can declare 8000×8000
// and decode to ~244MB (RGBA), a decompression bomb that OOMs the trusted server well under the byte cap. So
// we read width×height from the header and reject over this budget (~30MP ≈ 120MB decoded) BEFORE decode —
// generous enough for a real high-res photo, small enough to defang the bomb.
const MAX_PIXELS = 30_000_000;

type ImageType = "image/png" | "image/jpeg" | "image/gif";

// Verify the payload is really a raster we support by its leading magic bytes — never by the url extension
// or a server-supplied Content-Type, both attacker-controlled. A url that 200s with an HTML error page or a
// disguised payload fails here instead of reaching figma.createImage as garbage.
export function detectImageType(bytes: Uint8Array): ImageType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  return null;
}

// Figma keeps a GIF animated only up to 50 megapixels counted across its frames (width × height ×
// frames); over that it stores the first frame as a PNG and says nothing. Figma states the budget for
// Sites; createImage was seen keeping it in a real deck (fig-216), with GIFs of 39–46 MP staying
// animated and 65–268 MP ones coming back as PNG.
const MAX_ANIMATED_GIF_PIXELS = 50_000_000;

// How many images a GIF holds, by walking its blocks — no decode. A truncated or malformed stream
// counts the frames it got through: Figma is the one that refuses a broken GIF.
function countGifFrames(bytes: Uint8Array): number {
  const colorTableBytes = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);
  const skipSubBlocks = (at: number) => {
    let i = at;
    while (i < bytes.length && bytes[i] !== 0) i += bytes[i] + 1;
    return i + 1;
  };
  let frames = 0;
  let i = 13 + colorTableBytes(bytes[10]);
  while (i < bytes.length) {
    const block = bytes[i];
    if (block === 0x21) {
      i = skipSubBlocks(i + 2);
    } else if (block === 0x2c) {
      frames++;
      // Image descriptor (10 bytes), its local color table, the LZW code size byte, then the data.
      i = skipSubBlocks(i + 10 + colorTableBytes(bytes[i + 9]) + 1);
    } else {
      break; // 0x3B ends the stream; anything else is no GIF block, so nothing after it is a frame.
    }
  }
  return frames;
}

// An animated GIF reaches Figma byte-for-byte or not at all: a downscale re-encodes it through jimp,
// which keeps one frame, and Figma flattens one over its budget. Either way the animation would be lost
// with no word, so both are refused, naming the numbers and the fix.
function assertGifStaysAnimated(
  { width, height }: { width: number; height: number },
  frames: number,
) {
  const shrink =
    "Re-encode it smaller: fewer frames (a lower frame rate or a shorter clip) or a smaller size, " +
    "for example with ffmpeg, or place the clip as video with flcm.video";
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error(
      `the GIF is animated and ${width}×${height}, over the ${MAX_DIMENSION}px Figma takes, and ` +
        `scaling it down would keep only its first frame. ${shrink}`,
    );
  }
  const pixels = width * height * frames;
  if (pixels > MAX_ANIMATED_GIF_PIXELS) {
    throw new Error(
      `the GIF is animated, ${width}×${height} with ${frames} frames: ${(pixels / 1e6).toFixed(1)} ` +
        `megapixels counted as width × height × frames. Figma keeps a GIF animated only up to ` +
        `${MAX_ANIMATED_GIF_PIXELS / 1e6} megapixels, and stores a bigger one as a still of its first frame. ${shrink}`,
    );
  }
}

// Validate the payload type by magic bytes and downscale to the 4096px cap. Only re-encodes when a downscale
// actually happens — an in-bounds image passes through byte-for-byte, preserving its format. Split from
// the fetch so it's unit-testable off-network.
export async function processImageBytes(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const type = detectImageType(bytes);
  if (!type) {
    throw new Error(
      detectVideoType(bytes)
        ? "the file is a video, not an image. Place it with flcm.video instead"
        : "payload is not a PNG, JPEG, or GIF (magic-byte check failed)",
    );
  }

  // Reject a decompression bomb from its header before jimp allocates the raster (see MAX_PIXELS).
  // Fail closed: an image whose header can't vouch for its size is one the cap can't bound.
  const dims = readRasterDimensions(bytes);
  if (!dims) throw new Error("could not read the image's dimensions from its header");
  if (dims.width * dims.height > MAX_PIXELS) {
    throw new Error(
      `image is ${dims.width}×${dims.height} (${Math.round((dims.width * dims.height) / 1e6)}MP), over the ` +
        `${Math.round(MAX_PIXELS / 1e6)}MP decode cap`,
    );
  }

  const buffer = Buffer.from(bytes);
  if (type === "image/gif") {
    const frames = countGifFrames(bytes);
    // Never decoded: it can't be re-encoded without losing frames, so there is nothing to decode for.
    if (frames > 1) {
      assertGifStaysAnimated(dims, frames);
      return buffer.toString("base64");
    }
  }
  const image = await Jimp.fromBuffer(buffer);
  signal?.throwIfAborted();
  const { width, height } = image;
  if (width <= MAX_DIMENSION && height <= MAX_DIMENSION) {
    return buffer.toString("base64");
  }
  // Scale the longer side to the cap; jimp derives the other side to preserve aspect ratio. Only a
  // still GIF gets here, and it becomes a PNG.
  const resized =
    width >= height ? image.resize({ w: MAX_DIMENSION }) : image.resize({ h: MAX_DIMENSION });
  const encoded = await resized.getBuffer(type === "image/gif" ? "image/png" : type);
  signal?.throwIfAborted();
  return encoded.toString("base64");
}

/** flcm.image's sources: still or animated rasters, downscaled to fit Figma. */
export const IMAGE_MEDIA: MediaPolicy = {
  kind: "image",
  maxBytes: MAX_IMAGE_BYTES,
  process: processImageBytes,
  fetchTimeoutMs: 10_000,
  accepts: "a PNG, JPEG or GIF",
};
