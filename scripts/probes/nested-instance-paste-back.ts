/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for fig-191: reads of instances that nest instances write back. What the mock assumes
// and this checks in live Figma: an override sets a nested instance's values and swaps it, exposed
// or not; each such read, and a slot filled beside its own placeholder, pastes back unchanged with
// every id kept; a read with its root id removed makes an instance with the same nested swap and
// one placeholder; and a placeholder moved within its slot comes back under a new id (the mock's
// _remintMovedPlaceholder). Re-run when instance.ts's nested planning, liveListPlacements
// (bridge.ts) or the instance diff (core components.ts) changes.
//
// Runbook: open the Framelink plugin in a scratch file, then `pnpm probe:nested-instance-paste-back`
// and click Allow (live-probe.ts names the env that picks the file). It prints PASS/FAIL per check;
// the harness deletes its nodes. Safe to re-run.

import {
  defineLiveProbe,
  reportProbeChecks,
  type LiveProbe,
  type ProbeCheck,
} from "./live-probe.js";

const CHECKS = 16;

const probeCode = ({ nodeName }: LiveProbe) => `
const name = (label) => ${JSON.stringify(nodeName(""))} + label;
const checks = [];
function check(name, actual, expected) {
  checks.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) });
}
const tone = (fill, text) => flcm.component({ type: "FRAME", left: -6000, fill, layout: { mode: "row", padding: 4 }, children: [{ type: "TEXT", text }] }, { name: name(text) });
const neutral = await tone("#A1A1AA", "Neutral");
const warning = await tone("#F59E0B", "Warning");
await flcm.variants([{ component: neutral, variant: { Tone: "Neutral" } }, { component: warning, variant: { Tone: "Warning" } }], { name: name("Status") });
const badge = await flcm.component({ type: "FRAME", left: -6000, top: 100, layout: { mode: "row", padding: 4 }, fill: "#E4E4E7", children: [{ type: "TEXT", text: "Badge", componentPropertyReferences: { text: "Label" } }] }, { name: name("Badge"), propertyDefinitions: { Label: { type: "text" } } });
const tag = await flcm.component({ type: "FRAME", left: -6000, top: 150, layout: { mode: "row", padding: 4 }, fill: "#E4E4E7", children: [{ type: "TEXT", text: "Tag" }] }, { name: name("Tag") });
const card = await flcm.component({ type: "FRAME", left: -6000, top: 200, layout: { mode: "column", gap: 8, padding: 8 }, children: [
  { type: "INSTANCE", componentId: badge.id, exposed: true },
  { type: "INSTANCE", componentId: neutral.id },
  { type: "FRAME", width: 160, layout: { mode: "column" }, componentPropertyReferences: { slot: "Content" }, children: [{ type: "TEXT", text: "Placeholder" }] },
] }, { name: name("Card"), propertyDefinitions: { Content: { type: "slot" } } });
const [nested, closed, slot] = card.children.map((child) => child.id);
const holder = await flcm.render({ type: "FRAME", name: name("holder"), left: -6000, top: 500, layout: { mode: "row", gap: 16 } });
const read = async (node) => (await flcm.get(node)).node;
const state = async () => JSON.stringify(await read(holder), (key, value) => (key === "warnings" ? undefined : value));
const ids = async (node) => (await figma.getNodeByIdAsync(node.id)).findAll(() => true).map((n) => n.id);
async function pastesBack(label, inst) {
  const before = await state();
  const kept = await ids(inst);
  await flcm.append(holder, await read(inst));
  check(label + ": its read pastes back unchanged", (await state()) === before, true);
  check(label + ": every id kept", await ids(inst), kept);
}

const valued = await flcm.append(holder, { type: "INSTANCE", componentId: card.id, overrides: { [nested]: { componentProperties: { Label: "Hi" } } } });
check("(b) the nested value lands", (await read("I" + valued.id + ";" + nested)).componentProperties?.Label, "Hi");
await pastesBack("(b)", valued);

const swapped = await flcm.append(holder, { type: "INSTANCE", componentId: card.id, overrides: { [nested]: { componentId: tag.id }, [nested + ";" + tag.children[0].id]: { text: "Swapped" } } });
check("(c) the swap and a text on the incoming layer land in one call", [(await read("I" + swapped.id + ";" + nested)).componentId, (await read("I" + swapped.id + ";" + nested + ";" + tag.children[0].id)).text], [tag.id, "Swapped"]);
await pastesBack("(c)", swapped);

const filled = await flcm.append(holder, { type: "INSTANCE", componentId: card.id, overrides: { [nested]: { componentId: tag.id } } });
const placeholder = (await read(filled)).children[2].children[0];
await flcm.edit(filled, { slots: { Content: [placeholder, { type: "TEXT", text: "More" }] } });
check("(d) the placeholder keeps its id beside new content", (await read(filled)).children[2].children.map((child) => child.id)[0], placeholder.id);
await pastesBack("(d)", filled);

const { id: _id, ...template } = await read(filled);
// An in-call read echoes the nested instance as a child too, so the template carries the swap both
// ways; restating one of them differently would be refused as two answers.
const copy = await flcm.append(holder, template);
const copySlot = (await read(copy)).children[2].children;
check("template: one placeholder of its own, then the moved content", copySlot.map((child) => [child.id.startsWith("I" + copy.id + ";"), child.text]), [[true, "Placeholder"], [false, "More"]]);
check("template: the source keeps its placeholder", (await read(filled)).children[2].children.map((child) => child.id), [placeholder.id]);
check("template: the swap lands", (await read("I" + copy.id + ";" + nested)).componentId, tag.id);

const closedInst = await flcm.append(holder, { type: "INSTANCE", componentId: card.id, overrides: { [closed]: { componentProperties: { Tone: "Warning" } } } });
check("a nested instance that isn't exposed takes a variant change", (await read("I" + closedInst.id + ";" + closed)).componentId, warning.id);
await pastesBack("closed", closedInst);

const moving = await flcm.append(holder, { type: "INSTANCE", componentId: card.id });
const own = (await read(moving)).children[2].children[0];
await flcm.edit(moving, { slots: { Content: [{ type: "TEXT", text: "First" }, own] } });
const after = (await read(moving)).children[2].children;
check("a placeholder moved within its slot comes back under a new id", [after.length, after[1].text, after[1].id === own.id], [2, "Placeholder", false]);
return { checks };
`;

void defineLiveProbe({
  name: "nested-instance-paste-back",
  banner:
    "Framelink probe: reads of instances that nest instances write back (fig-191). Open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, CHECKS);
    return "every nested-instance paste-back check held in live Figma.";
  },
});
