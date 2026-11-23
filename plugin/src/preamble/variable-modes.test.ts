/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock, seedVariables } from "../../harness/figma-mock.mjs";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";

function setup() {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  return figma;
}

const BLACK = { r: 0, g: 0, b: 0, a: 1 };

function seedPalette() {
  const variables = seedVariables({ collection: "Palette", modes: ["Light", "Dark"], variables: [{ name: "bg", type: "COLOR", values: { Light: BLACK, Dark: BLACK } }] });
  const collectionId = variables.bg.variableCollectionId;
  return { collectionId, light: collectionId + "/0", dark: collectionId + "/1" };
}

test("a mode is set by name or id, cleared by null, and read only on the frame that sets it", async () => {
  const figma = setup();
  const { collectionId, light, dark } = seedPalette();
  const card = await flcm.render({ type: "FRAME", variableModes: { Palette: "Dark" }, children: [{ type: "FRAME", key: "inner" }] });
  const node = await figma.getNodeByIdAsync(card.id);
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
  const figma = setup();
  seedPalette();
  const before = figma.currentPage.children.length;
  await assert.rejects(flcm.render({ type: "FRAME", variableModes: { Palete: "Dark" } }), /no variable collection is named "Palete".*Nearest: "Palette"/);
  await assert.rejects(flcm.render({ type: "FRAME", variableModes: { Palette: "Dusk" } }), (err: Error) => {
    assert.match(err.message, /the collection "Palette" has no mode "Dusk"\. Its modes: "Light" \(.*\), "Dark" \(.*\)/);
    return true;
  });
  assert.equal(figma.currentPage.children.length, before);
  assert.deepEqual(figma.undoLog, []);
});

test("a read pastes back with its modes, a library collection's and an id where a name is shared", async () => {
  const figma = setup();
  const { collectionId, dark } = seedPalette();
  // Two local collections named Theme: the read can't name either, so it keeps the id.
  const theme = seedVariables({ collection: "Theme", modes: ["A", "B"], variables: [{ name: "t", type: "COLOR", values: { A: BLACK } }] }).t.variableCollectionId;
  seedVariables({ collection: "Theme", variables: [{ name: "u", type: "COLOR", values: { Default: BLACK } }] });
  const brand = seedVariables({ collection: "Brand", modes: ["Acme", "Globex"], library: "Shared", variables: [{ name: "logo", type: "COLOR", values: { Acme: BLACK } }] });
  const brandId = brand.logo.variableCollectionId;

  const card = await flcm.render({ type: "FRAME", variableModes: { Palette: "Dark", [theme]: "B", Brand: "Globex" } });
  const { node } = await flcm.get(card);
  assert.deepEqual((node as any).variableModes, { Palette: "Dark", [theme]: "B", Brand: "Globex" });

  await flcm.edit(card, { variableModes: { Palette: null, [theme]: null, Brand: null } });
  await flcm.render(node);
  const live = await figma.getNodeByIdAsync(card.id);
  assert.deepEqual(live.explicitVariableModes, { [collectionId]: dark, [theme]: theme + "/1", [brandId]: brandId + "/1" });
});
