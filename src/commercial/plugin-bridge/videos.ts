/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What a video's bytes must be before they reach figma.createVideoAsync, and the capability that
// serves them to a run (videos.fetch). Figma takes MP4, MOV and WebM; nothing here transcodes, since
// Figma decodes the clip itself. Where the bytes come from (url, asset-root path, upload handle) is
// media-sources.ts.
import type { CapabilityHandler } from "./channel-server.js";
import { CapabilityFailure } from "./channel-failure.js";
import { detectImageType } from "./images.js";
import type { MediaPolicy, MediaSourceFetcher } from "./media-sources.js";
import { MAX_CHANNEL_BYTES } from "./relay-listener.js";

const MIB = 1024 * 1024;
// Figma documents 100 MB, but createVideoAsync is reported to run the file out of memory from about
// 50 MB, crashing the user's tab, so the cap stays under that. A video also crosses to the plugin as
// ONE base64 reply, so it must fit the channel's frame with room for the envelope.
export const MAX_VIDEO_BYTES = Math.min(
  48 * MIB,
  Math.floor((MAX_CHANNEL_BYTES * 3) / 4 / MIB - 1) * MIB,
);
// A url clip is up to 48 MiB; the image fetch's 10 s would demand about 5 MB/s of the host.
const VIDEO_FETCH_TIMEOUT_MS = 120_000;

type VideoType = "video/mp4" | "video/quicktime" | "video/webm";

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

// ISO base media files (MP4, MOV) open with a box: a 4-byte size, then its type. A modern file leads
// with `ftyp`; an older QuickTime file can lead with its movie, media or padding box instead.
// `ftyp` alone doesn't make a video: HEIC and AVIF photos and M4A audio are ISO base media too, so
// its major brand must be a video one.
const MP4_VIDEO_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "M4VH",
  "M4VP",
  "dash",
  "f4v ",
]);
const LEADING_QUICKTIME_BOXES = new Set(["moov", "mdat", "wide", "free", "skip"]);

/** The container a video's leading bytes declare, or null for anything Figma can't play. */
export function detectVideoType(bytes: Uint8Array): VideoType | null {
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp") {
    const brand = ascii(bytes, 8, 12);
    if (brand === "qt  ") return "video/quicktime";
    return MP4_VIDEO_BRANDS.has(brand) ? "video/mp4" : null;
  }
  if (bytes.length >= 8 && LEADING_QUICKTIME_BOXES.has(ascii(bytes, 4, 8)))
    return "video/quicktime";
  // EBML is Matroska's container too; only one whose DocType says webm is a WebM. The DocType sits
  // in the EBML header, within its first few dozen bytes.
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3 &&
    ascii(bytes, 4, Math.min(bytes.length, 64)).includes("webm")
  ) {
    return "video/webm";
  }
  return null;
}

async function processVideoBytes(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (!detectVideoType(bytes)) {
    throw new Error(
      detectImageType(bytes)
        ? "the file is an image, not a video. Place it with flcm.image instead"
        : "the file is not an MP4, MOV or WebM video (its leading bytes say otherwise)",
    );
  }
  return Buffer.from(bytes).toString("base64");
}

/** flcm.video's sources: a clip Figma decodes itself, passed through byte-for-byte. */
export const VIDEO_MEDIA: MediaPolicy = {
  kind: "video",
  maxBytes: MAX_VIDEO_BYTES,
  process: processVideoBytes,
  accepts: "an MP4, MOV or WebM video",
  fetchTimeoutMs: VIDEO_FETCH_TIMEOUT_MS,
};

/**
 * videos.fetch: one source in, its base64 out. One video per request, never a batch, so a reply holds
 * at most one clip and MAX_VIDEO_BYTES alone bounds it. Uncached: a clip is large, and a run asks for
 * each one once.
 */
export function createVideosCapability(fetchVideo: MediaSourceFetcher): CapabilityHandler {
  return async (payload, { signal, run }) => {
    if (typeof payload !== "string") {
      throw new CapabilityFailure("internal", "videos.fetch takes one video source string.");
    }
    return fetchVideo(payload, run, signal);
  };
}
