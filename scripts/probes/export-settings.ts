/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for fig-77: the `exportSettings` word against live Figma. Does Figma take the presets
// flcm writes (no platform fields, no constraint on an SVG or PDF), what does it fill in, does a read
// print them back in the authored shape, and does pasting that read back change nothing? It also
// asks whether Figma takes a scale above the panel's 4× and below 1×, which the compiler doesn't bound.
// Re-run whenever export-settings.ts or core's export-settings.ts change.
//
// Runbook: open the Framelink plugin in a scratch file, then `pnpm probe:export-settings` and click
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
const place = (spec) => { const at = top; top += 300; return flcm.render({ ...spec, left: -6000, top: at }); };
const raw = async (handle) => (await figma.getNodeByIdAsync(handle.id)).exportSettings;
const cut = (settings) => settings.map((s) => ({ format: s.format, constraint: s.constraint, suffix: s.suffix }));
const reads = async (handle) => (await flcm.get(handle)).node.exportSettings;

const presets = [{ format: "png" }, { format: "png", scale: 2, suffix: "@2x" }, { format: "jpg", width: 320 }, { format: "svg" }, { format: "pdf", suffix: "-print" }];
const frame = await place({ type: "FRAME", name: name("frame"), width: 200, height: 100, fill: "#6366F1", exportSettings: presets });
check("Figma holds what was written, a 1x raster stated whole", cut(await raw(frame)), [
  { format: "PNG", constraint: { type: "SCALE", value: 1 }, suffix: "" },
  { format: "PNG", constraint: { type: "SCALE", value: 2 }, suffix: "@2x" },
  { format: "JPG", constraint: { type: "WIDTH", value: 320 }, suffix: "" },
  { format: "SVG", suffix: "" },
  { format: "PDF", suffix: "-print" },
]);
// A measurement, not a check: the options flcm never writes, as Figma defaults them.
const filled = (await raw(frame)).map(({ format, constraint, suffix, ...rest }) => rest);
check("a read prints the authored presets", await reads(frame), presets);
await flcm.edit(frame, { exportSettings: await reads(frame) });
check("pasting the read back changes nothing", await reads(frame), presets);
await flcm.edit(frame, { exportSettings: [] });
check("[] clears every preset", (await raw(frame)).length, 0);

const text = await place({ type: "TEXT", name: name("text"), text: "Export me", exportSettings: [{ format: "png", height: 64 }] });
check("a TEXT takes a height-sized preset", await reads(text), [{ format: "png", height: 64 }]);

const accepts = async (scale) => {
  try { await place({ type: "RECTANGLE", name: name("scale " + scale), width: 10, height: 10, exportSettings: [{ format: "png", scale }] }); return "accepted"; }
  catch (error) { return String(error.message ?? error).slice(0, 160); }
};
check("Figma takes a 0.5x preset", await accepts(0.5), "accepted");
check("Figma takes a 5x preset, above the panel's 4x", await accepts(5), "accepted");
return { checks, filled };
`;

await defineLiveProbe({
  name: "export-settings",
  banner:
    "Framelink probe: exportSettings against live Figma (fig-77). Open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks, filled } = await probe.evaluate<{ checks: ProbeCheck[]; filled: unknown }>(
      probeCode(probe),
    );
    probe.log(`the platform options Figma filled in: ${JSON.stringify(filled)}`);
    reportProbeChecks(probe, checks, 7);
    return "every exportSettings check held in live Figma.";
  },
});
