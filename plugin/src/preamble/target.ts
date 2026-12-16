/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// target — the grammar every verb addresses a node by (a bare string: id or flcm/key; anything
// carrying an `id`, like a handle) and its one resolver. Read and write verbs both come
// here, so an id or key can't resolve differently depending on which verb named it.

import { sceneFigma as figma, invalidateSceneAccess } from "./scene-access.js";
import { loadedWorkingPage } from "./working-page.js";
import type { Target } from "./ir.js";
import { keyedDescendants, readKey } from "./identity.js";
import { isNodeIdShaped } from "@framelink/core";
import { assertNodeStillOnCanvas } from "./freshness.js";
import { isReadableSceneNode } from "./scene-readability.js";
import { ConcurrentEditError, FlcmError } from "./flcm-error.js";

// Whether a value has a target's shape — the one predicate every verb that tells a target apart from
// another argument (instance specs, swaps, component/variants subjects, clone's props-or-parent)
// asks, so they refuse the same non-targets with the same sentence.
export function isTargetShaped(value: unknown): value is Target {
  if (typeof value === "string") return value.trim().length > 0;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return typeof (value as { id?: unknown }).id === "string";
}

export const COMPONENT_TARGET_HINT = "a component's node id (a read's `componentId`), an flcm/key, or a handle from flcm.find";

// Component target syntax is shared by new instances and swaps; prepare resolves live identity.
export function compileSwapTarget(raw: unknown, subject: string): Target {
  if (!isTargetShaped(raw)) {
    throw new FlcmError("authoring", "the component to swap to must be " + COMPONENT_TARGET_HINT + " — got " + JSON.stringify(raw) + ".", {
      path: subject + ".componentId",
    });
  }
  return raw;
}

// A pluginData scan searches this. Default is the session's working page; a verb's `within` narrows it (resolved by the
// same shape rules). PageNode and any container SceneNode both satisfy this.
export type ScanRoot = (PageNode | SceneNode) & ChildrenMixin;

// Anything carrying a string `id` — a render Handle, a slim handle, a read POJO. Its `id` is a live-node id.
function hasId(value: unknown): value is { id: string } {
  return !!value && typeof value === "object" && typeof (value as { id: string }).id === "string";
}

// getNodeByIdAsync, treating a removed node as absent (the live API already returns null for removed; the
// guard keeps any stale reference honest). Async because the manifest declares
// `documentAccess: dynamic-page` — the sync getNodeById throws under it — which is what makes every
// target-taking verb below async. Cast to SceneNode — every resolvable target is one in practice, and the
// read/edit verbs that consume this operate on scene nodes.
async function byId(id: string): Promise<SceneNode | null> {
  const node = await figma.getNodeByIdAsync(id);
  return node && !node.removed ? node as SceneNode : null;
}

function scanKey(key: string, root: ScanRoot): SceneNode[] {
  return keyedDescendants(root).filter((n) => isReadableSceneNode(n) && readKey(n) === key);
}

// What a target names in the document: a live node, or an id naming none. Only an id or a handle can
// come back absent — a lookup by id is document-wide, so "no live node" is a true statement — while a
// key that matches nothing throws, since a key search covers one scope and a miss there is more often
// a typo or the wrong page.
export type TargetLookup = { node: SceneNode } | { absentId: string };

// Look a target up. `within` scopes the key scan (default: the working page); it is itself a target,
// resolved by the same rules, so `within: 'card'` searches inside the node keyed "card".
export async function lookUpTarget(target: Target, within?: Target): Promise<TargetLookup> {
  invalidateSceneAccess();
  if (typeof target === "string") return lookUpString(target, within);
  if (hasId(target)) {
    // An `id` field is live identity only: a key there (an editMany entry's id) is never searched for.
    if (!isNodeIdShaped(target.id)) {
      throw new FlcmError("authoring", `${JSON.stringify(target.id)} isn't a node id (ids look like "12:34"). An id field takes the layer's id, not its key: look the id up with flcm.findOne({ key: ${JSON.stringify(target.id)} }).`);
    }
    return lookUpId(target.id);
  }
  throw new FlcmError("authoring", `cannot resolve target ${JSON.stringify(target)} — pass a node id, an flcm/key, or a handle.`);
}

// Resolve a target to a live node, or throw. Every verb but remove needs the node to do its work.
export async function resolveTarget(target: Target, within?: Target): Promise<SceneNode> {
  const found = await lookUpTarget(target, within);
  if ("absentId" in found) {
    throw new FlcmError("authoring", `no live node has the id ${JSON.stringify(found.absentId)}: it may have been deleted. Find it again with flcm.find.`);
  }
  return found.node;
}

async function lookUpId(id: string): Promise<TargetLookup> {
  const node = await byId(id);
  return node ? { node } : { absentId: id };
}

// A bare string is read by its shape: one spelled like a node id is an id, anything else is an flcm/key.
// Keys can't take an id's shape (compile-nodes.ts base), so the two never compete, and an id costs one
// lookup with no search of the page.
async function lookUpString(target: string, within?: Target): Promise<TargetLookup> {
  if (!target.trim()) {
    throw new FlcmError("authoring", "empty target — pass a node id, an flcm/key, or a handle.");
  }
  if (isNodeIdShaped(target)) return lookUpId(target);
  const byKey = scanKey(target, await resolveScanRoot(within));
  if (byKey.length === 1) return { node: byKey[0] };
  if (byKey.length > 1) {
    throw new FlcmError(
      "authoring",
      `target ${JSON.stringify(target)} is ambiguous — ${byKey.length} nodes carry the flcm/key ${JSON.stringify(target)}. ` +
        `Keys must be unique; scope with \`within\`, or address a specific node by id.`,
    );
  }
  throw new FlcmError(
    "authoring",
    `no node found for target ${JSON.stringify(target)}: it isn't spelled like a node id, and no node in the searched scope carries it as an flcm/key. ` +
      "Check the spelling, or find the node with flcm.find.",
  );
}

/**
 * Targets resolved AHEAD of a verb's seal, handed to its sync phase as a lookup.
 *
 * Resolution is the one document read that has to be async under `dynamic-page` (getNodeByIdAsync,
 * page loads), and a mutating verb decides nothing about the document until the synchronous
 * stretch right before its seal (mutation-lock.ts). So a verb resolves every target its input
 * names — a component, a swap value, a definition's default — in prepare, and its gate asks this
 * for the node. A resolution that FAILED is kept as its error and thrown from the gate, so a bad
 * id refuses with the message it always had, from the phase every refusal comes from.
 *
 * `node` never returns a removed node: the gate reads the document as it stands at the seal, and a
 * node deleted during the resource loads is gone from it.
 */
export interface ResolvedTargets {
  resolve(target: Target): Promise<void>;
  /** Sync. Throws the resolution's own error, or a freshness refusal for a target prepare never asked for. */
  node(target: Target, path: string): SceneNode;
  /**
   * Read the main component of a nested instance an override names, ahead of the seal: a main
   * component has no sync read under dynamic-page. Resolves to it, or null when it can't be read
   * (a library the file can't reach).
   */
  resolveMainComponent(instance: InstanceNode): Promise<ComponentNode | null>;
  /** Sync. The main resolved for the instance with this id, null when unreadable; a freshness refusal when prepare never read it. */
  mainComponent(instanceId: string, path: string): ComponentNode | null;
}

// The cache key is the target's FORM plus its value: a bare string may be a key, so it is a different
// ask from a handle carrying the same id.
function targetCacheKey(target: Target): string {
  if (typeof target === "string") return "s:" + target;
  if (hasId(target)) return "h:" + target.id;
  return "?:" + JSON.stringify(target);
}

export function createResolvedTargets(): ResolvedTargets {
  const entries = new Map<string, { node: SceneNode } | { error: unknown }>();
  const mains = new Map<string, ComponentNode | null>();
  return {
    async resolveMainComponent(instance) {
      if (!mains.has(instance.id)) mains.set(instance.id, await instance.getMainComponentAsync());
      return mains.get(instance.id)!;
    },
    mainComponent(instanceId, path) {
      const main = mains.get(instanceId);
      // Prepare read the words that ask, so a miss is a layer that became an instance since.
      if (main === undefined) throw new ConcurrentEditError({ path, changed: "the layer at this path became an instance" });
      return main;
    },
    async resolve(target) {
      const key = targetCacheKey(target);
      if (entries.has(key)) return;
      try {
        entries.set(key, { node: await resolveTarget(target) });
      } catch (error) {
        entries.set(key, { error });
      }
    },
    node(target, path) {
      const entry = entries.get(targetCacheKey(target));
      // Prepare decides WHICH values are targets from the document as it stood then (a property's
      // declared type, a definition's). A miss here means that decision no longer holds at the seal.
      if (!entry) {
        throw new ConcurrentEditError({
          path,
          changed: "a definition that decides what " + JSON.stringify(target) + " refers to changed",
        });
      }
      if ("error" in entry) throw entry.error;
      assertNodeStillOnCanvas(entry.node, path);
      return entry.node;
    },
  };
}

export async function resolveScanRoot(within: Target | undefined): Promise<ScanRoot> {
  if (within == null) return loadedWorkingPage();
  const node = await resolveTarget(within);
  if (!("findAll" in node)) {
    throw new FlcmError("authoring", `\`within\` target resolved to a ${node.type} with no children to search — pass a container (frame/group/section) or a page.`);
  }
  return node;
}
