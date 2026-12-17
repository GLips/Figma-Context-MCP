import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveFigmaApiBaseUrl, UsageError } from "~/config.js";
import {
  DEFAULT_FIGMA_API_BASE_URL,
  FigmaService,
  installFigmaApiBaseUrl,
  staticCredentialSource,
} from "~/services/figma.js";
import { figmaFileKey } from "~/utils/figma-url.js";

describe("--figma-api-base-url", () => {
  afterEach(() => {
    installFigmaApiBaseUrl(DEFAULT_FIGMA_API_BASE_URL);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends Figma REST calls to the gateway, under its path, with the placeholder token", async () => {
    vi.stubEnv("FIGMA_API_BASE_URL", "https://gateway.test/figma/v1/");
    installFigmaApiBaseUrl(resolveFigmaApiBaseUrl({}).value);
    const fetchStub = vi.fn(
      async (_input: string | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ comments: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchStub);

    await new FigmaService(
      staticCredentialSource({ kind: "pat", token: "placeholder" }),
    ).getComments(figmaFileKey("abc123"));

    const [input, init] = fetchStub.mock.calls[0];
    expect(String(input)).toBe("https://gateway.test/figma/v1/files/abc123/comments?as_md=true");
    expect(new Headers(init?.headers).get("X-Figma-Token")).toBe("placeholder");
  });

  it("refuses a value that isn't an http(s) URL a path can be appended to", () => {
    for (const bad of ["gateway.test", "ftp://gateway.test", "https://gateway.test/v1?x=1"]) {
      expect(() => resolveFigmaApiBaseUrl({ figmaApiBaseUrl: bad })).toThrow(UsageError);
    }
  });
});
