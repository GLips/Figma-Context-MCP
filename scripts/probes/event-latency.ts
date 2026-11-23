/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE: how late Figma delivers a page's nodechange events for the plugin's own writes, raw and
// flcm, against task boundaries (setTimeout(0)) and wall time. A read's change window
// (preamble/read-changes.ts) depends on it: an event for a write made before the read must not
// land inside the read's window.
//   FRAMELINK_STATE_DIR=<dir> PROBE_PAGE=Website pnpm tsx scripts/probes/event-latency.ts

import { defineLiveProbe } from "./live-probe.js";

const PAGE = process.env.PROBE_PAGE ?? "Website";

void defineLiveProbe({
  name: "event-latency",
  banner: "When Figma delivers nodechange events for the plugin's own writes.",
  async run(probe) {
    for (const [label, write] of [
      [
        "raw create",
        `const n = figma.createRectangle(); n.name = ${JSON.stringify(probe.nodeName("rect"))}; page.appendChild(n); return n.id;`,
      ],
      [
        "raw rename",
        `const n = page.children.find((c) => c.name === ${JSON.stringify(probe.nodeName("rect"))}); n.name = ${JSON.stringify(probe.nodeName("rect"))}; n.x += 1; return n.id;`,
      ],
      [
        "flcm edit",
        `const n = page.children.find((c) => c.name === ${JSON.stringify(probe.nodeName("rect"))}); await flcm.edit(n.id, { width: 77 }); return n.id;`,
      ],
      [
        "raw create 6000",
        `const f = figma.createFrame(); f.name = ${JSON.stringify(probe.nodeName("frame"))}; page.appendChild(f); for (let i = 0; i < 6000; i++) f.appendChild(figma.createRectangle()); return f.id;`,
      ],
    ] as const) {
      for (const pacing of ["tick", "busy"] as const) {
        const result = await probe.evaluate<unknown>(`
const page = figma.root.children.find((p) => p.name === ${JSON.stringify(PAGE)});
await figma.setCurrentPageAsync(page);
const seen = [];
const started = Date.now();
let ticks = 0;
const listener = (event) => seen.push({ at: Date.now() - started, ticks, n: event.nodeChanges.length, types: [...new Set(event.nodeChanges.map((c) => c.type + ":" + c.origin))] });
page.on("nodechange", listener);
const id = await (async () => { ${write} })();
const wroteAt = Date.now() - started;
// "tick": chained setTimeout(0) for 2 s. "busy": 50 ms of work between each setTimeout(0), as a read does.
const deadline = Date.now() + 1500;
while (Date.now() < deadline) {
  if (${pacing === "busy"}) { const until = Date.now() + 50; while (Date.now() < until) {} }
  await new Promise((r) => setTimeout(r, 0));
  ticks++;
}
page.off("nodechange", listener);
return { id, wroteAt, ticksWaited: ticks, seen };`);
        probe.log(`${label} / ${pacing}: ${JSON.stringify(result)}`);
      }
    }
    return "latencies above";
  },
});
