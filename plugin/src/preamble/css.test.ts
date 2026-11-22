/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Focused fail-loud tests for the metric/effect parsers (ADR-0003 code fixes). These are pure functions,
// so we test them directly: each out-of-subset metric must THROW naming the value, never silently coerce.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boxShorthand, cornerRadii, length, lineHeight, letterSpacing, parseCssEffects, parseFill } from "./css.js";
import { parseGridTracks } from "./grid-tracks.js";

test("length: number and strict Npx pass; out-of-subset units and junk throw", () => {
  assert.equal(length(24), 24);
  assert.equal(length("24px"), 24);
  assert.equal(length("-4px"), -4);
  assert.equal(length("0.5px"), 0.5);
  // CSS's one unitless length.
  assert.equal(length("0"), 0);
  assert.equal(length("-0.0"), 0);
  // parseFloat's leniency would read each of these as a wrong number; only zero is unitless.
  for (const bad of ["8em", "50%", "12foo", "24", "0em", "px", ""]) {
    assert.throws(() => length(bad), /expected a number or "Npx"/, `length(${JSON.stringify(bad)}) should throw`);
  }
});

test("lineHeight: px/em/%/auto in-subset; rem and trailing junk throw", () => {
  assert.deepEqual(lineHeight(24), { value: 24, unit: "PIXELS" });
  assert.deepEqual(lineHeight("24px"), { value: 24, unit: "PIXELS" });
  assert.deepEqual(lineHeight("1.5em"), { value: 150, unit: "PERCENT" });
  assert.deepEqual(lineHeight("150%"), { value: 150, unit: "PERCENT" });
  assert.deepEqual(lineHeight("auto"), { unit: "AUTO" });
  assert.deepEqual(lineHeight("normal"), { unit: "AUTO" });
  // "1.5rem" must NOT be read as 1.5em (its slice(-2) is "em"); "12foo%" must not parseFloat to 12.
  for (const bad of ["1.5rem", "12foo%", "1.5 em", "%"]) {
    assert.throws(() => lineHeight(bad), /bad lineHeight/, `lineHeight(${JSON.stringify(bad)}) should throw`);
  }
});

test("letterSpacing: em is *100 PERCENT, px is PIXELS; rem throws", () => {
  assert.deepEqual(letterSpacing("0.05em"), { value: 5, unit: "PERCENT" });
  assert.deepEqual(letterSpacing("2px"), { value: 2, unit: "PIXELS" });
  assert.deepEqual(letterSpacing(1), { value: 1, unit: "PIXELS" });
  assert.throws(() => letterSpacing("1.5rem"), /bad letterSpacing/);
});

test("parseCssEffects: a colorless box-shadow rejects (CSS currentColor is unavailable)", () => {
  assert.throws(() => parseCssEffects({ boxShadow: "0px 4px 8px" }), /needs an explicit color/);
  // With an explicit color it parses to one shadow effect.
  const fx = parseCssEffects({ boxShadow: "0px 4px 8px rgba(0,0,0,0.25)" });
  assert.equal(fx.length, 1);
  assert.equal(fx[0].kind, "shadow");
});

test("parseCssEffects: a bare 0 is a length, any other unitless number is not", () => {
  // The spelling every CSS author actually writes. Reading it as "no length here" made the most
  // ordinary shadow string in the world fail with "needs at least <x>px <y>px".
  const [bare] = parseCssEffects({ boxShadow: "0 2px 6px rgba(0,0,0,0.18)" });
  const [unit] = parseCssEffects({ boxShadow: "0px 2px 6px rgba(0,0,0,0.18)" });
  assert.deepEqual(bare, unit);
  // A unitless NON-zero is not a CSS length — it falls through to the color and fails there.
  assert.throws(() => parseCssEffects({ boxShadow: "0 2 6 rgba(0,0,0,0.18)" }), /box-shadow/);
});

test("a unitless 0 reads as 0px in a shorthand, and any other unitless number still fails", () => {
  assert.deepEqual(boxShorthand("0 48px", "padding"), { top: 0, right: 48, bottom: 0, left: 48 });
  assert.deepEqual(cornerRadii("8px 8px 0 0", "borderRadius"), { topLeft: 8, topRight: 8, bottomRight: 0, bottomLeft: 0 });
  assert.throws(() => boxShorthand("12 48px", "padding"), /a bare number other than 0 needs px/);
});

test("blur, grid tracks and gradient stops take a unitless 0 like every other length", () => {
  assert.deepEqual(parseCssEffects({ filter: "blur(0)" }), parseCssEffects({ filter: "blur(0px)" }));
  assert.throws(() => parseCssEffects({ filter: "blur(-1px)" }), /only blur\(Npx\)/);
  assert.deepEqual(parseCssEffects({ filter: "blur(.5PX)" }), parseCssEffects({ filter: "blur(0.5px)" }));
  assert.deepEqual(parseGridTracks("0 1fr", "gridTemplateColumns"), [{ type: "FIXED", value: 0 }, { type: "FLEX", value: 1 }]);
  assert.throws(() => parseGridTracks("0fr", "gridTemplateColumns"), /unsupported grid track/);
  assert.deepEqual(parseFill("linear-gradient(90deg, #f00 0, #00f)", "fill"), parseFill("linear-gradient(90deg, #f00 0%, #00f)", "fill"));
  assert.deepEqual(parseFill("linear-gradient(0, #f00, #00f)", "fill"), parseFill("linear-gradient(0deg, #f00, #00f)", "fill"));
});

test("radial-gradient: the heads a read emits parse; anything the head can't carry throws", () => {
  for (const head of ["circle at 30% 70%", "ellipse at 50% 50%", "circle", "ellipse"]) {
    assert.doesNotThrow(() => parseFill(`radial-gradient(${head}, #000, #fff)`, "fill"), head);
  }
  assert.doesNotThrow(() => parseFill("radial-gradient(#000, #fff)", "fill"));
  for (const head of [
    "circle closest-side",
    "closest-side",
    "ellipse farthest-corner at 50% 50%",
    "circle 20px",
    "40px",
    "at center",
    "circle at 10px 20px",
  ]) {
    assert.throws(() => parseFill(`radial-gradient(${head}, #000, #fff)`, "fill"), /radial head supports only/, head);
  }
});
