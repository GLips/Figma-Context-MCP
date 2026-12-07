/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gradientTransformFromHandles, handlesFromTransform } from "./gradient-transform.js";

test("the transform from handles is the exact inverse of the handles from transform", () => {
  const transforms = [
    [[1, 0, 0], [0, 1, 0]],
    [[0.8, 0.3, 0.1], [-0.3, 0.8, 0.2]],
    [[0, 1, 0], [-1, 0, 1]],
    [[2.5, -0.4, -0.7], [0.1, 0.25, 0.4]],
  ];
  for (const type of ["GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR", "GRADIENT_DIAMOND"] as const) {
    for (const gradientTransform of transforms) {
      const handles = handlesFromTransform(type, gradientTransform as never);
      const back = gradientTransformFromHandles(type, [handles[0], handles[1], handles[2]]);
      back.flat().forEach((n, i) => assert.ok(Math.abs(n - gradientTransform.flat()[i]) < 1e-9, `${type} entry ${i}`));
    }
  }
  assert.throws(() => gradientTransformFromHandles("GRADIENT_LINEAR", [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }]), /collapses onto a line/);
});
