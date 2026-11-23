/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live probe of the effects bag and lineHeight through the CSS-value codecs. Run
// `pnpm probe:css-effects-lengths`, open Framelink in a scratch Figma file, then Allow.
// The question: does what flcm writes land as the native effect or line height the codec means,
// and does a read pasted onto a fresh node print the same bag and land the same native values?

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
const read = async (target) => (await flcm.get(target)).node;
const effectTypes = async (target) => (await live(target)).effects.map((e) => e.type);

// 1. glass {} lands a native GLASS pane with the documented defaults, and its read pastes back.
const pane = await flcm.render({ type: "FRAME", name: name("glass"), width: 200, height: 120, effects: { glass: {} } });
const glass = (await live(pane)).effects[0];
check("glass {} lands GLASS", glass.type, "GLASS");
// Figma stores these as float32, so compare at 4 places.
check("glass defaults", [glass.lightIntensity, glass.lightAngle, glass.refraction, glass.depth, glass.dispersion, glass.radius].map((n) => Math.round(n * 1e4) / 1e4),
  [0.5, 130, 0.25, 12, 0.08, 4]);
const paneRead = (await read(pane)).effects;
const paneCopy = await flcm.render({ type: "FRAME", name: name("glass copy"), left: 220, width: 200, height: 120, effects: paneRead });
check("glass read pastes back", (await read(paneCopy)).effects, paneRead);

// 2. A partial duotone noise: the omitted fields take their defaults, and the read pastes back.
const grain = await flcm.render({ type: "FRAME", name: name("noise"), top: 140, width: 200, height: 120,
  effects: { noise: { type: "duotone", density: 0.5 } } });
const noise = (await live(grain)).effects[0];
check("noise lands NOISE duotone", [noise.type, noise.noiseType], ["NOISE", "DUOTONE"]);
check("noise keeps density, defaults size", [noise.density, noise.noiseSize], [0.5, 1]);
const grainRead = (await read(grain)).effects;
const grainCopy = await flcm.render({ type: "FRAME", name: name("noise copy"), top: 140, left: 220, width: 200, height: 120, effects: grainRead });
check("noise read pastes back", (await read(grainCopy)).effects, grainRead);

// 3. A boxShadow with a drop and an inset shadow: native radius = CSS blur, spread kept, and paste-back.
const shadow = "0px 4px 12px 2px rgba(0, 0, 0, 0.25), inset 0px 1px 0px #FFFFFF";
const card = await flcm.render({ type: "FRAME", name: name("shadows"), top: 280, width: 200, height: 120, effects: { boxShadow: shadow } });
const natives = (await live(card)).effects;
const drop = natives.find((e) => e.type === "DROP_SHADOW");
check("boxShadow lands both shadows", (await effectTypes(card)).sort(), ["DROP_SHADOW", "INNER_SHADOW"]);
check("drop shadow geometry", [drop.offset.x, drop.offset.y, drop.radius, drop.spread], [0, 4, 12, 2]);
const cardRead = (await read(card)).effects;
check("boxShadow reads back as written", cardRead.boxShadow, shadow);
const cardCopy = await flcm.render({ type: "FRAME", name: name("shadows copy"), top: 280, left: 220, width: 200, height: 120, effects: cardRead });
check("boxShadow paste-back reads the same", (await read(cardCopy)).effects, cardRead);

// 4. lineHeight "1.5" is a CSS multiplier (Figma PERCENT 150); a JS number is px.
const para = await flcm.render({ type: "TEXT", name: name("line height multiplier"), top: 420, text: "Line height", textStyle: { fontSize: 16, lineHeight: "1.5" } });
check("lineHeight '1.5' lands PERCENT 150", (await live(para)).lineHeight, { unit: "PERCENT", value: 150 });
const paraRead = (await read(para)).textStyle.lineHeight;
check("lineHeight reads back '1.5'", paraRead, "1.5");
const paraCopy = await flcm.render({ type: "TEXT", name: name("line height copy"), top: 420, left: 220, text: "Line height", textStyle: { fontSize: 16, lineHeight: paraRead } });
check("lineHeight paste-back lands the same", (await live(paraCopy)).lineHeight, { unit: "PERCENT", value: 150 });
const px = await flcm.render({ type: "TEXT", name: name("line height px"), top: 480, text: "Line height", textStyle: { fontSize: 16, lineHeight: 24 } });
check("lineHeight 24 lands PIXELS 24", (await live(px)).lineHeight, { unit: "PIXELS", value: 24 });
check("lineHeight 24 reads back 24px", (await read(px)).textStyle.lineHeight, "24px");
return { checks };
`;

void defineLiveProbe({
  name: "css-effects-lengths",
  banner:
    "Framelink effects and lineHeight probe: open the plugin in a scratch file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, 15);
    return "every effects and lineHeight check held in live Figma.";
  },
});
