import { describe, expect, it } from "vitest";
import type { Node as FigmaNode } from "@figma/rest-api-spec";
import { simplify, project } from "@framelink/core";
import { compressDesign } from "@framelink/core/compress";
import { restNodeToSnapshot } from "@framelink/rest-decode";

// Phase 2 Done-when (Invariant 3): simplify with defaults emits EXPANDED
// output — every style value inline on its node, no style refs, no
// templates — because the plugin consumes it in-sandbox where ref indirection
// is pure overhead. Compression is the opt-in egress form.

function makeNode(overrides: Record<string, unknown>): FigmaNode {
  return { visible: true, ...overrides } as unknown as FigmaNode;
}

const RED = { r: 1, g: 0, b: 0, a: 1 };

function twoRedRects(): FigmaNode[] {
  return [
    makeNode({
      id: "1:1",
      name: "A",
      type: "RECTANGLE",
      fills: [{ type: "SOLID", color: RED, blendMode: "NORMAL" }],
    }),
    // cornerRadius keeps the two bodies distinct so compressed mode exercises
    // style refs rather than collapsing both nodes into one element template
    makeNode({
      id: "1:2",
      name: "B",
      type: "RECTANGLE",
      cornerRadius: 4,
      fills: [{ type: "SOLID", color: RED, blendMode: "NORMAL" }],
    }),
  ];
}

const snapshots = (nodes: FigmaNode[]) => nodes.map((n) => restNodeToSnapshot(n));

describe("simplify — expanded by default", () => {
  it("emits shared style values inline on every node, with nothing hoisted", async () => {
    const { nodes, styles, templates } = await simplify(snapshots(twoRedRects()));

    // Both nodes carry the concrete value — no string ref, even though the
    // value repeats (dedup is compression's job, not the walk's).
    expect(nodes[0].fill).toEqual("#FF0000");
    expect(nodes[1].fill).toEqual("#FF0000");
    expect(styles).toEqual({});
    expect(templates).toEqual({});
  });

  it("emits run deltas inline in the tuple's style slot — styles stays empty", async () => {
    const text = makeNode({
      id: "2:1",
      name: "Text",
      type: "TEXT",
      characters: "abc bold",
      style: { fontFamily: "Inter", fontWeight: 400, fontSize: 16, italic: true },
      characterStyleOverrides: [0, 0, 0, 0, 1, 1, 1, 1],
      // fontSize delta is not markdown-expressible, so it rides a run tuple
      styleOverrideTable: { "1": { fontSize: 32 } },
      lineTypes: [],
      lineIndentations: [],
    });

    const { nodes, styles } = await simplify(snapshots([text]));

    expect(nodes[0].text).toEqual(["abc ", ["bold", { fontSize: 32 }]]);
    expect(styles).toEqual({});
    // The base text style itself is also inline, not a ref.
    expect(typeof nodes[0].textStyle).toBe("object");
  });

  it("compression restores the egress form — refs plus hoisted shared styles", async () => {
    const { nodes, styles } = compressDesign(project(await simplify(snapshots(twoRedRects()))));

    expect(typeof nodes[0].fill).toBe("string");
    expect(nodes[1].fill).toBe(nodes[0].fill);
    expect(styles[nodes[0].fill as string]).toEqual("#FF0000");
  });
});

describe("simplify — a REST type newer than the pinned spec", () => {
  it("drops an unknown effect or paint and reads the rest of the node", async () => {
    const node = makeNode({
      id: "3:1",
      name: "Card",
      type: "RECTANGLE",
      fills: [{ type: "FUTURE_PAINT" }, { type: "SOLID", color: RED, blendMode: "NORMAL" }],
      effects: [
        { type: "GLASS", visible: true, lightIntensity: 0.5, radius: 8 },
        {
          type: "DROP_SHADOW",
          visible: true,
          color: RED,
          offset: { x: 0, y: 4 },
          radius: 8,
          spread: 0,
          blendMode: "NORMAL",
        },
      ],
    });

    const { nodes } = await simplify(snapshots([node]));

    expect(nodes[0].fill).toEqual("#FF0000");
    expect(nodes[0].effects).toEqual({ boxShadow: "0px 4px 8px #FF0000" });
  });
});

// REST spells constraints and stroke bindings its own way; the plugin read prints both, so the
// decode must too (fig-204, found by diffing Figma's export against the plugin's walk).
describe("REST decode — the plugin's vocabulary", () => {
  it("prints every side's constraint, not only the centred and scaled ones", async () => {
    const pinned = makeNode({
      id: "3:1",
      name: "Pinned",
      type: "RECTANGLE",
      constraints: { horizontal: "LEFT_RIGHT", vertical: "BOTTOM" },
    });
    const { nodes } = await simplify(snapshots([pinned]));
    expect(nodes[0].constraints).toEqual({ x: "stretch", y: "bottom" });
  });

  it("locks the ratio of a node Figma states only a target aspect ratio for", () => {
    const locked = makeNode({
      id: "3:3",
      name: "Locked",
      type: "RECTANGLE",
      targetAspectRatio: { x: 16, y: 9 },
    });
    expect(snapshots([locked])[0].preserveRatio).toBe(true);
  });

  it("binds every side's stroke weight to one uniform strokeWeight variable", () => {
    const bound = makeNode({
      id: "3:2",
      name: "Bound stroke",
      type: "RECTANGLE",
      boundVariables: { strokeWeight: { type: "VARIABLE_ALIAS", id: "VariableID:1:2" } },
    });
    const [snapshot] = snapshots([bound]);
    expect(snapshot.boundVariables).toEqual({
      strokeTopWeight: { id: "VariableID:1:2" },
      strokeRightWeight: { id: "VariableID:1:2" },
      strokeBottomWeight: { id: "VariableID:1:2" },
      strokeLeftWeight: { id: "VariableID:1:2" },
    });
  });
});
