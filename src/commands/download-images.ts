import { resolve } from "node:path";
import { command } from "cleye";
import { requireGlobalCredential, UsageError } from "~/config.js";
import {
  downloadFigmaImagesTool,
  toDownloadRequest,
} from "~/mcp/tools/download-figma-images-tool.js";
import { FigmaService, staticCredentialSource } from "~/services/figma.js";
import {
  downloadFigmaImages,
  reportDownloadedImages,
  type DownloadImagesOutcome,
} from "~/services/download-figma-images.js";
import { createDiskImageDestination } from "~/utils/image-processing.js";
import { captureReadToolCall } from "~/telemetry/index.js";
import { buildCommandHelp } from "~/utils/cli-help.js";
import { defineCliCommand } from "./cli-command.js";
import { printCliFailure, type CliCommandContext } from "./cli-context.js";
import { REST_COMMAND_FLAGS, resolveRestTarget } from "./rest-command.js";

export const downloadImagesCommand = defineCliCommand(
  command({
    name: "download-images",
    strictFlags: true,
    parameters: ["[url]"],
    help: buildCommandHelp({
      name: "download-images",
      summary: "Save a Figma file's images to disk, like download_figma_images",
      details:
        "Reads over the Figma REST API, so it needs a token (--figma-api-key or FIGMA_API_KEY).\n" +
        "--nodes takes the tool's own JSON list: copy nodeId, imageRef, gifRef and the crop fields\n" +
        "from fetch output, and name each file with a .png, .svg or .gif extension. A node with no\n" +
        "imageRef or gifRef is rendered by node ID, as PNG or SVG by its file name's extension.",
      exampleArgs: [
        `"https://www.figma.com/design/<fileKey>/Name" --nodes '[{"nodeId":"12:34","fileName":"hero.png"}]'`,
        `--file-key <fileKey> --nodes "$(cat nodes.json)" --local-path public/images --png-scale 3`,
      ],
    }),
    flags: {
      ...REST_COMMAND_FLAGS,
      nodes: {
        type: String,
        placeholder: "<json>",
        description: "The images to save, as a JSON array in download_figma_images' nodes shape",
      },
      pngScale: {
        type: Number,
        placeholder: "<n>",
        description: "Export scale for PNG images (default 2)",
      },
      localPath: {
        type: String,
        placeholder: "<dir>",
        description: "Directory to save into, created if missing (default: the current directory)",
      },
    },
  }),
  (argv, context) => runDownloadImages(argv.flags, argv._, context),
);

interface DownloadImagesFlags {
  fileKey?: string;
  nodes?: string;
  pngScale?: number;
  localPath?: string;
}

export async function runDownloadImages(
  flags: DownloadImagesFlags,
  positionals: string[],
  context: CliCommandContext,
): Promise<number> {
  // Only the URL's file key matters: a node-id in it can't say which file name or fill to save.
  const { fileKey } = resolveRestTarget(positionals[0], { fileKey: flags.fileKey });
  if (flags.nodes === undefined) throw new UsageError("--nodes is required");
  // The tool's own schema, so the CLI accepts exactly the input download_figma_images does.
  const parsed = downloadFigmaImagesTool.parametersSchema.safeParse({
    fileKey,
    nodes: parseNodesJson(flags.nodes),
    pngScale: flags.pngScale,
    localPath: flags.localPath ?? ".",
  });
  if (!parsed.success) {
    throw new UsageError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n"),
    );
  }
  const { localPath, ...request } = parsed.data;
  // Unlike the tool, which confines an agent to the server's image directory, the CLI writes
  // where its user points it: the person at the shell can write anywhere anyway.
  const directory = resolve(localPath);
  const credential = requireGlobalCredential(context.credential);

  return context.observe<"download_figma_images", DownloadImagesOutcome>(
    "download_figma_images",
    captureReadToolCall,
    async (call) => {
      try {
        const result = await downloadFigmaImages(
          new FigmaService(staticCredentialSource(credential)).withSignal(context.signal),
          { ...toDownloadRequest(request), destination: createDiskImageDestination(directory) },
          { onComplete: call.record },
        );
        const { summary, imagesList, failed } = reportDownloadedImages(result);
        const text = `${summary} to ${directory}:\n${imagesList}`;
        if (failed) {
          console.error(text);
          return 1;
        }
        console.log(text);
        return 0;
      } catch (error) {
        return printCliFailure(error);
      }
    },
  );
}

function parseNodesJson(nodes: string): unknown {
  try {
    return JSON.parse(nodes);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UsageError(`--nodes must be a JSON array: ${reason}`);
  }
}
