/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.defineDesignTokens — what's worth pinning is that a listing pastes in whole (into the same file,
// changing nothing, or into another, recreating it), that updates touch only what they name, and that
// a refused or failed call leaves the file's tokens as they were.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock, seedVariables, seedStyle, setVariableModeLimit } from "../../harness/figma-mock.mjs";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";

function setup() {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  return figma;
}

// The listing with ids dropped from references, which name a token by its file-local id only where
// its name is ambiguous.
const DEFINITION = {
  collections: [{ name: "Theme", modes: ["Light", "Dark"] }],
  variables: [
    { reference: { variable: "color/brand" }, collection: "Theme", type: "COLOR", values: { Light: "#2D4024", Dark: "rgba(255, 255, 255, 0.5)" }, codeSyntax: { WEB: "var(--brand)" } },
    // An alias may name a variable the same call creates.
    { reference: { variable: "color/action" }, collection: "Theme", type: "COLOR", values: { variable: "color/brand" }, description: "Buttons" },
    { reference: { variable: "space/md" }, collection: "Theme", type: "FLOAT", values: 12, scopes: ["GAP"] },
  ],
  styles: [
    { reference: { style: "Surface" }, type: "PAINT", value: { variable: "color/brand" } },
    // A second spelling of the same new variable binds the same one.
    { reference: { style: "Surface/Strong" }, type: "PAINT", value: { variable: { name: "color/brand", collection: "Theme" } } },
    { reference: { style: "Shadow/Card" }, type: "EFFECT", value: { boxShadow: "0px 4px 8px rgba(0, 0, 0, 0.25)" } },
    { reference: { style: "Heading/L" }, type: "TEXT", value: { fontFamily: "Inter", fontWeight: 700, fontSize: 32, lineHeight: "40px" } },
  ],
} as const;

test("a definition creates what it names, its reply is the listing, and the listing pastes back as a no-op or into another file", async () => {
  const figma = setup();

  const defined = await flcm.defineDesignTokens(DEFINITION as never);

  const listing = await flcm.designTokens();
  assert.deepEqual(defined.collections, listing.collections);
  assert.deepEqual(defined.variables, listing.variables);
  assert.deepEqual(defined.styles, listing.styles);
  assert.deepEqual(defined.removed, []);
  assert.deepEqual(listing.variables[1], {
    reference: { variable: "color/action" }, collection: "Theme", type: "COLOR",
    values: { Light: { variable: "color/brand" }, Dark: { variable: "color/brand" } }, description: "Buttons",
  });
  assert.deepEqual(listing.variables[0].codeSyntax, { WEB: "var(--brand)" });
  assert.deepEqual(listing.styles.map((s) => s.value), [
    { variable: "color/brand", value: "#2D4024" },
    { variable: "color/brand", value: "#2D4024" },
    { boxShadow: "0px 4px 8px rgba(0, 0, 0, 0.25)" },
    { fontFamily: "Inter", fontWeight: 700, fontSize: 32, fontVariantName: "Bold", lineHeight: "40px" },
  ]);
  // A defined token binds like any other.
  const frame = await flcm.render({ type: "FRAME", fill: listing.styles[0].reference });
  assert.equal((await figma.getNodeByIdAsync(frame.id)).fillStyleId, (await figma.getLocalPaintStylesAsync())[0].id);

  // The whole listing, pasted back, changes nothing and creates nothing.
  const ids = (await figma.variables.getLocalVariablesAsync()).map((v: any) => v.id);
  await flcm.defineDesignTokens(listing as never);
  assert.deepEqual(await flcm.designTokens(), listing);
  assert.deepEqual((await figma.variables.getLocalVariablesAsync()).map((v: any) => v.id), ids);

  // Into an empty file, the same listing recreates the tokens.
  setup();
  await flcm.defineDesignTokens(listing as never);
  assert.deepEqual(await flcm.designTokens(), listing);
});

test("an update changes only the fields it names, renames and removes, and its reply names what it removed", async () => {
  const figma = setup();
  seedVariables({
    collection: "Theme", modes: ["Light", "Dark", "Dim"], variables: [
      { name: "color/bg", type: "COLOR", values: { Light: { r: 1, g: 1, b: 1, a: 1 }, Dark: { r: 0, g: 0, b: 0, a: 1 } } },
      { name: "color/old", type: "COLOR", values: { Light: { r: 1, g: 0, b: 0, a: 1 } } },
    ],
  });
  seedStyle({ type: "PAINT", name: "Legacy", paints: [] });

  const defined = await flcm.defineDesignTokens({
    collections: [{ name: "Theme", renameModes: { Dark: "Night" }, removeModes: ["Dim"] }],
    // The new mode name is the one a value names; Light is left as it was.
    variables: [{ reference: { variable: "color/bg" }, collection: "Theme", values: { Night: "#111111" }, rename: "color/surface" }],
    remove: [{ variable: "color/old" }, { style: "Legacy" }, { variable: "color/gone" }],
  });

  assert.deepEqual(defined.collections, [{ name: "Theme", modes: ["Light", "Night"] }]);
  assert.deepEqual(defined.variables, [{ reference: { variable: "color/surface" }, collection: "Theme", type: "COLOR", values: { Light: "#FFFFFF", Night: "#111111" } }]);
  // An absent removal target is already gone: not an error, not reported.
  assert.deepEqual(defined.removed, [{ variable: { name: "color/old", collection: "Theme" } }, { style: "Legacy" }]);
  assert.deepEqual(await figma.getLocalPaintStylesAsync(), []);

  // Run twice, the renames are already made: the old names find the renamed collection and variable.
  const renaming = {
    collections: [{ name: "Theme", rename: "Colors" }],
    variables: [{ reference: { variable: "color/bg" }, collection: "Theme", rename: "color/surface" }],
  };
  await flcm.defineDesignTokens(renaming);
  const again = await flcm.defineDesignTokens(renaming);
  assert.deepEqual(again.variables.map((v) => [v.reference, v.collection]), [[{ variable: "color/surface" }, "Colors"]]);
  // A variable the call writes can't also be removed, by whichever name either side uses.
  await assert.rejects(
    flcm.defineDesignTokens({ variables: [{ reference: { variable: "color/surface" }, collection: "Colors", values: "#222222" }], remove: [{ variable: "color/surface" }] }),
    /removes the variable "color\/surface", which this call also defines or writes into/,
  );
});

test("a refused definition writes nothing, even the parts before the refusal", async () => {
  const figma = setup();

  await assert.rejects(
    flcm.defineDesignTokens({
      collections: [{ name: "Theme", modes: ["Light", "Dark"] }],
      variables: [{ reference: { variable: "color/bg" }, collection: "Theme", type: "COLOR", values: { Light: "#FFFFFF" } }],
    }),
    /creates "color\/bg" without a value for "Dark"/,
  );
  await assert.rejects(
    flcm.defineDesignTokens({
      collections: [{ name: "Theme" }],
      variables: [
        { reference: { variable: "a" }, collection: "Theme", type: "FLOAT", values: { variable: "b" } },
        { reference: { variable: "b" }, collection: "Theme", type: "FLOAT", values: { variable: "a" } },
      ],
    }),
    /alias chain from "a" \(Mode 1\) comes back to "a"/,
  );
  assert.deepEqual(await figma.variables.getLocalVariableCollectionsAsync(), []);
  // A cycle may run through a variable the call leaves alone.
  const { y } = seedVariables({ collection: "Live", variables: [{ name: "y", type: "FLOAT", values: { Default: 1 } }, { name: "x", type: "FLOAT", values: { Default: { alias: "y" } } }] });
  await assert.rejects(
    flcm.defineDesignTokens({ variables: [{ reference: { variable: "y" }, collection: "Live", values: { variable: "x" } }] }),
    /alias chain from "y" \(Default\) comes back to "y"/,
  );
  assert.equal(y.valuesByMode[Object.keys(y.valuesByMode)[0]], 1);
});

test("a write Figma refuses partway undoes the call's earlier writes", async () => {
  const figma = setup();
  const { "color/bg": bg } = seedVariables({ collection: "Theme", modes: ["Light"], variables: [{ name: "color/bg", type: "COLOR", values: { Light: { r: 1, g: 1, b: 1, a: 1 } } }] });
  setVariableModeLimit(1);

  await assert.rejects(
    flcm.defineDesignTokens({
      collections: [{ name: "Spacing" }, { name: "Theme", rename: "Colors", modes: ["Light", "Dark"] }],
      variables: [{ reference: { variable: "color/bg" }, collection: "Colors", values: { Light: "#000000", Dark: "#000000" } }],
    }),
    /plan allows 1 mode per collection/,
  );

  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  assert.deepEqual(collections.map((c: any) => [c.name, c.modes.map((m: any) => m.name)]), [["Theme", ["Light"]]]);
  assert.deepEqual(bg.valuesByMode[collections[0].defaultModeId], { r: 1, g: 1, b: 1, a: 1 });

  // Once a removal has landed, a later one Figma refuses keeps the call's writes and names what was removed.
  const old = seedStyle({ type: "PAINT", name: "Old", paints: [] });
  const stuck = seedStyle({ type: "PAINT", name: "Stuck", paints: [] });
  stuck.remove = () => { throw new Error("in remove: the style is locked"); };
  await assert.rejects(
    flcm.defineDesignTokens({ variables: [{ reference: { variable: "color/bg" }, collection: "Theme", values: "#000000" }], remove: [{ style: "Old" }, { style: "Stuck" }] }),
    (err: Error) => /the style is locked/.test(err.message) && /Its other writes were kept, and so was this removal: \{"style":"Old"\}/.test(err.message) && !/Nothing from this call was kept/.test(err.message),
  );
  assert.deepEqual(bg.valuesByMode[collections[0].defaultModeId], { r: 0, g: 0, b: 0, a: 1 });
  assert.equal(await figma.getStyleByIdAsync(old.id), null);
});
