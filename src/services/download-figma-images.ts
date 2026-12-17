import type { Transform } from "@figma/rest-api-spec";
import type { FigmaService, ImageDownloadItem, ImageDownloadOutcome } from "~/services/figma.js";
import { tagError } from "~/utils/error-meta.js";
import type { ImageDestination } from "~/utils/image-processing.js";
import type { FigmaFileKey, FigmaNodeId } from "~/utils/figma-url.js";
import { type ResolveLocalPathFailureReason, resolveLocalPath } from "~/utils/local-path.js";

/**
 * Structural shape for a single download request. Matches the relevant
 * fields of the tool's zod schema without coupling the core to the schema
 * itself — callers can pass any object that conforms.
 */
export type DownloadImageNode = {
  nodeId: FigmaNodeId;
  imageRef?: string;
  gifRef?: string;
  fileName: string;
  needsCropping?: boolean;
  cropTransform?: Transform;
  requiresImageDimensions?: boolean;
  filenameSuffix?: string;
};

export type DownloadFigmaImagesInput = {
  fileKey: FigmaFileKey;
  nodes: DownloadImageNode[];
  destination: ImageDestination;
  pngScale?: number;
};

export type DownloadFigmaImagesResult = {
  /**
   * One entry per unique download. `aliases` are the other requested filenames that this file
   * satisfies (deduplicated image fills) — they are not written to disk.
   */
  downloads: Array<{
    fileName: string;
    aliases: string[];
    outcome: ImageDownloadOutcome;
  }>;
  /** Downloads whose file was written. */
  successCount: number;
};

/** A unique download plus the other requested filenames its file satisfies. */
type PendingDownload = ImageDownloadItem & { aliases: string[] };

export type DownloadImagesOutcome = {
  input: DownloadFigmaImagesInput;
  durationMs: number;
  imageCount: number;
  successCount?: number;
  error?: unknown;
};

export type DownloadFigmaImagesHooks = {
  onDownloadStart?: (downloadCount: number) => void | Promise<void>;
  onDownloadComplete?: () => void;
  /**
   * Fires exactly once per call, after the pipeline completes (success or
   * failure). Observer errors are swallowed silently — a broken observer
   * must never break the pipeline.
   */
  onComplete?: (outcome: DownloadImagesOutcome) => void;
};

/**
 * Shared pipeline for "download figma images": resolve the set of unique
 * downloads (deduping image fills by imageRef), invoke the Figma service,
 * and return each download's outcome with the requested filenames it
 * satisfies so the caller can render aliases.
 *
 * Param parsing, path validation, and MCP-specific result formatting stay
 * at the edge in the tool handler.
 */
export async function downloadFigmaImages(
  figmaService: FigmaService,
  input: DownloadFigmaImagesInput,
  hooks: DownloadFigmaImagesHooks = {},
): Promise<DownloadFigmaImagesResult> {
  const startedAt = Date.now();
  const imageCount = input.nodes.length;
  let successCount: number | undefined;
  let caughtError: unknown;

  try {
    const { fileKey, nodes, destination, pngScale } = input;

    // Resolve the set of unique downloads. Each carries the other requested
    // filenames it satisfies, so the alias text travels with the item itself.
    const downloadItems: PendingDownload[] = [];
    const seenFills = new Map<string, PendingDownload>();

    for (const node of nodes) {
      let fileName = node.fileName;
      if (node.filenameSuffix && !fileName.includes(node.filenameSuffix)) {
        const ext = fileName.split(".").pop();
        const nameWithoutExt = fileName.substring(0, fileName.lastIndexOf("."));
        fileName = `${nameWithoutExt}-${node.filenameSuffix}.${ext}`;
      }

      const downloadItem: PendingDownload = {
        fileName,
        needsCropping: node.needsCropping || false,
        cropTransform: node.cropTransform,
        requiresImageDimensions: node.requiresImageDimensions || false,
        aliases: [],
      };

      if (node.gifRef) {
        // GIF fills are always unique downloads (animated, no dedup needed).
        downloadItems.push({ ...downloadItem, gifRef: node.gifRef });
      } else if (node.imageRef) {
        const uniqueKey = `${node.imageRef}-${node.filenameSuffix || "none"}`;
        const seen = node.filenameSuffix ? undefined : seenFills.get(uniqueKey);

        if (seen) {
          if (fileName !== seen.fileName && !seen.aliases.includes(fileName)) {
            seen.aliases.push(fileName);
          }
          if (downloadItem.requiresImageDimensions) {
            seen.requiresImageDimensions = true;
          }
        } else {
          const item = { ...downloadItem, imageRef: node.imageRef };
          downloadItems.push(item);
          seenFills.set(uniqueKey, item);
        }
      } else {
        // Rendered nodes are always unique.
        downloadItems.push({ ...downloadItem, nodeId: node.nodeId });
      }
    }

    await hooks.onDownloadStart?.(downloadItems.length);
    let settled: Array<{ item: PendingDownload; outcome: ImageDownloadOutcome }>;
    try {
      settled = await figmaService.downloadImages(fileKey, destination, downloadItems, {
        pngScale,
      });
    } catch (error) {
      tagError(error, { phase: "download" });
    } finally {
      hooks.onDownloadComplete?.();
    }

    const downloads = settled.map(({ item, outcome }) => ({
      fileName: item.fileName,
      aliases: item.aliases,
      outcome,
    }));
    successCount = downloads.filter(({ outcome }) => outcome.status === "written").length;

    return { downloads, successCount };
  } catch (error) {
    caughtError = error;
    throw error;
  } finally {
    if (hooks.onComplete) {
      try {
        hooks.onComplete({
          input,
          durationMs: Date.now() - startedAt,
          imageCount,
          successCount,
          error: caughtError,
        });
      } catch {
        // intentionally empty
      }
    }
  }
}

/** One requested image as data: whether it was saved, and where. */
export type DownloadedImageData = {
  fileName: string;
  status: "written" | "not_rendered" | "failed";
  path?: string;
  url?: string;
  width?: number;
  height?: number;
  cropped?: boolean;
  cssVariables?: string;
  aliases?: string[];
  error?: string;
};

export type DownloadedImagesData = {
  downloaded: number;
  requested: number;
  directory?: string;
  images: DownloadedImageData[];
};

/**
 * A finished download, worded once for every caller (the MCP tool and the CLI): the summary
 * line, one line per image, and the same outcome as data.
 */
export type DownloadImagesReport = {
  summary: string;
  imagesList: string;
  data: DownloadedImagesData;
  /** Nothing was written because downloads failed. Partial failures are listed per file. */
  failed: boolean;
};

export function reportDownloadedImages({
  downloads,
  successCount,
}: DownloadFigmaImagesResult): DownloadImagesReport {
  const imagesList = downloads
    .map(({ fileName, aliases, outcome }) => {
      const aliasText = aliases.length > 0 ? ` (also requested as: ${aliases.join(", ")})` : "";
      switch (outcome.status) {
        case "written": {
          const { result } = outcome;
          const dimensions = `${result.finalDimensions.width}x${result.finalDimensions.height}`;
          const dimensionInfo = result.cssVariables
            ? `${dimensions} | ${result.cssVariables}`
            : dimensions;
          // A file's directory is already in the reply's header line; a link is per image.
          const locationInfo = result.location.kind === "url" ? `${result.location.url} | ` : "";
          const cropStatus = result.wasCropped ? " (cropped)" : "";
          return `- ${fileName}: ${locationInfo}${dimensionInfo}${cropStatus}${aliasText}`;
        }
        case "not_rendered":
          return `- ${fileName}: not downloaded, Figma returned no image for it${aliasText}`;
        case "failed":
          return `- ${fileName}: failed, ${errorText(outcome.error)}${aliasText}`;
      }
    })
    .join("\n");

  const images = downloads.map(({ fileName, aliases, outcome }): DownloadedImageData => {
    const named = { fileName, ...(aliases.length > 0 && { aliases }) };
    if (outcome.status === "not_rendered") return { ...named, status: "not_rendered" };
    if (outcome.status === "failed")
      return { ...named, status: "failed", error: errorText(outcome.error) };
    const { location, finalDimensions, wasCropped, cssVariables } = outcome.result;
    return {
      ...named,
      status: "written",
      ...(location.kind === "file" ? { path: location.path } : { url: location.url }),
      width: finalDimensions.width,
      height: finalDimensions.height,
      ...(wasCropped && { cropped: true }),
      ...(cssVariables && { cssVariables }),
    };
  });

  return {
    summary: `Downloaded ${successCount} of ${downloads.length} images`,
    imagesList,
    data: { downloaded: successCount, requested: downloads.length, images },
    failed: successCount === 0 && downloads.some(({ outcome }) => outcome.status === "failed"),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A localPath the schema accepted but the image directory refuses — codes only, never the path. */
export type LocalPathRejection = {
  field: "localPath";
  rule: ResolveLocalPathFailureReason;
  detail?: string;
};

export type ImageDirectoryResolution =
  | { ok: true; resolvedPath: string }
  | { ok: false; rejection: LocalPathRejection; message: string };

/**
 * Where a request's `localPath` lands inside `imageDir`. It accepts relative paths and absolute
 * paths under `imageDir`, and refuses anything else with a message naming the directory to use.
 */
export function resolveImageDirectory(
  localPath: string,
  imageDir: string,
): ImageDirectoryResolution {
  const resolution = resolveLocalPath(localPath, imageDir);
  if (resolution.ok) return resolution;
  const { rule, detail, userMessage } = rejectionDetails(resolution.reason, localPath, imageDir);
  return { ok: false, rejection: { field: "localPath", rule, detail }, message: userMessage };
}

/**
 * What kind of path an agent passed, without the path itself: a rejected path is absolute or
 * escaping by definition, so it names a user's home and client directories and must not reach
 * telemetry. The shape alone tells us which contract mistake agents make.
 */
function localPathShape(localPath: string): string {
  if (/^[a-zA-Z]:/.test(localPath)) return "drive_letter";
  if (/^[/\\]{2}/.test(localPath)) return "unc";
  if (/^[/\\]/.test(localPath)) return "absolute";
  if (localPath.startsWith("~")) return "home_tilde";
  if (/(^|[/\\])\.\.([/\\]|$)/.test(localPath)) return "dotdot";
  return "relative";
}

function rejectionDetails(
  reason: ResolveLocalPathFailureReason,
  localPath: string,
  baseDir: string,
): {
  rule: ResolveLocalPathFailureReason;
  detail?: string;
  userMessage: string;
} {
  switch (reason) {
    case "drive_letter_on_posix":
      return {
        rule: reason,
        userMessage:
          `Invalid path: "${localPath}" starts with a Windows drive letter, but this server is running on POSIX where drive letters don't exist. ` +
          `The server's image directory is "${baseDir}"; pass a path relative to it (e.g., "public/images").`,
      };
    case "outside_image_dir": {
      // Leading-slash inputs used to be silently re-interpreted as relative
      // under the old path.join hack. They now reject; spell out the retry so
      // an LLM doesn't have to guess that "/public/images" should have been
      // "public/images".
      const leadingSlashHint = /^[/\\]/.test(localPath)
        ? ` If you meant a directory inside the image directory, drop the leading slash (e.g., use "${localPath.replace(/^[/\\]+/, "")}").`
        : "";
      return {
        rule: reason,
        detail: localPathShape(localPath),
        userMessage:
          `Invalid path: "${localPath}" resolves outside the allowed image directory. ` +
          `The server's image directory is "${baseDir}". Provide a path relative to this directory (e.g., "public/images" or "assets/icons").` +
          leadingSlashHint,
      };
    }
  }
}
