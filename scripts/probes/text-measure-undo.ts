/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for fig-163: a text's natural height is read off a scratch copy (text-measure.ts), so
// measuring must leave no trace a person can see. One undo after a call takes back exactly what the
// call wrote, never an empty step the copy left; a read-only measure is not metered as a write; no
// copy is left on the page; and a copy measures as the original shows, variable modes included.
//
// Each undo is `figma.triggerUndo()` in a run of its own, after the call it tests, as commit-undo.ts
// does: the same undo Cmd+Z pops. The mock has no undo history, so only Figma can answer this.
//
// Live verdict (2026-12-07, protocol 28): all 12 checks pass. A read-only measure leaves no undo
// step, is not metered and leaves no copy; each undo takes back exactly its call; an instance text
// under a mode that doubles its size measures at that size (265px one line, against 100px at 12px).
//
// Runbook: open the Framelink plugin in a SCRATCH file (the probe pops undo steps), then
// `pnpm probe:text-measure-undo` and click Allow. PROBE_PAGE names a page id to draw on; the probe
// switches to it and back. It removes the variable collection it makes.

import { defineLiveProbe, reportProbeChecks, type LiveProbe } from "./live-probe.js";

const PROBE_PAGE = JSON.stringify(process.env.PROBE_PAGE ?? null);
const LONG = "Hello world, a line long enough to wrap twice at this width";

const helpers = (probe: LiveProbe) => `
const name = ${JSON.stringify(probe.nodeName("text"))};
const node = (id) => figma.getNodeByIdAsync(id);
const alive = async (id) => { const n = await node(id); return !!n && !n.removed; };
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
// Copies keep the original's name, so a leftover scratch copy shows up as one more of these.
const named = () => figma.currentPage.children.filter((n) => n.name === name).length;
const undo = async () => { figma.triggerUndo(); await tick(200); };
`;

async function runTextMeasureUndo(probe: LiveProbe): Promise<string> {
  const checks: { name: string; actual: unknown; expected: unknown; pass: boolean }[] = [];
  const check = (name: string, actual: unknown, expected: unknown) =>
    checks.push({
      name,
      actual,
      expected,
      pass: JSON.stringify(actual) === JSON.stringify(expected),
    });
  const run = async <T>(
    code: string,
  ): Promise<{ value: T; changed: boolean; console: string[] }> => {
    const result = await probe.execute(helpers(probe) + code);
    if (result.errors) probe.fail(result.errors);
    return { value: result.result as T, changed: result.documentChanged, console: result.console };
  };
  const text = (extra = "") =>
    `return (await flcm.render({ type: "TEXT", name, text: ${JSON.stringify(LONG)}, width: 120${extra} })).id;`;

  const start = (
    await run<string>(
      `const s = (await flcm.page.current()).page.id; if (${PROBE_PAGE}) await flcm.page.use(${PROBE_PAGE}); return s;`,
    )
  ).value;
  try {
    // 1. A read-only measure: one undo after it takes back the render before it.
    const a = (await run<string>(text())).value;
    const measured = await run<{ lines?: number; oneLineWidth?: number }>(
      `return await flcm.measure(${JSON.stringify(a)});`,
    );
    probe.log(`1. measure: ${JSON.stringify(measured.value)}`);
    check(
      "1. measure gives lines",
      typeof measured.value.lines === "number" && measured.value.lines > 1,
      true,
    );
    check(
      "1. measure gives oneLineWidth past the box",
      (measured.value.oneLineWidth ?? 0) > 120,
      true,
    );
    check("1. a read-only measure is not a write", measured.changed, false);
    check("1. no scratch copy left after measure", (await run<number>(`return named();`)).value, 1);
    check(
      "1. one undo removes the render",
      (await run<boolean>(`await undo(); return await alive(${JSON.stringify(a)});`)).value,
      false,
    );

    // 2. Edit, then measure, in one call: one undo restores the text the edit replaced.
    const b = (await run<string>(text())).value;
    await run(
      `await flcm.edit(${JSON.stringify(b)}, { text: "Shorter" }); return await flcm.measure(${JSON.stringify(b)});`,
    );
    check(
      "2. one undo restores the edited text",
      (await run<string>(`await undo(); return (await node(${JSON.stringify(b)}))?.characters;`))
        .value,
      LONG,
    );

    // 3. Measure, then edit, in one call: one undo restores the text from before the call.
    await run(`await flcm.edit(${JSON.stringify(b)}, { text: "Shorter" });`);
    await run(
      `const m = await flcm.measure(${JSON.stringify(b)}); await flcm.edit(${JSON.stringify(b)}, { text: "Changed again" }); return m;`,
    );
    check(
      "3. one undo restores the text before the call",
      (await run<string>(`await undo(); return (await node(${JSON.stringify(b)}))?.characters;`))
        .value,
      "Shorter",
    );
    await run(`(await node(${JSON.stringify(b)})).remove(); figma.commitUndo();`);

    // 4. A clamped render: reported cut off, no copy left, and one undo removes it.
    const before = (await run<number>(`return named();`)).value;
    const clamped = await run<string>(text(", textStyle: { lineClamp: 1 }"));
    check(
      "4. the clamped text is reported cut off",
      clamped.console.some((line) => line.includes("is cut off")),
      true,
    );
    check(
      "4. no scratch copy left after the render",
      (await run<number>(`return named();`)).value,
      before + 1,
    );
    check(
      "4. one undo removes the clamped text",
      (await run<boolean>(`await undo(); return await alive(${JSON.stringify(clamped.value)});`))
        .value,
      false,
    );

    // 5. Variable modes: a text in an instance whose mode doubles its font size measures at that
    // size, not the page's. The text hugs one line, so its own width is its one-line width.
    const modes = await run<{ width: number; measured: number | null; pageWidth: number }>(`
const collection = figma.variables.createVariableCollection(name);
try {
  const small = collection.modes[0].modeId, big = collection.addMode("big");
  const size = figma.variables.createVariable("size", collection, "FLOAT");
  size.setValueForMode(small, 12); size.setValueForMode(big, 32);
  await figma.loadFontAsync({ family: "Inter", style: "Regular" });
  const comp = figma.createComponent(); comp.name = name;
  const t = figma.createText(); t.characters = "Mode-bound text"; t.textAutoResize = "WIDTH_AND_HEIGHT";
  t.setBoundVariable("fontSize", size); comp.appendChild(t);
  figma.currentPage.appendChild(comp);
  const inst = comp.createInstance(); inst.name = name; figma.currentPage.appendChild(inst);
  inst.setExplicitVariableModeForCollection(collection, big);
  const inner = inst.findOne((n) => n.type === "TEXT");
  // Hugging, its width is its one-line width at the mode's size; then fixed at 150, it fits one line
  // at the page's size but wraps at the mode's, so only a copy measured under the mode gives oneLineWidth.
  const width = inner.width, pageWidth = t.width;
  t.textAutoResize = "HEIGHT"; t.resize(150, t.height);
  const m = await flcm.measure(inner.id);
  return { width, measured: m.oneLineWidth ?? null, pageWidth };
} finally { collection.remove(); }`);
    probe.log(`5. modes: ${JSON.stringify(modes.value)}`);
    check(
      "5. the instance text measures at its mode's size",
      modes.value.measured !== null && Math.abs(modes.value.measured - modes.value.width) < 0.5,
      true,
    );
    check(
      "5. the mode really changes the width",
      modes.value.width > modes.value.pageWidth * 2,
      true,
    );
  } finally {
    await run(`await flcm.page.use(${JSON.stringify(start)});`);
  }
  reportProbeChecks(probe, checks, 12);
  return "measuring leaves no undo step, no write and no copy, and a copy measures under the original's modes.";
}

void defineLiveProbe({
  name: "text-measure-undo",
  banner:
    "Framelink probe: text measure and undo (fig-163). Open the plugin in a scratch file and allow this project when it asks.",
  run: runTextMeasureUndo,
});
