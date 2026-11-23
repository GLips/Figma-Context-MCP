/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A variant's axes ARE its layer name ("Size=Large, State=Default"): Figma parses them out of it,
// trimming around "=" and ",". Every reading and spelling of that grammar lives here, so a set's
// uniqueness rule and a new member's name can't disagree about what one variant is.

/** The axis/value pairs a variant name spells, in its own order. */
export function variantPairsOf(name: string): [axis: string, value: string][] {
  return name.split(",").map((pair) => {
    const [axis = "", value = ""] = pair.split("=").map((word) => word.trim());
    return [axis, value];
  });
}

export function spellVariantName(pairs: readonly (readonly [string, string])[]): string {
  return pairs.map(([axis, value]) => axis + "=" + value).join(", ");
}

/** Two names with the same pairs in any order are the same variant. */
export function variantKeyOf(name: string): string {
  return variantPairsOf(name).map(([axis, value]) => axis + "=" + value).sort().join(", ");
}

/** Which axes a name spells, order-free: every member of a set must spell the same ones. */
export function variantAxesOf(name: string): string {
  return variantPairsOf(name).map(([axis]) => axis).sort().join(", ");
}
