/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// variable-modes — a node's explicit variable modes (`variableModes: { Palette: "Dark" }`): which mode
// of a collection the node and its subtree show, overriding what it inherits. Read and written on the
// frame that sets it only; its children inherit and say nothing.
//
// Collections and modes are each named by a name or an id, the way tokens are. Which collection a name
// means follows TokenLookups' tiers: the file's local collections first; when none has the name, the
// enabled libraries' collections. A read prints a collection's name only when writing it back finds
// that same collection from any page, and a mode's name only when no other mode of its collection
// shares it; otherwise each keeps its id.
//
// Negative space: a page's explicit mode, and the modes a node resolves through inheritance, are left
// out on purpose (fig-179): a read states what a node sets, never what it receives.
import { sceneFigma as figma } from "./scene-access.js";
import { FlcmError } from "./flcm-error.js";
import { closestWords } from "./validate.js";
import type { VariableModeRef } from "./ir.js";
import type { LibraryCollectionListing } from "./tokens.js";

// ---- compile ----

const COLLECTION_ID = /^VariableCollectionId:/;

/** Compile the `variableModes` word: collection → mode name or id, or null to inherit again. */
export function compileVariableModes(raw: unknown, at: string): VariableModeRef[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new FlcmError("authoring", 'must be an object of collection → mode, like { Palette: "Dark" } (null inherits again) — got ' + JSON.stringify(raw) + ".", { path: at });
  }
  return Object.entries(raw).map(([collection, mode]): VariableModeRef => {
    const word = at + "." + collection;
    if (!collection.trim()) throw new FlcmError("authoring", "a collection is named by its name or id; got an empty key.", { path: at });
    if (mode !== null && (typeof mode !== "string" || !mode.trim())) {
      throw new FlcmError("authoring", "must be the mode's name or id, or null to inherit the collection's mode from the parent again — got " + JSON.stringify(mode) + ".", { path: word });
    }
    return { token: "variableMode", collection, mode, word };
  });
}

// ---- prepare ----

/** What a mode ref resolved to: the collection object Figma's setters take, and the mode id (null clears). */
export interface ResolvedVariableMode {
  collection: VariableCollection;
  modeId: string | null;
}

/** The tiers a collection name reaches, loaded by the caller (TokenLookups) once per run. */
export interface CollectionReach {
  local(): Promise<VariableCollection[]>;
  library(): Promise<readonly LibraryCollectionListing[]>;
}

const LIST_CAP = 5;
const listed = (items: readonly string[]) =>
  items.slice(0, LIST_CAP).join(", ") + (items.length > LIST_CAP ? ", and " + (items.length - LIST_CAP) + " more" : "");

/** Resolve one ref before the seal: an unknown or ambiguous collection or mode refuses, listing the candidates. */
export async function resolveVariableModeRef(ref: VariableModeRef, reach: CollectionReach): Promise<ResolvedVariableMode> {
  const collection = await collectionFor(ref, reach);
  return { collection, modeId: ref.mode === null ? null : modeIdIn(collection, ref.mode, ref.word) };
}

async function collectionFor(ref: VariableModeRef, reach: CollectionReach): Promise<VariableCollection> {
  const named = ref.collection;
  if (COLLECTION_ID.test(named)) {
    const byId = await figma.variables.getVariableCollectionByIdAsync(named);
    if (byId) return byId;
    throw new FlcmError("authoring", "no variable collection has the id " + JSON.stringify(named) + " in this file — it may be deleted, or from a library this file hasn't enabled. Name it instead.", { path: ref.word });
  }
  const local = (await reach.local()).filter((c) => c.name === named);
  if (local.length === 1) return local[0];
  if (local.length > 1) {
    throw new FlcmError("authoring", local.length + " local collections are named " + JSON.stringify(named) + " — name one by id: " + listed(local.map((c) => c.id)) + ".", { path: ref.word });
  }
  const libraries = (await reach.library()).filter(({ collection }) => collection.name === named);
  if (libraries.length > 1) {
    throw new FlcmError("authoring", libraries.length + " enabled libraries have a collection named " + JSON.stringify(named) + " (" +
      listed(libraries.map(({ collection }) => JSON.stringify(collection.libraryName))) + ") — name the one you mean by its id, as a read of a frame using it shows.", { path: ref.word });
  }
  if (libraries.length === 1) return importLibraryCollection(libraries[0], ref);
  const names = [...(await reach.local()).map((c) => c.name), ...(await reach.library()).map(({ collection }) => collection.name)];
  const near = closestWords(named, names);
  throw new FlcmError(
    "authoring",
    "no variable collection is named " + JSON.stringify(named) + " in this file or its enabled libraries" +
      (near.length ? ". Nearest: " + listed(near.map((n) => JSON.stringify(n))) : names.length ? ". Collections: " + listed(names.map((n) => JSON.stringify(n))) : ", which have none") + ".",
    { path: ref.word },
  );
}

// A plugin reaches a library collection only through one of its variables: importing one brings the
// collection into the file, which is what a mode switch needs anyway.
async function importLibraryCollection({ collection, variables }: LibraryCollectionListing, ref: VariableModeRef): Promise<VariableCollection> {
  const first = variables?.[0];
  const imported = first && (await figma.variables.importVariableByKeyAsync(first.key).catch(() => null));
  const reached = imported && (await figma.variables.getVariableCollectionByIdAsync(imported.variableCollectionId));
  if (reached) return reached;
  throw new FlcmError("figma", "the library collection " + JSON.stringify(collection.name) + " (" + JSON.stringify(collection.libraryName) + ") " +
    (first ? "could not be imported" : "has no variables, so Figma gives this file no way to reach it") + ". Set its mode in Figma, or name a collection this file holds.", { path: ref.word });
}

function modeIdIn(collection: VariableCollection, mode: string, word: string): string {
  if (collection.modes.some((m) => m.modeId === mode)) return mode;
  const named = collection.modes.filter((m) => m.name === mode);
  if (named.length === 1) return named[0].modeId;
  const modes = collection.modes.map((m) => JSON.stringify(m.name) + " (" + m.modeId + ")");
  throw new FlcmError(
    "authoring",
    (named.length ? named.length + " modes of " + JSON.stringify(collection.name) + " are named " + JSON.stringify(mode) + " — name one by id"
      : "the collection " + JSON.stringify(collection.name) + " has no mode " + JSON.stringify(mode)) + ". Its modes: " + listed(modes) + ".",
    { path: word },
  );
}

// ---- apply ----

/** Write each mode the node sets; null hands the collection back to the parent's mode. */
export function applyVariableModes(node: SceneNode, modes: readonly ResolvedVariableMode[] | undefined): void {
  for (const { collection, modeId } of modes ?? []) {
    if (modeId === null) node.clearExplicitVariableModeForCollection(collection);
    else node.setExplicitVariableModeForCollection(collection, modeId);
  }
}

// ---- read ----

/** Mode id → name, for each mode whose name a write finds it by: no other mode of the collection shares it. */
export function uniquelyNamedModes(collection: VariableCollection): Record<string, string> {
  const names = collection.modes.map((m) => m.name);
  return Object.fromEntries(collection.modes.filter((m) => names.indexOf(m.name) === names.lastIndexOf(m.name)).map((m) => [m.modeId, m.name]));
}

/** Whether writing this collection's name back finds it again from any page — the read's cue to drop its id. */
export async function collectionNameBinds(collection: VariableCollection, reach: CollectionReach): Promise<boolean> {
  const local = (await reach.local()).filter((c) => c.name === collection.name);
  if (local.length) return local.length === 1 && local[0].id === collection.id;
  const library = (await reach.library()).filter((l) => l.collection.name === collection.name);
  return library.length === 1 && library[0].collection.key === collection.key;
}
