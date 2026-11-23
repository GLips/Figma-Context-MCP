import type { SnapshotExportSetting } from "./snapshot.js";
import type { SimplifiedExportSetting } from "./types.js";

const FORMAT_WORDS = { JPG: "jpg", PNG: "png", SVG: "svg", PDF: "pdf" } as const;
const CONSTRAINT_WORDS = { SCALE: "scale", WIDTH: "width", HEIGHT: "height" } as const;

/**
 * Both producers' stored presets, cut to what a snapshot carries: the format, a raster's size
 * unless it is 1×, and a suffix unless empty. REST states a 1× constraint on an SVG and the plugin
 * states none, so the cut is shared to keep the two producers' snapshots identical.
 */
export function snapshotExportSettings(
  settings: readonly SnapshotExportSetting[] | undefined,
): SnapshotExportSetting[] | undefined {
  if (!settings?.length) return undefined;
  return settings.map(({ format, constraint, suffix }) => {
    const out: SnapshotExportSetting = { format };
    const raster = format === "JPG" || format === "PNG";
    if (raster && constraint && !(constraint.type === "SCALE" && constraint.value === 1)) {
      out.constraint = { type: constraint.type, value: constraint.value };
    }
    if (suffix) out.suffix = suffix;
    return out;
  });
}

/** A node's export presets in the write's own shape, so a read pastes back. */
export function simplifyExportSettings(
  settings: readonly SnapshotExportSetting[],
): SimplifiedExportSetting[] {
  return settings.map(({ format, constraint, suffix }) => ({
    format: FORMAT_WORDS[format],
    ...(constraint ? { [CONSTRAINT_WORDS[constraint.type]]: constraint.value } : {}),
    ...(suffix ? { suffix } : {}),
  }));
}
