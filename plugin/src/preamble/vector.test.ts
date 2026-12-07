/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// VECTOR input refusals, judged before Figma is asked anything. What a VECTOR becomes in a
// document is checked in vector.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";

import { render } from "./structure.js";

test("scale must be a positive number — the word exists so art can't stretch", async () => {
  for (const scale of [0, -2, "2" as never, Infinity]) {
    await assert.rejects(render({ type: "VECTOR", d: "M0 0 L10 10", scale }), /spec\.scale: must be a positive number/);
  }
});

test("malformed vector inputs fail loud", async () => {
  // svg needs an actual <svg> document — a URL or bare string is the common mistake.
  await assert.rejects(
    render({ type: "VECTOR", svg: "https://example.com/logo.svg" }),
    /expected SVG markup/,
  );
  await assert.rejects(render({ type: "VECTOR", svg: null as never }), /expected SVG markup/);
  // path needs a non-empty `d`.
  await assert.rejects(render({ type: "VECTOR", d: "" }), /non-empty string/);
  await assert.rejects(render({ type: "VECTOR" }), /exactly one/);
});
