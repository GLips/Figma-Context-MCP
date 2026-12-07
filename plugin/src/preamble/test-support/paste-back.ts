/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What a test needs to paste a read back the way an agent does: a host for the verbs to run under,
// the read as an earlier call's output carried it, and the words a paste restates.
import { createThreadPacer } from "../../thread-pacer.js";
import { resultForEgress } from "../egress.js";

/** The host hooks a verb calls, answering as one run that is never cancelled or finished. */
export function installIdleFlcmHost(): void {
  (globalThis as any).__flcmHost = { callStarted: () => 0, callSettled: () => {}, runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) };
}

/** `value` as the agent holds it after a call returned it: projected, sent over the wire and parsed. */
export async function overTheWire(figma: { getNodeByIdAsync(id: string): Promise<unknown> }, value: unknown): Promise<any> {
  const pace = createThreadPacer({ isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)) });
  const sent = await resultForEgress(value, pace, async (node) => (await figma.getNodeByIdAsync(node.id)) === node);
  return sent === undefined ? undefined : JSON.parse(sent);
}

/** A read node's words: everything but the identity, the children and the source a paste never restates. */
export function restatableWords({ id: _id, type: _type, children: _children, readOnlySource: _source, ...words }: Record<string, any>): Record<string, any> {
  return words;
}

/**
 * A paint a read prints and a paste writes back. `native` paints are set on the live node as Figma
 * would hold them (what a designer drew); the rest are written through flcm as an agent writes them.
 */
export interface PaintRoundTripFixture {
  name: string;
  type: "RECTANGLE" | "ELLIPSE";
  width: number;
  height: number;
  fill: unknown;
  native?: true;
}

const stop = (position: number, r: number, g: number, b: number, a = 1) => ({ position, color: { r, g, b, a } });

export const PAINT_ROUND_TRIP_FIXTURES: readonly PaintRoundTripFixture[] = [
  { name: "linear 45deg on a wide box", type: "RECTANGLE", width: 400, height: 100, fill: "linear-gradient(45deg, #FF0000 0%, #0000FF 100%)" },
  {
    name: "Figma's default radial on a wide ellipse", type: "ELLIPSE", width: 200, height: 100, native: true,
    fill: [{ type: "GRADIENT_RADIAL", gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [stop(0, 1, 0.5, 0), stop(1, 1, 0.5, 0, 0)] }],
  },
  { name: "diamond leaf", type: "RECTANGLE", width: 400, height: 200, fill: { type: "GRADIENT_DIAMOND", gradient: "radial-gradient(ellipse 50% 25% at 50% 50%, #FFFFFF 0%, #000080 100%)" } },
  { name: "angular", type: "ELLIPSE", width: 200, height: 200, fill: "conic-gradient(from 90deg at 50% 50%, #FF0000 0%, #FF0000 25%, #0000FF 25%, #0000FF 100%)" },
  {
    name: "pasted Figma paint stack", type: "RECTANGLE", width: 300, height: 120,
    fill: [
      { type: "SOLID", color: { r: 0, g: 0.2, b: 0.4 }, opacity: 1, blendMode: "NORMAL", visible: true },
      { type: "GRADIENT_LINEAR", gradientTransform: [[0.8, 0.3, 0.1], [-0.3, 0.8, 0.2]], gradientStops: [stop(0, 1, 1, 1, 0), stop(1, 1, 1, 1, 0.8)], opacity: 0.5, blendMode: "SCREEN" },
    ],
  },
];

/**
 * An effects bag a read prints and a paste writes back. An array is a Figma `effects` array pasted
 * as input, bottom first, which flcm accepts but never documents.
 */
export interface EffectRoundTripFixture {
  name: string;
  type: "FRAME" | "TEXT";
  effects: unknown;
}

const black = (a: number) => ({ r: 0, g: 0, b: 0, a });

export const EFFECT_ROUND_TRIP_FIXTURES: readonly EffectRoundTripFixture[] = [
  {
    name: "a stack of shadows over both blurs", type: "FRAME",
    effects: { boxShadow: "0px 1px 2px rgba(0, 0, 0, 0.3), inset 0px -2px 0px 1px #FFFFFF, 4px 12px 32px -4px rgba(16, 24, 40, 0.18)", filter: "blur(2px)", backdropFilter: "blur(16px)" },
  },
  { name: "a text's drop and inner shadows", type: "TEXT", effects: { textShadow: "0px 1px 2px #000000, 0px 0px 8px rgba(255, 0, 0, 0.5)", boxShadow: "inset 0px 1px 1px #FFFFFF" } },
  {
    name: "every effect CSS has no word for", type: "FRAME",
    effects: {
      glass: { refraction: 0.4, depth: 20 },
      noise: { type: "duotone", color: "#112233", secondaryColor: "rgba(255, 255, 255, 0.2)", density: 0.6 },
      texture: { noiseSize: 4, clipToShape: false },
      progressiveBlur: { startRadius: 2, endRadius: 30, startOffset: { x: 0.5, y: 0 }, endOffset: { x: 0.5, y: 1 } },
      progressiveBackgroundBlur: {},
    },
  },
  { name: "a multitone grain", type: "FRAME", effects: { noise: { type: "multitone", opacity: 0.3, noiseSize: 2 } } },
  {
    name: "a pasted Figma effects array, one effect hidden", type: "FRAME",
    effects: [
      { type: "DROP_SHADOW", color: black(0.25), offset: { x: 0, y: 4 }, radius: 8, spread: 2, visible: true, blendMode: "NORMAL", showShadowBehindNode: false },
      { type: "INNER_SHADOW", color: black(0.1), offset: { x: 0, y: 1 }, radius: 0, spread: 0, visible: false, blendMode: "NORMAL" },
      { type: "LAYER_BLUR", blurType: "NORMAL", radius: 6, visible: true },
      { type: "NOISE", noiseType: "MONOTONE", color: black(0.4), noiseSize: 1, noiseSizeVector: { x: 1, y: 1 }, density: 0.2, blendMode: "NORMAL", visible: true },
    ],
  },
];

/**
 * Length words an agent writes, read and pasted back. `expect` pins part of what the read prints,
 * so a lineHeight written any way prints its one spelling and a shorthand prints its shortest.
 */
export interface LengthRoundTripFixture {
  name: string;
  spec: Record<string, unknown>;
  expect?: Record<string, unknown>;
}

const text = (textStyle: Record<string, unknown>) => ({ type: "TEXT", text: "Line", width: 200, textStyle: { fontSize: 16, ...textStyle } });

export const LENGTH_ROUND_TRIP_FIXTURES: readonly LengthRoundTripFixture[] = [
  { name: "a lineHeight multiplier in text", spec: text({ lineHeight: "1.5" }), expect: { textStyle: { lineHeight: "1.5" } } },
  { name: "a lineHeight in em and percent", spec: text({ lineHeight: "125%", letterSpacing: "5%" }), expect: { textStyle: { lineHeight: "1.25", letterSpacing: "0.05em" } } },
  { name: "a lineHeight in px, as a number", spec: text({ lineHeight: 24, letterSpacing: -0.32 }), expect: { textStyle: { lineHeight: "24px", letterSpacing: "-0.02em" } } },
  { name: "a lineHeight in px, as text", spec: text({ lineHeight: "20px" }), expect: { textStyle: { lineHeight: "20px" } } },
  { name: "a zero lineHeight multiplier", spec: text({ lineHeight: "0" }), expect: { textStyle: { lineHeight: "0" } } },
  {
    name: "a frame's shorthands", spec: {
      type: "FRAME", width: 240, height: 120, borderRadius: "8px 4px", strokeWidth: "0px 0px 1px", stroke: "#CCCCCC",
      layout: { mode: "row", wrap: true, padding: "8px 16px 4px", gap: "4px 12px" },
    },
    expect: { borderRadius: "8px 4px", strokeWidth: "0px 0px 1px", layout: { padding: "8px 16px 4px", gap: "4px 12px" } },
  },
];
