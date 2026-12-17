// zod/v3 — see get-figma-data-tool.ts: classic-API schemas kept as-is across the zod-4 bump.
import { z } from "zod/v3";
import { z as z4 } from "zod";
import type { ToolOutput } from "../framelink-tool.js";
import {
  downloadFigmaImages as runDownloadFigmaImages,
  reportDownloadedImages,
  resolveImageDirectory,
  type DownloadFigmaImagesInput,
  type DownloadImagesOutcome,
  type DownloadImagesReport,
  type DownloadedImagesData,
  type LocalPathRejection,
} from "../../services/download-figma-images.js";
import type { FigmaService } from "../../services/figma.js";
import {
  FIGMA_FILE_KEY_FORMAT_MESSAGE,
  FIGMA_FILE_KEY_PATTERN,
  FIGMA_NODE_ID_FORMAT_MESSAGE,
  FIGMA_NODE_ID_PATTERN,
  figmaFileKey,
  figmaNodeId,
} from "../../utils/figma-url.js";
import { createDiskImageDestination, type ImageDestination } from "../../utils/image-processing.js";
import { Logger } from "../../utils/logger.js";
import { sendProgress, startProgressHeartbeat, type ProgressChannel } from "../progress.js";

const sharedParameters = {
  fileKey: z
    .string()
    .regex(FIGMA_FILE_KEY_PATTERN, FIGMA_FILE_KEY_FORMAT_MESSAGE)
    .describe("The key of the Figma file containing the images"),
  nodes: z
    .object({
      nodeId: z
        .string()
        .regex(FIGMA_NODE_ID_PATTERN, FIGMA_NODE_ID_FORMAT_MESSAGE)
        .describe("The ID of the Figma image node to fetch, formatted as 1234:5678"),
      imageRef: z
        .string()
        .optional()
        .describe(
          "If a node has an imageRef fill, you must include this variable. Leave blank when downloading Vector SVG images or animated GIFs (use gifRef instead), or when an IMAGE fill is present without an imageRef — in that case the node is rendered as PNG via nodeId.",
        ),
      gifRef: z
        .string()
        .optional()
        .describe(
          "If a node has a gifRef fill (animated GIF), you must include this variable to download the animated GIF. When gifRef is present in the Figma data, use it instead of imageRef to get the animated file rather than a static snapshot.",
        ),
      fileName: z
        .string()
        .regex(
          /^[a-zA-Z0-9_.-]+\.(png|svg|gif)$/,
          "File names must contain only letters, numbers, underscores, dots, or hyphens, and end with .png, .svg, or .gif.",
        )
        .describe("The file name for the fetched image, including extension. png, svg, or gif."),
      needsCropping: z
        .boolean()
        .optional()
        .describe("Whether this image needs cropping based on its transform matrix"),
      cropTransform: z
        .array(z.array(z.number()))
        .optional()
        .describe("Figma transform matrix for image cropping"),
      requiresImageDimensions: z
        .boolean()
        .optional()
        .describe("Whether this image requires dimension information for CSS variables"),
      filenameSuffix: z
        .string()
        .regex(
          /^[a-zA-Z0-9_-]+$/,
          "Suffix must contain only letters, numbers, underscores, or hyphens",
        )
        .optional()
        .describe(
          "Suffix to add to filename for unique cropped images, provided in the Figma data (e.g., 'abc123')",
        ),
    })
    .array()
    .describe("The nodes to fetch as images"),
  pngScale: z
    .number()
    .positive()
    .optional()
    .default(2)
    .describe(
      "Export scale for PNG images. Optional, defaults to 2 if not specified. Affects PNG images only.",
    ),
};

const parameters = {
  ...sharedParameters,
  localPath: z
    .string()
    .describe(
      "The directory to save images in. Provide a path relative to the server's image directory (e.g., 'public/images' or 'assets/icons'). Either separator works. Absolute paths are accepted only if they point inside the image directory. The directory is created if missing.",
    ),
};

const parametersSchema = z.object(parameters);
export type DownloadImagesParams = z.infer<typeof parametersSchema>;

// The destination variant has no localPath: its images land wherever the destination puts them.
const destinationParametersSchema = z.object(sharedParameters);
export type DownloadImageDestinationParams = z.infer<typeof destinationParametersSchema>;

type TextToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: DownloadedImagesData;
};

// Claude Code shows its model this data instead of the text, so each field reads on its own.
export const DOWNLOAD_IMAGES_OUTPUT: ToolOutput = {
  schema: {
    downloaded: z4.number().optional().describe("How many images were saved."),
    requested: z4.number().optional().describe("How many distinct images were asked for."),
    directory: z4.string().optional().describe("The absolute directory the images were saved in."),
    images: z4
      .array(
        z4.object({
          fileName: z4.string(),
          status: z4
            .enum(["written", "not_rendered", "failed"])
            .describe("written: saved. not_rendered: Figma returned no image. failed: see error."),
          path: z4.string().optional().describe("The saved file's absolute path."),
          url: z4.string().optional().describe("A link to the saved image."),
          width: z4.number().optional(),
          height: z4.number().optional(),
          cropped: z4.boolean().optional(),
          cssVariables: z4.string().optional(),
          aliases: z4
            .array(z4.string())
            .optional()
            .describe("Other requested file names this same image satisfies; not written."),
          error: z4.string().optional(),
        }),
      )
      .optional(),
    message: z4.string().optional().describe("Why the call did not run, when it did not."),
  },
  textOnly: (message) => ({ message }),
};

type DownloadHandlerOptions = {
  extra: ProgressChannel;
  onComplete: (outcome: DownloadImagesOutcome) => void;
};

/** Run the shared pipeline into `destination`, reporting MCP progress as it goes. */
async function downloadAndReport(
  figmaService: FigmaService,
  input: Omit<DownloadImageDestinationParams, "pngScale"> & {
    pngScale: number;
    destination: ImageDestination;
  },
  { extra, onComplete }: DownloadHandlerOptions,
): Promise<DownloadImagesReport> {
  await sendProgress(extra, 0, 3, "Resolving image downloads");

  let stopHeartbeat: (() => void) | undefined;
  const result = await runDownloadFigmaImages(figmaService, toDownloadRequest(input), {
    onDownloadStart: async (downloadCount) => {
      await sendProgress(extra, 1, 3, `Resolved ${downloadCount} images, downloading`);
      stopHeartbeat = startProgressHeartbeat(extra, "Downloading images");
    },
    onDownloadComplete: () => {
      stopHeartbeat?.();
    },
    onComplete,
  });

  await sendProgress(extra, 2, 3, `Downloaded ${result.successCount} images, formatting response`);
  return reportDownloadedImages(result);
}

/** Brands the schema-checked ids: the one step from validated params to the pipeline's input. */
export function toDownloadRequest<T extends Omit<DownloadImageDestinationParams, "pngScale">>(
  input: T,
): Omit<T, "fileKey" | "nodes"> & Pick<DownloadFigmaImagesInput, "fileKey" | "nodes"> {
  return {
    ...input,
    fileKey: figmaFileKey(input.fileKey),
    nodes: input.nodes.map((node) => ({ ...node, nodeId: figmaNodeId(node.nodeId) })),
  };
}

function downloadFailure(fileKey: string, error: unknown): TextToolResult {
  const message = error instanceof Error ? error.message : String(error);
  Logger.error(`Error downloading images from ${fileKey}:`, error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: `Failed to download images: ${message}` }],
  };
}

async function downloadFigmaImages(
  params: DownloadImagesParams,
  figmaService: FigmaService,
  {
    imageDir,
    onReject,
    ...options
  }: DownloadHandlerOptions & {
    imageDir: string;
    onReject: (rejection: LocalPathRejection) => void;
  },
): Promise<TextToolResult> {
  try {
    const { fileKey, nodes, localPath, pngScale } = parametersSchema.parse(params);

    // Path rejection happens after schema validation, so the SDK's validation hook never sees
    // it; report it here as a validation reject to track how often LLMs trip over localPath.
    const directory = resolveImageDirectory(localPath, imageDir);
    if (!directory.ok) {
      onReject(directory.rejection);
      return { isError: true, content: [{ type: "text" as const, text: directory.message }] };
    }
    const resolvedPath = directory.resolvedPath;

    const { summary, imagesList, data, failed } = await downloadAndReport(
      figmaService,
      { fileKey, nodes, pngScale, destination: createDiskImageDestination(resolvedPath) },
      options,
    );

    return {
      isError: failed || undefined,
      ...(!failed && { structuredContent: { ...data, directory: resolvedPath } }),
      content: [
        {
          type: "text" as const,
          // Echo the absolute resolved path so callers can immediately verify
          // where files landed. If imageDir defaulted to a server cwd that
          // doesn't match the user's project, this surfaces the mismatch
          // instead of letting it look like a successful no-op. Code-fenced
          // so markdown-rendering clients don't fight separator characters.
          text: `${summary} to \`${resolvedPath}\`:\n${imagesList}`,
        },
      ],
    };
  } catch (error) {
    return downloadFailure(params.fileKey, error);
  }
}

async function downloadFigmaImagesToDestination(
  params: DownloadImageDestinationParams,
  figmaService: FigmaService,
  { destination, ...options }: DownloadHandlerOptions & { destination: ImageDestination },
): Promise<TextToolResult> {
  try {
    const { fileKey, nodes, pngScale } = destinationParametersSchema.parse(params);
    const { summary, imagesList, data, failed } = await downloadAndReport(
      figmaService,
      { fileKey, nodes, pngScale, destination },
      options,
    );
    return {
      isError: failed || undefined,
      content: [{ type: "text" as const, text: `${summary}:\n${imagesList}` }],
      ...(!failed && { structuredContent: data }),
    };
  } catch (error) {
    return downloadFailure(params.fileKey, error);
  }
}

function getDescription(imageDir: string) {
  return `Save a Figma file's images to disk: image fills (PNG or GIF), icons and vectors (SVG), or any node rendered as PNG. Copy nodeId, imageRef, gifRef and the crop fields from get_figma_data output. Files are saved under the server's image directory: ${imageDir}`;
}

// Writing images means writing to the server's own disk, which belongs to the operator alone.
const REFUSED_TEXT =
  "download_figma_images is unavailable to remote callers: it writes to the server's own disk, " +
  "which only a server listening on a loopback address grants, to the person running it. To " +
  "save images into your project, run Framelink on your own machine.";

function refusedReply(): TextToolResult {
  return { isError: true, content: [{ type: "text", text: REFUSED_TEXT }] };
}

// Export tool configuration
export const downloadFigmaImagesTool = {
  name: "download_figma_images",
  getDescription,
  refusedDescription: REFUSED_TEXT,
  refusedReply,
  parametersSchema,
  handler: downloadFigmaImages,
} as const;

/** The same export, stored by a host-supplied destination, which usually hands back links. */
export const downloadFigmaImageDestinationTool = {
  name: "download_figma_images",
  getDescription: (retentionDays: number) =>
    `Export a Figma file's images: image fills (PNG or GIF), icons and vectors (SVG), or any node rendered as PNG. Copy nodeId, imageRef, gifRef and the crop fields from get_figma_data output. Returns a link to each processed image; links expire after ${retentionDays} days.`,
  parametersSchema: destinationParametersSchema,
  handler: downloadFigmaImagesToDestination,
} as const;
