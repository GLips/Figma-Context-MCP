/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// get_screenshot and the CLI `screenshot` as the run they become: code calling flcm.screenshot,
// which owns every rule about the options. Only the choice of target is checked here, because it
// decides how the target is spelled in that code.

/** A node by id (a page's id captures the whole page), or a key on the session's working page. */
export type ScreenshotTarget = { nodeId: string } | { key: string };

export interface ScreenshotRequest {
  target: ScreenshotTarget;
  scale?: number;
  context?: boolean;
  margin?: number;
}

export interface ScreenshotInputs {
  nodeId?: string;
  key?: string;
  scale?: number;
  context?: boolean;
  margin?: number;
}

/**
 * The request, or why the inputs make none: a screenshot names exactly one of nodeId and key.
 * `names` spells the two inputs as the caller's surface does (MCP params, CLI flags).
 */
export function screenshotRequest(
  { nodeId, key, ...options }: ScreenshotInputs,
  names: { nodeId: string; key: string },
): ScreenshotRequest | string {
  if (nodeId !== undefined && key !== undefined)
    return `Screenshot target is ambiguous: got both ${names.nodeId} ("${nodeId}") and ${names.key} ("${key}"). Pass one.`;
  if (nodeId === undefined && key === undefined)
    return `A screenshot needs a target: pass ${names.nodeId} or ${names.key}. For a whole page, pass the page's id as ${names.nodeId}.`;
  return { target: nodeId !== undefined ? { nodeId } : { key: key! }, ...options };
}

/**
 * The code the run executes. Every value is JSON, so no input becomes code. A node id is passed as
 * `{ id }`, which flcm reads only as an id: a mistyped one is refused rather than searched for as a key.
 */
export function screenshotCode({ target, ...options }: ScreenshotRequest): string {
  const spelled =
    "nodeId" in target ? JSON.stringify({ id: target.nodeId }) : JSON.stringify(target.key);
  return `return await flcm.screenshot(${spelled}, ${JSON.stringify(options)});`;
}
