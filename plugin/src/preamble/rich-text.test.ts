/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Rich text's font lookup and its input refusals, judged before Figma is asked anything. The ranges
// a text gets in a document are checked in rich-text.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";

import { render } from "./structure.js";
import { resolveFontStrict } from "./fonts.js";

test("resolveFontStrict throws for an unloaded run font rather than falling back to base", () => {
  assert.throws(() => resolveFontStrict({}, "Inter", 700), /was not loaded/);
  // The FontMap key includes the italic flag now (family|weight|italic) — an upright run keys the empty
  // slant; asking for the same pair as italic misses and fails loud rather than snapping to the upright.
  const loaded = {
    "Inter|700|": { family: "Inter", style: "Bold" },
    "Inter|700|i": { family: "Inter", style: "Bold Italic" },
  };
  assert.deepEqual(resolveFontStrict(loaded, "Inter", 700), { family: "Inter", style: "Bold" });
  assert.deepEqual(resolveFontStrict(loaded, "Inter", 700, true), {
    family: "Inter",
    style: "Bold Italic",
  });
  assert.throws(
    () =>
      resolveFontStrict({ "Inter|700|": { family: "Inter", style: "Bold" } }, "Inter", 700, true),
    /was not loaded/,
  );
});

test("unrealizable fontStyle / textDecoration values fail loud naming the set", async () => {
  await assert.rejects(
    render({ type: "TEXT", text: "x", textStyle: { fontStyle: "oblique" as never } }),
    /textStyle\.fontStyle: must be one of/,
  );
  await assert.rejects(
    render({ type: "TEXT", text: "x", textStyle: { textDecoration: "overline" as never } }),
    /textDecoration: must be one of/,
  );
});

test("read-artifact and malformed run inputs fail loud", async () => {
  // figma-mcp style-ref tokens are rejected on both the plain-string and the run-text forms.
  await assert.rejects(render({ type: "TEXT", text: "a {ts1}bold{/ts1} b" }), /spec\.text: this text carries style-reference tokens/);
  await assert.rejects(render({ type: "TEXT", text: ["{ts1}bold{/ts1}"] }), /spec\.text\[0\]: this text carries style-reference tokens/);
  await assert.rejects(
    render({ type: "TEXT", characters: "hi" } as never),
    /unknown prop "characters" — every prop a TEXT takes is in the "props" section/,
  );
  // Malformed runs.
  await assert.rejects(render({ type: "TEXT", text: [] }), /non-empty/);
  await assert.rejects(
    render({ type: "TEXT", text: [{ text: "hi" } as never] }),
    /plain string or a \[text, style\] tuple/,
  );
  await assert.rejects(
    render({ type: "TEXT", text: [[5, {}] as never] }),
    /plain string or a \[text, style\] tuple/,
  );
});
