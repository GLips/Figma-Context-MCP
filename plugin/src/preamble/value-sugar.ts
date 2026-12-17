/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// value-sugar — the public value verbs flcm.image and flcm.video, which return a plain typed paint an
// author passes as a fill.

import { wordsOf, WORD_VALUES } from "./vocabulary.js";
import type { ImageScaleMode, WriteImageUrl, WriteVideoUrl } from "./ir.js";
import { parseImageAdjustments } from "./paint-input.js";
import { rejectUnknownKeys, words } from "./validate.js";
import { FlcmError } from "./flcm-error.js";

// The options are defined ONCE in schema.ts as a zod schema with per-field docs; this is its
// z.infer'd type. Imported `import type` ONLY so schema.ts's zod is erased by esbuild and never
// reaches the sandbox bundle.
import type { ImageOpts, VideoOpts } from "./schema.js";

const IMAGE_KEYS = wordsOf(["image"]);
const VIDEO_KEYS = wordsOf(["video"]);

// ---- media paint compilers: a source + intent -> a paint (a fill value). The source is an https url,
// a local file path (CSS url() takes both; the server confines paths to its asset root) or an upload
// handle. The sandbox NEVER touches network or disk — the paint carries only the source string; the
// trusted server loads + validates the bytes and the bridge resolves them to a plugin paint at the
// mutation verb (keyed by source). Fails loud on a non-string/empty source or a scaleMode outside
// the set — never a silent blank fill.

const IMAGE_SCALE_MODES: ReadonlySet<string> = new Set(WORD_VALUES.scaleMode);

function mediaSource(src: unknown, noun: string, example: string): string {
  if (typeof src !== "string" || !src.trim()) {
    throw new FlcmError(
      "authoring",
      "expected " + noun + " url, local file path, or upload handle string, e.g. " + example + " — got " + JSON.stringify(src) + ".",
    );
  }
  return src.trim();
}

function mediaScaleMode(opts: { scaleMode?: ImageScaleMode }): ImageScaleMode {
  const scaleMode = opts.scaleMode != null ? opts.scaleMode : "FILL";
  if (!IMAGE_SCALE_MODES.has(scaleMode)) {
    throw new FlcmError("authoring", "must be one of " + words(IMAGE_SCALE_MODES) + " — got " + JSON.stringify(scaleMode) + ".", { path: "opts.scaleMode" });
  }
  return scaleMode;
}

// `placeholder` marks a stand-in so a later read can tell it from a real asset (the bridge persists
// it on the node).
function image(url: unknown, opts: ImageOpts = {}): WriteImageUrl {
  const src = mediaSource(url, "an image", 'flcm.image("https://example.com/photo.jpg") or flcm.image("assets/logo.png")');
  opts = opts ?? {};
  rejectUnknownKeys(opts, IMAGE_KEYS, "opts", { reference: "values" });
  return {
    kind: "image", url: src, scaleMode: mediaScaleMode(opts), placeholder: opts.placeholder === true,
    ...parseImageAdjustments(opts, "opts"),
  };
}

function video(source: unknown, opts: VideoOpts = {}): WriteVideoUrl {
  const src = mediaSource(source, "a video", 'flcm.video("assets/demo.mp4")');
  opts = opts ?? {};
  rejectUnknownKeys(opts, VIDEO_KEYS, "opts", { reference: "values" });
  return { kind: "video", url: src, scaleMode: mediaScaleMode(opts), ...parseImageAdjustments(opts, "opts") };
}

export { image, video };
