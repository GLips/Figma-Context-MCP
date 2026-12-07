/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The authoring boundary's one compile. What must not regress silently: an instance's inherited
// children are an ECHO — they cannot be re-parented, and the compile drops them, which is what
// preserves the live sublayers. A word CHANGED on one is a real edit, so it must survive that drop:
// it lifts to the override path the composite sublayer id already spells.
import { test } from "node:test";
import assert from "node:assert/strict";
import { compileTree } from "./compile-tree.js";
import type { FlcmError } from "./flcm-error.js";

test("a word changed on an instance's inherited child compiles to an override at its path", () => {
  const readShape = {
    id: "12:3",
    type: "INSTANCE",
    componentId: "9:9",
    children: [
      {
        id: "I12:3;4:5",
        type: "FRAME",
        children: [{ id: "I12:3;4:5;6:7", type: "TEXT", text: "After", readOnlySource: { characters: "Before" } }],
      },
    ],
  };
  const tree = compileTree(readShape, "flcm.append");
  // The echo never becomes children: omitting them is what preserves the live sublayers.
  assert.equal(tree.children, undefined);
  assert.deepEqual(tree.authoring!.overrides, { "4:5;6:7": { text: "After" } });

  // An untouched echo carries nothing beyond identity, so it still compiles to no override at all.
  const untouched = compileTree({ ...readShape, children: [{ id: "I12:3;4:5", type: "FRAME", children: [{ id: "I12:3;4:5;6:7", type: "TEXT" }] }] }, "flcm.append");
  assert.equal(untouched.authoring!.overrides, undefined);
});

test("a child edit and an explicit override disagreeing on one word refuse naming both", () => {
  assert.throws(
    () => compileTree(
      {
        id: "12:3",
        type: "INSTANCE",
        overrides: { "4:5": { text: "From the override" } },
        children: [{ id: "I12:3;4:5", type: "TEXT", text: "From the child" }],
      },
      "flcm.append",
    ),
    (err: FlcmError) => {
      assert.equal(err.kind, "authoring");
      assert.equal(err.path, 'flcm.append.overrides["4:5"].text');
      assert.match(err.reason, /inherited child .* give different values for text/);
      return true;
    },
  );
  // The two AGREEING is the ordinary read shape — a read states an override both ways — so it merges.
  const merged = compileTree(
    {
      id: "12:3",
      type: "INSTANCE",
      overrides: { "4:5": { fill: "#00FF00" } },
      children: [{ id: "I12:3;4:5", type: "TEXT", text: "Edited", fill: "#00FF00" }],
    },
    "flcm.append",
  );
  assert.deepEqual(merged.authoring!.overrides, { "4:5": { fill: "#00FF00", text: "Edited" } });
});

// The binding words compile document-blind, so a field the node's type can't carry is refused here.
test("component rejects binding fields that the node cannot bind", () => {
  const where = "flcm.component.spec";
  assert.throws(
    () => compileTree({ type: "FRAME", children: [{ type: "TEXT", text: "Hi", componentPropertyReferences: { slot: "T" } }] }, where),
    refused({ kind: "authoring", path: "flcm.component.spec.children[0].componentPropertyReferences" }, /a TEXT doesn't take the binding field "slot": `slot` marks the FRAME that IS the slot/),
  );
  assert.throws(
    () => compileTree({ type: "FRAME", componentPropertyReferences: { text: "Label" } }, where),
    refused({ kind: "authoring", path: "flcm.component.spec.componentPropertyReferences" }, /a FRAME doesn't take the binding field "text": `text` drives a TEXT node's content, so it belongs to TEXT\. A FRAME takes only "visible", "slot"\./),
  );
  assert.throws(
    () => compileTree({ type: "FRAME", children: [{ type: "RECTANGLE", componentPropertyReferences: { visible: 3 } as never }] }, where),
    /a binding names the component property that drives this field/,
  );
  assert.throws(
    () => compileTree({ type: "FRAME", children: [{ type: "RECTANGLE", componentPropertyReferences: "Icon" as never }] }, where),
    /must be an object naming which component property drives which field/,
  );
});

// A refusal pinned by its fields and the words that make it actionable, not by its whole sentence.
function refused(fields: { kind?: string; path?: string }, reason: RegExp) {
  return (err: FlcmError): boolean => {
    for (const [key, value] of Object.entries(fields)) assert.equal((err as any)[key], value, key);
    assert.match(err.reason, reason);
    return true;
  };
}
