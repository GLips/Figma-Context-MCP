import { describe, expect, it } from "vitest";
import type { GetFileResponse, GetFileNodesResponse } from "@figma/rest-api-spec";
import {
  countNamedStyles,
  detectVariables,
  measureSimplifiedDesign,
} from "~/services/get-figma-data-metrics.js";
import type { SimplifiedDesign, SimplifiedNode } from "~/extractors/types.js";

function design(overrides: Partial<SimplifiedDesign>): SimplifiedDesign {
  return {
    name: "Test File",
    nodes: [],
    components: {},
    componentSets: {},
    globalVars: { styles: {} },
    elements: {},
    ...overrides,
  };
}

function node(overrides: Partial<SimplifiedNode> & { id: string }): SimplifiedNode {
  return { name: overrides.id, type: "FRAME", ...overrides };
}

describe("measureSimplifiedDesign", () => {
  it("returns all-zero counts and depth 0 for an empty design", () => {
    const result = measureSimplifiedDesign(design({}));

    expect(result).toEqual({
      simplifiedNodeCount: 0,
      maxDepth: 0,
      instanceCount: 0,
      textNodeCount: 0,
      imageNodeCount: 0,
      componentPropertyCount: 0,
      componentCount: 0,
    });
  });

  it("counts every node in a nested tree and computes max depth (roots at depth 1)", () => {
    // 1 (depth 1) -> 2 (depth 2) -> 3,4 (depth 3) => 4 nodes, maxDepth 3
    const tree = node({
      id: "1",
      children: [
        node({
          id: "2",
          children: [node({ id: "3" }), node({ id: "4" })],
        }),
      ],
    });

    const result = measureSimplifiedDesign(design({ nodes: [tree] }));

    expect(result.simplifiedNodeCount).toBe(4);
    expect(result.maxDepth).toBe(3);
  });

  it("takes the deepest branch across multiple root nodes", () => {
    const shallowRoot = node({ id: "1" }); // depth 1
    const deepRoot = node({
      id: "2",
      children: [node({ id: "3", children: [node({ id: "4" })] })],
    }); // depth 1 -> 2 -> 3

    const result = measureSimplifiedDesign(design({ nodes: [shallowRoot, deepRoot] }));

    expect(result.maxDepth).toBe(3);
    expect(result.simplifiedNodeCount).toBe(4);
  });

  it("counts INSTANCE and TEXT nodes by type", () => {
    const tree = node({
      id: "1",
      type: "FRAME",
      children: [
        node({ id: "2", type: "INSTANCE" }),
        node({ id: "3", type: "TEXT" }),
        node({ id: "4", type: "INSTANCE" }),
        node({ id: "5", type: "RECTANGLE" }),
      ],
    });

    const result = measureSimplifiedDesign(design({ nodes: [tree] }));

    expect(result.instanceCount).toBe(2);
    expect(result.textNodeCount).toBe(1);
  });

  it("sums componentProperties keys across all nodes", () => {
    const tree = node({
      id: "1",
      children: [
        node({
          id: "2",
          type: "INSTANCE",
          componentProperties: { Checked: true, Label: "foo" },
        }),
        node({
          id: "3",
          type: "INSTANCE",
          componentProperties: { Disabled: false },
        }),
      ],
    });

    const result = measureSimplifiedDesign(design({ nodes: [tree] }));

    expect(result.componentPropertyCount).toBe(3);
  });

  it("adds components and componentSets counts together for componentCount", () => {
    const result = measureSimplifiedDesign(
      design({
        components: { "1:1": { id: "1:1", key: "a", name: "Button" } },
        componentSets: { "1:2": { id: "1:2", key: "b", name: "ButtonSet" } },
      }),
    );

    expect(result.componentCount).toBe(2);
  });

  it("counts a node with an inline image fill as an image node", () => {
    const tree = node({
      id: "1",
      fills: [{ type: "IMAGE", scaleMode: "FILL" }],
    });

    const result = measureSimplifiedDesign(design({ nodes: [tree] }));

    expect(result.imageNodeCount).toBe(1);
  });

  it("counts a node with an inline pattern stroke as an image node", () => {
    const tree = node({
      id: "1",
      strokes: [
        {
          type: "PATTERN",
          patternSource: { type: "IMAGE-PNG", nodeId: "9:9" },
          backgroundRepeat: "repeat",
          backgroundSize: "auto",
          backgroundPosition: "center",
        },
      ],
    });

    const result = measureSimplifiedDesign(design({ nodes: [tree] }));

    expect(result.imageNodeCount).toBe(1);
  });

  it("does not count a node whose fill is a plain color as an image node", () => {
    const tree = node({ id: "1", fills: ["#FF0000"] });

    const result = measureSimplifiedDesign(design({ nodes: [tree] }));

    expect(result.imageNodeCount).toBe(0);
  });

  it("resolves a hoisted globalVars fill key to detect an image fill", () => {
    const tree = node({ id: "1", fills: "fill_photo" });

    const result = measureSimplifiedDesign(
      design({
        nodes: [tree],
        globalVars: {
          styles: { fill_photo: [{ type: "IMAGE", scaleMode: "FILL" }] },
        },
      }),
    );

    expect(result.imageNodeCount).toBe(1);
  });

  it("resolves a template-referenced node through its shared element body", () => {
    // Deduplicated node: body lives in elements, the node itself only carries
    // id/name/children/template per the ElementBody contract.
    const templated = node({ id: "1", template: "EL-abc123" });

    const result = measureSimplifiedDesign(
      design({
        nodes: [templated],
        elements: {
          "EL-abc123": {
            type: "INSTANCE",
            fills: [{ type: "IMAGE", scaleMode: "FILL" }],
            componentProperties: { Checked: true },
          },
        },
      }),
    );

    expect(result.instanceCount).toBe(1);
    expect(result.imageNodeCount).toBe(1);
    expect(result.componentPropertyCount).toBe(1);
  });
});

describe("countNamedStyles", () => {
  it("counts the root styles dict on a GetFileResponse", () => {
    const raw = {
      document: { id: "0:0" },
      styles: { "1:1": { key: "a" }, "1:2": { key: "b" } },
    } as unknown as GetFileResponse;

    expect(countNamedStyles(raw)).toBe(2);
  });

  it("returns 0 for a GetFileResponse with no styles", () => {
    const raw = { document: { id: "0:0" } } as unknown as GetFileResponse;

    expect(countNamedStyles(raw)).toBe(0);
  });

  it("merges per-node styles on a GetFileNodesResponse, deduping shared ids", () => {
    const raw = {
      nodes: {
        "1:1": { document: { id: "1:1" }, styles: { "9:1": { key: "a" }, "9:2": { key: "b" } } },
        "1:2": { document: { id: "1:2" }, styles: { "9:2": { key: "b" }, "9:3": { key: "c" } } },
      },
    } as unknown as GetFileNodesResponse;

    // 9:1, 9:2, 9:3 => 3 distinct ids even though 9:2 appears in both entries
    expect(countNamedStyles(raw)).toBe(3);
  });
});

describe("detectVariables", () => {
  it("returns false when no node has boundVariables", () => {
    const raw = {
      document: { id: "0:0", children: [{ id: "1:1", children: [] }] },
    } as unknown as GetFileResponse;

    expect(detectVariables(raw)).toBe(false);
  });

  it("returns false when boundVariables is present but empty", () => {
    const raw = {
      document: { id: "0:0", boundVariables: {} },
    } as unknown as GetFileResponse;

    expect(detectVariables(raw)).toBe(false);
  });

  it("returns true when a nested child has a non-empty boundVariables map", () => {
    const raw = {
      document: {
        id: "0:0",
        children: [
          {
            id: "1:1",
            children: [
              {
                id: "1:2",
                boundVariables: { fills: [{ type: "VARIABLE_ALIAS", id: "VariableID:1" }] },
              },
            ],
          },
        ],
      },
    } as unknown as GetFileResponse;

    expect(detectVariables(raw)).toBe(true);
  });

  it("checks every node entry on a GetFileNodesResponse, not just the first", () => {
    const raw = {
      nodes: {
        "1:1": { document: { id: "1:1" } },
        "1:2": {
          document: { id: "1:2", boundVariables: { opacity: { id: "VariableID:2" } } },
        },
      },
    } as unknown as GetFileNodesResponse;

    expect(detectVariables(raw)).toBe(true);
  });
});
