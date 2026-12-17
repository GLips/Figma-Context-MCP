/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What a plugin run's reply carries as data, for a caller in code (MCP structuredContent). One shape
// for figma_execute_code, get_screenshot and await_figma_execution, which hands back either one's
// reply. The text blocks beside it are unchanged, for the agents that read them. Claude Code shows
// its model the data alone, so everything the text tells an agent to do is in `message` too.
import { z } from "zod";
import type { CallDocument } from "~/commercial/plugin-bridge/bridge.js";
import type { SessionHandle } from "~/commercial/plugin-bridge/session-handle.js";
import type { ToolOutput } from "~/mcp/framelink-tool.js";
import type { RunHandle } from "./detached-runs.js";
import { withoutTokenMarks } from "./token-tree.js";

// The keys of `execute --json`'s file, so a caller reads the same names from the CLI and MCP.
const FILE_OUTPUT = z
  .object({ fileName: z.string(), documentId: z.string(), fileKey: z.string().nullable() })
  .describe("The Figma file the call ran in.");

export const PLUGIN_RUN_OUTPUT: ToolOutput = {
  schema: {
    status: z
      .enum(["completed", "working", "not_run"])
      .describe(
        "completed: the run finished. working: it outlived this call; pass run to await_figma_execution. not_run: nothing ran; message says why.",
      ),
    file: FILE_OUTPUT.optional(),
    session: z
      .string()
      .optional()
      .describe(
        "The session the call ran in: pass it as session to keep this session's values and working page.",
      ),
    result: z.unknown().optional().describe("What the code returned."),
    console: z.array(z.string()).optional().describe("The code's console lines."),
    errors: z
      .string()
      .nullable()
      .optional()
      .describe("Why the code threw, or null when it ran to the end."),
    run: z.string().optional().describe("The run handle of a working run."),
    message: z
      .string()
      .optional()
      .describe("What to do next: why a call did not run, or how to continue a session or run."),
  },
  textOnly: (message) => ({ status: "not_run", message }),
};

function fileOutput({ fileName, documentId, fileKey }: CallDocument) {
  return { fileName, documentId, fileKey };
}

/** A finished code run. */
export function executedCodeOutput(
  document: CallDocument,
  session: SessionHandle,
  reply: { result?: unknown; console: string[]; errors: string | null },
): Record<string, unknown> {
  const { result, console, errors } = withoutTokenMarks(reply);
  return {
    status: "completed",
    file: fileOutput(document),
    session,
    result,
    console,
    errors,
    message: "Pass session to figma_execute_code to continue with this session's values.",
  };
}

/**
 * A finished screenshot: its PNG is the reply's image block alone, never copied into the data. A key
 * or whole-page capture names the session whose working page it looked on; one by node id has none.
 */
export function capturedScreenshotOutput(
  document: CallDocument,
  session: SessionHandle | null,
): Record<string, unknown> {
  if (!session) return { status: "completed", file: fileOutput(document) };
  return {
    status: "completed",
    file: fileOutput(document),
    session,
    message: "Pass session to keep working on the page this screenshot looked at.",
  };
}

/** A run still going when its call answered. */
export function workingRunOutput(
  document: CallDocument,
  run: RunHandle,
  message: string,
): Record<string, unknown> {
  return { status: "working", file: fileOutput(document), run, message };
}
