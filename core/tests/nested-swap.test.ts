import { expect, test } from "vitest";
import { simplify } from "../src/index.js";
import type { NodeSnapshot } from "../src/snapshot.js";

// A nested instance swapped away from the one its parent's definition holds is stated against the
// component it now shows (fig-191): the outgoing component's layers are not "hidden by hand", and
// its component words are not nulls a write would refuse.

const box = (id: string, name: string, extra: Partial<NodeSnapshot> = {}): NodeSnapshot =>
  ({
    id,
    name,
    type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    ...extra,
  }) as NodeSnapshot;

const red = [{ type: "SOLID" as const, color: { r: 1, g: 0, b: 0, a: 1 }, visible: true }];
const blue = [{ type: "SOLID" as const, color: { r: 0, g: 0, b: 1, a: 1 }, visible: true }];

const dot = box("2:0", "Dot", { type: "COMPONENT", children: [box("2:1", "Core")] });
const star = box("3:0", "Star", { type: "COMPONENT", fills: red, children: [box("3:1", "Ray")] });
const pair = box("4:0", "Pair", {
  type: "COMPONENT",
  children: [
    box("4:1", "Dot", {
      type: "INSTANCE",
      componentId: "2:0",
      children: [box("I4:1;2:1", "Core")],
    }),
  ],
});
const swappedTo = (componentId: string, children: NodeSnapshot[]) =>
  box("5:0", "Pair", {
    type: "INSTANCE",
    componentId: "4:0",
    children: [box("I5:0;4:1", "Star", { type: "INSTANCE", componentId, fills: red, children })],
  });

test("a swapped nested instance reads as its componentId and its changes to the incoming component", async () => {
  const instance = swappedTo("3:0", [box("I5:0;4:1;3:1", "Ray", { fills: blue })]);
  const { nodes } = await simplify([dot, star, pair, instance]);
  expect(nodes[3].overrides).toEqual({
    "4:1": { componentId: "3:0" },
    "4:1;3:1": { fill: "#0000FF" },
  });
});

test("a nested instance swapped to a component the read can't see keeps its outer instance whole", async () => {
  const instance = swappedTo("9:9", [box("I5:0;4:1;9:1", "Moon")]);
  const { nodes } = await simplify([dot, pair, instance]);
  expect(nodes[2].overrides).toBeUndefined();
  expect(nodes[2].children?.[0].componentId).toBe("9:9");
});
