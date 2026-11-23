/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { isPlainData } from "./plain-data.js";
import { pausesDue, type PausableWork, type ThreadPacer } from "../thread-pacer.js";
import type { WarningRecord } from "@framelink/core";
export type { WarningRecord } from "@framelink/core";

// Two kinds of record. An EVENT says something happened (a size Figma didn't make, a move, a skipped
// import) and is append-only. A CONDITION says how the canvas stands (overflow, a text cut off, a
// root on top of other work) and is keyed by rule and node: re-checking the node replaces it, a check
// that passes removes it, so the reply describes the canvas the call left, not the states it passed
// through.

/** What a condition is about; together with the node it describes, its key. */
export type ConditionRule = "overflow" | "root-overlap" | "text-cut-off" | "text-spill" | "variant-binding-gap";

/** A child a clipping container crops partly: folded into one summary line per run. */
export interface ClippedCrop { id: string; amount: number }

// Only its id is the registry's business; the rules hold the live node (canvas-conditions.ts). The
// server's typecheck reaches this module without Figma's typings, so SceneNode can't be named here.
export interface ConditionNode { readonly id: string }

export interface Condition {
  /** The node it describes, live, so the run's end can re-judge it. */
  node: ConditionNode;
  /** What a handle on the node carries. */
  message: string;
  /** Its own summary line, or null when it speaks in the summary only through `crops`. */
  line: string | null;
  crops?: readonly ClippedCrop[];
}

interface HeldCondition extends Condition { rule: ConditionRule; record: WarningRecord }

/** Where a verb's warnings start: rolling back to it restores conditions it replaced or removed. */
export interface WarningCheckpoint { events: number; conditions: ReadonlyMap<string, HeldCondition> }
export const EMPTY_WARNING_CHECKPOINT: WarningCheckpoint = { events: 0, conditions: new Map() };

const conditionKey = (rule: ConditionRule, id: string): string => rule + "|" + id;

const FOLD_NAMED = 5;

// "3 children cropped by clipping parents (largest 40px): 12:4, 12:9, 15:2."
function cropFoldLine(crops: readonly ClippedCrop[]): string | null {
  if (crops.length === 0) return null;
  const largest = Number(Math.max(...crops.map(crop => crop.amount)).toFixed(2));
  const named = crops.slice(0, FOLD_NAMED).map(crop => crop.id).join(", ");
  const rest = crops.length > FOLD_NAMED ? " and " + (crops.length - FOLD_NAMED) + " more" : "";
  return crops.length === 1
    ? "1 child cropped by a clipping parent (" + largest + "px): " + named + "."
    : crops.length + " children cropped by clipping parents (largest " + largest + "px): " + named + rest + ".";
}

/** Each factory evaluation owns one registry; session state must never retain diagnostics. */
export function createWarningRegistry() {
  const events: WarningRecord[] = [];
  let conditions = new Map<string, HeldCondition>();
  const pending = new Set<WarningRecord>();
  const emitted = new Set<WarningRecord>();
  const identities = new WeakMap<object, string>();
  const nodes = new Map<string, Set<Record<string, unknown>>>();
  function forNode(id: string): WarningRecord[] {
    const held = [...conditions.values()].filter(condition => condition.record.id === id).map(condition => condition.record);
    return [...events.filter(record => record.id === id), ...held];
  }
  // Every handle the agent holds on `id` shows the node's records as they stand now.
  function refreshCopies(id: string): void {
    const warnings = forNode(id);
    for (const node of nodes.get(id) ?? []) {
      if (warnings.length) node.warnings = warnings;
      else delete node.warnings;
    }
  }
  function forget(record: WarningRecord): void { emitted.delete(record); pending.delete(record); }
  // Only registered read/handle projections enter here. An agent's own {id} is not an echo. Each plain
  // object is copied once, so a shared or cyclic reference stays one copy; a stack rather than
  // recursion, so a whole-page read is one generator and can pause anywhere in it.
  function* project(value: unknown, pace: ThreadPacer | undefined): PausableWork<unknown> {
    const copies = new Map<object, Record<string, unknown> | unknown[]>();
    const unfilled: object[] = [];
    const copyOf = (item: unknown): unknown => {
      if (!isPlainData(item)) return item;
      let copy = copies.get(item);
      if (!copy) {
        copies.set(item, (copy = Array.isArray(item) ? [] : {}));
        unfilled.push(item);
      }
      return copy;
    };
    const root = copyOf(value);
    for (let source = unfilled.pop(); source; source = unfilled.pop()) {
      if (pace?.due()) yield* pausesDue(pace);
      const output = copies.get(source) as Record<string, unknown>;
      for (const [key, item] of Object.entries(source)) if (key !== "warnings") output[key] = copyOf(item);
      const id = identities.get(source) ?? (source as Record<string, unknown>).id;
      if (typeof id === "string") {
        const warnings = forNode(id);
        if (warnings.length) {
          output.warnings = warnings;
          warnings.forEach(record => pending.add(record));
        }
      }
    }
    return root;
  }
  return {
    /** Event records, in the order they were raised. */
    events: events as readonly WarningRecord[],
    commitEgress(): void { pending.forEach(record => emitted.add(record)); pending.clear(); },
    discardEgress(): void { pending.clear(); },
    add(record: WarningRecord): void {
      events.push(record);
      if (record.id !== null) refreshCopies(record.id);
    },
    /**
     * Judge `node` under `rule`: a condition replaces the one held for that key, null removes it. An
     * unchanged condition keeps its record, so one the agent already saw stays out of the summary.
     */
    setCondition(rule: ConditionRule, node: ConditionNode, condition: Omit<Condition, "node"> | null): void {
      const key = conditionKey(rule, node.id);
      const held = conditions.get(key);
      // eslint-disable-next-line no-restricted-syntax -- a condition's own text, not an error's
      const said = (judged: Omit<Condition, "node">): string => JSON.stringify([judged.line, judged.crops, judged.message]);
      if (condition && held && said(held) === said(condition)) { held.node = node; return; }
      if (!condition && !held) return;
      // The replaced record keeps whether it was seen: a rollback can restore it.
      if (held) conditions.delete(key);
      // eslint-disable-next-line no-restricted-syntax -- a condition's own text, not an error's
      if (condition) conditions.set(key, { ...condition, node, rule, record: { id: node.id, message: condition.message } });
      refreshCopies(node.id);
    },
    /** The conditions held now, for the run's end to prune and re-judge. */
    heldConditions(): readonly (Condition & { rule: ConditionRule })[] { return [...conditions.values()]; },
    observe(value: object, id?: string): void {
      id ??= typeof (value as Record<string, unknown>).id === "string" ? (value as { id: string }).id : undefined;
      if (id !== undefined) {
        identities.set(value, id);
        let copies = nodes.get(id);
        if (!copies) nodes.set(id, copies = new Set());
        copies.add(value as Record<string, unknown>);
        const warnings = forNode(id);
        if (warnings.length) (value as Record<string, unknown>).warnings = warnings;
      }
    },
    checkpoint(): WarningCheckpoint { return { events: events.length, conditions: new Map(conditions) }; },
    /**
     * A node replaced mid-verb: the warnings this verb raised on it (since `from`, its checkpoint)
     * belong to the node that took its place. Earlier verbs' records stay: they describe the node as
     * it was, and a rollback restores it.
     */
    retargetNode(fromId: string, to: ConditionNode, from: WarningCheckpoint): void {
      for (const record of events.slice(from.events)) if (record.id === fromId) record.id = to.id;
      for (const [key, held] of [...conditions]) {
        if (held.record.id !== fromId || from.conditions.get(key) === held) continue;
        conditions.delete(key);
        held.node = to;
        held.record.id = to.id;
        conditions.set(conditionKey(held.rule, to.id), held);
      }
    },
    /** Roll back to `checkpoint`: its events stay, and its conditions are restored exactly. */
    discardFrom(checkpoint: WarningCheckpoint): void {
      for (const record of events.splice(checkpoint.events)) forget(record);
      conditions = new Map(checkpoint.conditions);
      for (const id of nodes.keys()) refreshCopies(id);
    },
    project,
    /** Every record the agent hasn't already seen on a handle: events, then conditions, then the crop fold. */
    summary(): string[] {
      const unseen = <T extends { record: WarningRecord }>(items: Iterable<T>): T[] => [...items].filter(item => !emitted.has(item.record));
      const held = unseen(conditions.values());
      const lines = [
        ...events.filter(record => !emitted.has(record)).map(record =>
          // eslint-disable-next-line no-restricted-syntax -- a warning record's field, not an error's text
          (record.id === null ? "" : record.id + " ") + record.message +
          (record.prop === undefined ? "" : " " + record.prop + ": asked for " + JSON.stringify(record.authored) + ", Figma made it " + JSON.stringify(record.realized) + ".")),
        ...held.flatMap(condition => condition.line === null ? [] : [condition.line]),
      ];
      const fold = cropFoldLine(held.flatMap(condition => condition.crops ?? []));
      if (fold) lines.push(fold);
      return lines.map(line => "[warn] " + line);
    },
  };
}

export const warnings = createWarningRegistry();
