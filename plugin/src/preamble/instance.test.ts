/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// INSTANCE's shape checks: the compiler is document-blind, so a malformed instance spec refuses
// before any component lookup. What lands in Figma is instance.live.ts's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "./structure.js";

test("render rejects instance shape errors before any component lookup", async () => {
  await assert.rejects(render({ type: "INSTANCE" }), /the component must be a component's node id/);
  await assert.rejects(
    render({ type: "INSTANCE", componentId: "1:2", fillz: "#000" } as never),
    /unknown prop "fillz"/,
  );
  await assert.rejects(
    render({ type: "INSTANCE", componentId: "1:2", overrides: { "1:3": { colour: "#000" } } }),
    /unknown prop "colour"/,
  );
  await assert.rejects(
    render({ type: "INSTANCE", componentId: "1:2", overrides: { "1:3": { x: 3 } } }),
    /position is not spelled with bare x\/y/,
  );
  await assert.rejects(
    render({ type: "INSTANCE", componentId: "1:2", componentProperties: { Label: null } } as never),
    /a property value is a string .* Got null/s,
  );
});
