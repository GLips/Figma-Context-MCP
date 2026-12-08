/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * Figma's own export of a subtree (`exportAsync({ format: "JSON_REST_V1" })`), decoded by the
 * shared REST decoder, reshaped into the snapshot the scene walk would have built for the same
 * nodes. The walk is the reference: a full read assembles exported chunks and walked containers
 * into one tree, and a script reading `readOnlySource` must not tell which produced a node.
 *
 * REST leaves a default out where the plugin states it, says a field on types whose plugin
 * interface lacks it, and spells a few values its own way. What only a live lookup can fill
 * (token names, vector paths, text runs, annotations, a chunk root's placement) is patched by the
 * caller, not here.
 */
import type { NodeSnapshot, SnapshotEffect, SnapshotPaint } from "@framelink/core/snapshot";
import {
  sceneChildLayoutOf,
  sceneFieldAppliesUnder,
  sceneTypeDeclares,
  type SceneChildLayout,
  type SceneFieldName,
} from "./scene-fields.js";

type SnapshotField = keyof NodeSnapshot;

/**
 * The scene field each snapshot field is read from in the walk (node-to-snapshot.ts). A snapshot
 * field whose source the node's type doesn't declare, or its parent's layout doesn't apply, is one
 * the walk never states. Fields with no entry (identity, tokens, the main component) always pass.
 */
const SCENE_SOURCE: Partial<Record<SnapshotField, SceneFieldName>> = {
  visible: "visible",
  locked: "locked",
  blendMode: "blendMode",
  constraints: "constraints",
  vectorPaths: "vectorPaths",
  componentPropertyReferences: "componentPropertyReferences",
  absoluteBoundingBox: "absoluteBoundingBox",
  ownSize: "width",
  ownOrigin: "x",
  minWidth: "minWidth",
  maxWidth: "maxWidth",
  minHeight: "minHeight",
  maxHeight: "maxHeight",
  layoutSizingHorizontal: "layoutSizingHorizontal",
  layoutSizingVertical: "layoutSizingVertical",
  layoutAlign: "layoutAlign",
  layoutGrow: "layoutGrow",
  layoutPositioning: "layoutPositioning",
  preserveRatio: "targetAspectRatio",
  textAutoResize: "textAutoResize",
  rotation: "rotation",
  gridColumnAnchorIndex: "gridColumnAnchorIndex",
  gridRowAnchorIndex: "gridRowAnchorIndex",
  gridColumnSpan: "gridColumnSpan",
  gridRowSpan: "gridRowSpan",
  gridChildHorizontalAlign: "gridChildHorizontalAlign",
  gridChildVerticalAlign: "gridChildVerticalAlign",
  clipsContent: "clipsContent",
  layoutMode: "layoutMode",
  overflowDirection: "overflowDirection",
  paddingTop: "paddingTop",
  paddingRight: "paddingRight",
  paddingBottom: "paddingBottom",
  paddingLeft: "paddingLeft",
  primaryAxisAlignItems: "primaryAxisAlignItems",
  counterAxisAlignItems: "counterAxisAlignItems",
  counterAxisAlignContent: "counterAxisAlignContent",
  layoutWrap: "layoutWrap",
  itemSpacing: "itemSpacing",
  counterAxisSpacing: "counterAxisSpacing",
  gridColumnTracks: "gridColumnSizes",
  gridRowTracks: "gridRowSizes",
  gridRowGap: "gridRowGap",
  gridColumnGap: "gridColumnGap",
  strokeWeight: "strokeWeight",
  strokeDashes: "dashPattern",
  strokeAlign: "strokeAlign",
  individualStrokeWeights: "strokeWeight",
  opacity: "opacity",
  cornerRadius: "cornerRadius",
  rectangleCornerRadii: "cornerRadius",
  componentKey: "key",
  componentDescription: "description",
  isExposedInstance: "isExposedInstance",
  componentProperties: "componentProperties",
  componentPropertyDefinitions: "componentPropertyDefinitions",
  overrides: "overrides",
  fills: "fills",
  strokes: "strokes",
  effects: "effects",
  annotations: "annotations",
  variableModes: "explicitVariableModes",
  exportSettings: "exportSettings",
  text: "characters",
  children: "children",
};

/** What the plugin states for a field REST leaves out at its default. */
const SCENE_DEFAULTS: Partial<Record<SnapshotField, unknown>> = {
  visible: true,
  locked: false,
  opacity: 1,
  minWidth: null,
  maxWidth: null,
  minHeight: null,
  maxHeight: null,
  layoutPositioning: "AUTO",
  layoutMode: "NONE",
  layoutWrap: "NO_WRAP",
  paddingTop: 0,
  paddingRight: 0,
  paddingBottom: 0,
  paddingLeft: 0,
  itemSpacing: 0,
  counterAxisSpacing: 0,
  gridRowGap: 0,
  gridColumnGap: 0,
  primaryAxisAlignItems: "MIN",
  counterAxisAlignItems: "MIN",
  counterAxisAlignContent: "AUTO",
  isExposedInstance: false,
  textAutoResize: "NONE",
};

/** Where an exported subtree's root sits, as far as reshaping it needs to know. */
export interface ExportedRootContext {
  /** How the root's live parent lays it out, which decides whether its child-layout fields mean anything. */
  layout: SceneChildLayout;
  /** Whether a component or an instance contains the root. */
  underComponent: boolean;
}

/** Which snapshot fields one scene type under one layout never states, and the defaults it does. */
interface SceneFieldRules {
  unstated: ReadonlySet<SnapshotField>;
  defaults: ReadonlyArray<readonly [SnapshotField, unknown]>;
}

// Built once per type and layout: asked per field per layer instead, it was most of a big page's
// reshape (fig-208: 1.8 s of Website's 40,000 layers in QuickJS).
const SCENE_FIELD_RULES = new Map<string, SceneFieldRules>();

function sceneFieldRulesOf(sceneType: string, layout: SceneChildLayout): SceneFieldRules {
  const key = `${sceneType}:${layout}`;
  let rules = SCENE_FIELD_RULES.get(key);
  if (!rules) {
    const stated = (field: SnapshotField) => {
      const source = SCENE_SOURCE[field];
      return !source || (sceneTypeDeclares(sceneType, source) && sceneFieldAppliesUnder(source, layout));
    };
    rules = {
      unstated: new Set((Object.keys(SCENE_SOURCE) as SnapshotField[]).filter((field) => !stated(field))),
      defaults: (Object.entries(SCENE_DEFAULTS) as [SnapshotField, unknown][]).filter(([field]) => stated(field)),
    };
    SCENE_FIELD_RULES.set(key, rules);
  }
  return rules;
}

/** The exported subtree as the walk would have read it. */
export function sceneShapedSnapshot(
  snapshot: NodeSnapshot,
  { layout, underComponent }: ExportedRootContext,
): NodeSnapshot {
  const type = snapshot.type === "CANVAS" ? "PAGE" : snapshot.type;
  // The snapshot spells the plugin's POLYGON as REST does.
  // The snapshot spells the plugin's POLYGON as REST does.
  const { unstated, defaults } = sceneFieldRulesOf(type === "REGULAR_POLYGON" ? "POLYGON" : type, layout);
  const stated = (field: SnapshotField) => !unstated.has(field);
  const shaped: Record<string, unknown> = {};
  for (const field in snapshot) {
    const value = snapshot[field as SnapshotField];
    if (value !== undefined && !unstated.has(field as SnapshotField)) shaped[field] = value;
  }
  for (const [field, value] of defaults) {
    if (shaped[field] === undefined) shaped[field] = value;
  }
  // REST states an auto-layout child's sizing, and leaves out every other layer's FIXED.
  if (layout !== "flex") {
    for (const field of ["layoutSizingHorizontal", "layoutSizingVertical"] as const) {
      if (shaped[field] === undefined && stated(field)) shaped[field] = "FIXED";
    }
  }
  // The walk leaves out a page's own modes and presets: a page is never a write's node.
  if (type === "PAGE") {
    delete shaped.variableModes;
    delete shaped.exportSettings;
  }
  shaped.type = type;
  // Figma states property references, empty or not, on a component and on every layer a component
  // or an instance contains, and on nothing else. REST states `{}` on more and leaves some out.
  if (type === "COMPONENT" || underComponent) shaped.componentPropertyReferences ??= {};
  else delete shaped.componentPropertyReferences;
  // A section answers no size bounds, though its interface declares them.
  if (type === "SECTION") for (const field of SIZE_BOUNDS) delete shaped[field];
  // The walk states one of each pair: a whole value, or the per-side or per-corner values it mixes.
  if (shaped.individualStrokeWeights) delete shaped.strokeWeight;
  if (shaped.rectangleCornerRadii) delete shaped.cornerRadius;
  else if (shaped.cornerRadius === undefined && stated("cornerRadius")) shaped.cornerRadius = 0;
  // The plugin states only a grown child; REST states 0 on every node.
  if (shaped.layoutGrow !== 1) delete shaped.layoutGrow;
  shaped.fills = scenePaints(snapshot.fills);
  shaped.strokes = scenePaints(snapshot.strokes);
  shaped.effects = sceneEffects(snapshot.effects);
  for (const field of ["fills", "strokes", "effects"] as const) {
    if (shaped[field] === undefined || !stated(field)) delete shaped[field];
  }
  if (snapshot.children) {
    const context = {
      layout: sceneChildLayoutOf(snapshot.layoutMode),
      underComponent: underComponent || type === "COMPONENT" || type === "INSTANCE",
    };
    shaped.children = snapshot.children.map((child) => sceneShapedSnapshot(child, context));
  }
  return shaped as unknown as NodeSnapshot;
}

const SIZE_BOUNDS = ["minWidth", "maxWidth", "minHeight", "maxHeight"] as const;

/** The plugin lists no paints as none at all, and states each paint's defaults. */
function scenePaints(paints: SnapshotPaint[] | undefined): SnapshotPaint[] | undefined {
  if (!paints?.length) return undefined;
  return paints.map((paint): SnapshotPaint => {
    const visible = paint.visible ?? true;
    switch (paint.type) {
      case "IMAGE": {
        // An animated image's hash, as the plugin reads it, is REST's `gifRef`.
        const { gifRef, ...image } = paint;
        return {
          ...image,
          ref: gifRef ?? image.ref,
          opacity: image.opacity ?? 1,
          // Figma states no rotation on a cropped image (the plugin's CROP, REST's STRETCH).
          rotation: image.scaleMode === "STRETCH" ? image.rotation : (image.rotation ?? 0),
          filters: { ...IMAGE_FILTER_DEFAULTS, ...image.filters },
          visible,
        };
      }
      case "PATTERN":
        return { ...paint, visible };
      default:
        return { ...paint, opacity: paint.opacity ?? 1, visible };
    }
  });
}

const IMAGE_FILTER_DEFAULTS = {
  exposure: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
};

function sceneEffects(effects: SnapshotEffect[] | undefined): SnapshotEffect[] | undefined {
  if (!effects?.length) return undefined;
  return effects.map((effect) =>
    effect.type === "DROP_SHADOW" || effect.type === "INNER_SHADOW" ? { ...effect, spread: effect.spread ?? 0 } : effect,
  );
}
