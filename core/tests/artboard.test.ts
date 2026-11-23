import { expect, test } from "vitest";
import { simplify, project, type SimplifiedNode } from "../src/index.js";
import type { NodeSnapshot } from "../src/snapshot.js";

const node = (id: string, type: string, extra: Partial<NodeSnapshot> = {}): NodeSnapshot =>
  ({
    id,
    name: id,
    type,
    absoluteBoundingBox: { x: 40, y: 40, width: 402, height: 874 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    ...extra,
  }) as NodeSnapshot;

const page = (children: NodeSnapshot[]): NodeSnapshot =>
  ({ id: "0:1", name: "Page", type: "CANVAS", children }) as NodeSnapshot;

function byId(nodes: SimplifiedNode[]): Map<string, SimplifiedNode> {
  const out = new Map<string, SimplifiedNode>();
  const walk = (n: SimplifiedNode) => (out.set(n.id, n), n.children?.forEach(walk));
  nodes.forEach(walk);
  return out;
}

test("a frame targeted on a page reads its pixel size, flagged as an artboard", async () => {
  const screen = node("1:1", "FRAME", { layoutMode: "VERTICAL", layoutSizingVertical: "HUG" });
  const { nodes } = project(
    await simplify([screen], {
      placements: new Map([["1:1", { parent: { id: "0:1", name: "Page", type: "PAGE" } }]]),
    }),
  );
  expect(nodes[0]).toMatchObject({ width: 402, height: "hug", artboard: true });
  expect(nodes[0].left).toBeUndefined();
});

test("a section places a targeted frame as a tree read does, and flags it an artboard", async () => {
  const box = { absoluteBoundingBox: { x: 0, y: 0, width: 900, height: 900 } };
  const targeted = await simplify([node("2:1", "FRAME")], {
    placements: new Map([["2:1", { parent: node("2:0", "SECTION", box) }]]),
  });
  const tree = await simplify([
    node("2:0", "SECTION", { ...box, children: [node("2:1", "FRAME")] }),
  ]);
  expect(targeted.nodes[0]).toMatchObject({ width: 402, artboard: true, left: 40, top: 40 });
  expect(project(targeted).nodes[0]).toEqual(project(tree).nodes[0].children![0]);
});

test("only frames whose own parent is a page or section are artboards", async () => {
  const inner = node("1:2", "FRAME", {
    absoluteBoundingBox: { x: 50, y: 50, width: 100, height: 100 },
  });
  const tree = page([
    node("1:1", "FRAME", { children: [inner] }),
    node("2:0", "SECTION", { children: [node("2:1", "FRAME")] }),
    node("3:1", "COMPONENT"),
    node("4:1", "RECTANGLE"),
  ]);
  const read = byId(project(await simplify([tree])).nodes);
  const flagged = [...read.values()].filter((n) => n.artboard).map((n) => n.id);
  expect(flagged).toEqual(["1:1", "2:1"]);
  expect(read.get("1:1")).toMatchObject({ width: 402, height: 874 });
});

test("a frame read in place under a frame is no artboard", async () => {
  const parent = node("5:0", "FRAME", { layoutMode: "NONE" });
  const { nodes } = await simplify([node("5:1", "FRAME")], {
    placements: new Map([["5:1", { parent }]]),
  });
  expect(nodes[0].artboard).toBeUndefined();
});
