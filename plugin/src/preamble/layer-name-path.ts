/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { isNodeIdShaped } from "@framelink/core";
// layer-name-path — an override key spelled by layer names (`"Copy/Title"`), resolved against one
// tree of sublayers to the component-relative id path everything downstream works on.
//
// A name path is an ADDRESS, not a search: names match exactly, case-sensitively, and a key must
// hit one layer. Each `/`-separated name matches a layer anywhere below the previous match, like a
// CSS descendant selector, and the first searches the whole tree. Layer names often hold `/`
// themselves (a nested instance is named after its component, `Icon/Check`), so every way of
// splitting the key is tried, and a layer matches when any split reaches it. There is no escape
// syntax: a split that matches two layers is ambiguous, and the caller refuses it.
//
// Pure, over plain trees, so the grammar is tested without Figma. Kept apart from flcm.find's
// substring search and from slot-name matching, which follow other rules.

/** One sublayer as the resolver sees it: its component-relative id path, its name, its sublayers. */
export interface LayerTreeNode { path: string; name: string; children: readonly LayerTreeNode[] }

/**
 * The tree under `root` (root excluded: it is the instance or component itself, not one of its
 * layers). `pathOf` gives a node's id path, or undefined for a node an id path can't reach on this
 * route, which drops it and everything under it.
 */
export function layerTreeOf(root: { children?: readonly any[] }, pathOf: (node: any) => string | undefined): LayerTreeNode {
  const visit = (node: any): LayerTreeNode[] => {
    const path = pathOf(node);
    if (path === undefined) return [];
    return [{ path, name: node.name, children: (node.children ?? []).flatMap(visit) }];
  };
  return { path: "", name: "", children: (root.children ?? []).flatMap(visit) };
}

/** Every layer under `root` that `key`, read as a name path, reaches, in tree order. */
export function layersAtNamePath(root: LayerTreeNode, key: string): LayerTreeNode[] {
  const hits: LayerTreeNode[] = [];
  // `starts` are the offsets into `key` where the next name may begin, given the ancestors so far.
  const visit = (node: LayerTreeNode, starts: readonly number[]): void => {
    const below = new Set(starts);
    if (node.name !== "") {
      for (const start of starts) {
        if (!key.startsWith(node.name, start)) continue;
        const end = start + node.name.length;
        if (end === key.length) hits.push(node);
        else if (key[end] === "/") below.add(end + 1);
      }
    }
    for (const child of node.children) visit(child, [...below]);
  };
  for (const child of root.children) visit(child, [0]);
  return hits;
}

// Past this many ancestor names, a layer is addressed by its id path instead.
const MAX_ANCESTOR_NAMES = 4;

/**
 * The shortest name path that reaches `target` alone under `root`: its own name, then with the
 * fewest ancestor names, the nearest first. With `alsoIn`, it must also reach exactly one layer
 * there: the key a read of one variant carries onto another. Undefined when none does (two
 * same-named siblings), or when the only one would read as an id path.
 */
export function shortestUniqueNamePath(root: LayerTreeNode, target: LayerTreeNode, alsoIn?: LayerTreeNode): string | undefined {
  const chain = ancestorsOf(root, target);
  if (!chain || target.name === "") return undefined;
  const named = chain.filter((a) => a.name !== "");
  for (let size = 0; size <= Math.min(named.length, MAX_ANCESTOR_NAMES); size++) {
    for (const picked of nearestFirstCombinations(named.length, size)) {
      const key = [...picked.map((i) => named[i].name), target.name].join("/");
      if (isNodeIdShaped(key)) continue;
      const hits = layersAtNamePath(root, key);
      if (hits.length === 1 && hits[0] === target && (!alsoIn || layersAtNamePath(alsoIn, key).length === 1)) return key;
    }
  }
  return undefined;
}

/** The layer at id path `path` under `root`, or undefined. */
export function layerAtPath(root: LayerTreeNode, path: string): LayerTreeNode | undefined {
  for (const child of root.children) {
    if (child.path === path) return child;
    const found = layerAtPath(child, path);
    if (found) return found;
  }
  return undefined;
}

/** Every layer under `root`, in tree order. */
export function allLayers(root: LayerTreeNode): LayerTreeNode[] {
  return root.children.flatMap((child) => [child, ...allLayers(child)]);
}

// The layers between `root` and `target`, outermost first; undefined when `target` isn't under it.
function ancestorsOf(root: LayerTreeNode, target: LayerTreeNode): LayerTreeNode[] | undefined {
  for (const child of root.children) {
    if (child === target) return [];
    const below = ancestorsOf(child, target);
    if (below) return [child, ...below];
  }
  return undefined;
}

// Index sets of `size` out of `count` ancestors (outermost first), each ascending, ordered so the
// ones closest to the target come first: `Copy/Title` before `Card/Title`.
function nearestFirstCombinations(count: number, size: number): number[][] {
  const out: number[][] = [];
  const pick = (from: number, chosen: number[]): void => {
    if (chosen.length === size) { out.push([...chosen].reverse()); return; }
    for (let i = from; i >= 0; i--) pick(i - 1, [...chosen, i]);
  };
  pick(count - 1, []);
  return out;
}
