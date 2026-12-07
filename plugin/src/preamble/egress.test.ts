/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { projectForEgress, registerTokenEntry, resultForEgress } from "./egress.js";
import { overTheWire } from "./test-support/paste-back.js";
import { createThreadPacer } from "../thread-pacer.js";
import type { IsFigmaNode } from "../serialize.js";
import type { FlcmError } from "./flcm-error.js";
import { TOKEN_ENTRY_MARK } from "./token-mark.js";
import { warnings } from "./warnings.js";

// Nothing here is a live node.
const noFigma = { getNodeByIdAsync: async () => null };

async function undefinedFieldsWarningOf(raw: unknown): Promise<string | null> {
  const before = warnings.events.length;
  await overTheWire(noFigma, raw);
  return warnings.events.slice(before).find((record) => /undefined and dropped/.test(record.message))?.message ?? null;
}

test("undefined fields of the agent's own return are named by path", async () => {
  const raw = { cardId: "1:2", slotId: undefined, slot: { name: undefined }, items: [{ ref: undefined }, undefined] };
  assert.equal(
    await undefinedFieldsWarningOf(raw),
    "3 returned field(s) were undefined and dropped from the result: slotId, slot.name, items[0].ref.",
  );
  assert.equal(await undefinedFieldsWarningOf({ a: 1, b: null }), null);
});

test("a value that contains itself is refused, naming the cycle", async () => {
  const loop: Record<string, unknown> = { a: 1 };
  loop.self = loop;
  await assert.rejects(overTheWire(noFigma, { loop }), { kind: "authoring", message: /contains itself/ });
});

test("a token entry is marked on the result, edited or not, and never inside a console line", async () => {
  const entry: Record<string, unknown> = { name: "color/brand" };
  registerTokenEntry(entry, "variable");
  assert.equal((await overTheWire(noFigma, entry))[TOKEN_ENTRY_MARK], "variable");
  entry.uses = 3;
  assert.deepEqual(projectForEgress([entry], "console"), [{ name: "color/brand", uses: 3 }]);
});

// A live node is a Figma class instance; this stands in for FrameNode. Figma (faked at its boundary)
// owns exactly the instances in `document`, by id.
class FrameNode {
  removed = false;
  constructor(readonly id: string, public name: string) {}
  get type() { return "FRAME"; }
  parent: unknown = { children: [this] };
}
function figmaHolding(...nodes: FrameNode[]): { isFigmaNode: IsFigmaNode; asked: string[] } {
  const asked: string[] = [];
  const document = new Map(nodes.map(node => [node.id, node]));
  return { asked, isFigmaNode: async (value) => { asked.push(value.id); return document.get(value.id) === value; } };
}
// As Figma leaves the frame createComponentFromNode replaced: every read but `id` and `removed` throws.
function destroyed(node: FrameNode): FrameNode {
  node.removed = true;
  for (const key of ["name", "type", "parent"]) {
    Object.defineProperty(node, key, { get() { throw new Error(`in get_${key}: The node with id "${node.id}" does not exist`); } });
  }
  return node;
}
const card = new FrameNode("12:34", "Card");
const pace = createThreadPacer({ isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) });
async function returned(value: unknown, isFigmaNode: IsFigmaNode): Promise<unknown> {
  return JSON.parse((await resultForEgress(value, pace, isFigmaNode))!);
}

test("a plain object shaped like a node is the agent's data: it round-trips whole and Figma is never asked", async () => {
  const figma = figmaHolding(card);
  const value = { id: "12:34", type: "FRAME", removed: true, name: "x", parent: { id: "0:1" } };
  assert.deepEqual(await returned(value, figma.isFigmaNode), value);
  assert.deepEqual(figma.asked, []);
});

test("a returned node is refused, naming its path and the id fix, and Figma is asked about it once", async () => {
  const figma = figmaHolding(card);
  await assert.rejects(
    returned({ ok: true, nodes: [{ node: card }] }, figma.isFigmaNode),
    (err: FlcmError) =>
      err.path === "return value.nodes[0].node" && err.node?.id === "12:34" && err.node?.type === "FRAME" &&
      /live Figma node.*return node\.id/s.test(err.reason),
  );
  assert.deepEqual(figma.asked, ["12:34"]);
});

test("a removed node is named by its id alone, refused when returned", async () => {
  const gone = destroyed(new FrameNode("5:6", "Gone"));
  const figma = figmaHolding(gone);
  await assert.rejects(
    returned([gone], figma.isFigmaNode),
    (err: FlcmError) => err.path === "return value[0]" && err.node?.id === "5:6" && /live Figma node/.test(err.reason),
  );
});

test("with several nodes returned, the refusal names the first in path order, whichever Figma answers first", async () => {
  const first = new FrameNode("1:1", "First");
  const second = new FrameNode("2:2", "Second");
  const slowFirst: IsFigmaNode = (value) => new Promise(resolve => setTimeout(() => resolve(true), value.id === "1:1" ? 20 : 0));
  await assert.rejects(returned({ a: first, b: [second] }, slowFirst), (err: FlcmError) => err.node?.id === "1:1");
});

test("a look-alike instance Figma doesn't hold at its id passes and serializes as its own fields", async () => {
  const lookAlike = new FrameNode("12:34", "Copy");
  const figma = figmaHolding(card);
  const out = await returned({ lookAlike: Object.assign(lookAlike, { parent: null }) }, figma.isFigmaNode);
  assert.deepEqual(out, { lookAlike: { removed: false, id: "12:34", name: "Copy", parent: null } });
});

test("a deep full read-shape POJO and a long array round-trip whole — no truncation", async () => {
  const { isFigmaNode } = figmaHolding();
  let node: Record<string, unknown> = { id: "leaf", type: "TEXT", name: "deep", characters: "end" };
  for (let i = 0; i < 230; i++) {
    node = { id: `f${i}`, type: "FRAME", name: `frame-${i}`, layout: { mode: "column", padding: { top: i } }, children: [node] };
  }
  assert.deepEqual(await returned(node, isFigmaNode), node);
  const arr = Array.from({ length: 250 }, (_, i) => ({ id: `n${i}`, type: "RECTANGLE", name: `r${i}` }));
  assert.deepEqual(await returned(arr, isFigmaNode), arr);
});

test("cycles fail loudly, through an object Figma disowns, while shared references stay complete", async () => {
  const { isFigmaNode } = figmaHolding();
  const lookAlike = new FrameNode("1:2", "Loop");
  lookAlike.parent = { child: lookAlike };
  await assert.rejects(returned([lookAlike], isFigmaNode), /contains itself \(a cycle\)/);
  const shared = { fill: "#FFF" };
  assert.deepEqual(await returned([shared, shared], isFigmaNode), [shared, shared]);
});
