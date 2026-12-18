/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The instance write policy's backstops that need no Figma: the resize read-back's verdict on a
// locked layer, and where the raw writes the policy authorizes may live. The policy itself, through
// the public verbs, runs against real Figma in instance-write-policy.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { judgeResizeReadBack } from "./sizing-diagnostics.js";

// On a locked layer the policy refuses every resize, so no route reaches the backstop there today;
// it exists for the write the policy doesn't know about.
test("a planned resize Figma ignores on a locked layer throws as flcm's own bug", () => {
  const miss = judgeResizeReadBack({}, "width", 30, 24, true);
  assert.equal(miss?.kind, "internal");
  assert.match(miss!.text, /asked for width 30; Figma made it 24, and inside an instance/);
});

// The raw mutations the policy authorizes have one home each, so a new route can't reach Figma
// around it. ESLint ignores plugin/**, so this guard is a test.
// compile-nodes.ts and paint-input.ts set `rotation` on compiled words, never on a node. screenshot.ts
// resizes only its own temporary export slice, never an authored layer.
test("raw resize, aspect lock, layout-mode, bounds and rotation writes and authorized casts each live in one module", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const sources = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".live.ts"));
  const homes: [RegExp, string[]][] = [
    [/\.resize\(|resizeWithoutConstraints/, ["sizing-diagnostics.ts", "screenshot.ts"]],
    [/\b(?:lock|unlock)AspectRatio\(\)/, ["aspect-ratio.ts"]],
    [/\.layoutMode\s*=(?!=)/, ["bridge.ts"]],
    // `geometry`/`slim` are the read output's own bounds (bridge.ts, read.ts), not a node's.
    [/(?<!\b(?:geometry|slim))\.(?:min|max)(?:Width|Height)\s*=(?!=)|writeBindable\([^,]+,\s*"(?:min|max)(?:Width|Height)"/, ["size-bounds.ts"]],
    [/\.rotation\s*=(?!=)/, ["bridge.ts", "compile-nodes.ts", "paint-input.ts"]],
    [/as (?:unknown as )?Authorized/, ["instance-write-authorization.ts"]],
  ];
  for (const [pattern, allowed] of homes) {
    const offenders = sources.filter((file) => !allowed.includes(file) && readFileSync(join(dir, file), "utf8")
      .split("\n").some((line) => !/^\s*(?:\/\/|\*)/.test(line) && pattern.test(line)));
    assert.deepEqual(offenders, [], pattern + " belongs only in " + allowed.join(", "));
  }
});
