/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for fig-183 — what Figma itself does to sizing when a frame's layoutMode changes, and
// whether flcm then keeps the sizing the author wrote. Two halves:
//   NATIVE: raw `figma.*` writes, no flcm — does Figma re-aim grow/stretch and primary/counter on a
//           row↔column flip, what a free-form frame gaining a direction hugs, what a filled child
//           keeps when its parent leaves auto-layout. These facts are what the mock must copy.
//   FLCM:   each row of fig-183's done-when table, through flcm.render + flcm.edit + flcm.get.
// Re-run whenever applyContainer, a clearChildren, or the mock's layoutMode setter changes.
//
// Runbook: open the Framelink plugin in a scratch file, then `pnpm probe:layout-flip` and click
// Allow (live-probe.ts names the env that picks the file; PROBE_PAGE a page id to draw on).
// It prints both halves as JSON; the harness deletes its frames. Safe to re-run.

import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

// PROBE_PAGE puts every probe frame on that page (by id) instead of the current one.
const PROBE_PAGE = JSON.stringify(process.env.PROBE_PAGE ?? null);

const native = ({ nodeName }: LiveProbe) => `
const page = ${PROBE_PAGE} ? await figma.getNodeByIdAsync(${PROBE_PAGE}) : figma.currentPage;
if (page.loadAsync) await page.loadAsync();
const made = [];
function mk(mode, w, h) { const f = figma.createFrame(); f.name = ${JSON.stringify(nodeName("native"))}; page.appendChild(f); made.push(f); f.x = -5000; f.y = made.length * 400; f.resize(w, h); if (mode) f.layoutMode = mode; return f; }
function rect(f, w, h) { const r = figma.createRectangle(); r.resize(w, h); f.appendChild(r); return r; }
function fixed(f) { f.primaryAxisSizingMode = "FIXED"; f.counterAxisSizingMode = "FIXED"; }
const S = n => ({ w: n.width, h: n.height, lm: n.layoutMode, pM: n.primaryAxisSizingMode, cM: n.counterAxisSizingMode, sH: n.layoutSizingHorizontal, sV: n.layoutSizingVertical, grow: n.layoutGrow, align: n.layoutAlign, x: n.x, y: n.y });
const out = {};
function c(name, fn) { try { fn(); } catch (e) { out[name + "!"] = String(e && e.message || e); } }
c("freshFree", () => { const f = mk(null, 300, 200); out.freshFree = S(f); const r = rect(f, 40, 40); f.layoutMode = "HORIZONTAL"; out.freeToRow = { f: S(f), r: S(r) }; });
c("freeToCol", () => { const f = mk(null, 300, 200); rect(f, 40, 40); f.layoutMode = "VERTICAL"; out.freeToCol = S(f); });
c("freeToGrid", () => { const f = mk(null, 300, 200); rect(f, 40, 40); f.layoutMode = "GRID"; out.freeToGrid = S(f); });
c("rowNoneRow", () => { const f = mk("HORIZONTAL", 300, 200); rect(f, 40, 40); f.layoutMode = "NONE"; f.resize(300, 200); f.layoutMode = "HORIZONTAL"; out.rowNoneRow = S(f); });
c("rowGrowBefore", () => { const f = mk("HORIZONTAL", 300, 100); fixed(f); const r = rect(f, 100, 40); r.layoutGrow = 1; out.rowGrowBefore = S(r); f.layoutMode = "VERTICAL"; out.rowGrowToCol = { f: S(f), r: S(r) }; });
c("rowStretchBefore", () => { const f = mk("HORIZONTAL", 300, 100); fixed(f); const r = rect(f, 100, 40); r.layoutAlign = "STRETCH"; out.rowStretchBefore = S(r); f.layoutMode = "VERTICAL"; out.rowStretchToCol = { f: S(f), r: S(r) }; });
c("rowHugBefore", () => { const f = mk("HORIZONTAL", 300, 200); rect(f, 40, 40); f.primaryAxisSizingMode = "AUTO"; f.counterAxisSizingMode = "FIXED"; out.rowHugBefore = S(f); f.layoutMode = "VERTICAL"; out.rowHugToCol = S(f); });
c("rowGrowToGrid", () => { const f = mk("HORIZONTAL", 300, 100); fixed(f); const r = rect(f, 100, 40); r.layoutGrow = 1; r.layoutAlign = "STRETCH"; f.layoutMode = "GRID"; out.rowGrowToGrid = { f: S(f), r: S(r) }; });
c("rowHugToGrid", () => { const f = mk("HORIZONTAL", 300, 200); rect(f, 40, 40); f.primaryAxisSizingMode = "AUTO"; f.counterAxisSizingMode = "FIXED"; f.layoutMode = "GRID"; out.rowHugToGrid = S(f); });
c("gridFillBefore", () => { const f = mk("GRID", 300, 100); const r = rect(f, 100, 40); r.layoutSizingHorizontal = "FILL"; out.gridFillBefore = S(r); f.layoutMode = "HORIZONTAL"; out.gridFillToRow = { f: S(f), r: S(r) }; });
c("gridHugBefore", () => { const f = mk("GRID", 300, 100); rect(f, 100, 40); f.gridColumnSizes[0].type = "HUG"; f.layoutSizingHorizontal = "HUG"; out.gridHugBefore = S(f); f.layoutMode = "VERTICAL"; out.gridHugToCol = S(f); });
c("rowGrowToNoneBefore", () => { const f = mk("HORIZONTAL", 300, 100); fixed(f); f.paddingLeft = 10; const r = rect(f, 100, 40); r.layoutGrow = 1; r.layoutAlign = "STRETCH"; out.rowGrowToNoneBefore = S(r); f.layoutMode = "NONE"; out.rowGrowToNone = { f: S(f), r: S(r) }; f.resize(500, 300); out.noneAfterResize = S(r); f.layoutMode = "HORIZONTAL"; out.noneBackToRow = { f: S(f), r: S(r) }; });
c("gridFillToNone", () => { const f = mk("GRID", 300, 100); const r = rect(f, 100, 40); r.layoutSizingHorizontal = "FILL"; f.layoutMode = "NONE"; out.gridFillToNone = { f: S(f), r: S(r) }; });
c("rowHugToNoneBefore", () => { const f = mk("HORIZONTAL", 300, 100); rect(f, 40, 40); f.primaryAxisSizingMode = "AUTO"; f.counterAxisSizingMode = "AUTO"; out.rowHugToNoneBefore = S(f); f.layoutMode = "NONE"; out.rowHugToNone = S(f); });
return out;`;

const flcm = ({ nodeName }: LiveProbe) => `
const roots = [];
const place = spec => ${PROBE_PAGE} ? flcm.append(${PROBE_PAGE}, spec) : flcm.render(spec);
const out = {};
const grid = { mode: "grid", gridTemplateColumns: "1fr" };
async function node(id) { return figma.getNodeByIdAsync(id); }
const S = n => ({ w: n.width, h: n.height, sH: n.layoutSizingHorizontal, sV: n.layoutSizingVertical, grow: n.layoutGrow, align: n.layoutAlign, x: n.x, y: n.y });
async function fillRow(name, flips) {
  const row = await place({ type: "FRAME", name: ${JSON.stringify(nodeName(""))} + name, left: -5000, top: roots.length * 300, width: 300, height: 100, layout: { mode: "row", padding: 10 },
    children: [{ type: "RECTANGLE", key: "kid", width: "fill", height: 40 }, { type: "RECTANGLE", width: 40, height: "fill" }] });
  roots.push(row.id);
  const steps = [];
  for (const mode of flips) {
    await flcm.edit(row.id, { layout: mode === "grid" ? grid : { mode } });
    const f = await node(row.id);
    steps.push({ mode, frame: S(f), kids: f.children.map(S), read: (await flcm.get(row.id)).node });
  }
  out[name] = steps;
}
async function ownRow(name, spec, flips) {
  const built = await place({ type: "FRAME", name: ${JSON.stringify(nodeName(""))} + name, left: -5000, top: roots.length * 300, children: [{ type: "RECTANGLE", width: 40, height: 40 }], ...spec });
  roots.push(built.id);
  const steps = [];
  for (const mode of flips) {
    await flcm.edit(built.id, { layout: mode === "grid" ? { mode, gridTemplateColumns: "auto" } : { mode } });
    steps.push({ mode, frame: S(await node(built.id)) });
  }
  out[name] = steps;
}
await fillRow("child fill row→column→grid→row", ["column", "grid", "row"]);
await fillRow("child fill row→none→row", ["none", "row"]);
await ownRow("hug width row→column→grid→row→none", { width: "hug", height: 200, layout: { mode: "row" } }, ["column", "grid", "row", "none"]);
await ownRow("free 300×200→row", { width: 300, height: 200 }, ["row"]);
await ownRow("free 300×200→grid", { width: 300, height: 200 }, ["grid"]);
return out;`;

void defineLiveProbe({
  name: "layout-flip",
  banner:
    "Framelink probe: layout-mode flips (fig-183). Open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    for (const [half, code] of [
      ["NATIVE", native(probe)],
      ["FLCM", flcm(probe)],
    ]) {
      const result = await probe.evaluate<unknown>(code);
      console.log(`\n=== ${half} ===\n` + JSON.stringify(result, null, 1));
    }
    return "both halves printed above; compare them with fig-183's table.";
  },
});
