// zod/v3, not "zod": this tool's schemas stay on the classic v3 API (the same classic
// implementation zod@4 still ships) across the workspace's zod-4 main-line bump; the MCP SDK
// accepts both. Migrating them to v4 is its own change, not a side effect of a dependency bump.
import { z } from "zod/v3";
import { FigmaService } from "~/services/figma.js";
import {
  FIGMA_FILE_KEY_FORMAT_MESSAGE,
  FIGMA_FILE_KEY_PATTERN,
  FIGMA_NODE_ID_FORMAT_MESSAGE,
  FIGMA_NODE_ID_PATTERN,
  figmaFileKey,
  figmaNodeId,
  type FigmaNodeId,
} from "~/utils/figma-url.js";
import { Logger } from "~/utils/logger.js";
import { sendProgress, startProgressHeartbeat, type ToolExtra } from "~/mcp/progress.js";
import {
  getFigmaData as runGetFigmaData,
  type GetFigmaDataOutcome,
  type GetFigmaDataPhase,
} from "~/services/get-figma-data.js";
import type { OutputFormat } from "~/utils/serialize.js";

const parameters = {
  fileKey: z
    .string()
    .regex(FIGMA_FILE_KEY_PATTERN, FIGMA_FILE_KEY_FORMAT_MESSAGE)
    .describe(
      "The key of the Figma file to fetch, often found in a provided URL like figma.com/(file|design)/<fileKey>/...",
    ),
  nodeId: z
    .string()
    .regex(FIGMA_NODE_ID_PATTERN, FIGMA_NODE_ID_FORMAT_MESSAGE)
    .optional()
    .describe(
      "The ID of the node to fetch, often found as URL parameter node-id=<nodeId>, always use if provided. Use format '1234:5678' for a standard node, or 'I5666:180910;1:10515;1:10336' for a deeply nested instance node (the semicolon-joined path represents the instance override chain — it's still a single node ID, not multiple nodes).",
    ),
  depth: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "How many levels of children to include below the node, or below each page for a whole file. Use it on a large or unfamiliar file: read at depth 1 or 2, find the branch you need, then read that node in full. A node cut here lists elided.depth: { children, descendants }, the count of layers under it, so you can tell big branches from small.",
    ),
  format: z
    .enum(["tree", "yaml", "json"])
    .optional()
    .describe(
      "Leave this unset if you are reading the design yourself. tree, the default, is the format built for an AI to read: compact, and far cheaper in tokens than json. json is ONLY for a program that calls this tool and parses its output; it costs far more tokens and is no easier for you to read. yaml is for a person reading it.",
    ),
};

const parametersSchema = z.object(parameters);
export type GetFigmaDataParams = z.infer<typeof parametersSchema>;

/**
 * Extra guidance for a failed read — how to get the same data another way — or null when there is
 * none. Supplied by the server when the plugin relay is running; the read tool knows nothing of it.
 */
export type DescribeReadRecovery = (error: unknown, request: { nodeId?: string }) => string | null;

async function getFigmaData(
  params: GetFigmaDataParams,
  figmaService: FigmaService,
  {
    outputFormat,
    describeRecovery,
    onComplete,
    extra,
  }: {
    outputFormat: OutputFormat;
    describeRecovery: DescribeReadRecovery | undefined;
    onComplete: (outcome: GetFigmaDataOutcome) => void;
    extra: ToolExtra;
  },
) {
  // Outside the try: a failed read's recovery names the node, once the edge has accepted it.
  let nodeId: FigmaNodeId | undefined;
  try {
    const parsed = parametersSchema.parse(params);
    const fileKey = figmaFileKey(parsed.fileKey);
    nodeId = parsed.nodeId === undefined ? undefined : figmaNodeId(parsed.nodeId);
    const depth = parsed.depth;
    const format = parsed.format ?? outputFormat;

    Logger.log(
      `Fetching ${depth ? `${depth} layers deep` : "all layers"} of ${
        nodeId ? `node ${nodeId} from file` : `full file`
      } ${fileKey}`,
    );

    // One heartbeat per phase that can run long: two of them wait on Figma, one on the walk.
    const steps: Partial<Record<GetFigmaDataPhase, [step: number, message: string]>> = {
      fetch: [0, "Fetching design data from Figma API"],
      enrich: [1, "Fetching component definitions"],
      simplify: [2, "Simplifying design data"],
      serialize: [3, "Serializing response"],
    };
    let stopHeartbeat: (() => Promise<void>) | undefined;

    const result = await runGetFigmaData(figmaService, { fileKey, nodeId, depth }, format, {
      onPhaseStart: async (phase, progress) => {
        const step = steps[phase];
        if (!step) return;
        const [index, message] = step;
        await sendProgress(extra, index, 4, message);
        if (phase === "serialize") return;
        stopHeartbeat = startProgressHeartbeat(extra, () =>
          phase === "simplify"
            ? `Simplifying design data (${progress.getNodeCount()} nodes processed)`
            : message,
        );
      },
      onPhaseEnd: async () => {
        await stopHeartbeat?.();
        stopHeartbeat = undefined;
      },
      onComplete,
    });

    Logger.log(`Successfully extracted data: ${result.metrics.simplifiedNodeCount} nodes`);
    Logger.log("Sending result to client");

    // No outputSchema: a tree or YAML reply has no data, and the SDK refuses a reply without data
    // from a tool that declares one. Claude Code shows its model only the data when there is some,
    // so the compact tree must stay text alone.
    return {
      content: [{ type: "text" as const, text: result.formatted }],
      ...(format === "json" && { structuredContent: JSON.parse(result.formatted) }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : JSON.stringify(error);
    Logger.error(`Error fetching file ${params.fileKey}:`, message);
    const recovery = describeRecovery?.(error, { nodeId });
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: `Error fetching file: ${message}${recovery ? `\n\n${recovery}` : ""}`,
        },
      ],
    };
  }
}

// Export tool configuration
export const getFigmaDataTool = {
  name: "get_figma_data",
  description:
    "Read a Figma file or node as a simplified design tree: layout, text, styles, components and image references. Pass the node from the user's link; a whole file is large. A cut is listed in an elided field map: a field's size in JSON characters, or for a depth cut, elided.depth with how many layers, hidden ones too, lie under the node. Those counts are null on a whole-file depth read, which Figma cuts before they can be counted; to rank branches by size, read a node at depth, or read live through the Framelink plugin. Fetch a node's cut children with the same fileKey and its nodeId. Hidden layers, vector paths and the shapes inside an icon collapsed to IMAGE-SVG are left out of every REST read, so fetching again won't recover them; the Framelink plugin reads them live. Figma annotations are not included (the REST API does not expose them). A frame marked artboard is always fixed-size in Figma, even in a responsive design: its width is the screen it was drawn at, not necessarily a constraint.",
  parametersSchema,
  handler: getFigmaData,
} as const;
