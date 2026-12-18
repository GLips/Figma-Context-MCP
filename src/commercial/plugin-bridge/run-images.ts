/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Where a run's screenshots go: the one place their PNGs become what a reader sees. Over MCP they are
// image blocks beside the reply's text; from the CLI, files whose paths the reply lists. The run's
// result describes each one (flcm.screenshot's return), by its 1-based place in this order.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ImageContent } from "@modelcontextprotocol/sdk/types.js";

export function screenshotImageBlocks(images: readonly string[]): ImageContent[] {
  return images.map((data) => ({ type: "image", data, mimeType: "image/png" }));
}

/**
 * Write each PNG into `dir` as `<executionId>-<n>.png`, `n` matching the screenshot's number in the
 * result, and return the paths in that order. The execution id keeps runs sharing a dir apart.
 */
export async function writeScreenshotFiles(
  images: readonly string[],
  dir: string,
  executionId: string,
): Promise<string[]> {
  if (!images.length) return [];
  await mkdir(dir, { recursive: true });
  return Promise.all(
    images.map(async (data, i) => {
      const path = join(dir, `${executionId}-${i + 1}.png`);
      await writeFile(path, Buffer.from(data, "base64"));
      return path;
    }),
  );
}
