/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A paint is written as CSS means it on the box it lands on, and a Figma paint pasted as input lands
// as Figma held it. These pin the live bugs fig-188 fixed: the radial drawn at the box's full side
// (a hard disc, doubling on paste-back), 45deg drifting on a wide box, named colours refused, and a
// stop with no colour failing as a bad hex.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock, seedVariables } from "../../harness/figma-mock.mjs";
import { render, get } from "./runtime.js";
import { decodeScenePaint } from "./node-to-snapshot.js";
import { gradientTransformFromHandles } from "./paint.js";

const figma = createFigmaMock();
const live = (target: { id: string }) => figma.getNodeByIdAsync(target.id) as Promise<any>;

// Where the written transform puts the handles, in px on its box.
async function handlesPx(target: { id: string }, index = 0) {
  const node = await live(target);
  const paint = decodeScenePaint(node.fills[index]) as { handles: { x: number; y: number }[] };
  return paint.handles.map((h) => ({ x: h.x * node.width, y: h.y * node.height }));
}

const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 0.05, `${what}: ${a} vs ${b}`);

test("the transform from handles is the exact inverse of the read's handles from transform", () => {
  const transforms = [
    [[1, 0, 0], [0, 1, 0]],
    [[0.8, 0.3, 0.1], [-0.3, 0.8, 0.2]],
    [[0, 1, 0], [-1, 0, 1]],
    [[2.5, -0.4, -0.7], [0.1, 0.25, 0.4]],
  ];
  for (const type of ["GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR", "GRADIENT_DIAMOND"] as const) {
    for (const gradientTransform of transforms) {
      const { handles } = decodeScenePaint({ type, gradientTransform, gradientStops: [] } as never) as { handles: { x: number; y: number }[] };
      const back = gradientTransformFromHandles(type, [handles[0], handles[1], handles[2]]);
      back.flat().forEach((n, i) => assert.ok(Math.abs(n - gradientTransform.flat()[i]) < 1e-9, `${type} entry ${i}`));
    }
  }
  assert.throws(() => gradientTransformFromHandles("GRADIENT_LINEAR", [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }]), /collapses onto a line/);
});

test("45deg on a 400x100 box runs CSS's gradient line through the centre, and reads back as 45deg", async () => {
  const out = await render({ type: "RECTANGLE", width: 400, height: 100, fill: "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)" });
  const [start, end] = await handlesPx(out);
  near(start.x, 75, "start x"); near(start.y, 175, "start y");
  near(end.x, 325, "end x"); near(end.y, -75, "end y");
  assert.deepEqual((await get(out)).node.fill, { type: "GRADIENT_LINEAR", gradient: "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)" });
});

test("a circle glow reaches farthest-corner, so 70% fades out inside a 900px rim", async () => {
  const out = await render({ type: "ELLIPSE", width: 900, height: 900, fill: "radial-gradient(circle, #f0a63a 0%, #f0a63a00 70%)" });
  const [centre, rim] = await handlesPx(out);
  near(centre.x, 450, "centre");
  near(rim.x - centre.x, 636.4, "radius");
});

test("a named colour is a colour, and a paint with no colour says what it expected", async () => {
  const out = await render({ type: "RECTANGLE", width: 10, height: 10, fill: "tomato" });
  assert.deepEqual((await live(out)).fills, [{ type: "SOLID", color: { r: 1, g: 99 / 255, b: 71 / 255 }, opacity: 1 }]);
  await assert.rejects(render({ type: "RECTANGLE", fill: { type: "SOLID" } as never }), /spec\.fill\.color: expected a CSS color.*got undefined/);
  await assert.rejects(render({ type: "RECTANGLE", fill: "linear-gradient(red, , blue)" }), /expected a color stop/);
});

test("a diamond leaf takes a radial-gradient and writes a diamond; a leaf whose type disagrees is refused", async () => {
  const gradient = "radial-gradient(ellipse 50% 25% at 50% 50%, #FFFFFF 0%, #000080 100%)";
  const out = await render({ type: "RECTANGLE", width: 400, height: 200, fill: { type: "GRADIENT_DIAMOND", gradient } });
  assert.equal((await live(out)).fills[0].type, "GRADIENT_DIAMOND");
  assert.deepEqual((await get(out)).node.fill, { type: "GRADIENT_DIAMOND", gradient });
  await assert.rejects(render({ type: "RECTANGLE", fill: { type: "GRADIENT_DIAMOND", gradient: "linear-gradient(red, blue)" } }), /a radial-gradient\(…\) for a GRADIENT_DIAMOND leaf/);
  await assert.rejects(render({ type: "RECTANGLE", fill: { type: "GRADIENT_LINEAR", gradient: "conic-gradient(red, blue)" } }), /a linear-gradient\(…\) for a GRADIENT_LINEAR leaf/);
});

test("a pasted Figma paint array lands in Figma's own order, hidden paints and bindings kept", async () => {
  const brand = seedVariables({ collection: "Brand", variables: [{ name: "color/brand", type: "COLOR", values: { Default: { r: 0, g: 0, b: 1, a: 1 } } }] })["color/brand"];
  const fills = [
    { type: "SOLID", color: { r: 0, g: 0.2, b: 0.4 }, opacity: 0.5, blendMode: "MULTIPLY", boundVariables: { color: { type: "VARIABLE_ALIAS", id: brand.id } } },
    { type: "GRADIENT_LINEAR", gradientTransform: [[0, 1, 0], [-1, 0, 1]], gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 0.5 } }], visible: false },
  ];
  const out = await render({ type: "RECTANGLE", width: 300, height: 100, fill: fills as never });
  const held = (await live(out)).fills;
  assert.deepEqual(held.map((p: any) => [p.type, p.visible, p.blendMode]), [["SOLID", undefined, "MULTIPLY"], ["GRADIENT_LINEAR", false, undefined]]);
  assert.equal(held[0].opacity, 0.5);
  assert.equal(held[0].boundVariables.color.id, brand.id);
  held[1].gradientTransform.flat().forEach((n: number, i: number) => assert.ok(Math.abs(n - fills[1].gradientTransform!.flat()[i]) < 1e-9));
});

test("a Figma paint flcm can't write as given is refused by name before anything is written", async () => {
  const gradient = { type: "GRADIENT_RADIAL", gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }] };
  const cases: [unknown, RegExp][] = [
    [{ ...gradient, gradientTransform: [[1, 2, 0], [2, 4, 0]] }, /fill\.gradientTransform: .*singular/],
    [{ ...gradient, gradientStops: [{ position: 2, color: { r: 1, g: 0, b: 0, a: 1 } }] }, /gradientStops\[0\]\.position/],
    [{ ...gradient, gradientStops: [{ position: 0 }] }, /gradientStops\[0\]\.color/],
    [{ ...gradient, blendMode: "PASS_THRU" }, /fill\.blendMode: .*Figma BlendMode/],
    [{ ...gradient, gradientHandlePositions: [] }, /doesn't write its "gradientHandlePositions"/],
    [{ type: "IMAGE", imageHash: "abc", scaleMode: "CROP", imageTransform: [[0.5, 0, 0], [0, 0.5, 0]] }, /cropped image fill/],
  ];
  const holder = await render({ type: "FRAME", width: 10, height: 10, fill: "#000000" });
  for (const [fill, refusal] of cases) {
    await assert.rejects(render({ id: holder.id, fill: fill as never }), refusal);
    assert.deepEqual((await live(holder)).fills, [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }]);
  }
  await assert.rejects(
    render({ type: "RECTANGLE", fill: ["#FF0000", gradient] as never }),
    /spec\.fill: mixes Figma paint objects \(entries 1\) with flcm paints/,
  );
});
