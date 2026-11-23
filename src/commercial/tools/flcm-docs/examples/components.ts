/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import type { Flcm, NodeSpec } from "@framelink/plugin/schema";

// The component-instantiation worked example. Authored against the REAL typed surface (Flcm), so a
// change to instance/get/find breaks this file's typecheck rather than shipping a stale example. The
// generator inlines only the marked region below (see examples.ts).
export async function componentsExample(flcm: Flcm) {
  // example:start
  // A toolbar from the file's Button set. Read it first: the `components` sidecar lists its property
  // names and sublayer paths, e.g. { Size: { type: "variant", variantOptions: [...] }, Label: { type: "text" } }.
  const button = await flcm.findOne({ type: "COMPONENT_SET", name: "Button" });
  const { components } = await flcm.get(button);

  const toolbar: NodeSpec = {
    type: "FRAME",
    key: "toolbar",
    layout: { mode: "row", gap: 8, padding: 12 },
    children: [
      // The variant is picked by its axes, as a whole combination.
      {
        type: "INSTANCE",
        componentId: button,
        key: "save",
        componentProperties: { Size: "Large", State: "Default", Label: "Save" },
      },
      // Plus a root-level override (width) and a sublayer override by component-relative path.
      {
        type: "INSTANCE",
        componentId: button,
        key: "cancel",
        width: 120,
        componentProperties: { Size: "Large", Label: "Cancel" },
        overrides: { "11:9": { fill: "#B91C1C" } },
      },
    ],
  };
  const out = await flcm.render(toolbar);

  // Slot content goes in by the slot's name, which every variant shares, so no sublayer path is read.
  const card = await flcm.findOne({ type: "COMPONENT_SET", name: "Card" });
  await flcm.render({
    type: "FRAME",
    layout: { mode: "column", gap: 16 },
    top: 120,
    children: [
      {
        type: "INSTANCE",
        componentId: card,
        componentProperties: { Density: "Compact" },
        slots: { Content: [{ type: "TEXT", text: "Compact card" }] },
      },
      {
        type: "INSTANCE",
        componentId: card,
        componentProperties: { Density: "Comfortable" },
        slots: { Content: [{ type: "TEXT", text: "Comfortable card" }] },
      },
    ],
  });

  await flcm.clone(out.children![0], { name: "Save (copy)" }, "toolbar");
  return { toolbar: out.id, definitions: Object.keys(components ?? {}) };
  // example:end
}
