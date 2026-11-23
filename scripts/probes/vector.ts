/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live VECTOR authoring probe. Run `pnpm probe:vector`, open Framelink in a scratch Figma file,
// then confirm the pairing code and Allow (live-probe.ts names the env that picks the file).
// The preamble is built from this checkout, so preamble changes need no plugin re-import.
//
// It verifies the two vector forms against live Figma: that a `d` path takes its geometry's bounding
// box (and that `width`/`height` beside it are ignored with a warning, while `scale` multiplies it),
// and that an `svg` import is a canvas whose art both themes through fill/stroke and SCALES when the
// frame is resized. The mock can only assert what we told it; these are the facts Figma owns.
//
// It also OBSERVES what raw figma.createNodeFromSvg leaves on the vectors it parses. The plugin
// typings say nothing about this (the whole entry is `createNodeFromSvg(svg: string): FrameNode`),
// so flcm sets SCALE itself — the observation records whether that is belt-and-braces or load-bearing.

import {
  defineLiveProbe,
  reportProbeChecks,
  type LiveProbe,
  type ProbeCheck,
} from "./live-probe.js";

const probeCode = ({ nodeName }: LiveProbe) => `
const name = (label) => ${JSON.stringify(nodeName(""))} + label;
const checks = [];
const observations = [];
function check(name, actual, expected) {
  checks.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) });
}
// A chevron whose own coordinates span 6 wide by 12 tall — the canonical "icon on a 24 grid" path.
const CHEVRON = "M15 18 L9 12 L15 6";
const MARKUP = '<svg viewBox="0 0 24 24" width="24" height="24"><g><path d="' + CHEVRON + '" fill="none" stroke="#0B1020" stroke-width="2"/></g></svg>';
const artOf = (node) => node.type === "VECTOR" ? [node] : (node.children || []).flatMap(artOf);
// --- OBSERVATION: what does Figma's own importer leave on the parsed vectors?
const raw = figma.createNodeFromSvg(MARKUP);
raw.name = name("raw svg import");
figma.currentPage.appendChild(raw);
observations.push({
  name: "raw createNodeFromSvg descendant constraints (before flcm touches them)",
  // A GROUP has no constraints and Figma's getter throws rather than returning undefined; capture that
  // as a fact of its own instead of letting the observation kill the checks.
  value: (raw.children || []).flatMap(function walk(n) {
    let constraints; try { constraints = n.constraints; } catch (error) { constraints = "throws: " + String(error); }
    return [[n.type, constraints]].concat((n.children || []).flatMap(walk));
  }),
});

// --- The path form is bare geometry.
const bare = await flcm.render({ type: "VECTOR", name: name("path probe"), d: CHEVRON, stroke: "#0B1020", strokeWidth: 2, left: 0, top: 100 });
const bareBox = await flcm.measure(bare);
check("a path's box is its geometry's bounding box", [Math.round(bareBox.width), Math.round(bareBox.height)], [6, 12]);

// width/height are the canvas instinct — ignored, with a warning the driver checks in the reply.
const sized = await flcm.render({ type: "VECTOR", name: name("ignored size probe"), d: CHEVRON, stroke: "#0B1020", width: 24, height: 24, left: 40, top: 100 });
const sizedBox = await flcm.measure(sized);
check("width/height beside d leave the natural box", [Math.round(sizedBox.width), Math.round(sizedBox.height)], [6, 12]);

const scaled = await flcm.render({ type: "VECTOR", name: name("scale probe"), d: CHEVRON, stroke: "#0B1020", scale: 3, left: 80, top: 100 });
const scaledBox = await flcm.measure(scaled);
check("scale multiplies the natural box uniformly", [Math.round(scaledBox.width), Math.round(scaledBox.height)], [18, 36]);

// --- The svg form is a canvas of themeable art.
const icon = await flcm.render({ type: "VECTOR", name: name("svg probe"), svg: MARKUP, fill: "#FF0000", width: 24, height: 24, left: 140, top: 100 });
const native = await figma.getNodeByIdAsync(icon.id);
check("an svg import renders a FRAME sized like a canvas", [native.type, Math.round(native.width), Math.round(native.height)], ["FRAME", 24, 24]);
// Live Figma turns <g> into a GROUP, which has no constraints at all; only constraint-bearing
// descendants are asked, and there must be at least one.
const constrained = (native.children || []).flatMap(function walk(n) { return ("constraints" in n ? [n.constraints.horizontal + "/" + n.constraints.vertical] : []).concat((n.children || []).flatMap(walk)); });
check("flcm sets SCALE on every constraint-bearing descendant of the import", [constrained.length > 0, constrained.every(c => c === "SCALE/SCALE")], [true, true]);
check("fill beside svg repaints the vectors inside",
  artOf(native).map(v => v.fills.length && v.fills[0].type === "SOLID" ? [Math.round(v.fills[0].color.r * 255), Math.round(v.fills[0].color.g * 255), Math.round(v.fills[0].color.b * 255)] : v.fills),
  artOf(native).map(() => [255, 0, 0]));

// The payoff of the SCALE constraints: resizing the canvas has to scale the drawing, not strand it.
const artBefore = artOf(native).map(v => Math.round(v.width));
await flcm.edit(icon, { width: 48, height: 48 });
const artAfter = artOf(native).map(v => Math.round(v.width));
check("resizing the import scales the art (not a 24px glyph in a 48px box)", artAfter, artBefore.map(w => w * 2));

const cleared = await flcm.render({ type: "VECTOR", name: name("svg stroke-none probe"), svg: MARKUP, stroke: "none", left: 200, top: 100 });
const clearedNative = await figma.getNodeByIdAsync(cleared.id);
check('stroke "none" beside svg clears the markup\\'s strokes', artOf(clearedNative).map(v => v.strokes.length), artOf(clearedNative).map(() => 0));

return { checks, observations };
`;

void defineLiveProbe({
  name: "vector",
  banner:
    "Framelink VECTOR probe: open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const reply = await probe.execute(probeCode(probe));
    if (reply.errors) probe.fail(`the probe script errored in the sandbox:\n${reply.errors}`);
    const { checks, observations } = reply.result as {
      checks: ProbeCheck[];
      observations: { name: string; value: unknown }[];
    };
    for (const observation of observations)
      console.log(`OBSERVED ${observation.name}: ${JSON.stringify(observation.value)}`);
    // The ignored width/height must SAY so: a silent drop is the failure mode this word set replaced.
    const warned = reply.console.some((line) => line.includes("bare geometry"));
    reportProbeChecks(
      probe,
      [
        ...checks,
        {
          name: "width/height beside d warns",
          actual: reply.console,
          expected: "a line naming bare geometry",
          pass: warned,
        },
      ],
      9,
    );
    return "every VECTOR check held in live Figma.";
  },
});
