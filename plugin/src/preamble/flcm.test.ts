/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// render's refusals that come before Figma is asked anything. What render writes is flcm.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "./structure.js";

test("mistyped scalar values reject before writing", async () => {
  await assert.rejects(
    render({ type: "RECTANGLE", opacity: "bad" as never }),
    { kind: "authoring", path: "flcm.render.spec.opacity", message: /must be a number — got "bad"/ },
  );
  await assert.rejects(
    render({ type: "LINE", rotation: "bad" as never }),
    { kind: "authoring", path: "flcm.render.spec.rotation", message: /must be a number/ },
  );
});
