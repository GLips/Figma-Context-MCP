/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A gradient is placed relative to the box it paints, so it must be written once that box is final:
// after fill and hug sizes, an edit's own resize and an imported drawing's scale have settled. Each
// test records the box a node had at the moment a gradient landed on it and compares it with the box
// it ends the call with.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import { specNode } from "../../harness/spec-node.js";
import { render, edit } from "./runtime.js";

let figma = createFigmaMock();

interface GradientWrite { node: any; width: number; height: number }
let writes: GradientWrite[] = [];
let restore: () => void = () => {};

const hasGradient = (paints: unknown): boolean =>
  Array.isArray(paints) && paints.some((paint) => String(paint?.type).startsWith("GRADIENT_"));

// Wraps the mock's paint setters (the Figma API boundary) to note each gradient write's box.
function recordGradientWrites(): () => void {
  const undo: (() => void)[] = [];
  const protos = new Set([figma.createFrame(), figma.createText(), figma.createVector()].map((node: any) => {
    const proto = Object.getPrototypeOf(node);
    node.remove();
    return proto;
  }));
  const ownerOf = (proto: any, key: string): any => {
    for (let p = proto; p; p = Object.getPrototypeOf(p)) if (Object.getOwnPropertyDescriptor(p, key)) return p;
    return undefined;
  };
  for (const proto of protos) {
    for (const key of ["fills", "strokes"]) {
      const owner = ownerOf(proto, key);
      const descriptor = Object.getOwnPropertyDescriptor(owner, key)!;
      if (!descriptor.set || (descriptor.set as { recording?: true }).recording) continue;
      const set = Object.assign(function (this: any, value: unknown) {
        if (hasGradient(value)) writes.push({ node: this, width: this.width, height: this.height });
        descriptor.set!.call(this, value);
      }, { recording: true as const });
      Object.defineProperty(owner, key, { ...descriptor, set });
      undo.push(() => Object.defineProperty(owner, key, descriptor));
    }
    const rangeOwner = ownerOf(proto, "setRangeFills");
    if (rangeOwner && !(rangeOwner.setRangeFills as { recording?: true }).recording) {
      const original = rangeOwner.setRangeFills;
      rangeOwner.setRangeFills = Object.assign(function (this: any, start: number, end: number, value: unknown) {
        if (hasGradient(value)) writes.push({ node: this, width: this.width, height: this.height });
        return original.call(this, start, end, value);
      }, { recording: true as const });
      undo.push(() => { rangeOwner.setRangeFills = original; });
    }
  }
  return () => { for (const step of undo.reverse()) step(); };
}

beforeEach(() => {
  figma = createFigmaMock();
  writes = [];
  restore = recordGradientWrites();
});
afterEach(() => restore());

function assertWrittenAtFinalBox(): void {
  assert.ok(writes.length > 0, "a gradient was written");
  for (const write of writes) {
    assert.deepEqual({ width: write.width, height: write.height }, { width: write.node.width, height: write.node.height }, write.node.name + " was painted before its box settled");
  }
}

const GRADIENT = "linear-gradient(90deg, #ff0000, #0000ff)";

test("a gradient on a fill-sized child, a hugging frame and a filling text run lands on their final boxes", async () => {
  const out = await render({
    type: "FRAME", width: 400, layout: { mode: "column", padding: 10 },
    children: [
      { type: "FRAME", key: "filled", name: "filled", width: "fill", height: 40, fill: GRADIENT },
      {
        type: "FRAME", key: "hugging", name: "hugging", fill: GRADIENT, layout: { mode: "row", padding: 12 },
        children: [{ type: "RECTANGLE", width: 120, height: 30 }],
      },
      { type: "TEXT", key: "text", name: "text", width: "fill", text: ["plain ", ["blended", { color: GRADIENT }]] },
    ],
  });
  const filled = await figma.getNodeByIdAsync(specNode(out, "filled").id);
  const hugging = await figma.getNodeByIdAsync(specNode(out, "hugging").id);
  assert.equal(filled.width, 380);
  assert.deepEqual([hugging.width, hugging.height], [144, 54]);
  assert.deepEqual(new Set(writes.map((write) => write.node.name)), new Set(["filled", "hugging", "text"]));
  assertWrittenAtFinalBox();
});

test("an edit that resizes and repaints in one call paints the new size", async () => {
  await render({ type: "RECTANGLE", key: "bar", name: "bar", width: 40, height: 40, fill: "#000000" });
  await edit("bar", { width: 240, fill: GRADIENT });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].width, 240);
  assertWrittenAtFinalBox();
});

test("imported art paints each vector against its own scaled box", async () => {
  const markup = '<svg viewBox="0 0 24 24"><path d="M0 0Z"/></svg>';
  await render({ type: "VECTOR", svg: markup, width: 96, height: 96, fill: GRADIENT });
  assert.equal(writes.length, 2, "the mock imports two vectors");
  assertWrittenAtFinalBox();
});
