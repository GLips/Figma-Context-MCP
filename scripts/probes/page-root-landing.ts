/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for fig-177: where new and copied page roots land on a live page. Unplaced renders
// line up right of everything already there, a clone of a top-level frame lands beside the
// content instead of on its original, a render onto an empty page stays at the origin, and an
// authored overlapping `left`/`top` is kept with a console note.
//
// Runbook: open the Framelink plugin in a scratch file, then `pnpm probe:page-root-landing` and
// click Allow. PROBE_PAGE names a page id to draw on (a busy one shows the most); the probe
// switches to it and back. It makes and removes one empty page of its own.

import { defineLiveProbe, reportProbeChecks, type LiveProbe } from "./live-probe.js";

const PROBE_PAGE = JSON.stringify(process.env.PROBE_PAGE ?? null);

const code = ({ nodeName }: LiveProbe) => `
const checks = [];
const check = (name, actual, expected) =>
  checks.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) });
const start = (await flcm.page.current()).page.id;
const target = ${PROBE_PAGE} ?? start;
const box = async (id) => { const n = await figma.getNodeByIdAsync(id); const b = n.absoluteBoundingBox; return { x: b.x, y: b.y, w: b.width, h: b.height }; };
const area = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
// What a root covers by the 5% rule, among the visible siblings on its page.
const covered = async (id) => {
  const n = await figma.getNodeByIdAsync(id), b = await box(id);
  return n.parent.children.filter(s => s.id !== id && s.visible && s.absoluteBoundingBox)
    .filter(s => { const o = s.absoluteBoundingBox; return area(b, { x: o.x, y: o.y, w: o.width, h: o.height }) / (b.w * b.h) >= 0.05; })
    .map(s => s.name);
};
const frame = (label, extra) => ({ type: "FRAME", name: ${JSON.stringify(nodeName(""))} + label, width: 440, height: 900, fill: "#E8EEF8", ...extra });
let empty;
try {
  await flcm.page.use(target);
  const v1 = await flcm.render(frame("V1"));
  const v2 = await flcm.render(frame("V2"));
  const v3 = await flcm.render(frame("V3"));
  const [b1, b2, b3] = [await box(v1.id), await box(v2.id), await box(v3.id)];
  check("V1 covers nothing", await covered(v1.id), []);
  check("V2 covers nothing", await covered(v2.id), []);
  check("V3 covers nothing", await covered(v3.id), []);
  check("V3 sits a gutter right of V2, same y", [b3.x - (b2.x + b2.w), b3.y], [100, b2.y]);
  check("the unplaced renders echo no left/top", [v1.left, v1.top, v3.left], [undefined, undefined, undefined]);

  const copy = await flcm.clone(v1.id);
  const bc = await box(copy.id);
  check("the clone covers nothing, V1 included", await covered(copy.id), []);
  check("the clone sits a gutter right of V3", bc.x - (b3.x + b3.w), 100);

  const over = await flcm.render(frame("overlap", { left: b1.x + 220, top: b1.y }));
  const bo = await box(over.id);
  check("an authored overlapping spot is kept", [bo.x, bo.y], [b1.x + 220, b1.y]);

  const made = await flcm.page.new(${JSON.stringify(nodeName("empty page"))});
  empty = made.created.id;
  await flcm.page.use(empty);
  const alone = await flcm.render(frame("alone"));
  const ba = await box(alone.id);
  check("a render onto an empty page stays at the origin", [ba.x, ba.y], [0, 0]);
} finally {
  await flcm.page.use(start);
  if (empty) (await figma.getNodeByIdAsync(empty)).remove();
}
return checks;`;

void defineLiveProbe({
  name: "page-root-landing",
  banner:
    "Framelink probe: page-root landing (fig-177). Open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const result = await probe.execute(code(probe));
    if (result.errors) probe.fail(result.errors);
    reportProbeChecks(probe, result.result as never, 9);
    const notes = result.console.filter((line) => line.includes("landed on top of"));
    for (const line of result.console) console.log("console: " + line);
    if (notes.length !== 1 || !notes[0]!.startsWith("[log] flcm.render:"))
      probe.fail(`expected one flcm.render overlap note, got ${JSON.stringify(notes)}`);
    return "unplaced roots and copies land clear; the authored overlap is kept and noted once.";
  },
});
