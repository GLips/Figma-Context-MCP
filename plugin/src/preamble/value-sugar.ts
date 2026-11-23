/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// value-sugar — the public value verb flcm.image, which returns a plain typed paint an author passes
// as a fill.

import { wordsOf, WORD_VALUES } from "./vocabulary.js";
import { WriteImageUrl } from "./ir.js";
import { parseImageAdjustments } from "./paint-input.js";
import { rejectUnknownKeys, words } from "./validate.js";
import { FlcmError } from "./flcm-error.js";

// The options are defined ONCE in schema.ts as a zod schema with per-field docs; this is its
// z.infer'd type. Imported `import type` ONLY so schema.ts's zod is erased by esbuild and never
// reaches the sandbox bundle.
import type { ImageOpts } from "./schema.js";

const IMAGE_KEYS = wordsOf(["image"]);

// ---- image() paint compiler: a source + intent -> an image paint (a fill value). The source is an
// https url or a local file path (CSS url() takes both; the server confines paths to its asset root). The sandbox NEVER touches network or disk — the paint carries only the
// source string; the trusted server loads + validates the bytes and the bridge resolves them to a plugin
// ImagePaint at render (keyed by source). `placeholder` marks a stand-in so a later read can tell it from a
// real asset (bridge persists it on the node). Fails loud on a non-string/empty source or a scaleMode
// outside the set — never a silent blank fill.

const IMAGE_SCALE_MODES: ReadonlySet<string> = new Set(WORD_VALUES.scaleMode);

function image(url: unknown, opts: ImageOpts = {}): WriteImageUrl {
  if (typeof url !== "string" || !url.trim()) {
    throw new FlcmError(
      "authoring",
      "expected an image url, local file path, or upload handle string, e.g. flcm.image(\"https://example.com/photo.jpg\") or flcm.image(\"assets/logo.png\") — got " + JSON.stringify(url) + ".",
    );
  }
  opts = opts ?? {};
  rejectUnknownKeys(opts, IMAGE_KEYS, "opts", { reference: "values" });
  const scaleMode = opts.scaleMode != null ? opts.scaleMode : "FILL";
  if (!IMAGE_SCALE_MODES.has(scaleMode)) {
    throw new FlcmError("authoring", "must be one of " + words(IMAGE_SCALE_MODES) + " — got " + JSON.stringify(scaleMode) + ".", { path: "opts.scaleMode" });
  }
  return {
    kind: "image", url: url.trim(), scaleMode, placeholder: opts.placeholder === true,
    ...parseImageAdjustments(opts, "opts"),
  };
}

export { image };
