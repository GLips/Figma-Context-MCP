import { expect, it } from "vitest";
import type { GetFileResponse, Node as FigmaNode } from "@figma/rest-api-spec";
import { readRestDesign } from "~/adapters/rest/read-rest-design.js";
import { recordedRestSource } from "~/adapters/rest/recorded-source.js";
import { figmaFileKey } from "~/utils/figma-url.js";

const frame = (id: string, children: object[]) => ({ id, name: id, type: "FRAME", children });
const rect = (id: string) => ({ id, name: id, type: "RECTANGLE" });

const file = {
  name: "file",
  components: {},
  componentSets: {},
  styles: {},
  document: {
    id: "0:0",
    name: "Document",
    type: "DOCUMENT",
    children: [
      {
        id: "0:1",
        name: "Page",
        type: "CANVAS",
        children: [frame("1:1", [frame("1:2", [rect("1:3")]), rect("1:4")])],
      },
    ],
  },
} as unknown as GetFileResponse;

// Figma's `depth`: 1 returns only the pages, 2 the pages and their top-level layers. A node on the
// last level comes back with no child list.
function trimmed(node: FigmaNode, levels: number): FigmaNode {
  if (!("children" in node)) return node;
  const { children, ...rest } = node;
  return (
    levels > 0 ? { ...rest, children: children.map((child) => trimmed(child, levels - 1)) } : rest
  ) as FigmaNode;
}

it("a whole-file read at depth N keeps N levels below each page, its cuts counted as unknown", async () => {
  const requested: (number | null | undefined)[] = [];
  const { design } = await readRestDesign(
    {
      ...recordedRestSource(file),
      getRawFile: async (_fileKey, depth) => {
        requested.push(depth);
        const data = { ...file, document: trimmed(file.document, depth ?? Infinity) };
        return { data: data as GetFileResponse, rawSize: 0 };
      },
    },
    { fileKey: figmaFileKey("fixture"), depth: 1 },
  );
  expect(requested).toEqual([2]);
  const [page] = design.nodes;
  expect(page.children?.map((node) => node.id)).toEqual(["1:1"]);
  expect(page.children?.[0].elided).toEqual({ depth: { children: null, descendants: null } });
});
