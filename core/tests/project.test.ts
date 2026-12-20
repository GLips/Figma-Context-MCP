import { expect, test } from "vitest";
import {
  simplify,
  project,
  projectReadNodeSteps,
  finishStepsNow,
  projectNames,
} from "../src/index.js";
import type { SimplifiedNode } from "../src/types.js";

const projectReadNode = (node: SimplifiedNode) => finishStepsNow(projectReadNodeSteps(node));
import type { NodeSnapshot } from "../src/snapshot.js";

const path: NodeSnapshot = {
  id: "v",
  name: "Vector 1",
  type: "VECTOR",
  vectorPaths: [{ data: "M0 0 L8 0 L0 8 Z", windingRule: "NONZERO" }],
};

test("runtime retains SVG children, hidden nodes and producer detail; projection copies and marks cuts", async () => {
  const source: NodeSnapshot = {
    id: "frame",
    name: "Icon",
    type: "FRAME",
    children: [path, { id: "hidden", name: "Hidden", type: "RECTANGLE", visible: false }],
  };
  const full = await simplify([source]);
  const before = JSON.stringify(full);
  expect(full.nodes[0].children?.map((node) => node.id)).toEqual(["v", "hidden"]);
  expect(full.nodes[0].children?.[0].type).toBe("VECTOR");
  expect(full.nodes[0].children?.[0].d).toBe(path.vectorPaths![0].data);
  expect(full.nodes[0].children?.[1].visible).toBe(false);
  const wire = project(full);
  expect(wire.nodes[0].type).toBe("IMAGE-SVG");
  expect(wire.nodes[0].children).toBeUndefined();
  expect(wire.nodes[0].elided).toEqual({ children: JSON.stringify(full.nodes[0].children).length });
  expect(JSON.stringify(full)).toBe(before);
  const leaf = projectReadNode(full.nodes[0].children![0]);
  expect(leaf.type).toBe("IMAGE-SVG");
  expect(leaf.elided).toEqual({ d: JSON.stringify(path.vectorPaths![0].data).length });
  expect(projectNames(leaf).elided).toEqual(leaf.elided);
});

test("hidden roots and depth cuts have addresses; full reads have neither limit", async () => {
  const full = await simplify([
    { id: "hidden", name: "Hidden", type: "FRAME", visible: false, children: [path] },
  ]);
  expect(full.nodes[0].children).toHaveLength(1);
  const wire = project(full);
  expect(wire.nodes).toEqual([]);
  expect(wire.elided).toEqual([
    { id: "hidden", elided: { node: JSON.stringify(full.nodes[0]).length } },
  ]);
  const visible = await simplify([{ id: "root", name: "Root", type: "FRAME", children: [path] }], {
    maxDepth: 0,
  });
  expect(project(visible).nodes[0].elided).toEqual({
    depth: { children: 1, descendants: 1 },
  });
});

test("a depth cut counts everything below, hidden layers too, through where the producer stopped", async () => {
  const hidden = { id: "h", name: "Hidden", type: "RECTANGLE", visible: false };
  const stopped: NodeSnapshot = {
    id: "deep",
    name: "Deep",
    type: "FRAME",
    depthCutCounts: { children: 3, descendants: 40 },
  };
  const full = await simplify(
    [
      {
        id: "root",
        name: "Root",
        type: "FRAME",
        children: [{ id: "card", name: "Card", type: "FRAME", children: [path, hidden, stopped] }],
      },
    ],
    { maxDepth: 1 },
  );
  // The agent holds the cut tree, counts and all; the wire says the same.
  const held = full.nodes[0].children![0];
  expect(held.children).toBeUndefined();
  expect(held.elided).toEqual({ depth: { children: 3, descendants: 43 } });
  expect(projectReadNode(held).elided).toEqual(held.elided);
  expect(project(full).nodes[0].children![0].elided).toEqual(held.elided);
});

test("disabled paint/effect stacks, exact geometry and named-style identities remain inspectable", async () => {
  const source: NodeSnapshot = {
    ...path,
    ownSize: { width: 8.1234567, height: 9.8765432 },
    fills: [{ type: "SOLID", visible: false, color: { r: 1, g: 0, b: 0, a: 1 } }],
    effects: [{ type: "LAYER_BLUR", radius: 8, visible: false }],
    styles: { fill: { id: "style", name: "Accent" } },
  };
  const full = await simplify([source]);
  expect(full.nodes[0].readOnlySource).toEqual(source);
  const wire = project(full);
  expect(wire.nodes[0].readOnlySource).toBeUndefined();
  expect(wire.nodes[0].elided).toEqual({ d: JSON.stringify(path.vectorPaths![0].data).length });
});

test("instance and definition children stay live in runtime; wire references retain their content in the component sidecar", async () => {
  const full = await simplify([
    {
      id: "c",
      name: "Component",
      type: "COMPONENT",
      children: [{ id: "t", name: "Title", type: "TEXT" }],
    },
    {
      id: "i",
      name: "Instance",
      type: "INSTANCE",
      componentId: "c",
      children: [{ id: "Ii;t", name: "Title", type: "TEXT" }],
    },
  ]);
  expect(full.nodes.map((node) => node.children?.[0].id)).toEqual(["t", "Ii;t"]);
  const wire = project(full);
  expect(wire.nodes.every((node) => !node.children)).toBe(true);
  expect(wire.nodes.every((node) => node.elided === undefined)).toBe(true);
  expect(wire.components.c.children).toHaveLength(1);
  expect(full.nodes[1].children?.[0].id).toBe("Ii;t");
});

test("donated component markers stay field-only and retain the donor address in childrenFrom", async () => {
  const full = await simplify([
    {
      id: "instance",
      name: "Instance",
      type: "INSTANCE",
      componentId: "missing",
      children: [
        { id: "Iinstance;text", name: "Title", type: "TEXT" },
        { ...path, id: "Iinstance;vector" },
      ],
    },
  ]);
  const wire = project(full);
  const donated = wire.components.missing.children!.find((node) => node.id === "vector")!;
  expect(donated.elided).toEqual({ d: JSON.stringify(path.vectorPaths![0].data).length });
  expect(wire.components.missing.childrenFrom).toBe("instance");
});

test("readOnlySource and child edges reconstruct the entire producer snapshot without losing fields", async () => {
  const source: NodeSnapshot = {
    id: "root",
    name: "Root",
    type: "FRAME",
    clipsContent: true,
    constraints: { horizontal: "MAX", vertical: "SCALE" },
    blendMode: "MULTIPLY",
    children: [path],
  };
  const before = structuredClone(source);
  const full = await simplify([source]);
  // The snapshot itself is the root's readOnlySource, shared rather than copied.
  expect(full.nodes[0].readOnlySource).toBe(source);
  const restore = (node: (typeof full.nodes)[number]): NodeSnapshot => ({
    ...node.readOnlySource!,
    ...(node.children ? { children: node.children.map(restore) } : {}),
  });
  expect(restore(full.nodes[0])).toEqual(before);
});

test("solid paint stacks flatten only in project", async () => {
  const full = await simplify([
    {
      id: "paint",
      name: "Paint",
      type: "RECTANGLE",
      fills: [
        { type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } },
        { type: "SOLID", color: { r: 0, g: 0, b: 1, a: 1 } },
      ],
    },
  ]);
  expect(full.nodes[0].fill).toEqual(["#0000FF", "#FF0000"]);
  const wire = project(full).nodes[0];
  expect(wire.fill).toBe("#0000FF");
  expect(wire.elided).toBeUndefined();
});

test("upstream depth omissions are marked with unknown size, not mistaken for empty containers", async () => {
  const full = await simplify([{ id: "page", name: "Page", type: "CANVAS" }], { maxDepth: 1 });
  const wire = project(full);
  expect(wire.nodes[0].elided).toEqual({ depth: { children: null, descendants: null } });
});

test("ordinary nodes, empty children and stripped names need no markers", async () => {
  const full = await simplify([{ id: "frame", name: "Frame 1", type: "FRAME", children: [] }]);
  const node = projectNames(project(full).nodes[0]);
  expect(node.elided).toBeUndefined();
  expect(node.name).toBeUndefined();
});

test("instances of a donor-sourced component carry overrides at runtime as on the wire", async () => {
  const instance = (id: string, color: { r: number; g: number; b: number }): NodeSnapshot => ({
    id,
    name: "Button",
    type: "INSTANCE",
    componentId: "11:1",
    children: [
      {
        id: `I${id};11:9`,
        name: "Bg",
        type: "FRAME",
        fills: [{ type: "SOLID", color: { ...color, a: 1 } }],
      },
    ],
  });
  const full = await simplify([
    instance("1:1", { r: 1, g: 0, b: 0 }),
    instance("2:2", { r: 0, g: 0, b: 0 }),
  ]);
  expect(full.components["11:1"].childrenFrom).toBe("1:1");
  expect(full.nodes[0].overrides).toBeUndefined();
  expect(Object.keys(full.nodes[1].overrides ?? {})).toEqual(["11:9"]);
  const wire = project(full);
  expect(wire.nodes[1].overrides).toEqual({ "11:9": { fill: "#000000" } });
});

test("a stacked solid stroke folds to the one color a viewer sees, as fill does", async () => {
  const stack = [
    { type: "SOLID" as const, color: { r: 1, g: 0, b: 0, a: 1 } },
    { type: "SOLID" as const, color: { r: 0, g: 0, b: 1, a: 1 } },
  ];
  const full = await simplify([
    { id: "f", name: "Box", type: "FRAME", fills: stack, strokes: stack, strokeWeight: 1 },
  ]);
  const [node] = project(full).nodes;
  expect(typeof node.stroke).toBe("string");
  expect(node.stroke).toBe(node.fill);
});

test("a component set at a depth cut still names its variants on the wire", async () => {
  const variant = (id: string, name: string): NodeSnapshot => ({
    id,
    name,
    type: "COMPONENT",
    componentKey: `k-${id}`,
  });
  const set: NodeSnapshot = {
    id: "set",
    name: "State",
    type: "COMPONENT_SET",
    children: [variant("v1", "State=A"), variant("v2", "State=B")],
  };
  const wire = project(
    await simplify([{ id: "f", name: "F", type: "FRAME", children: [set] }], { maxDepth: 1 }),
  );
  expect(Object.keys(wire.components).sort()).toEqual(["set", "v1", "v2"]);
  expect(wire.components.v1).toMatchObject({ name: "State=A", componentSetId: "set" });
});

test("clip, constraints and blend reach the wire only where they change the build", async () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const child = (id: string, rect: ReturnType<typeof box>, extra: Partial<NodeSnapshot> = {}) =>
    ({
      id,
      name: id,
      type: "TEXT",
      characters: id,
      absoluteBoundingBox: rect,
      ...extra,
    }) as NodeSnapshot;
  const frame = (id: string, children: NodeSnapshot[], extra: Partial<NodeSnapshot> = {}) =>
    ({
      id,
      name: id,
      type: "FRAME",
      clipsContent: true,
      blendMode: "NORMAL",
      absoluteBoundingBox: box(0, 0, 100, 100),
      children,
      ...extra,
    }) as NodeSnapshot;
  const full = await simplify([
    frame("root", [
      frame("spills", [child("wide", box(-10, 0, 120, 10))], { blendMode: "MULTIPLY" }),
      frame("fits", [child("small", box(10, 10, 10, 10))]),
      child("pinned", box(0, 90, 10, 10), {
        constraints: { horizontal: "MAX", vertical: "MIN" },
      }),
      child("default", box(0, 0, 10, 10), {
        constraints: { horizontal: "MIN", vertical: "MIN" },
      }),
    ]),
  ]);
  const byId = Object.fromEntries(project(full).nodes[0].children!.map((node) => [node.id, node]));
  expect(byId.spills).toMatchObject({ clip: true, mixBlendMode: "multiply" });
  expect(byId.fits.clip).toBeUndefined();
  expect(byId.fits.mixBlendMode).toBeUndefined();
  expect(byId.pinned.constraints).toEqual({ x: "right" });
  expect(byId.default.constraints).toBeUndefined();
  // The runtime keeps every value so a write takes it back.
  expect(full.nodes[0].children![1]).toMatchObject({ clip: true, mixBlendMode: "normal" });
});
