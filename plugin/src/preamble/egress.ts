/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Egress: what a value the agent returns or logs looks like once it leaves the run. One walk over the
// value, which projects each read node it meets to the compact wire shape as the node is now (an
// edited read prints by the same rules), attaches the warnings standing on each node, and copies the
// agent's own data whole. For the result it ends in the JSON text the host forwards untouched.
//
// A read node is known by its read's snapshot map (core readNodeContext), never by a registration:
// a copy the agent made isn't in it, so it leaves whole. Only a read's wrappers and flcm's small
// returns (handles, measure results, verb returns, token entries) are registered. State is
// module-level on purpose: a factory evaluation is one run, so registrations die with the run.
import {
  projectReadNodeSteps,
  projectReadSteps,
  readContext,
  readNodeContext,
  type EgressPath,
  type ReadEgress,
  type SimplifiedNode,
  type SimplifyResult,
} from "@framelink/core";
import { isPlainData } from "./plain-data.js";
import { warnings, type WarningRecord } from "./warnings.js";
import { refuseIfRunFinished } from "./host.js";
import { FlcmError } from "./flcm-error.js";
import { finishWorkNow, finishWorkPaced, pausesDue, type PausableWork, type ThreadPacer } from "../thread-pacer.js";
import { readNodeIdentity, type IsFigmaNode, type NodeIdentity } from "../serialize.js";
import { TOKEN_ENTRY_MARK, type TokenEntryKind } from "./token-mark.js";

/** Where an egress copy is going. Only the result is read by the server's renderer, so only it is marked. */
export type EgressChannel = "result" | "console";

type Registration =
  // flcm's own small return: shown with the warnings standing on every node in it.
  | { kind: "handle" }
  | { kind: "token"; tokenKind: TokenEntryKind }
  // A get result, and a read's components map: each projects with the read it came from.
  | { kind: "get"; read: SimplifyResult }
  | { kind: "components"; read: SimplifyResult };

const registrations = new WeakMap<object, Registration>();

/** Hand out a get result: its root and components project together, as one read. */
export function registerGetResult(result: object, read: SimplifyResult): void {
  registrations.set(result, { kind: "get", read });
  registrations.set(read.components, { kind: "components", read });
}

/**
 * Hand out a handle (a slim read, a measure result, a verb's return) on `nodeId` or its own `id`: it
 * shows that node's warnings live in the script and at egress. A runtime whose run already replied
 * refuses: nothing will carry the handle out, and a stored flcm reading on must fail loud.
 */
export function registerHandle(value: object, nodeId?: string): void {
  refuseIfRunFinished();
  warnings.observe(value, nodeId);
  registrations.set(value, { kind: "handle" });
}

/** A designTokens entry: leaves the run as itself, edited or not, marked with its kind on the result. */
export function registerTokenEntry(value: object, tokenKind: TokenEntryKind): void {
  registrations.set(value, { kind: "token", tokenKind });
}

/** Register each returned node so extracting a child keeps its diagnostics at egress. */
export function registerResult(value: unknown): void {
  if (!value || typeof value !== "object") return;
  if ("id" in value && typeof value.id === "string") registerHandle(value);
  for (const [key, item] of Object.entries(value)) if (key !== "warnings") registerResult(item);
}

const UNDEFINED_FIELDS_NAMED = 10;

function undefinedFieldsWarning(paths: readonly EgressPath[]): string | null {
  if (paths.length === 0) return null;
  const named = paths.slice(0, UNDEFINED_FIELDS_NAMED).map(spellPath).join(", ");
  const more = paths.length > UNDEFINED_FIELDS_NAMED ? ` and ${paths.length - UNDEFINED_FIELDS_NAMED} more` : "";
  return `${paths.length} returned field(s) were undefined and dropped from the result: ${named}${more}.`;
}

/** `a.b[0].c`: the path from the returned value, as the agent's code would spell it. */
function spellPath(path: EgressPath | undefined): string {
  let spelled = "";
  for (let at = path; at; at = at.up)
    spelled = (typeof at.key === "number" ? `[${at.key}]` : at.up ? `.${at.key}` : at.key) + spelled;
  return spelled;
}

/**
 * The egress copy of a logged value (the whole argument list), with the warnings it carries committed
 * as delivered. Synchronous, so it holds the value as logged: an object that may be a live node passes
 * through by reference, for the host to ask Figma about (serialize.ts snapshotForWire).
 */
export function projectForEgress(value: unknown, channel: "console"): unknown {
  return finishWorkNow(egress(value, { channel, pace: undefined, isFigmaNode: undefined }));
}

/**
 * The result as the JSON text the host sends, or undefined when the code returned nothing. Pauses
 * when `pace` asks, so Figma keeps its thread while a whole-page read is projected. A live node
 * anywhere in it is refused, with its path; Figma is asked about each object that could be one.
 *
 * A returned field the agent left undefined is named in one warning: JSON drops it, so the agent would
 * see `{ a }` with no sign `b` was returned. A read node's own fields count, since simplify never
 * leaves one undefined; inside flcm's handles and below a read node's fields they don't, and undefined
 * array items are out of scope, since JSON makes them null.
 */
export async function resultForEgress(value: unknown, pace: ThreadPacer, isFigmaNode: IsFigmaNode): Promise<string | undefined> {
  const out = await finishWorkPaced(egress(value, { channel: "result", pace, isFigmaNode }));
  return out === undefined ? undefined : JSON.stringify(out);
}

/** Whose data a value is, which decides what its walk does beyond copying it. */
type Scope =
  // The agent's own: its undefined fields are named.
  | "own"
  // A handle's: its nodes carry their warnings, and a `warnings` field held on it is stale.
  | "handle"
  // Under a read node's field: copied as held.
  | "read";

interface Pass {
  channel: EgressChannel;
  pace: ThreadPacer | undefined;
  isFigmaNode: IsFigmaNode | undefined;
  ancestors: Set<object>;
  undefinedPaths: EgressPath[];
  /** The warnings standing on each node id, indexed once: the registry can't change mid-pass. */
  warningsById: Map<string, WarningRecord[]>;
  delivered: Set<WarningRecord>;
  /** Figma's answer for each object it was asked about, so an object met twice is asked once. */
  figmaNodes: WeakMap<object, boolean>;
  read: ReadEgress;
}

function* egress(value: unknown, { channel, pace, isFigmaNode }: Pick<Pass, "channel" | "pace" | "isFigmaNode">): PausableWork<unknown> {
  const pass: Pass = {
    channel,
    pace,
    isFigmaNode,
    ancestors: new Set(),
    undefinedPaths: [],
    warningsById: warnings.indexById(),
    delivered: new Set(),
    figmaNodes: new WeakMap(),
    read: undefined!,
  };
  pass.read = {
    scheduler: pace?.due,
    names: true,
    copy: (item, at) => walk(item, at, "read", pass),
    undefinedField: channel === "result" ? (at) => pass.undefinedPaths.push(at) : undefined,
    finished: (node) => attachWarnings(node as unknown as Record<string, unknown>, node.id, pass),
    ancestors: pass.ancestors,
    refuseCycle: () => {
      throw cycleRefusal(channel);
    },
    lengths: new WeakMap(),
  };
  const out = yield* walk(value, undefined, "own", pass);
  warnings.markDelivered(pass.delivered);
  const undefinedFields = undefinedFieldsWarning(pass.undefinedPaths);
  if (undefinedFields) warnings.add({ id: null, message: undefinedFields });
  return out;
}

function attachWarnings(out: Record<string, unknown>, id: unknown, pass: Pass): void {
  const records = typeof id === "string" ? pass.warningsById.get(id) : undefined;
  if (!records) return;
  out.warnings = records;
  for (const record of records) pass.delivered.add(record);
}

function cycleRefusal(channel: EgressChannel): FlcmError {
  return new FlcmError(
    "authoring",
    "a value your code " + (channel === "result" ? "returned" : "logged") + " contains itself (a cycle), so it can't be sent back. " +
      "Break the cycle, such as by sending just the ids you need.",
  );
}

// A returned node is refused, where a logged one collapses to its identity: the result is the agent's
// data, read back as what the call produced, and a node there is almost always the live object returned
// for its properties, of which a handle would silently keep three.
function refuseReturnedNode(identity: NodeIdentity, path: string): FlcmError {
  return new FlcmError(
    "authoring",
    "your code returned a live Figma node, which can't be sent back: it is Figma's object, not data, and none of its " +
      "properties would come with it. Return the id string instead: `return node.id` (or `return { id: node.id }`, or an array of ids).",
    {
      path: "return value" + (path === "" ? "" : path.startsWith("[") ? path : "." + path),
      // A removed node's type can't be read; the message names it "removed node (id …)".
      node: "removed" in identity ? { id: identity.id, type: "removed node" } : { id: identity.id, name: identity.name, type: String(identity.type) },
    },
  );
}

function* walk(value: unknown, at: EgressPath | undefined, scope: Scope, pass: Pass): PausableWork<unknown> {
  switch (typeof value) {
    case "bigint":
    case "symbol":
      return value.toString();
    case "function":
      return `[Function ${value.name || "anonymous"}]`;
    case "object":
      break;
    default:
      return value;
  }
  if (value === null) return null;
  if (pass.pace?.due()) yield* pausesDue(pass.pace);
  if (pass.ancestors.has(value)) throw cycleRefusal(pass.channel);
  if (!isPlainData(value)) {
    if (pass.channel === "console") return value;
    if (typeof (value as { id?: unknown }).id === "string") {
      // Asked here, in path order, so a refusal names the first node. Its identity is read first: the
      // script runs on while Figma answers.
      const candidate = value as { id: string } & Record<string, unknown>;
      const identity = readNodeIdentity(candidate);
      let isNode = pass.figmaNodes.get(candidate);
      if (isNode === undefined) {
        yield pass.isFigmaNode!(candidate).then((answer) => { isNode = answer; });
        pass.figmaNodes.set(candidate, isNode!);
      }
      if (isNode) throw refuseReturnedNode(identity, spellPath(at));
    }
    // Figma disowns it, or it never could be a node (a Map, a class instance): its own entries.
    return yield* walkEntries(value, at, scope, pass);
  }
  const registration = registrations.get(value);
  if (registration?.kind === "get" || registration?.kind === "components") {
    pass.ancestors.add(value);
    const out = registration.kind === "get"
      ? yield* walkGetResult(value as Record<string, unknown>, registration.read, at, scope, pass)
      : (yield* projectReadSteps(readContext(registration.read), { nodes: registration.read.nodes, delivered: false }, pass.read)).components;
    pass.ancestors.delete(value);
    return out;
  }
  if (registration?.kind === "token") {
    const out = yield* walkEntries(value, at, "handle", pass);
    return pass.channel === "result" ? { ...(out as object), [TOKEN_ENTRY_MARK]: registration.tokenKind } : out;
  }
  if (registration?.kind === "handle") return yield* walkEntries(value, at, "handle", pass);
  if (readNodeContext(value)) return yield* projectReadNodeSteps(value as SimplifiedNode, pass.read, at);
  return yield* walkEntries(value, at, scope, pass);
}

function* walkEntries(value: object, at: EgressPath | undefined, scope: Scope, pass: Pass): PausableWork<unknown> {
  pass.ancestors.add(value);
  let out: unknown[] | Record<string, unknown>;
  if (Array.isArray(value)) {
    out = [];
    for (let i = 0; i < value.length; i++) out.push(yield* walk(value[i], { up: at, key: i }, scope, pass));
  } else {
    out = {};
    const held = value as Record<string, unknown>;
    for (const key of Object.keys(held)) {
      const item = held[key];
      if (scope === "handle" && key === "warnings") continue;
      if (item === undefined) {
        if (scope === "own" && pass.channel === "result") pass.undefinedPaths.push({ up: at, key });
        continue;
      }
      out[key] = yield* walk(item, { up: at, key }, scope, pass);
    }
    if (scope === "handle") attachWarnings(out, warnings.identityOf(value) ?? held.id, pass);
  }
  pass.ancestors.delete(value);
  return out;
}

/**
 * A get result as it is now: its root and components, while they are still the read's own, project
 * together as one read; anything else on it is copied like the agent's data. Projected components
 * that come out empty are left out, as they are of an untouched read.
 */
function* walkGetResult(result: Record<string, unknown>, read: SimplifyResult, at: EgressPath | undefined, scope: Scope, pass: Pass): PausableWork<unknown> {
  const root = read.nodes[0];
  const ownRoot = result.node === root;
  const ownComponents = result.components === read.components;
  const nodeAt: EgressPath = { up: at, key: "node" };
  const projected = ownRoot || ownComponents
    ? yield* projectReadSteps(readContext(read), { nodes: read.nodes, at: ownRoot ? nodeAt : undefined, delivered: ownRoot, components: ownComponents }, pass.read)
    : undefined;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(result)) {
    const item = result[key];
    if (item === undefined) {
      if (scope === "own" && pass.channel === "result") pass.undefinedPaths.push({ up: at, key });
    } else if (key === "node" && ownRoot) {
      out.node = projected!.nodes[0] ?? hiddenRootMarker(root, projected!, pass);
    } else if (key === "components" && ownComponents) {
      if (Object.keys(projected!.components).length) out.components = projected!.components;
    } else out[key] = yield* walk(item, { up: at, key }, scope, pass);
  }
  return out;
}

// What a get of a hidden root prints: the root's address, and how much the wire left out.
function hiddenRootMarker(root: SimplifiedNode, projected: SimplifyResult, pass: Pass): SimplifiedNode {
  const marker: SimplifiedNode = { id: root.id, visible: false, elided: projected.elided![0].elided };
  pass.read.finished!(marker);
  return marker;
}
