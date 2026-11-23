/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Live check of flcm.defineDesignTokens and a frame's variableModes (fig-179). Run
// `pnpm probe:token-define` with the plugin open in a scratch file, and Allow. The preamble is built
// from this checkout. It defines a small token set under the run's name prefix, pastes the listing
// back, binds a frame to it, switches the frame's mode and clears it, sets an enabled library
// collection's mode when the file has one, and removes its tokens at the end whatever happened.

import {
  defineLiveProbe,
  reportProbeChecks,
  type LiveProbe,
  type ProbeCheck,
} from "./live-probe.js";

const probeCode = ({ nodeName }: LiveProbe) => `
const prefix = ${JSON.stringify(nodeName(""))};
const checks = [];
function check(name, actual, expected) {
  checks.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) });
}
const collection = prefix + "Palette";
const cleanup = async () => {
  for (const c of await figma.variables.getLocalVariableCollectionsAsync()) if (c.name.startsWith(prefix)) c.remove();
  for (const s of [...await figma.getLocalPaintStylesAsync(), ...await figma.getLocalEffectStylesAsync(), ...await figma.getLocalTextStylesAsync()]) {
    if (s.name.startsWith(prefix)) s.remove();
  }
};
try {
  const definition = {
    collections: [{ name: collection, modes: ["Light", "Dark"] }],
    variables: [
      { reference: { variable: prefix + "surface" }, collection, type: "COLOR", values: { Light: "#FFD988", Dark: "#3A2F10" }, codeSyntax: { WEB: "var(--surface)" } },
      { reference: { variable: prefix + "on-surface" }, collection, type: "COLOR", values: { Light: { variable: prefix + "surface" }, Dark: "#FFFDEA" } },
      { reference: { variable: prefix + "gap" }, collection, type: "FLOAT", values: 20, scopes: ["GAP"] },
    ],
    styles: [
      { reference: { style: prefix + "Surface" }, type: "PAINT", value: { variable: prefix + "surface" } },
      { reference: { style: prefix + "Elevation" }, type: "EFFECT", value: { boxShadow: "0 2px 8px rgba(0, 0, 0, 0.12)" } },
      { reference: { style: prefix + "Title" }, type: "TEXT", value: { fontFamily: "Inter", fontSize: 34, lineHeight: "36px", fontWeight: 600 } },
    ],
  };
  const defined = await flcm.defineDesignTokens(definition);
  check("reply lists the collection", defined.collections, [{ name: collection, modes: ["Light", "Dark"] }]);
  check("reply lists three variables", defined.variables.map((v) => v.values), [
    { Light: "#FFD988", Dark: "#3A2F10" },
    { Light: { variable: prefix + "surface" }, Dark: "#FFFDEA" },
    { Light: 20, Dark: 20 },
  ]);
  check("codeSyntax and scopes land", [defined.variables[0].codeSyntax, defined.variables[2].scopes], [{ WEB: "var(--surface)" }, ["GAP"]]);
  check("styles land in read spellings", defined.styles.map((s) => s.value), [
    { variable: prefix + "surface", value: "#FFD988" },
    { boxShadow: "0px 2px 8px rgba(0, 0, 0, 0.12)" },
    { fontFamily: "Inter", fontWeight: 600, fontSize: 34, fontVariantName: "Semi Bold", lineHeight: "36px" },
  ]);

  // The whole listing pastes back and changes nothing.
  const listed = await flcm.designTokens();
  const mine = { collections: listed.collections.filter((c) => c.name === collection),
    variables: listed.variables.filter((v) => v.collection === collection),
    styles: listed.styles.filter((s) => JSON.stringify(s.reference).includes(prefix)) };
  const again = await flcm.defineDesignTokens(mine);
  check("paste-back is a no-op", [again.collections, again.variables, again.styles], [mine.collections, mine.variables, mine.styles]);

  // A frame bound to the tokens, then shown in Dark and back.
  const frame = await flcm.render({ type: "FRAME", name: prefix + "card", width: 120, height: 80, fill: defined.styles[0].reference,
    layout: { mode: "row", gap: defined.variables[2].reference } });
  const live = await figma.getNodeByIdAsync(frame.id);
  check("frame binds the style and gap", [!!live.fillStyleId, !!live.boundVariables.itemSpacing], [true, true]);
  await flcm.edit(frame, { variableModes: { [collection]: "Dark" } });
  check("read names the mode", (await flcm.get(frame)).node.variableModes, { [collection]: "Dark" });
  await flcm.edit(frame, { variableModes: { [collection]: null } });
  check("null clears it", (await flcm.get(frame)).node.variableModes, undefined);

  // An enabled library's collection, when the file has one: set by name, read back, cleared.
  const libraries = (await flcm.designTokens()).libraries;
  const library = libraries.find((l) => l.collections.some((c) => c.variables > 0));
  if (library) {
    const target = library.collections.find((c) => c.variables > 0);
    const lib = await figma.variables.getVariableCollectionByIdAsync((await figma.variables.importVariableByKeyAsync(
      (await figma.teamLibrary.getVariablesInLibraryCollectionAsync((await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()).find((c) => c.name === target.name && c.libraryName === library.name).key))[0].key)).variableCollectionId);
    const mode = lib.modes[lib.modes.length - 1].name;
    await flcm.edit(frame, { variableModes: { [target.name]: mode } });
    const read = (await flcm.get(frame)).node.variableModes;
    check("library collection mode set", !!read && Object.values(read)[0] === mode, true);
    await flcm.edit(frame, { variableModes: read ? Object.fromEntries(Object.keys(read).map((k) => [k, null])) : {} });
  } else {
    check("library collection mode set", "no enabled library with variables", "no enabled library with variables");
  }

  // Rename, then remove, as a definition does it.
  const renamed = await flcm.defineDesignTokens({ variables: [{ reference: { variable: prefix + "gap" }, collection, rename: prefix + "gap/l" }],
    remove: [{ style: prefix + "Elevation" }] });
  check("rename and remove", [renamed.variables[0].reference, renamed.removed], [{ variable: prefix + "gap/l" }, [{ style: prefix + "Elevation" }]]);
} finally {
  await cleanup();
}
return { checks };
`;

await defineLiveProbe({
  name: "token-define",
  banner: "Open the Framelink plugin in a scratch Figma file and allow this project when it asks.",
  async run(probe) {
    const { checks } = await probe.evaluate<{ checks: ProbeCheck[] }>(probeCode(probe));
    reportProbeChecks(probe, checks, 10);
    return "defineDesignTokens and frame modes held in live Figma.";
  },
});
