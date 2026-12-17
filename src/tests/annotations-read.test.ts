import { describe, expect, it } from "vitest";
import type { GetFileResponse, Node as FigmaNode } from "@figma/rest-api-spec";
import { serializeResult } from "~/utils/serialize.js";
import { wrapForSerialization } from "~/utils/serializable-design.js";
import { readRestFixture } from "./read-rest-fixture.js";

const frame = (id: string, name: string, extra: Record<string, unknown> = {}) =>
  ({ id, name, type: "FRAME", visible: true, children: [], ...extra }) as unknown as FigmaNode;

function file(children: FigmaNode[]): GetFileResponse {
  return {
    name: "F",
    document: {
      id: "0:0",
      name: "D",
      type: "DOCUMENT",
      children: [{ id: "1:1", name: "Page", type: "CANVAS", visible: true, children }],
    },
    components: {},
    componentSets: {},
    styles: {},
  } as unknown as GetFileResponse;
}

describe("Dev Mode annotations over REST", () => {
  it("prints each note in the tree, and drops entries REST spells some other way", async () => {
    const design = await readRestFixture(
      file([
        frame("2:1", "Checkout", {
          annotations: [
            {
              label: "Use &quot;Pay&quot; &amp; total",
              properties: [{ type: "fills" }],
              categoryId: "9:1",
            },
            null,
            { label: 42 },
            { labelMarkdown: "Pad **16px**", properties: [{ type: "paddingTop" }, "bad"] },
          ],
        }),
        frame("2:2", "Plain", { annotations: [null] }),
      ]),
    );
    const tree = serializeResult(wrapForSerialization(design), "tree");
    expect(tree).toContain(
      '"Checkout" #2:1 artboard=true annotations=[{"text":"Use \\"Pay\\" & total","properties":["fills"]},{"text":"Pad **16px**","properties":["paddingTop"]}]',
    );
    expect(tree).not.toContain("9:1");
    expect(tree).toMatch(/"Plain" #2:2 artboard=true$/m);
  });
});
