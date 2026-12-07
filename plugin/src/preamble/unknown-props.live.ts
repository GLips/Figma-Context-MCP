/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Unknown-prop rejection where it depends on the document: the known words really render, and an
// edit's node words are judged by its live target's own type. The refusals made before Figma is
// asked anything are in unknown-props.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render, edit, image } from "./runtime.js";

test("known props on every node type render", async () => {
  // A representative spread of real props per verb — none should trip the reject.
  await assert.doesNotReject(
    render({
      type: "FRAME",
      name: "n",
      width: 100,
      height: "hug",
      fill: "#fff",
      layout: { mode: "row", gap: 8, padding: 4 },
      left: 1,
      top: 2,
      constraints: { x: "left" },
    }),
  );
  await assert.doesNotReject(
    render({
      type: "TEXT",
      text: "hi",
      fill: "#000",
      textStyle: { fontSize: 14, fontWeight: "bold", textAlign: "center" },
    }),
  );
  await assert.doesNotReject(
    render({
      type: "TEXT",
      text: [["b", { fontWeight: "bold", color: "#f00", hyperlink: "https://x" }]],
    }),
  );
  await assert.doesNotReject(
    render({ type: "RECTANGLE", fill: "#fff", borderRadius: 4, strokeWidth: 1 }),
  );
  await assert.doesNotReject(render({ type: "LINE", stroke: "#000", width: 40, strokeWidth: 2 }));
  await assert.doesNotReject(render({ type: "VECTOR", d: "M0 0 L1 1", fill: "#000" }));
  await assert.doesNotReject(
    render({ type: "VECTOR", svg: '<svg viewBox="0 0 1 1"></svg>', width: 24 }),
  );
  assert.doesNotThrow(() => image("https://x/y.png", { scaleMode: "FIT", placeholder: true }));
});

test("a word another node type takes refuses at edit in the same shape as at create", async () => {
  await render({ type: "RECTANGLE", key: "box" });
  const refusal = /a RECTANGLE doesn't take the prop "fontSize"; drop it\. Every prop a RECTANGLE takes is in the "props" section of the flcm reference\./;
  await assert.rejects(edit("box", { fontSize: 12 } as never), refusal);
  await assert.rejects(render({ type: "RECTANGLE", fontSize: 12 } as never), refusal);
});

// Edit's type-blind gate leaves every node word to the typed prelude, which knows the target: a
// nested word isn't sent to a bag the type lacks, nor a create-only word given another type's reason.
test("a node word refuses at edit exactly as at create, judged by the target's own type", async () => {
  await render({ type: "RECTANGLE", key: "plate" });
  for (const word of ["lineHeight", "padding"]) {
    const refusal = new RegExp(`a RECTANGLE doesn't take the prop "${word}"; drop it\\. Every prop a RECTANGLE takes`);
    await assert.rejects(edit("plate", { [word]: 2 } as never), refusal);
    await assert.rejects(render({ type: "RECTANGLE", [word]: 2 } as never), refusal);
  }
  await render({ type: "FRAME", key: "panel" });
  await assert.rejects(edit("panel", { d: "M0 0" } as never), (err: Error) => {
    assert.match(err.message, /a FRAME doesn't take the prop "d"; drop it\./);
    assert.doesNotMatch(err.message, /path geometry/);
    return true;
  });
});

// The mistakes agents make most are real flcm words in the wrong place. Spelled against the gated set
// alone they drew a wrong "fix" (lineHeight → minHeight), so the vocabulary places them first.
test("a word a nested bag takes is sent there, at create and at edit, instead of spelled as a typo", async () => {
  const toTextStyle = (word: string) => (err: Error) => {
    assert.match(err.message, new RegExp(`"${word}" goes in textStyle: \\{ textStyle: \\{ ${word}: … \\} \\}\\.`));
    assert.doesNotMatch(err.message, /did you mean/);
    return true;
  };
  await assert.rejects(render({ type: "TEXT", text: "hi", lineHeight: 1.5 } as never), toTextStyle("lineHeight"));
  await assert.rejects(render({ type: "TEXT", text: "hi", fontWeight: 700 } as never), toTextStyle("fontWeight"));
  await assert.rejects(render({ type: "TEXT", text: "hi", fontSize: 16 } as never), toTextStyle("fontSize"));
  await render({ type: "TEXT", text: "hi", key: "copy" });
  await assert.rejects(edit("copy", { lineHeight: 2 } as never), toTextStyle("lineHeight"));
  await assert.rejects(edit("copy", { fontSize: 16 } as never), toTextStyle("fontSize"));
  await assert.rejects(
    render({ type: "FRAME", padding: 8, gap: 4 } as never),
    /spec: "padding" goes in layout: \{ layout: \{ padding: … \} \}\. "gap" goes in layout: \{ layout: \{ gap: … \} \}\.(?! Every)/,
  );
});

test("an edit-only type's words are pointed at the edit section, where they are listed", async () => {
  const component = figma.createComponent();
  figma.currentPage.appendChild(component);
  await assert.rejects(edit(component.id, { text: "x" } as never), /a COMPONENT doesn't take the prop "text"; drop it\. Every prop a COMPONENT takes is in the "edit" section/);
});
