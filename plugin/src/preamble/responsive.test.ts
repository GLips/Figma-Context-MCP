/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// `constraints` validation, which refuses before render touches Figma. What Figma does with the
// words that pass is responsive.live.ts's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "./structure.js";
import { FlcmError } from "./flcm-error.js";

test("a bad `constraints` value fails loud", async () => {
  await assert.rejects(
    render({ type: "RECTANGLE", constraints: { x: "middle" } } as never),
    (err: unknown) => err instanceof FlcmError && err.kind === "authoring" && /constraints\.x$/.test(err.path ?? "") && /must be one of/.test(err.reason),
  );
  await assert.rejects(
    render({ type: "RECTANGLE", constraints: { y: "left" } } as never),
    (err: unknown) => err instanceof FlcmError && err.kind === "authoring" && /constraints\.y$/.test(err.path ?? "") && /must be one of/.test(err.reason),
  );
  await assert.rejects(
    render({ type: "RECTANGLE", constraints: "right" } as never),
    (err: unknown) => err instanceof FlcmError && err.kind === "authoring" && /constraints$/.test(err.path ?? "") && /must be an object/.test(err.reason),
  );
});
