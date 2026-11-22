/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live LINE-fill probe. Run `pnpm probe:line-fill`, open Framelink in a scratch Figma file,
// then confirm the pairing code and Allow (live-probe.ts names the env that picks the file).
// The preamble is built from this checkout, so preamble changes need no plugin re-import.
// The question: a divider is a LINE that should span its column, which flcm now authors as
// width: "fill" (layoutSizingHorizontal = "FILL" on the LineNode). This measures that the length
// Figma gives it really is the parent's content width, that a row gives it the leftover space,
// that the read says "fill", that a numeric width takes the fill back, and that a free-form
// parent — where no flow supplies a length — still refuses, as does a rotation (the fill resolves
// along the parent's own axis first, so a rotated line is a length across it that nobody asked for).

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
// A divider in a column: 200 wide, 16 padding each side, so the content width is 168.
const column = await flcm.render({ type: "FRAME", name: name("LINE fill probe"), width: 200, height: 120,
  layout: { mode: "column", padding: 16, gap: 12 },
  children: [
    { type: "TEXT", text: "Section", width: "hug" },
    { type: "LINE", name: "divider", width: "fill", stroke: "#D4D4D8" },
    { type: "TEXT", text: "Body", width: "hug" },
  ] });
const divider = await flcm.measure(column.children[1]);
check("column divider spans the content width", [divider.width, divider.height], [168, 0]);
check("read words say fill", (await flcm.get(column)).node.children[1].width, "fill");
const native = await figma.getNodeByIdAsync(column.children[1].id);
check("native sizing is FILL", native.layoutSizingHorizontal, "FILL");

// A row hands the line the space its siblings leave: 200 - 40 - 10 gap.
const row = await flcm.render({ type: "FRAME", name: name("LINE fill row probe"), left: 240, width: 200, height: 40,
  layout: { mode: "row", gap: 10, alignItems: "center" },
  children: [
    { type: "RECTANGLE", width: 40, height: 10 },
    { type: "LINE", width: "fill", stroke: "#D4D4D8" },
  ] });
check("row divider takes the remaining length", (await flcm.measure(row.children[1])).width, 150);

// A numeric width takes the fill back.
await flcm.edit(column.children[1], { width: 40 });
check("numeric width un-fills", [(await flcm.measure(column.children[1])).width, native.layoutSizingHorizontal], [40, "FIXED"]);
await flcm.edit(column.children[1], { width: "fill" });
check("fill returns", (await flcm.measure(column.children[1])).width, 168);

// Out of the flow nothing supplies a length, so the refusal stands.
let looseRefusal = "";
try {
  await flcm.render({ type: "FRAME", name: name("LINE loose probe"), left: 480, width: 200, height: 60,
    children: [{ type: "LINE", width: "fill", stroke: "#D4D4D8" }] });
} catch (error) { looseRefusal = String(error); }
check("a free-form parent refuses fill", looseRefusal.includes("in-flow child of a row or column"), true);
let hugRefusal = "";
try { await flcm.edit(column.children[1], { width: "hug" }); }
catch (error) { hugRefusal = String(error); }
check("hug still has no meaning on a line", hugRefusal.includes("no meaning on a line"), true);

// A rotation composes AFTER the fill, so the two together give a line as long as the parent's own
// axis, standing across it — refused now, with the construction that does work named in its place.
let rotatedRefusal = "";
try {
  await flcm.render({ type: "FRAME", name: name("LINE rotated probe"), left: 720, width: 200, height: 60,
    layout: { mode: "row" }, children: [{ type: "LINE", width: "fill", rotation: 90, stroke: "#D4D4D8" }] });
} catch (error) { rotatedRefusal = String(error); }
check("a rotated fill is refused at create", rotatedRefusal.includes('a rotated LINE cannot use width: "fill"'), true);
let liveRotationRefusal = "";
try { await flcm.edit(column.children[1], { rotation: 90 }); }
catch (error) { liveRotationRefusal = String(error); }
check("rotating a line that already fills is refused", liveRotationRefusal.includes('a rotated LINE cannot use width: "fill"'), true);
// The construction the refusal names, measured: a 1px rule standing across a row.
const rule = await flcm.render({ type: "FRAME", name: name("LINE rule construction probe"), left: 960, width: 200, height: 60,
  layout: { mode: "row", padding: 10 },
  children: [{ type: "RECTANGLE", width: 1, height: "fill", fill: "#D4D4D8" }] });
check("a 1px rectangle is the rule that stands", [(await flcm.measure(rule.children[0])).width, (await flcm.measure(rule.children[0])).height], [1, 40]);
return { checks };
`;

void defineLiveProbe({
  name: "line-fill",
  banner:
    "Framelink LINE fill probe: open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, 11);
    return "every LINE fill check held in live Figma.";
  },
});
