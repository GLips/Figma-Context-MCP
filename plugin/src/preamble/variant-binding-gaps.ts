/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A variant whose layer is unbound where its siblings bind the same layer looks right on the canvas
// and fails only in use: its instances ignore the property, and they show the main component's
// placeholder copy. A raw clone() into a set leaves exactly this, so a read of the set says so
// (canvas-conditions.ts judges it).
//
// Layers correspond across variants by their name path (with an index among same-named siblings)
// and type, since variants routinely differ in structure; a layer one variant lacks is no gap.
import { BINDING_FIELD_WIRE_KEYS, bareName } from "./component-properties.js";

/** A read field, by the wire key Figma stores its binding under. */
const READ_FIELD_FOR_WIRE: Record<string, string> = Object.fromEntries(
  Object.entries(BINDING_FIELD_WIRE_KEYS).map(([field, { wire }]) => [wire, field]),
);

export interface VariantBindingGap {
  /** The layer's name path inside its variant, "Body/Title". */
  layer: string;
  field: string;
  property: string;
  boundIn: number;
  unbound: { id: string; variant: string }[];
}

interface LayerAt { node: any; path: string }

function layersOf(member: any): Map<string, LayerAt> {
  const out = new Map<string, LayerAt>();
  function walk(node: any, path: string[], key: string): void {
    out.set(key, { node, path: path.join("/") });
    // An instance's sublayers belong to its own component's bindings, not this set's.
    if (node.type === "INSTANCE") return;
    const seen = new Map<string, number>();
    for (const child of node.children ?? []) {
      const nth = seen.get(child.name) ?? 0;
      seen.set(child.name, nth + 1);
      // A copy shows a slot's bound FRAME as SLOT (clone-bindings.ts), so the two are one layer.
      const type = child.type === "SLOT" ? "FRAME" : child.type;
      walk(child, [...path, child.name], key + "/" + type + ":" + child.name + "#" + nth);
    }
  }
  walk(member, [], "");
  return out;
}

/** Every layer some variants bind and others, holding the same layer, leave unbound. */
export function findVariantBindingGaps(set: any): VariantBindingGap[] {
  const members = (set.children as any[]).filter((child) => child.type === "COMPONENT");
  const layers = members.map(layersOf);
  const keys = new Set(layers.flatMap((byKey) => [...byKey.keys()]));
  const gaps: VariantBindingGap[] = [];
  for (const key of keys) {
    const holders = members.flatMap((member, i) => {
      const at = layers[i].get(key);
      return at ? [{ member, at, refs: (at.node.componentPropertyReferences ?? {}) as Record<string, string> }] : [];
    });
    const wires = new Set(holders.flatMap(({ refs }) => Object.keys(refs).filter((wire) => refs[wire])));
    for (const wire of wires) {
      const bound = holders.filter(({ refs }) => refs[wire]);
      const unbound = holders.filter(({ refs }) => !refs[wire]);
      if (!unbound.length) continue;
      gaps.push({
        layer: holders[0].at.path || holders[0].member.name,
        field: READ_FIELD_FOR_WIRE[wire] ?? wire,
        property: bareName(mostCommon(bound.map(({ refs }) => refs[wire]))),
        boundIn: bound.length,
        unbound: unbound.map(({ member, at }) => ({ id: at.node.id, variant: member.name })),
      });
    }
  }
  return gaps;
}

// Bound variants may disagree on which property drives the layer; the remedy names the one most use.
function mostCommon(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}
