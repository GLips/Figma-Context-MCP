/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";
import { createLiveVariables } from "./test-support/live-tokens.js";

beforeEach(() => {
  installIdleFlcmHost();
});

const BLACK = { r: 0, g: 0, b: 0, a: 1 };

/** A collection's id and its mode ids in order, from one of its variables. */
async function modesOf(variable: Variable): Promise<{ collectionId: string; modeIds: string[] }> {
  const collection = (await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId))!;
  return { collectionId: collection.id, modeIds: collection.modes.map((mode) => mode.modeId) };
}

async function createPalette() {
  const variables = await createLiveVariables({ collection: "Palette", modes: ["Light", "Dark"], variables: [{ name: "bg", type: "COLOR", values: { Light: BLACK, Dark: BLACK } }] });
  const { collectionId, modeIds: [light, dark] } = await modesOf(variables.bg);
  return { collectionId, light, dark };
}

test("a mode is set by name or id, cleared by null, and read only on the frame that sets it", async () => {
  const { collectionId, light, dark } = await createPalette();
  const card = await flcm.render({ type: "FRAME", variableModes: { Palette: "Dark" }, children: [{ type: "FRAME", key: "inner" }] });
  const node: any = await figma.getNodeByIdAsync(card.id);
  assert.deepEqual(node.explicitVariableModes, { [collectionId]: dark });

  const read = (await flcm.get(card)).node as any;
  assert.deepEqual(read.variableModes, { Palette: "Dark" });
  assert.equal(read.children[0].variableModes, undefined);

  await flcm.edit(card, { variableModes: { [collectionId]: light } });
  assert.deepEqual(node.explicitVariableModes, { [collectionId]: light });
  await flcm.editMany([{ id: card.id, variableModes: { Palette: null } }]);
  assert.deepEqual(node.explicitVariableModes, {});
  assert.equal(((await flcm.get(card)).node as any).variableModes, undefined);
});

test("an unknown collection or mode lists the candidates and writes nothing", async () => {
  await createPalette();
  const before = figma.currentPage.children.length;
  await assert.rejects(flcm.render({ type: "FRAME", variableModes: { Palete: "Dark" } }), /no variable collection is named "Palete".*Nearest: "Palette"/);
  await assert.rejects(flcm.render({ type: "FRAME", variableModes: { Palette: "Dusk" } }), (err: Error) => {
    assert.match(err.message, /the collection "Palette" has no mode "Dusk"\. Its modes: "Light" \(.*\), "Dark" \(.*\)/);
    return true;
  });
  assert.equal(figma.currentPage.children.length, before);
});

test("a read pastes back with its modes, and an id where a name is shared", async () => {
  const { collectionId, dark } = await createPalette();
  // Two local collections named Theme: the read can't name either, so it keeps the id.
  const theme = await modesOf((await createLiveVariables({ collection: "Theme", modes: ["A", "B"], variables: [{ name: "t", type: "COLOR", values: { A: BLACK } }] })).t);
  await createLiveVariables({ collection: "Theme", variables: [{ name: "u", type: "COLOR", values: { Default: BLACK } }] });

  const card = await flcm.render({ type: "FRAME", variableModes: { Palette: "Dark", [theme.collectionId]: "B" } });
  const { node } = await flcm.get(card);
  assert.deepEqual((node as any).variableModes, { Palette: "Dark", [theme.collectionId]: "B" });

  await flcm.edit(card, { variableModes: { Palette: null, [theme.collectionId]: null } });
  await flcm.render(node);
  const live: any = await figma.getNodeByIdAsync(card.id);
  assert.deepEqual(live.explicitVariableModes, { [collectionId]: dark, [theme.collectionId]: theme.modeIds[1] });
});
