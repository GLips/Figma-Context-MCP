/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// detach-note — what flcm.detach tells the agent it left behind: the component the frame no longer
// follows, and which customised layers are now frozen plain values. Read from the live instance
// BEFORE detachInstance(): afterwards the instance and every `I…` sublayer id are gone.
//
// No count of the component's other instances: that needs getInstancesAsync, a whole-file scan that
// may load every page, and the number changes nothing the agent would do next.

import { mainComponentRef, decodeComponentProps, type MainComponentLike } from "./node-to-snapshot.js";

const LISTED_OVERRIDES = 5;

// Plugin data is a plugin's bookkeeping (flcm's own stamps among it), not a value anyone sees, so
// Figma listing it as an override would only mislead the agent about what it froze.
const UNSEEN_OVERRIDE_FIELDS = new Set(["pluginData", "sharedPluginData"]);

/**
 * The note's text. `main` is what getMainComponentAsync answered; null for a library component the
 * file can't reach, which the note says rather than inventing a name.
 */
export function describeDetachedInstance(instance: any, main: MainComponentLike | null): string {
  return "flcm.detach: this frame no longer follows " + describeComponentLeft(instance, main) +
    "; later changes to the component won't reach it. " + describeBakedOverrides(instance);
}

// Named in the read path's terms (mainComponentRef / decodeComponentProps), so the note and a read
// of the instance call the component the same thing.
function describeComponentLeft(instance: any, main: MainComponentLike | null): string {
  const ref = mainComponentRef(main);
  if (!ref) return "its component (flcm could not read which one: a library component this file can't reach)";
  if (!ref.set) return "component " + JSON.stringify(ref.name);
  const variant = Object.entries(decodeComponentProps(instance) ?? {})
    .filter(([, prop]) => prop.type === "VARIANT")
    .map(([axis, prop]) => axis + "=" + String(prop.value));
  return "component set " + JSON.stringify(ref.set.name) + " (" + (variant.length ? variant.join(", ") : ref.name) + ")";
}

function describeBakedOverrides(instance: any): string {
  const overrides = (instance.overrides as readonly { id: string; overriddenFields: readonly string[] }[])
    .map(({ id, overriddenFields }) => ({ id, overriddenFields: overriddenFields.filter((field) => !UNSEEN_OVERRIDE_FIELDS.has(field)) }))
    .filter(({ overriddenFields }) => overriddenFields.length > 0);
  if (!overrides.length) return "It had no overrides: its layers are copies of the component's.";
  const layers = new Map<string, any>([[instance.id, instance], ...instance.findAll().map((n: any) => [n.id, n] as const)]);
  const nameCounts = new Map<string, number>();
  for (const node of layers.values()) nameCounts.set(node.name, (nameCounts.get(node.name) ?? 0) + 1);
  const entries = overrides.map(({ id, overriddenFields }) => {
    const node = layers.get(id);
    // A miss is possible: overrides carries Figma's native ids, while the scene view can alias a
    // moved slot child's id. The note must never be why a detach fails.
    const label = node === instance ? "the frame itself"
      : node === undefined ? "a layer flcm could not name"
      : JSON.stringify(nameCounts.get(node.name)! > 1 ? pathWithin(instance, node) : node.name);
    return label + " (" + overriddenFields.join(", ") + ")";
  });
  const shown = entries.slice(0, LISTED_OVERRIDES).join(", ");
  const more = entries.length - LISTED_OVERRIDES;
  return "Overrides now baked in as plain values: " + shown + (more > 0 ? ", and " + more + " more" : "") + ".";
}

/** A sublayer's name path below the instance, for a name the instance's tree repeats. */
function pathWithin(instance: any, node: any): string {
  const names: string[] = [];
  for (let at = node; at && at !== instance; at = at.parent) names.unshift(at.name);
  return names.join(" / ");
}
