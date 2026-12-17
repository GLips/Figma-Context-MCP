import fs from "fs";
import os from "os";
import path from "path";
import { createJimp } from "@jimp/core";
import png from "@jimp/js-png";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCliCommandContext } from "~/commands/cli-context.js";
import { runDownloadImages } from "~/commands/download-images.js";
import { UsageError } from "~/config.js";
import { downloadFigmaImagesTool } from "~/mcp/tools/download-figma-images-tool.js";
import { FigmaService, staticCredentialSource } from "~/services/figma.js";
import type { ProgressChannel } from "~/mcp/progress.js";

const Jimp = createJimp({ formats: [png] });
const noProgress: ProgressChannel = { sendNotification: async () => {} };

const FILE_KEY = "abc123";

/**
 * Figma's REST API and its S3 image host, stubbed at `fetch`. The fill resolves; the SVG render
 * resolves; the PNG render comes back null, as Figma does for a node it can't render.
 */
async function stubFigma(): Promise<void> {
  const pngBytes = await new Jimp({ width: 40, height: 20, color: 0xff0000ff }).getBuffer(
    "image/png",
  );
  const svgBytes = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="24"></svg>`;
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname === `/v1/files/${FILE_KEY}/images`) {
        return json({ meta: { images: { "ref-hero": "https://s3.test/hero" } } });
      }
      if (url.pathname === `/v1/images/${FILE_KEY}`) {
        return url.searchParams.get("format") === "svg"
          ? json({ images: { "1:2": "https://s3.test/icon" } })
          : json({ images: { "3:4": null } });
      }
      if (url.href === "https://s3.test/hero") return new Response(pngBytes);
      if (url.href === "https://s3.test/icon") return new Response(svgBytes);
      throw new Error(`unexpected fetch: ${url.href}`);
    }),
  );
}

describe("download_figma_images", () => {
  let imageDir: string;

  beforeEach(async () => {
    imageDir = fs.mkdtempSync(path.join(os.tmpdir(), "download-images-test-"));
    await stubFigma();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(imageDir, { recursive: true });
  });

  it("attaches each file's aliases and outcome to that file, whatever order Figma resolves them in", async () => {
    const service = new FigmaService(staticCredentialSource({ kind: "pat", token: "figd_test" }));

    // Render nodes and fills interleaved, so input order differs from fetch grouping.
    const result = await downloadFigmaImagesTool.handler(
      {
        fileKey: FILE_KEY,
        localPath: "out",
        pngScale: 2,
        nodes: [
          { nodeId: "1:2", fileName: "icon.svg" },
          { nodeId: "5:6", imageRef: "ref-hero", fileName: "hero.png" },
          { nodeId: "3:4", fileName: "unrenderable.png" },
          { nodeId: "7:8", imageRef: "ref-hero", fileName: "hero-2.png" },
        ],
      },
      service,
      { imageDir, extra: noProgress, onComplete: vi.fn(), onReject: vi.fn() },
    );

    expect(result.isError).toBeUndefined();
    const lines = result.content[0].text.split("\n");
    expect(lines[0]).toContain("Downloaded 2 of 3 images");
    expect(lines.slice(1)).toEqual([
      "- icon.svg: 16x24",
      "- hero.png: 40x20 (also requested as: hero-2.png)",
      "- unrenderable.png: not downloaded, Figma returned no image for it",
    ]);
    expect(fs.readdirSync(path.join(imageDir, "out")).sort()).toEqual(["hero.png", "icon.svg"]);
    // The same outcome as data, readable without the summary line.
    const out = path.join(imageDir, "out");
    expect(result.structuredContent).toEqual({
      downloaded: 2,
      requested: 3,
      directory: out,
      images: [
        {
          fileName: "icon.svg",
          status: "written",
          path: path.join(out, "icon.svg"),
          width: 16,
          height: 24,
        },
        {
          fileName: "hero.png",
          aliases: ["hero-2.png"],
          status: "written",
          path: path.join(out, "hero.png"),
          width: 40,
          height: 20,
        },
        { fileName: "unrenderable.png", status: "not_rendered" },
      ],
    });
  });
});

describe("download-images command", () => {
  let dir: string;
  const context = () =>
    createCliCommandContext({
      signal: new AbortController().signal,
      credential: { kind: "pat", token: "figd_test" },
    });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "download-images-cli-"));
    await stubFigma();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true });
  });

  // The tool confines localPath to the server's image directory; a shell user may write anywhere.
  it("saves the tool's nodes from a URL's file into any --local-path, even outside the cwd", async () => {
    const target = path.join(dir, "assets", "icons");
    const code = await runDownloadImages(
      {
        nodes: JSON.stringify([
          { nodeId: "1:2", fileName: "icon.svg" },
          { nodeId: "5:6", imageRef: "ref-hero", fileName: "hero.png" },
        ]),
        localPath: target,
      },
      [`https://www.figma.com/design/${FILE_KEY}/Name?node-id=9-9`],
      context(),
    );

    expect(code).toBe(0);
    expect(fs.readdirSync(target).sort()).toEqual(["hero.png", "icon.svg"]);
  });

  it("refuses nodes the tool would refuse, before any request to Figma", async () => {
    const run = (nodes: string) =>
      runDownloadImages({ fileKey: FILE_KEY, nodes, localPath: dir }, [], context());

    await expect(run("[{nodeId: 1:2}]")).rejects.toThrow(UsageError);
    await expect(run(JSON.stringify([{ nodeId: "1:2", fileName: "icon.jpg" }]))).rejects.toThrow(
      /fileName/,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
