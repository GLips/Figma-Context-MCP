/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Which binding a copied layer holds, judged by component property id. Cloning in a document is
// checked in clone-bindings.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { samePropertyId } from "./clone-bindings.js";

// Figma can persist a collision-adjusted display name (Same#display2#12:0) for the property it
// returned as Same#12:0; only the # suffix is identity.
for (const preservesIdentity of [true, false]) test("native collision-adjusted binding names " + (preservesIdentity ? "retain identity" : "reject changed identity"), () => {
  const adjusted = "Same#display2#12:0" + (preservesIdentity ? "" : "-different");
  assert.equal(samePropertyId(adjusted, "Same#12:0"), preservesIdentity);
});
