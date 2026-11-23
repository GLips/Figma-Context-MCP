/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for fig-170: what survives when a design is adapted to a narrower frame. Three
// questions, each checked against what flcm.md promises:
//   WRAP + STRETCH: does alignItems "stretch" on a wrapping row equalise heights per LINE, with the
//                   row hugging and fixed-height; does it leave an explicit height alone; and does
//                   a child's own alignSelf "stretch" / height "fill" do the same.
//   FLIP:           a row of fixed, fill and hug children flipped to a column and back, and the
//                   flip + re-stated "fill" in one editMany in either entry order.
//   WRAP + FILL:    four "fill" children in a wrapping row, without and with a minWidth.
// Re-run whenever flowBehavior (layout-native.ts), applyContainer or the wrap docs change.
//
// Runbook: open the Framelink plugin in a scratch file, then `pnpm probe:narrow-frame` and click
// Allow (live-probe.ts names the env that picks the file). It prints PASS/FAIL per check; the
// harness deletes its frames. Safe to re-run.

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
let top = 0;
const place = (spec) => { const at = top; top += 500; return flcm.render({ ...spec, left: -6000, top: at }); };
const sizes = async (frame) => Promise.all(frame.children.map(async (c) => { const m = await flcm.measure(c); return [Math.round(m.width), Math.round(m.height)]; }));
const lines = async (frame) => Promise.all(frame.children.map(async (c) => Math.round((await flcm.measure(c)).y)));
const reads = async (frame) => (await flcm.get(frame)).node;

// A card whose height comes from its content: a hugging column holding one bar of that height.
const card = (h, extra = {}) => ({ type: "FRAME", width: 120, layout: { mode: "column" }, fill: "#E4E4E7",
  children: [{ type: "RECTANGLE", width: 40, height: h, fill: "#6366F1" }], ...extra });
// 300 wide, gap 10: two 120px cards per line, so four cards make two lines.
const wrapRow = (label, height, children, alignItems, width = 300) => ({ type: "FRAME", name: name(label), width, height,
  layout: { mode: "row", wrap: true, gap: 10, ...(alignItems ? { alignItems } : {}) }, children });

// ── WRAP + STRETCH ────────────────────────────────────────────────────────────
// Line 1's tallest content is 100, line 2's is 80. A hugging row sizes each line to its tallest
// child, stretched ones included, so equal-per-line reads 100,100,80,80.
const hugRow = await place(wrapRow("stretch hug", "hug", [card(50), card(100), card(80), card(30)], "stretch"));
check("stretch, hugging row: each line takes its own tallest", (await sizes(hugRow)).map((s) => s[1]), [100, 100, 80, 80]);
check("stretch, hugging row: the read says stretch", (await reads(hugRow)).layout.alignItems, "stretch");
// A fixed-height row sizes its lines WITHOUT its stretched children's content: when every child
// stretches, the lines share the row's height ((400 - 10) / 2), whatever their content.
const fixedRow = await place(wrapRow("stretch fixed", 400, [card(50), card(100), card(80), card(30)], "stretch"));
check("stretch, fixed-height row: the lines share the row's height", (await sizes(fixedRow)).map((s) => s[1]), [195, 195, 195, 195]);
check("stretch, fixed-height row: the read says stretch", (await reads(fixedRow)).layout.alignItems, "stretch");
// An explicit height is the author's word: stretch leaves it alone, as the schema says. In a
// hugging row the others stretch to their line; in a fixed-height row they shrink to the pinned
// sibling, clipping their content.
const pinned = [card(50, { height: 50 }), card(100), card(80), card(30, { height: 30 })];
check("stretch leaves explicit heights alone, hugging row", (await sizes(await place(wrapRow("pinned hug", "hug", pinned, "stretch")))).map((s) => s[1]), [50, 100, 80, 30]);
check("stretch, fixed-height row: the others shrink to the pinned sibling", (await sizes(await place(wrapRow("pinned fixed", 400, pinned, "stretch")))).map((s) => s[1]), [50, 50, 30, 30]);
// Per child: alignSelf "stretch" and height "fill" both take the child's own line's height.
const own = await place(wrapRow("own stretch", "hug", [card(50, { layout: { mode: "column", alignSelf: "stretch" } }), card(100), card(80, { height: "fill" }), card(30)]));
check("alignSelf / height fill stretch to the child's own line", (await sizes(own)).map((s) => s[1]), [100, 100, 80, 30]);
// Editing alignItems onto a live row stretches every child, explicit heights too, as edit's Rules say.
const edited = await place(wrapRow("edit stretch", "hug", [card(50, { height: 50 }), card(100), card(80), card(30)]));
await flcm.edit(edited, { layout: { alignItems: "stretch" } });
check("edit alignItems stretch fills every live child per line", (await sizes(edited)).map((s) => s[1]), [100, 100, 80, 80]);

// ── FLIP ──────────────────────────────────────────────────────────────────────
const flipRow = (label) => place({ type: "FRAME", name: name(label), width: 600, height: 200, layout: { mode: "row", gap: 10 },
  children: [
    { type: "RECTANGLE", width: 200, height: 40, fill: "#A1A1AA" },
    { type: "RECTANGLE", width: "fill", height: 40, fill: "#6366F1" },
    { type: "TEXT", text: "Hug me" },
  ] });
const row = await flipRow("flip row");
const hugText = (await sizes(row))[2];
check("row: fixed, fill, hug", (await sizes(row)).map((s) => s[0]), [200, 600 - 200 - hugText[0] - 20, hugText[0]]);
await flcm.edit(row, { layout: { mode: "column" } });
check("row→column: fixed keeps 200, fill fills the new cross axis, text still hugs", await sizes(row), [[200, 40], [600, 40], hugText]);
check("row→column: the read keeps fill", (await reads(row)).children.map((c) => c.width), [200, "fill", "hug"]);
await flcm.edit(row, { layout: { mode: "row" } });
check("column→row: back where it started", (await sizes(row)).map((s) => s[0]), [200, 600 - 200 - hugText[0] - 20, hugText[0]]);

const column = await place({ type: "FRAME", name: name("flip column"), width: 400, height: 300, layout: { mode: "column", gap: 10 },
  children: [{ type: "RECTANGLE", width: "fill", height: 40 }, { type: "RECTANGLE", width: 100, height: 40 }] });
await flcm.edit(column, { layout: { mode: "row" } });
const colSizes = await sizes(column);
check("column→row: the fill child takes the row's leftover, nothing at ~1px", colSizes, [[290, 40], [100, 40]]);

for (const order of ["parent first", "child first"]) {
  const r = await flipRow("flip editMany " + order);
  const flip = { id: r.id, layout: { mode: "column" } };
  const kid = { id: r.children[1].id, width: "fill" };
  await flcm.editMany(order === "parent first" ? [flip, kid] : [kid, flip]);
  check("editMany flip + fill, " + order + ": the child fills the column", (await sizes(r))[1], [600, 40]);
}
// A wrapping row refuses a direction change unless the same call turns wrap off.
const wrapped = await place(wrapRow("flip wrapped", 400, [card(50), card(100)]));
let refusal = "";
try { await flcm.edit(wrapped, { layout: { mode: "column" } }); } catch (error) { refusal = String(error); }
check("a wrapping row refuses to flip with wrap on", refusal.length > 0, true);
await flcm.edit(wrapped, { layout: { mode: "column", wrap: false } });
check("wrap off in the same call flips", (await reads(wrapped)).layout.mode, "column");

// ── WRAP + FILL ───────────────────────────────────────────────────────────────
// 500 wide, gap 10: with minWidth 200 two fit per line (2×200+10 ≤ 500 < 3×200+20).
const fillKid = { type: "RECTANGLE", width: "fill", height: 40, fill: "#6366F1" };
const bare = await place(wrapRow("wrap fill", "hug", [fillKid, fillKid, fillKid, fillKid], undefined, 500));
check("wrap + fill, no minWidth: one line, four equal shares", { w: (await sizes(bare)).map((s) => s[0]), y: await lines(bare) }, { w: [118, 118, 118, 118], y: [0, 0, 0, 0] });
const bounded = await place(wrapRow("wrap fill min", "hug", [fillKid, fillKid, fillKid, fillKid], undefined, 500));
await flcm.editMany(bounded.children.map((c) => ({ id: c.id, minWidth: 200 })));
check("wrap + fill + minWidth: a 2-up grid", { w: (await sizes(bounded)).map((s) => s[0]), y: await lines(bounded) }, { w: [245, 245, 245, 245], y: [0, 0, 50, 50] });
await flcm.edit(bounded, { width: 300 });
check("narrowed below two minWidths: one per line at full width", (await sizes(bounded)).map((s) => s[0]), [300, 300, 300, 300]);
// A fill child among fixed siblings never closes its line: it shrinks to what the line leaves once
// the fixed cards that fit are on it (300 - 2×120 - 2×10 = 40), and only the card that can't fit wraps.
const mixed = await place(wrapRow("wrap mixed fill", "hug", [{ ...card(40), width: 120 }, fillKid, { ...card(40), width: 120 }, { ...card(40), width: 120 }]));
check("wrap + fill among fixed siblings: the fill shrinks to the line's leftover", { w: (await sizes(mixed)).map((s) => s[0]), y: await lines(mixed) }, { w: [120, 40, 120, 120], y: [0, 0, 0, 50] });
// Fixed-width text keeps its width when its row narrows; "fill" text rewraps.
const texts = await place({ type: "FRAME", name: name("text narrowing"), width: 600, layout: { mode: "row", gap: 10 },
  children: [{ type: "TEXT", text: "A fixed caption that wraps", width: 200 }, { type: "TEXT", text: "A filling caption that wraps", width: "fill" }] });
await flcm.edit(texts, { width: 250 });
check("narrowed: fixed text keeps 200, fill text takes the rest", (await sizes(texts)).map((s) => s[0]), [200, 40]);
return { checks };
`;

// NARROWING: the docs passage's two moves, each in a run of its own because the overflow warning
// reaches only the run's summary. A row of fixed cards narrowed past them squeezes the fill sibling
// to 1px and overflows; three cards across become a 2-up grid with the passage's own editMany.
const narrowingCode = ({ nodeName }: LiveProbe) => `
const card = { type: "RECTANGLE", width: 250, height: 40, fill: "#A1A1AA" };
const squeezed = await flcm.render({ type: "FRAME", name: ${JSON.stringify(nodeName("squeezed"))}, left: -6000, top: -600, width: 600, height: 60,
  layout: { mode: "row", gap: 10 }, children: [card, { type: "RECTANGLE", width: "fill", height: 40 }, card] });
await flcm.edit(squeezed, { width: 300 });
const cards = { type: "FRAME", name: ${JSON.stringify(nodeName("cards"))}, left: -5000, top: -600, width: 600,
  layout: { mode: "row", gap: 12 }, children: [card, card, card].map(c => ({ ...c, width: 192 })) };
const row = await flcm.render(cards);
// sample: N across → a wrapping grid
await flcm.editMany([
  { id: row.id, width: 340, layout: { wrap: true, gap: 12 } },
  ...row.children.map((card) => ({ id: card.id, width: "fill", minWidth: 148 })),
]);
const sizes = await Promise.all(row.children.map(async (c) => { const m = await flcm.measure(c); return [Math.round(m.width), Math.round(m.y)]; }));
return { fill: Math.round((await flcm.measure(squeezed.children[1])).width), sizes };
`;

void defineLiveProbe({
  name: "narrow-frame",
  banner:
    "Framelink probe: responsive layouts in narrower frames (fig-170). Open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    const narrowing = await probe.execute(narrowingCode(probe));
    if (narrowing.errors) probe.fail(`the narrowing run errored:\n${narrowing.errors}`);
    const { fill, sizes } = narrowing.result as { fill: number; sizes: number[][] };
    const outcome = (name: string, actual: unknown, expected: unknown): ProbeCheck => ({
      name,
      actual,
      expected,
      pass: JSON.stringify(actual) === JSON.stringify(expected),
    });
    checks.push(
      outcome("narrowed past its fixed children, the fill sibling shrinks to 1px", fill, 1),
      outcome(
        "the run summary reports the overflow",
        narrowing.console.some((line) => line.includes("overflows")),
        true,
      ),
      outcome("three across become a 2-up grid", sizes, [
        [164, 0],
        [164, 0],
        [340, 52],
      ]),
    );
    reportProbeChecks(probe, checks, 25);
    return "every narrower-frame check held in live Figma.";
  },
});
