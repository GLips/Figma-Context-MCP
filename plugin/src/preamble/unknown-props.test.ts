/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Unknown-prop rejection (ratified decision 1): the authoring surface fails loud on an unknown prop —
// at the verb, before it touches the canvas. Pinned here:
// the REJECT FIRES loud, with the offender + path named, at every verb and nested object. (Schema and
// runtime word lists can't drift: both read vocabulary.ts, and schema.ts's exact-key check is a type.)
// Every refusal here comes before Figma is asked anything; one judged by a live target's type is in
// unknown-props.live.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render, edit, image, find } from "./runtime.js";
import { compileTree } from "./compile-tree.js";

test("verbs reject an unknown top-level prop, naming it, the verb, and where the node type's props are listed", async () => {
  await assert.rejects(
    render({ type: "FRAME", shimmer: true } as never),
    /flcm\.render: FRAME at spec: unknown prop "shimmer" — every prop a FRAME takes is in the "props" section of the flcm reference\./,
  );
  await assert.rejects(
    render({ type: "TEXT", text: "hi", textTransform: "upper" } as never),
    /spec: "textTransform" goes in textStyle: \{ textStyle: \{ textTransform: … \} \}\./,
  );
  await assert.rejects(
    render({ type: "RECTANGLE", radius: 4 } as never),
    /spec: unknown prop "radius" — did you mean "borderRadius"\? Every prop a RECTANGLE takes/,
  );
  await assert.rejects(render({ type: "LINE", height: 10 }), /spec: a LINE doesn't take the prop "height"; drop it\. Every prop a LINE takes/);
  await assert.rejects(
    render({ type: "VECTOR", d: "M0 0 L1 1", borderRadius: 2 }),
    /spec: a VECTOR doesn't take the prop "borderRadius"; drop it\. Every prop a VECTOR takes/,
  );
  assert.throws(
    () => image("https://x/y.png", { scale: "FILL" } as never),
    /flcm\.image: opts: unknown prop "scale"/,
  );
});

test("a non-object where a props/query object belongs names THAT mistake, not the string's indices", async () => {
  // find refuses a bare string with steering (a query has no existence tiebreak, unlike a Target —
  // the ruling lives on read.ts's rejectStringQuery); the author's own value is echoed into the fix.
  await assert.rejects(find("TEXT" as never), (err: Error) => {
    assert.match(err.message, /the query must be an object, not a string/);
    assert.match(err.message, /Did you mean flcm\.find\(\{ type: "TEXT" \}\)/);
    return true;
  });
  await assert.rejects(render("red" as never), /flcm\.render: spec: must be a node spec object/);
  await assert.rejects(render([1, 2] as never), /must be a node spec object/);
  await assert.rejects(render(false as never), /must be a node spec object/);
});

test("nested authoring objects reject unknown keys with a path-threaded error", async () => {
  await assert.rejects(
    render({ type: "FRAME", layout: { mode: "row", flexWrap: "nowrap" } as never }),
    /spec\.layout: unknown prop "flexWrap" — did you mean "wrap"\? Every prop a FRAME's layout takes is in the "props" section/,
  );
  await assert.rejects(
    render({ type: "TEXT", text: "hi", textStyle: { fontVarient: "small-caps" } as never }),
    /spec\.textStyle: unknown prop "fontVarient"/,
  );
  await assert.rejects(
    render({ type: "FRAME", constraints: { z: "left" } as never }),
    /spec\.constraints: unknown prop "z"/,
  );
});

test("an svg VECTOR's layout typo rejects exactly like a RECTANGLE's", () => {
  const layout = { alignSelff: "stretch" };
  assert.throws(() => compileTree({ type: "RECTANGLE", layout }, "flcm.render"), /flcm\.render\.layout: unknown prop "alignSelff" — did you mean "alignSelf"\? Every prop a RECTANGLE's layout takes/);
  assert.throws(() => compileTree({ type: "VECTOR", svg: "<svg></svg>", layout }, "flcm.render"), /flcm\.render\.layout: unknown prop "alignSelff" — did you mean "alignSelf"\? Every prop a VECTOR's layout takes/);
});

test("a run delta rejects an unknown key, naming the run index", async () => {
  await assert.rejects(
    render({ type: "TEXT", text: ["ok", ["styled", { textTransfrom: "uppercase" }] as never] }),
    /spec\.text\[1\]\[1\]: unknown prop "textTransfrom"/,
  );
});

test("the CSS effects bag rejects unknown keys", async () => {
  // The codec reads a positive list, so a typo beside a real key would otherwise vanish silently.
  const shadow = "0px 4px 8px rgba(0,0,0,0.25)";
  await assert.rejects(
    render({ type: "FRAME", effects: { boxShadow: shadow, foo: 2 } as never }),
    /spec\.effects: unknown prop "foo"/,
  );
  await assert.rejects(
    render({ type: "RECTANGLE", effects: { filter: "blur(4px)", bar: 1 } as never }),
    /spec\.effects: unknown prop "bar"/,
  );
  // CSS text and a beyond-CSS object in one bag still parse — the shape `get` hands back.
  assert.doesNotThrow(() => compileTree({ type: "FRAME", effects: { boxShadow: shadow, glass: {} } }, "flcm.render"));
});

test("plural offenders are all named", async () => {
  await assert.rejects(
    render({ type: "FRAME", foo: 1, bar: 2 } as never),
    /spec: unknown props "foo", "bar" — every prop a FRAME takes/,
  );
});

// A long vocabulary dumped into an error buries the one word the agent needed, so the refusal names
// the closest word and points at the reference section that lists the rest.
test("a misspelled prop gets its closest word, not the whole vocabulary, at create and at edit", async () => {
  // An edit's words are judged before its target resolves, so its refusal can't yet say "a FRAME".
  const misspelled = (err: Error) => {
    assert.match(err.message, /unknown prop "fil" — did you mean "fill"\? Every prop (a FRAME takes|here) is in the "props" section of the flcm reference\./);
    assert.doesNotMatch(err.message, /"stroke"/);
    return true;
  };
  await assert.rejects(render({ type: "FRAME", fil: "#fff" } as never), misspelled);
  await assert.rejects(edit("typo", { fil: "#fff" } as never), misspelled);
});

test("a short closed set is listed in full, since it is the whole answer", async () => {
  await assert.rejects(
    render({ type: "RECTANGLE", fill: { type: "GRADIENT_LINEAR", gradient: "linear-gradient(#000, #fff)", blend: "multiply" } } as never),
    /spec\.fill: unknown prop "blend" — did you mean "blendMode"\? The props here are "type", "gradient", "blendMode"\./,
  );
});

test("a misspelled word leads its own sentence, and a nested bag's word is offered by its bag", async () => {
  await assert.rejects(
    render({ type: "FRAME", component: true, propertyDefinitions: {} } as never),
    /spec: unknown prop "component" — every prop a FRAME takes is in the "props" section of the flcm reference\. A FRAME doesn't take the prop "propertyDefinitions"; drop it\./,
  );
  await assert.rejects(render({ type: "FRAME", paddng: 2 } as never), /unknown prop "paddng" — did you mean "padding" \(in layout\)\?/);
});

test("a real word this node type doesn't take is refused as that, with the drop-it step", async () => {
  await assert.rejects(
    render({ type: "TEXT", text: "hi", strokeWidth: 1 } as never),
    /spec: a TEXT doesn't take the prop "strokeWidth"; drop it\. Every prop a TEXT takes is in the "props" section/,
  );
  // A container layout word on a node that only sits in a flow is not sent to a layout it lacks.
  await assert.rejects(render({ type: "RECTANGLE", padding: 4 } as never), /spec: a RECTANGLE doesn't take the prop "padding"; drop it\./);
});

test("a one-letter word is matched only whole, so a pad side's initial isn't 'corrected' to x", async () => {
  await assert.rejects(render({ type: "FRAME", layout: { mode: "row", padding: { t: 4 } as never } }), (err: Error) => {
    assert.match(err.message, /spec\.layout\.padding: unknown prop "t" — the props here are /);
    assert.doesNotMatch(err.message, /did you mean/);
    return true;
  });
});

test("CSS and Figma spellings are told the flcm word, at create and at edit alike", async () => {
  await assert.rejects(edit("moved", { x: 4 } as never), /"x" is no flcm word: position is not spelled with bare x\/y — use `left`\/`top`/);
  await assert.rejects(render({ type: "FRAME", y: 4 } as never), /"y" is no flcm word: position is not spelled with bare x\/y/);
  await assert.rejects(render({ type: "TEXT", text: "hi", color: "#000" } as never), /"color" is no flcm word: .*`fill`/);
  // Words sharing one explanation are named in one clause, so the sentence is said once.
  await assert.rejects(edit("moved", { x: 1, y: 2 } as never), (err: Error) => {
    assert.match(err.message, /"x", "y" are no flcm words: position is not spelled/);
    assert.equal(err.message.split("position is not spelled").length, 2);
    return true;
  });
});
