/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// export-settings — a node's export presets (`exportSettings: [{ format: "png", scale: 2 }]`), the
// Export panel's rows. The word is the read's own shape (core's simplifyExportSettings), so a read
// pastes back; it compiles to Figma's ExportSettings, and the platform options it has no word for
// are never written, so a write leaves them at Figma's defaults.
import { simplifyExportSettings, snapshotExportSettings } from "@framelink/core";
import type { SnapshotExportSetting } from "@framelink/core/snapshot";
import type { WriteExportSetting } from "./ir.js";
import { FlcmError } from "./flcm-error.js";
import { assertEnum, rejectUnknownKeys, showValue } from "./validate.js";
import { NESTED_WORDS, WORD_VALUES } from "./vocabulary.js";

const EXPORT_SETTING_KEYS: ReadonlySet<string> = new Set(NESTED_WORDS.exportSetting);
const EXPORT_FORMATS: ReadonlySet<(typeof WORD_VALUES.exportFormat)[number]> = new Set(WORD_VALUES.exportFormat);
const FIGMA_FORMATS = { jpg: "JPG", png: "PNG", svg: "SVG", pdf: "PDF" } as const;
const SIZE_WORDS = { scale: "SCALE", width: "WIDTH", height: "HEIGHT" } as const;
type SizeWord = keyof typeof SIZE_WORDS;
const SHAPE = "{ format, scale?, width?, height?, suffix? }";

/** Compile the `exportSettings` word: an array of presets, [] clearing every one. */
export function compileExportSettings(value: unknown, at: string): WriteExportSetting[] {
  if (!Array.isArray(value)) {
    throw new FlcmError("authoring", "must be an array of " + SHAPE + " presets — got " + showValue(value) + ". Pass [] to clear every preset.", { path: at });
  }
  return value.map((entry: unknown, i) => compileExportSetting(entry, at + "[" + i + "]"));
}

function compileExportSetting(entry: unknown, at: string): WriteExportSetting {
  rejectUnknownKeys(entry, EXPORT_SETTING_KEYS, at, { reference: "props" });
  const fields = entry as Record<string, unknown>;
  if (fields.format === undefined) {
    throw new FlcmError("authoring", "an export preset needs a format: one of \"jpg\", \"png\", \"svg\", \"pdf\".", { path: at + ".format" });
  }
  const format = assertEnum(at + ".format", fields.format, EXPORT_FORMATS);
  const sizes = (Object.keys(SIZE_WORDS) as SizeWord[]).filter((word) => fields[word] !== undefined);
  if (sizes.length && (format === "svg" || format === "pdf")) {
    throw new FlcmError("authoring", (format === "svg" ? "an svg" : "a pdf") + " export keeps the layer's own size, so it takes no " + sizes.join(" or ") + "; only a jpg or png is sized.", { path: at + "." + sizes[0] });
  }
  if (sizes.length > 1) {
    throw new FlcmError("authoring", "an export preset takes one size: `scale`, `width` or `height`, not " + sizes.join(" and ") + ".", { path: at + "." + sizes[1] });
  }
  const out: WriteExportSetting = { format: FIGMA_FORMATS[format], suffix: "" };
  if (sizes.length) {
    const word = sizes[0];
    const size = fields[word];
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
      throw new FlcmError("authoring", "must be a positive number" + (word === "scale" ? " (2 for 2×)" : " of px") + " — got " + showValue(size) + ".", { path: at + "." + word });
    }
    out.constraint = { type: SIZE_WORDS[word], value: size };
  }
  if (fields.suffix !== undefined) {
    if (typeof fields.suffix !== "string") throw new FlcmError("authoring", "must be a string — got " + showValue(fields.suffix) + ".", { path: at + ".suffix" });
    out.suffix = fields.suffix;
  }
  return out;
}

/**
 * Presets in the read's spelling, for comparing an asked list with a live one and for saying either:
 * a raster's 1× and an empty suffix print as nothing, whichever way Figma stores them.
 */
export function describeExportSettings(settings: readonly SnapshotExportSetting[]): string {
  return JSON.stringify(simplifyExportSettings(snapshotExportSettings(settings) ?? []));
}
