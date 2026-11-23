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
