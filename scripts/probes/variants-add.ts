/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live probe of flcm.variants.add (fig-141). Run `pnpm probe:variants-add`, open Framelink in a
// scratch Figma file, then Allow. The questions: does a set grown with a new axis keep every
// binding on its copies (text, boolean, instance swap, slot), do their instances follow the set's
// properties, and does a read of the set flag the copy a raw clone() + appendChild leaves unbound?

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
const refsOf = (member) => member.children.map((layer) => layer.componentPropertyReferences ?? {});

const icon = await flcm.component({ type: "FRAME", name: name("icon A"), width: 16, height: 16, fill: "#ff0000" });
const other = await flcm.component({ type: "FRAME", name: name("icon B"), left: 40, width: 16, height: 16, fill: "#0000ff" });
// Side by side: flcm.variants keeps each member where it stands, and the overlap check covers the originals too.
const card = (state, left) => flcm.component(
  { type: "FRAME", name: "Card", top: 80, left, width: 160, height: 120, layout: { mode: "column", gap: 8, padding: 8 }, children: [
    { type: "TEXT", name: "Title", text: "Headline", componentPropertyReferences: { text: "Title" } },
    { type: "TEXT", name: "Badge", text: state, componentPropertyReferences: { visible: "Badge" } },
    { type: "INSTANCE", name: "Icon", componentId: icon.id, componentPropertyReferences: { componentId: "Icon" } },
    { type: "FRAME", name: "Image", width: 140, height: 40, componentPropertyReferences: { slot: "Image" } },
  ] },
  { propertyDefinitions: { Title: { type: "text" }, Badge: { type: "boolean" }, Icon: { type: "instance_swap" }, Image: { type: "slot" } } },
);
const a = await card("Default", 0);
const b = await card("Hover", 200);
const set = await flcm.variants([{ component: a, variant: { State: "Default" } }, { component: b, variant: { State: "Hover" } }], { name: name("cards") });
const setNode = await live(set);
const [first, second] = setNode.children;
const before = refsOf(first);

// 1. A new axis: the two variants become Shape=Default, and a Round copy of each joins. Renaming the
// placeholder, a reordered list renames nothing, and only the dropped value takes the added one.
const added = await flcm.variants.add(set, [
  { from: first.id, variant: { Shape: "Round" } },
  { from: second.id, variant: { Shape: "Round" } },
]);
check("names", setNode.children.map((n) => n.name),
  ["State=Default, Shape=Default", "State=Hover, Shape=Default", "State=Default, Shape=Round", "State=Hover, Shape=Round"]);
await flcm.edit(set, { propertyDefinitions: { Shape: { variantOptions: ["Round", "Default"] } } });
check("a reorder renames nothing", setNode.children.map((n) => n.name)[0], "State=Default, Shape=Default");
await flcm.edit(set, { propertyDefinitions: { Shape: { type: "variant", variantOptions: ["Square", "Round"] } } });
check("renamed placeholder", setNode.children.map((n) => n.name),
  ["State=Default, Shape=Square", "State=Hover, Shape=Square", "State=Default, Shape=Round", "State=Hover, Shape=Round"]);
const copies = await Promise.all(added.map(live));
check("copy bindings equal the original's", refsOf(copies[0]), before);
check("set axes", Object.entries(setNode.componentPropertyDefinitions).filter(([, d]) => d.type === "VARIANT").map(([k, d]) => k + ":" + d.variantOptions.join("/")).sort(),
  ["Shape:Square/Round", "State:Default/Hover"]);

// 2. The copy's instances follow the set's properties.
const keyOf = (bare) => Object.keys(setNode.componentPropertyDefinitions).find((k) => k.split("#")[0] === bare);
const instance = copies[0].createInstance();
instance.setProperties({ [keyOf("Title")]: "Sale", [keyOf("Badge")]: false, [keyOf("Icon")]: other.id });
const [title, badge, swapped, slot] = instance.children;
check("instance text", title.characters, "Sale");
check("instance boolean", badge.visible, false);
check("instance swap", (await swapped.getMainComponentAsync()).id, other.id);
check("instance slot", slot.type, "SLOT");
instance.remove();

// 3. Copies sit clear of the originals, inside the set.
const overlaps = (p, q) => p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
check("no overlaps", setNode.children.some((p, i) => setNode.children.some((q, j) => i < j && overlaps(p, q))), false);
check("set holds its variants", setNode.children.every((n) => n.x + n.width <= setNode.width && n.y + n.height <= setNode.height), true);

// 4. A read of the grown set is clean; one with a raw clone flags the copy's unbound layers.
const unboundIn = async () => ((await flcm.get(set)).node.warnings ?? []).map((w) => w.message).filter((m) => m.includes("unbound"));
check("grown set reads clean", (await flcm.get(set)).node.warnings, undefined);
const raw = first.clone(); setNode.appendChild(raw); raw.name = "State=Pressed, Shape=Square";
check("raw clone drops bindings (the bug)", refsOf(raw).filter((r) => Object.keys(r).length).length, 0);
const gaps = (await unboundIn()).join("\\n");
check("read flags each unbound layer", ["Title", "Badge", "Icon", "Image"].map((layer) => gaps.includes('"' + layer + '" is unbound')), [true, true, true, true]);
return { checks };
`;

void defineLiveProbe({
  name: "variants-add",
  banner:
    "Framelink variants.add probe: open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, 14);
    return "every variants.add check held in live Figma.";
  },
});
