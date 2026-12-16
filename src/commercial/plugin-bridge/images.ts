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
function detectImageType(bytes: Uint8Array): ImageType | null {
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

// Validate the payload type by magic bytes and downscale to the 4096px cap. Only re-encodes when a downscale
// actually happens — an in-bounds image passes through byte-for-byte, preserving its format (and a GIF's
// animation, which a jimp round-trip would flatten). Split from the fetch so it's unit-testable off-network.
export async function processImageBytes(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const type = detectImageType(bytes);
  if (!type) throw new Error("payload is not a PNG, JPEG, or GIF (magic-byte check failed)");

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
  const image = await Jimp.fromBuffer(buffer);
  signal?.throwIfAborted();
  const { width, height } = image;
  if (width <= MAX_DIMENSION && height <= MAX_DIMENSION) {
    return buffer.toString("base64");
  }
  // Scale the longer side to the cap; jimp derives the other side to preserve aspect ratio. A downscaled GIF
  // flattens to its first frame — acceptable for an oversize animation, which is an exotic case.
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
  accepts: "a PNG, JPEG or GIF",
};
