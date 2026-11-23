/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The name-path grammar on plain trees: what a key reaches, and the shortest key that reaches one
// layer alone, which every refusal and hint prints.
import { test } from "node:test";
import assert from "node:assert/strict";
import { layersAtNamePath, shortestUniqueNamePath, layerAtPath, type LayerTreeNode } from "./layer-name-path.js";

const layer = (path: string, name: string, ...children: LayerTreeNode[]): LayerTreeNode => ({ path, name, children });

// A card: a header and a copy block that both hold a Title, and a nested icon named after its
// component, whose own name holds a `/`.
const card = layer("", "",
  layer("1:1", "Header", layer("1:2", "Title")),
  layer("1:3", "Copy",
    layer("1:4", "Stack", layer("1:5", "Title"), layer("1:6", "Body")),
    layer("1:7", "Icon/Check", layer("1:7;2:1", "Glyph")),
  ),
);
const paths = (key: string) => layersAtNamePath(card, key).map((l) => l.path);

test("a name path matches exact names, each anywhere below the one before, splitting `/` every way", () => {
  assert.deepEqual(paths("Body"), ["1:6"]);
  assert.deepEqual(paths("Title"), ["1:2", "1:5"]);
  assert.deepEqual(paths("Copy/Title"), ["1:5"]); // a descendant, not only a child
  assert.deepEqual(paths("title"), []); // case-sensitive
  assert.deepEqual(paths("Itle"), []); // whole names only
  // A `/` inside a layer's own name: the key reads as that one name, or as names around it.
  assert.deepEqual(paths("Icon/Check"), ["1:7"]);
  assert.deepEqual(paths("Icon/Check/Glyph"), ["1:7;2:1"]);
  assert.deepEqual(paths("Copy/Icon/Check"), ["1:7"]);
  assert.deepEqual(paths("Check/Glyph"), []);
});

test("the shortest unique name path adds the nearest ancestor names first, or gives none", () => {
  assert.equal(shortestUniqueNamePath(card, layerAtPath(card, "1:6")!), "Body");
  assert.equal(shortestUniqueNamePath(card, layerAtPath(card, "1:5")!), "Stack/Title");
  assert.equal(shortestUniqueNamePath(card, layerAtPath(card, "1:2")!), "Header/Title");
  const twins = layer("", "", layer("1:1", "Row", layer("1:2", "Cell"), layer("1:3", "Cell")));
  assert.equal(shortestUniqueNamePath(twins, layerAtPath(twins, "1:3")!), undefined);
});
