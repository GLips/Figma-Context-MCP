import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createJimp } from "@jimp/core";
import png from "@jimp/js-png";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadFigmaImages } from "~/services/download-figma-images.js";
import { FigmaService } from "~/services/figma.js";

const Jimp = createJimp({ formats: [png] });
const icon = { nodeId: "1:1", fileName: "icon.svg" };
const fill = { nodeId: "1:2", imageRef: "fill", fileName: "fill.png" };
const alias = { nodeId: "1:3", imageRef: "fill", fileName: "fill-alias.png" };
const missing = { nodeId: "1:4", fileName: "missing.svg" };
const render = { nodeId: "1:5", fileName: "render.png" };

describe("downloadFigmaImages", () => {
  let localPath: string;

  beforeEach(async () => {
    localPath = await mkdtemp(join(tmpdir(), "figma-downloads-"));
    const pixel = await new Jimp({ width: 1, height: 1 }).getBuffer("image/png");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input);
        if (url.pathname === "/v1/files/test/images") {
          return Response.json({ meta: { images: { fill: "https://cdn.example/pixel.png" } } });
        }
        if (url.pathname === "/v1/images/test") {
          return Response.json({
            images:
              url.searchParams.get("format") === "png"
                ? { "1:5": "https://cdn.example/pixel.png" }
                : { "1:1": "https://cdn.example/icon.svg", "1:4": null },
          });
        }
        if (url.href === "https://cdn.example/pixel.png")
          return new Response(new Uint8Array(pixel));
        if (url.href === "https://cdn.example/icon.svg") {
          return new Response('<svg width="16" height="16"/>');
        }
        throw new Error(`Unexpected fetch: ${input}`);
      }),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(localPath, { recursive: true, force: true });
  });

  async function download(nodes: Parameters<typeof downloadFigmaImages>[1]["nodes"]) {
    const service = new FigmaService({
      figmaApiKey: "test-key",
      figmaOAuthToken: "",
      useOAuth: false,
    });
    const { downloads, successCount } = await downloadFigmaImages(service, {
      fileKey: "test",
      localPath,
      nodes,
    });

    return {
      successCount,
      aliasesByFile: Object.fromEntries(
        downloads.map(({ result, requestedFileNames }) => [
          basename(result.filePath),
          requestedFileNames,
        ]),
      ),
    };
  }

  it("matches requests after grouping fills and PNG/SVG renders", async () => {
    expect(await download([icon, render, fill, alias])).toEqual({
      successCount: 3,
      aliasesByFile: {
        "icon.svg": ["icon.svg"],
        "render.png": ["render.png"],
        "fill.png": ["fill.png", "fill-alias.png"],
      },
    });
  });

  it("does not shift request names when an earlier URL is unavailable", async () => {
    expect(await download([missing, icon])).toEqual({
      successCount: 1,
      aliasesByFile: { "icon.svg": ["icon.svg"] },
    });
  });

  it("returns no downloads when no URL is available", async () => {
    expect(await download([missing])).toEqual({ successCount: 0, aliasesByFile: {} });
  });
});
