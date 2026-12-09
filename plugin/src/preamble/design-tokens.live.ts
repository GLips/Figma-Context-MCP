/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.designTokens — what's worth pinning is that a listed token's reference pastes straight into a
// write, and that values come out in the read's spellings. The file holds the person's own tokens, so a
// test reads only the tokens it made, under names the file doesn't use.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";
import { createLiveStyle, createLiveVariables, ownDesignTokens } from "./test-support/live-tokens.js";

function setup() {
  installIdleFlcmHost();
}

const GREEN = { r: 0x2d / 255, g: 0x40 / 255, b: 0x24 / 255 };

test("local tokens list in the read's spellings, and a listed reference binds when written", async () => {
  setup();
  const { "color/brand": brand, "space/md": md } = await createLiveVariables({
    collection: "Brand",
    modes: ["Light", "Dark"],
    variables: [
      { name: "color/brand", type: "COLOR", values: { Light: { ...GREEN, a: 1 }, Dark: { r: 1, g: 1, b: 1, a: 0.5 } } },
      { name: "color/action", type: "COLOR", values: { Light: { alias: "color/brand" } } },
      { name: "space/md", type: "FLOAT", values: { Light: 12.000000476837158, Dark: 8 }, scopes: ["GAP", "WIDTH_HEIGHT"] },
    ],
  });
  const paint = await createLiveStyle({ type: "PAINT", name: "Surface", paints: [{ type: "SOLID", color: GREEN, opacity: 1, visible: true, blendMode: "NORMAL" }] });
  await createLiveStyle({
    type: "EFFECT", name: "Shadow/Card",
    effects: [{ type: "DROP_SHADOW", visible: true, color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 8, spread: 0, blendMode: "NORMAL" }],
  });
  const heading = await createLiveStyle({
    type: "TEXT", name: "Heading/L", fontName: { family: "Inter", style: "Bold" }, fontSize: 32,
    lineHeight: { unit: "PIXELS", value: 40 }, letterSpacing: { unit: "PIXELS", value: 0 }, paragraphSpacing: 0, paragraphIndent: 0,
    listSpacing: 0, textCase: "ORIGINAL", textDecoration: "NONE",
  });

  const tokens = ownDesignTokens(await flcm.designTokens(), { collections: ["Brand"], styles: ["Surface", "Shadow/Card", "Heading/L"] });

  // Each name is the only one of its kind here, so a reference is the name alone.
  const brandRef = { variable: "color/brand" };
  assert.deepEqual(tokens.variables, [
    { reference: brandRef, collection: "Brand", type: "COLOR", values: { Light: "#2D4024", Dark: "rgba(255, 255, 255, 0.5)" } },
    // An alias reads as the reference it points at, so the token structure shows through.
    { reference: { variable: "color/action" }, collection: "Brand", type: "COLOR", values: { Light: brandRef, Dark: brandRef } },
    // Figma keeps scopes in its own order, whatever order they were set in.
    { reference: { variable: "space/md" }, collection: "Brand", type: "FLOAT", values: { Light: 12, Dark: 8 }, scopes: ["WIDTH_HEIGHT", "GAP"] },
  ]);
  assert.deepEqual(tokens.styles, [
    { reference: { style: "Surface" }, type: "PAINT", value: "#2D4024" },
    { reference: { style: "Shadow/Card" }, type: "EFFECT", value: { boxShadow: "0px 4px 8px rgba(0, 0, 0, 0.25)" } },
    { reference: { style: "Heading/L" }, type: "TEXT", value: { fontFamily: "Inter", fontWeight: 700, fontSize: 32, fontVariantName: "Bold", lineHeight: "40px" } },
  ]);
  assert.deepEqual(tokens.collections, [{ name: "Brand", modes: ["Light", "Dark"] }]);

  const [brandToken] = tokens.variables;
  const surface = tokens.styles[0], headingToken = tokens.styles[2];
  const frame = await flcm.render({ type: "FRAME", fill: brandToken.reference, stroke: surface.reference, layout: { mode: "row", gap: tokens.variables[2].reference } });
  const text = await flcm.render({ type: "TEXT", text: "Hi", textStyle: headingToken.reference });
  const liveFrame: any = await figma.getNodeByIdAsync(frame.id);
  assert.equal(liveFrame.fills[0].boundVariables.color.id, brand.id);
  assert.equal(liveFrame.strokeStyleId, paint.id);
  assert.equal(liveFrame.boundVariables.itemSpacing.id, md.id);
  assert.equal(((await figma.getNodeByIdAsync(text.id)) as any).textStyleId, heading.id);
});

// Library tokens can't be made from a plugin, so the query's own refusal is what runs here.
test("a misspelled query key is offered the key it meant", async () => {
  setup();
  // A misspelled `used` is offered `used`: the query's words are both loads', not the library load's alone.
  await assert.rejects(
    flcm.designTokens({ use: true } as never),
    /unknown query key "use" — did you mean "used"\? The query keys here are "used", "library", "collection", "type"\./,
  );
});
