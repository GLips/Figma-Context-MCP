/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.get's verb boundary, which needs no Figma. What get reads from a live node runs against Figma
// in get.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FlcmError, isFigmaRefusal, publicVerb } from "./flcm-error.js";

// Figma throws raw values ("in get_fills: …") that carry no kind and no call; the verb boundary
// owes the agent both, the same as for any failure flcm raises itself.
test("a raw Figma throw inside flcm.get names the call and is a Figma refusal", async () => {
  const get = publicVerb("flcm.get", async () => {
    throw new Error("in get_fills: boom");
  });

  await assert.rejects(get(), (err: unknown) => {
    assert.ok(err instanceof FlcmError);
    assert.equal(err.kind, "figma");
    assert.equal(err.call, "flcm.get");
    assert.ok(isFigmaRefusal(err));
    assert.match(err.message, /^flcm\.get: Figma refused: "in get_fills: boom"/);
    return true;
  });
});
