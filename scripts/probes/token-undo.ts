/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for flcm.defineDesignTokens (fig-179): whether Figma's undo stack holds variable,
// collection and style writes, and what a new variable holds before a value is set. The verb undoes
// its own writes on failure either way (define-design-tokens.ts); this decides whether the docs may
// promise that one Cmd+Z takes back a whole call, and whether the self-undo journal could give way
// to the lock's triggerUndo. It measures, rather than passes or fails: a finding either way is the
// answer. Only a missing precondition fails it.
//
// Each scenario seals (commitUndo), writes, seals again, then calls figma.triggerUndo() once, the
// same programmatic undo the lock's rollback uses, and reads back by id. Whatever the probe created
// is removed by name prefix at the end of every scenario, so nothing outlives it.
//
// Runbook: open the Framelink plugin in a SCRATCH file (the probe pops undo steps), then
// `pnpm probe:token-undo`, and click Allow. Record the verdict below.
//
// Live verdict (2026-11-23, "Framelink"): UNDO COVERS TOKENS. One triggerUndo after a seal took back
//   creating a collection, a variable and a paint style; editing a value, a variable's name, a mode's
//   name and a style's description; removing a variable and a style; and a whole defineDesignTokens
//   call. So the lock's rollback undoes a failed call, removals included.
//   NEW VARIABLE VALUES: COLOR white {r:1,g:1,b:1,a:1}, FLOAT 0, STRING "String value", BOOLEAN false,
//   in every mode; a mode added later holds the type's default too, not the default mode's value.
//   A removed variable still resolves through getVariableByIdAsync; only the local list drops it.

import { defineLiveProbe, type LiveProbe } from "./live-probe.js";

// The probe's own tokens all carry the run's prefix, so cleanup can't take a person's.
const HELPERS = `
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const undoOnce = async () => { figma.commitUndo(); figma.triggerUndo(); await tick(150); };
// A removed variable still resolves by id (live, 2026-11-23), so liveness is membership in the local list.
const variableAlive = async (id) => (await figma.variables.getLocalVariablesAsync()).some((v) => v.id === id);
const collectionAlive = async (id) => !!(await figma.variables.getVariableCollectionByIdAsync(id));
const styleAlive = async (id) => !!(await figma.getStyleByIdAsync(id));
const cleanup = async () => {
  for (const c of await figma.variables.getLocalVariableCollectionsAsync()) if (c.name.startsWith(prefix)) c.remove();
  for (const s of [...await figma.getLocalPaintStylesAsync(), ...await figma.getLocalEffectStylesAsync(), ...await figma.getLocalTextStylesAsync()]) {
    if (s.name.startsWith(prefix)) s.remove();
  }
};
`;

// What a variable holds in each mode right after createVariable, and in a mode added after a value.
const DEFAULTS = `
try {
  const c = figma.variables.createVariableCollection(prefix + "defaults");
  const second = c.addMode("Second");
  const out = { placeholderMode: c.modes[0].name };
  for (const type of ["COLOR", "FLOAT", "STRING", "BOOLEAN"]) {
    const v = figma.variables.createVariable(prefix + type, c, type);
    out[type] = { ...v.valuesByMode };
  }
  const v = figma.variables.createVariable(prefix + "later", c, "FLOAT");
  v.setValueForMode(c.defaultModeId, 7);
  const third = c.addMode("Third");
  out.addedModeAfterValue = v.valuesByMode[third];
  out.secondModeId = second;
  return out;
} finally { await cleanup(); }
`;

const CREATE_UNDO = `
try {
  figma.commitUndo();
  const c = figma.variables.createVariableCollection(prefix + "create");
  const v = figma.variables.createVariable(prefix + "create/var", c, "FLOAT");
  v.setValueForMode(c.defaultModeId, 4);
  const s = figma.createPaintStyle();
  s.name = prefix + "create/style";
  const ids = { c: c.id, v: v.id, s: s.id };
  const pre = { c: await collectionAlive(ids.c), v: await variableAlive(ids.v), s: await styleAlive(ids.s) };
  await undoOnce();
  return { pre, afterOneUndo: { c: await collectionAlive(ids.c), v: await variableAlive(ids.v), s: await styleAlive(ids.s) } };
} finally { await cleanup(); }
`;

const EDIT_UNDO = `
try {
  const c = figma.variables.createVariableCollection(prefix + "edit");
  const v = figma.variables.createVariable(prefix + "edit/var", c, "FLOAT");
  v.setValueForMode(c.defaultModeId, 1);
  const s = figma.createPaintStyle();
  s.name = prefix + "edit/style";
  figma.commitUndo();
  v.setValueForMode(c.defaultModeId, 2);
  v.name = prefix + "edit/renamed";
  c.renameMode(c.defaultModeId, "Renamed");
  s.description = "edited";
  const pre = { value: v.valuesByMode[c.defaultModeId], name: v.name, mode: c.modes[0].name, description: s.description };
  await undoOnce();
  return { pre, afterOneUndo: { value: v.valuesByMode[c.defaultModeId], name: v.name, mode: c.modes[0].name, description: s.description } };
} finally { await cleanup(); }
`;

const REMOVE_UNDO = `
try {
  const c = figma.variables.createVariableCollection(prefix + "remove");
  const v = figma.variables.createVariable(prefix + "remove/var", c, "FLOAT");
  const s = figma.createPaintStyle();
  s.name = prefix + "remove/style";
  const ids = { v: v.id, s: s.id };
  figma.commitUndo();
  v.remove();
  s.remove();
  const pre = { v: await variableAlive(ids.v), s: await styleAlive(ids.s) };
  await undoOnce();
  return { pre, afterOneUndo: { v: await variableAlive(ids.v), s: await styleAlive(ids.s) } };
} finally { await cleanup(); }
`;

// The verb itself: is one call one undo step?
const VERB_UNDO = `
try {
  figma.commitUndo();
  const defined = await flcm.defineDesignTokens({
    collections: [{ name: prefix + "verb", modes: ["Light", "Dark"] }],
    variables: [{ reference: { variable: "probe/bg" }, collection: prefix + "verb", type: "COLOR", values: { Light: "#FFFFFF", Dark: "#000000" } }],
    styles: [{ reference: { style: prefix + "verb/surface" }, type: "PAINT", value: { variable: "probe/bg" } }],
  });
  const local = await figma.variables.getLocalVariableCollectionsAsync();
  const c = local.find((x) => x.name === prefix + "verb");
  const s = (await figma.getLocalPaintStylesAsync()).find((x) => x.name === prefix + "verb/surface");
  const ids = { c: c && c.id, v: c && c.variableIds[0], s: s && s.id };
  const pre = { c: !!ids.c && await collectionAlive(ids.c), v: !!ids.v && await variableAlive(ids.v), s: !!ids.s && await styleAlive(ids.s), replied: defined.variables.length };
  await undoOnce();
  return { pre, afterOneUndo: { c: !!ids.c && await collectionAlive(ids.c), v: !!ids.v && await variableAlive(ids.v), s: !!ids.s && await styleAlive(ids.s) } };
} finally { await cleanup(); }
`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Observed = any;

async function runTokenUndoProbe(probe: LiveProbe): Promise<string> {
  const run = (code: string) =>
    probe.evaluate<Observed>(
      `const prefix = ${JSON.stringify(probe.nodeName(""))};\n${HELPERS}\n${code}`,
    );
  const defaults = await run(DEFAULTS);
  probe.log(`new variable values: ${JSON.stringify(defaults)}`);
  const findings: string[] = [];
  for (const [label, code] of [
    ["create", CREATE_UNDO],
    ["edit", EDIT_UNDO],
    ["remove", REMOVE_UNDO],
    ["verb", VERB_UNDO],
  ] as const) {
    const observed = await run(code);
    probe.log(`${label}: ${JSON.stringify(observed)}`);
    if (
      label !== "edit" &&
      Object.entries(observed.pre).some(
        ([key, alive]) => key !== "replied" && alive !== (label !== "remove"),
      )
    ) {
      probe.fail(
        `${label}: PRECONDITION NOT MET ${JSON.stringify(observed.pre)}; undo is unverdicted.`,
      );
    }
    const undone =
      label === "edit"
        ? JSON.stringify(observed.afterOneUndo) !== JSON.stringify(observed.pre)
        : Object.values(observed.afterOneUndo).every((alive) => alive === (label === "remove"));
    findings.push(
      `${label} ${undone ? "undone by one undo" : "NOT undone"}: ${JSON.stringify(observed.afterOneUndo)}`,
    );
  }
  return findings.join("; ");
}

await defineLiveProbe({
  name: "token-undo",
  banner: "Open the Framelink plugin in a SCRATCH Figma file: this probe pops undo steps.",
  run: runTokenUndoProbe,
});
