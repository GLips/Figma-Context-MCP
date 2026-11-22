/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for AGENT-DX-NOTES-component-surgery §6 — `constraints: "stretch"` resizing the node the
// author just sized. A standing runbook: re-run it whenever attachBuiltChild / buildFrame change
// the order in which a child is constrained and its parent is sized, because no mock can settle
// what Figma really does when a constrained child's parent grows.
//
// What it asks: author a 200×100 absolute child inside a 200×100 frame, four ways (stretch constraints
// or not, padding 8 or not), and measure the child. The authored size is the expected size in ALL
// FOUR — a constraint says how a child reflows when the parent's box changes LATER; it is never
// part of the size the child is created at. Before the fix the stretch cases came back 300 wide
// (and 84 tall under padding), because the STRETCH mark was written while the frame was still at
// its provisional creation size and Figma then reflowed the child by the frame's growth.
//
// Runbook (minutes, not a rebuild):
//   1. Only when plugin/src/code.ts or the plugin shell changed: `pnpm build:plugin` in the checkout
//      under test, then close and reopen the plugin. The preamble is built from source and shipped
//      with each run, so a preamble-side fix needs neither.
//   2. Open the Framelink plugin in any (scratch) file.
//   3. pnpm probe:constraints-stretch        (this script)
//   4. When the plugin asks, click Allow (live-probe.ts names the env that picks the file).
// The probe renders four small frames, measures, and prints PASS/FAIL per case; the harness deletes
// the frames. Safe to re-run.

import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

const EXPECTED = { width: 200, height: 100 };
const CASES = [
  { name: "no constraints, no padding", constraints: null, padding: null },
  {
    name: "constraints stretch/stretch",
    constraints: { x: "stretch", y: "stretch" },
    padding: null,
  },
  { name: "no constraints, padding 8", constraints: null, padding: 8 },
  {
    name: "constraints stretch + padding 8",
    constraints: { x: "stretch", y: "stretch" },
    padding: 8,
  },
];

const probeCode = ({ nodeName }: LiveProbe) => `
const cases = ${JSON.stringify(CASES)};
const out = [];
for (let i = 0; i < cases.length; i++) {
  const c = cases[i];
  const spec = {
    type: "FRAME",
    name: ${JSON.stringify(nodeName(""))} + c.name,
    width: 200,
    height: 100,
    left: 0,
    top: i * 160,
    children: [{
      type: "RECTANGLE",
      key: "child",
      width: 200,
      height: 100,
      position: "absolute",
      left: 0,
      top: 0,
      fill: "#cccccc",
      ...(c.constraints ? { constraints: c.constraints } : {}),
    }],
  };
  if (c.padding !== null) spec.layout = { mode: "column", padding: c.padding };
  const built = await flcm.render(spec);
  const child = built.children[0];
  out.push({ name: c.name, box: await flcm.measure(child.id) });
}
return out;
`;

void defineLiveProbe({
  name: "constraints-stretch",
  banner:
    'Framelink probe: does `constraints: "stretch"` resize an authored absolute child? Open the plugin in a scratch file and allow this project when it asks.',
  async run(probe) {
    const results = await probe.evaluate<
      { name: string; box: { width: number; height: number } }[]
    >(probeCode(probe));
    if (results.length !== CASES.length)
      probe.fail(`expected ${CASES.length} measurements, got ${JSON.stringify(results)}`);
    let failures = 0;
    console.log(
      `\nauthored 200×100 absolute child inside a 200×100 frame — expected ${EXPECTED.width}×${EXPECTED.height} in every case\n`,
    );
    for (const { name, box } of results) {
      const ok = box.width === EXPECTED.width && box.height === EXPECTED.height;
      if (!ok) failures++;
      console.log(`  ${ok ? "PASS" : "FAIL"}  ${name.padEnd(24)} got ${box.width}×${box.height}`);
    }
    if (failures)
      probe.fail(
        `${failures} of ${CASES.length} cases came back at a size the author never wrote (§6).`,
      );
    return "a constraint no longer changes the size a child is authored at.";
  },
});
