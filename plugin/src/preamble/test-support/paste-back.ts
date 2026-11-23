/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What a test needs to paste a read back the way an agent does: a host for the verbs to run under,
// the read as an earlier call's output carried it, and the words a paste restates.
import { serializeForWire } from "../../serialize.js";
import { projectForEgress } from "../egress.js";

/** The host hooks a verb calls, answering as one run that is never cancelled or finished. */
export function installIdleFlcmHost(): void {
  (globalThis as any).__flcmHost = { callStarted: () => 0, callSettled: () => {}, runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {} };
}

/** `value` as the agent holds it after a call returned it: projected, sent over the wire and parsed. */
export async function overTheWire(figma: { getNodeByIdAsync(id: string): Promise<unknown> }, value: unknown): Promise<any> {
  const sent = await serializeForWire(projectForEgress(value, "result"), async (node) => (await figma.getNodeByIdAsync(node.id)) === node, "result");
  return JSON.parse(JSON.stringify(sent));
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
