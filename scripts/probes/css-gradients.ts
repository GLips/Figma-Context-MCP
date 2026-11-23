/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live CSS-gradient probe. Run `pnpm probe:css-gradients`, open Framelink in a scratch Figma file,
// then confirm the pairing code and Allow (live-probe.ts names the env that picks the file).
// The preamble is built from this checkout, so preamble changes need no plugin re-import.
// The question: does Figma paint a CSS gradient string where CSS would, on the box it lands on?
// Each case reads the live gradientTransform back as handles (T⁻¹ applied to Figma's handle homes)
// and checks them against the CSS geometry: a circle glow's farthest-corner radius, 45deg's
// gradient line on a wide box, a diamond leaf, a pasted Figma radial, and a conic's start and sweep.

import {
  defineLiveProbe,
  reportProbeChecks,
  type LiveProbe,
  type ProbeCheck,
} from "./live-probe.js";

const probeCode = ({ nodeName }: LiveProbe) => `
const name = (label) => ${JSON.stringify(nodeName(""))} + label;
const checks = [];
function check(name, actual, expected) {
  checks.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) });
}
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
const round = (n) => Math.round(n * 1e4) / 1e4;
// Figma's handle homes in gradient space; the transform maps object space onto them.
const homes = (type) => type === "GRADIENT_LINEAR" ? [[0, 0.5], [1, 0.5], [0, 1]] : [[0.5, 0.5], [1, 0.5], [0.5, 1]];
function handlesOf(paint) {
  const [[a, b, c], [d, e, f]] = paint.gradientTransform;
  const det = a * e - b * d;
  return homes(paint.type).map(([x, y]) => {
    const [u, v] = [x - c, y - f];
    return { x: round((e * u - b * v) / det), y: round((a * v - d * u) / det) };
  });
}
const live = async (target) => figma.getNodeByIdAsync(target.id);
const fillOf = async (target) => (await live(target)).fills[0];

// 1. A circle glow on 900x900: circle's default extent is farthest-corner, 450·√2 = 636.4px.
const glow = await flcm.render({ type: "ELLIPSE", name: name("radial glow"), width: 900, height: 900,
  fill: "radial-gradient(circle, #f0a63a 0%, #f0a63a00 70%)" });
const glowHandles = handlesOf(await fillOf(glow));
check("glow centre", glowHandles[0], { x: 0.5, y: 0.5 });
check("glow rim at 636.4px", near(glowHandles[1].x, 0.5 + 636.4 / 900, 1e-3) && near(glowHandles[1].y, 0.5, 1e-3), true);

// 2. 45deg on a wide box runs the gradient line through the centre at 45deg, long enough that the
// corners land on 0% and 100%: start (75, 175), end (325, -75). A square control sits beside it.
const wide = await flcm.render({ type: "RECTANGLE", name: name("linear 45deg wide"), left: 940, width: 400, height: 100,
  fill: "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)" });
const square = await flcm.render({ type: "RECTANGLE", name: name("linear 45deg square"), left: 1360, width: 100, height: 100,
  fill: "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)" });
const [start, end] = handlesOf(await fillOf(wide));
check("45deg start on 400x100", [round(start.x * 400), round(start.y * 100)], [75, 175]);
check("45deg end on 400x100", [round(end.x * 400), round(end.y * 100)], [325, -75]);
check("wide read says 45deg", (await flcm.get(wide)).node.fill.gradient, "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)");
check("square read says 45deg", (await flcm.get(square)).node.fill.gradient, "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)");

// 3. A diamond leaf writes a native diamond and reads back byte-identical.
const diamondLeaf = { type: "GRADIENT_DIAMOND", gradient: "radial-gradient(ellipse 50% 25% at 50% 50%, #FFFFFF 0%, #000080 100%)" };
const diamond = await flcm.render({ type: "RECTANGLE", name: name("diamond leaf"), top: 140, left: 940, width: 400, height: 200, fill: diamondLeaf });
check("diamond native type", (await fillOf(diamond)).type, "GRADIENT_DIAMOND");
check("diamond reads back as written", (await flcm.get(diamond)).node.fill, diamondLeaf);

// 4. Figma's own default radial on 200x100, read and pasted onto a fresh 200x100: the same transform,
// not one drawn at twice the radius.
const drawn = await flcm.render({ type: "ELLIPSE", name: name("native radial"), top: 380, left: 940, width: 200, height: 100 });
(await live(drawn)).fills = [{ type: "GRADIENT_RADIAL", gradientTransform: [[1, 0, 0], [0, 1, 0]],
  gradientStops: [{ position: 0, color: { r: 1, g: 0.5, b: 0, a: 1 } }, { position: 1, color: { r: 1, g: 0.5, b: 0, a: 0 } }] }];
const pasted = await flcm.render({ type: "ELLIPSE", name: name("pasted radial"), top: 380, left: 1160, width: 200, height: 100,
  fill: (await flcm.get(drawn)).node.fill });
const pastedTransform = (await fillOf(pasted)).gradientTransform.flat();
check("pasted radial keeps the transform", [[1, 0, 0], [0, 1, 0]].flat().every((n, i) => near(n, pastedTransform[i], 1e-4)), true);

// 5. A conic from 0deg starts at the top and sweeps clockwise: handle 1 straight up, handle 2 to the
// right. If Figma sweeps the other way, handle 2 lands on the left and the codec mirrors every conic.
const conic = await flcm.render({ type: "ELLIPSE", name: name("conic"), top: 520, left: 940, width: 200, height: 200,
  fill: "conic-gradient(from 0deg, #FF0000 0%, #FF0000 25%, #0000FF 25%, #0000FF 100%)" });
const [centre, up, side] = handlesOf(await fillOf(conic));
check("conic centre", centre, { x: 0.5, y: 0.5 });
check("conic starts at the top", [round(up.x), up.y < 0.5], [0.5, true]);
check("conic sweeps clockwise (handle 2 right of centre)", [side.x > 0.5, round(side.y)], [true, 0.5]);
check("conic reads back from 0deg", (await flcm.get(conic)).node.fill.gradient.startsWith("conic-gradient(from 0deg at 50% 50%"), true);
return { checks };
`;

void defineLiveProbe({
  name: "css-gradients",
  banner:
    "Framelink CSS gradient probe: open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, 13);
    return "every CSS gradient check held in live Figma.";
  },
});
