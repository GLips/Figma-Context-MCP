/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live probe of override keys by layer-name path. Run `pnpm probe:override-name-paths`, open
// Framelink in a scratch Figma file, then Allow.
// The question: does one name-path override bag, written with no id read, land on two variants of
// a set whose sublayer ids differ, through a nested instance and onto a hidden layer, and does a
// name matching two layers, or an id path read off the other variant, refuse with zero writes?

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
const live = async (target) => figma.getNodeByIdAsync(target.id);
const named = (node, path) => path.reduce((n, part) => n.children.find((c) => c.name === part), node);
const refusal = async (spec) => {
  try { await flcm.render(spec); return "rendered"; } catch (err) { return String(err.message); }
};

// A Badge component, nested in both variants, so a name path crosses an instance boundary.
const badgeFrame = await flcm.render({ type: "FRAME", name: name("badge"), top: -200, layout: { mode: "row", padding: 4 },
  children: [{ type: "TEXT", name: "Label", text: "Badge" }] });
const badge = figma.createComponentFromNode(await live(badgeFrame));
badge.name = name("Badge");

// Verdict Card: Take holds two Titles (Header's and Copy's) and a hidden store link; Calm holds one
// Title. Built separately, so the variants share no sublayer ids.
const copy = () => ({ type: "FRAME", name: "Copy", layout: { mode: "column" }, children: [
  { type: "TEXT", name: "Title", text: "Title" }, { type: "TEXT", name: "Body", text: "Body" },
  { type: "INSTANCE", componentId: badge.id, name: "Badge" },
] });
// Each keeps its sweepable name until the set holds it, so a failure before then leaks nothing.
const variant = async (variantName, children, left) => {
  const frame = await flcm.render({ type: "FRAME", name: name(variantName), left, layout: { mode: "column", gap: 8, padding: 12 }, children });
  return figma.createComponentFromNode(await live(frame));
};
const take = await variant("Verdict=Take", [
  { type: "FRAME", name: "Header", layout: { mode: "row" }, children: [{ type: "TEXT", name: "Title", text: "Header" }] },
  copy(),
  { type: "TEXT", name: "Store link", text: "Get it", visible: false },
], 0);
const calm = await variant("Verdict=Calm", [copy()], 300);
const set = figma.combineAsVariants([take, calm], figma.currentPage);
take.name = "Verdict=Take";
calm.name = "Verdict=Calm";
set.name = name("Verdict Card");
check("the variants share no Title id", named(take, ["Copy", "Title"]).id === named(calm, ["Copy", "Title"]).id, false);

// 1. One bag, two variants, no id read.
const overrides = { "Copy/Title": { text: "Cauliflower" }, Body: { text: "Low FODMAP" }, "Badge/Label": { text: "Safe" } };
for (const [label, component, top] of [["Take", take, 300], ["Calm", calm, 500]]) {
  const inst = await live(await flcm.render({ type: "INSTANCE", name: name(label), componentId: component.id, top, overrides }));
  check(label + " shows the name-path texts", [named(inst, ["Copy", "Title"]).characters, named(inst, ["Copy", "Body"]).characters, named(inst, ["Copy", "Badge", "Label"]).characters],
    ["Cauliflower", "Low FODMAP", "Safe"]);
}

// 2. A live edit by name reaches a hidden layer and a Title a bare name can't single out.
const edited = await flcm.render({ type: "INSTANCE", name: name("edited"), componentId: take.id, top: 700 });
await flcm.edit(edited, { overrides: { "Store link": { visible: true }, "Header/Title": { text: "Take it" } } });
const editedLive = await live(edited);
check("a live edit shows the hidden layer and sets Header/Title", [named(editedLive, ["Store link"]).visible, named(editedLive, ["Header", "Title"]).characters], [true, "Take it"]);

// 3. Refusals, each with zero writes.
const before = figma.currentPage.children.length;
const ambiguous = await refusal({ type: "INSTANCE", name: name("ambiguous"), componentId: take.id, overrides: { Title: { text: "x" } } });
check("a bare Title on Take is refused, listing both", [ambiguous.includes('"Title" matches 2 layers'), ambiguous.includes('"Header/Title"'), ambiguous.includes('"Copy/Title"')], [true, true, true]);
const calmTitleId = named(calm, ["Copy", "Title"]).id;
const sibling = await refusal({ type: "INSTANCE", name: name("sibling"), componentId: take.id, overrides: { [calmTitleId]: { text: "x" } } });
check("Calm's id path on Take offers the name path", sibling.includes('on this variant write "Copy/Title"'), true);
check("the refusals wrote nothing", figma.currentPage.children.length, before);
return { checks };
`;

void defineLiveProbe({
  name: "override-name-paths",
  banner:
    "Framelink override name-path probe: open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, 7);
    return "every override name-path check held in live Figma.";
  },
});
