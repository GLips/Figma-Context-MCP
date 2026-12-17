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

describe("Dev Mode status", () => {
  it("reaches every output format for marked nodes, and costs nothing on unmarked ones", async () => {
    const design = await readRestFixture(
      file([
        frame("2:1", "Checkout", {
          devStatus: { type: "READY_FOR_DEV", description: "New total row" },
        }),
        frame("2:2", "Settings", { devStatus: { type: "COMPLETED" } }),
        frame("2:3", "Draft", { devStatus: { type: "NONE" } }),
        frame("2:4", "Untouched"),
      ]),
    );
    const wrapped = wrapForSerialization(design);

    const tree = serializeResult(wrapped, "tree");
    expect(tree).toContain(
      '"Checkout" #2:1 devStatus={"type":"READY_FOR_DEV","description":"New total row"}',
    );
    expect(tree).toContain('"Settings" #2:2 devStatus=COMPLETED');
    expect(tree.match(/devStatus=/g)).toHaveLength(2);

    const json = serializeResult(wrapped, "json");
    expect(json.match(/devStatus/g)).toHaveLength(2);
    expect(json).toContain('"description": "New total row"');
  });
});
