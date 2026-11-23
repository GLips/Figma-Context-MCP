/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live GRID authoring probe. Run `pnpm probe:grid`, open Framelink in a scratch Figma file,
// then confirm the pairing code and Allow (live-probe.ts names the env that picks the file).
// The preamble is built from this checkout, so preamble changes need no plugin re-import.
// It verifies native track setters, placement/spans, cell sizing, read words, edits, and stacking.
// Live Figma uses pre-removal insertion indices: insertChild(2, A) on [A,B,C] gives [B,A,C].
// Appending past a full manual grid adds FIXED rows: this probe’s one 40px row became two
// FIXED 40px rows while vertical sizing stayed HUG. Automatic growth is unmodeled in the mock, and
// a grid whose rows nobody named now opens its own HUG row before the child lands, so that FIXED
// growth is a fallback nothing here relies on.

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
const built = await flcm.render({ type: "FRAME", name: name("GRID probe"), width: 300, height: 160,
  layout: { mode: "grid", gridTemplateColumns: "80px 1fr", gridTemplateRows: "60px 90px", gap: "10px 12px" },
  children: [
    { type: "RECTANGLE", width: "fill", height: "fill" },
    { type: "RECTANGLE", width: 20, height: 30, layout: { justifySelf: "center", alignSelf: "end" } },
  ] });
const read = (await flcm.get(built)).node;
check("container read words", [read.layout.mode, read.layout.gridTemplateColumns, read.layout.gridTemplateRows, read.layout.gap], ["grid", "80px 1fr", "60px 90px", "10px 12px"]);
const box = await flcm.measure(built.children[0]);
check("cell fill", [box.width, box.height], [80, 60]);
check("cell alignment", [read.children[1].layout.justifySelf, read.children[1].layout.alignSelf], ["center", "end"]);
await flcm.editMany([{ id: built.children[0].id, width: "fill" }, { id: built.id, layout: { gridTemplateColumns: "100px 1fr" } }]);
check("editMany cell resize", (await flcm.measure(built.children[0])).width, 100);
const span = await flcm.render({ type: "FRAME", name: name("GRID span probe"), left: 350,
  layout: { mode: "grid", gridTemplateColumns: "40px 40px 40px", gridTemplateRows: "30px 30px 30px" },
  children: [{ type: "RECTANGLE", width: "fill", height: "fill", layout: { gridColumn: "2 / span 2", gridRow: "2 / span 2" } }] });
const spanRead = (await flcm.get(span)).node.children[0].layout;
check("anchor and span", [spanRead.gridColumn, spanRead.gridRow], ["2 / span 2", "2 / span 2"]);
const stack = await flcm.render({ type: "FRAME", name: name("GRID stacking probe"), left: 550,
  layout: { mode: "grid", gridTemplateColumns: "40px 40px", gridTemplateRows: "40px" },
  children: [
    { type: "RECTANGLE", name: "first", width: 80, height: 40, layout: { zIndex: 1 } },
    { type: "RECTANGLE", name: "second", width: 80, height: 40 },
  ] });
const native = await figma.getNodeByIdAsync(stack.id);
check("native stacking and anchors", native.children.map(c => [c.name, c.gridColumnAnchorIndex]), [["second", 1], ["first", 0]]);
const stackRead = (await flcm.get(stack)).node.children;
check("read zIndex", stackRead.map(c => [c.name, c.layout.zIndex]).sort((a, b) => a[0].localeCompare(b[0])), [["first", 1], ["second", 0]]);
await flcm.edit(stack.children[0], { layout: { zIndex: 0 } });
check("same-parent reorder backward", native.children.map(c => [c.name, c.gridColumnAnchorIndex]), [["first", 0], ["second", 1]]);
await flcm.edit(stack.children[0], { layout: { zIndex: 1 } });
check("same-parent reorder forward", native.children.map(c => [c.name, c.gridColumnAnchorIndex]), [["second", 1], ["first", 0]]);
await flcm.editMany([{ id: stack.children[0].id, layout: { zIndex: 0 } }, { id: stack.children[1].id, layout: { zIndex: 1 } }]);
check("batch sibling slots", native.children.map(c => c.name), ["first", "second"]);
const flow = await flcm.render({ type: "FRAME", name: name("GRID flow probe"), width: 120, height: 70, layout: { mode: "row" }, children: [{ type: "RECTANGLE", width: 20, layout: { alignSelf: "stretch" } }] });
check("flow stretch aliases cross-axis fill", (await flcm.measure(flow.children[0])).height, 70);
// Rows nobody named: hug tracks, one per row the children need, growing as children arrive.
const implicit = await flcm.render({ type: "FRAME", name: name("GRID implicit rows probe"), left: 750, width: 240,
  layout: { mode: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 },
  children: [
    { type: "RECTANGLE", width: "fill", height: 30, layout: { gridColumn: "span 2" } },
    { type: "RECTANGLE", width: "fill", height: 30 },
    { type: "RECTANGLE", width: "fill", height: 30 },
  ] });
const implicitNative = await figma.getNodeByIdAsync(implicit.id);
check("implicit rows are hug tracks", [(await flcm.get(implicit)).node.layout.gridTemplateRows, implicitNative.layoutSizingVertical], ["fit-content(100%) fit-content(100%)", "HUG"]);
// Four cells fill the first two rows; the fifth append has to open a third.
for (let i = 0; i < 3; i++) await flcm.append(implicit, { type: "RECTANGLE", width: "fill", height: 30 });
check("an appended child grows a hug row", [implicitNative.gridRowSizes.map(t => t.type), implicitNative.layoutSizingVertical], [["HUG", "HUG", "HUG"], "HUG"]);

// The commonest placement of all: a grid that is a fill-width child of the column framing it. Its
// own axis word and the parent's flow mark are ONE word here — STRETCH reads back FILL, and writing
// the axis mode clears the mark — so a fill stated any other way erases itself.
const framed = await flcm.render({ type: "FRAME", name: name("GRID under column probe"), left: 1050, width: 600,
  layout: { mode: "column", padding: "20px" },
  children: [{ type: "FRAME", name: "wall", width: "fill",
    layout: { mode: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 20 },
    children: [0, 1, 2, 3].map(() => ({ type: "RECTANGLE", width: "fill", height: 40 })) }] });
const wall = await figma.getNodeByIdAsync(framed.children[0].id);
check("a grid fills its column parent", [wall.layoutSizingHorizontal, wall.width], ["FILL", 560]);
check("fr tracks divide the filled width", (await flcm.measure(framed.children[0].children[0])).width, 125);
wall.layoutSizingHorizontal = "FIXED";
check("a grid's own axis mode write clears the parent's fill mark", [wall.layoutAlign, wall.layoutSizingHorizontal], ["INHERIT", "FIXED"]);

let alignmentRefusal = "";
try { await flcm.edit(flow.children[0], { height: 20, layout: { alignSelf: "flex-end" } }); }
catch (error) { alignmentRefusal = String(error); }
check("flow alignment refuses and names parent alignItems", alignmentRefusal.includes("alignItems"), true);
return { checks };
`;

void defineLiveProbe({
  name: "grid",
  banner:
    "Framelink GRID probe: open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, 17);
    return "every GRID check held in live Figma.";
  },
});
