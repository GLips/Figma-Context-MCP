/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
/**
 * Which plugin properties a read asks of each node type. Every property read is a host call
 * (about 6 µs live), and the snapshot used to ask every node for every field: grid and padding
 * fields on 37,000 ellipses. Here each type asks only what its own interface in
 * `@figma/plugin-typings` declares, and asks it once.
 *
 * The lists are proven, not trusted: `scene-fields.typings.ts` fails the plugin typecheck when a
 * type's list differs from `Extract<SceneFieldName, keyof ThatNode>` in either direction. This file
 * stays free of plugin ambients because the parity harness compiles it in the root toolchain.
 */
import type { SceneNodeLike } from "./node-to-snapshot.js";

// Grouped the way the typings' mixins group them, so each type below reads as its interface does.
const SIZE = [
  "visible", "locked", "componentPropertyReferences", "absoluteBoundingBox",
  "width", "height", "x", "y", "minWidth", "maxWidth", "minHeight", "maxHeight", "boundVariables",
  "explicitVariableModes", "exportSettings",
] as const;
const CHILD_LAYOUT = [
  "layoutSizingHorizontal", "layoutSizingVertical", "layoutAlign", "layoutGrow", "layoutPositioning",
  "gridColumnAnchorIndex", "gridRowAnchorIndex", "gridColumnSpan", "gridRowSpan",
  "gridChildHorizontalAlign", "gridChildVerticalAlign",
] as const;
const STROKE = ["strokes", "strokeWeight", "dashPattern", "strokeAlign"] as const;
const PER_SIDE_STROKE = ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"] as const;
const PER_CORNER = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"] as const;
// A layer of a design: blended, constrained, annotated, painted, with effects and styles.
const SHAPE = [
  ...SIZE, ...CHILD_LAYOUT, "annotations", "blendMode", "constraints", "targetAspectRatio", "rotation",
  "fills", ...STROKE, "effects", "opacity", "fillStyleId", "strokeStyleId", "effectStyleId",
] as const;
const AUTO_LAYOUT = [
  "clipsContent", "layoutMode", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "primaryAxisAlignItems", "counterAxisAlignItems", "counterAxisAlignContent", "layoutWrap",
  "itemSpacing", "counterAxisSpacing", "gridColumnSizes", "gridRowSizes", "gridRowGap", "gridColumnGap",
] as const;
const FRAME = [
  ...SHAPE, ...AUTO_LAYOUT, "overflowDirection", ...PER_SIDE_STROKE, "cornerRadius", ...PER_CORNER,
  "gridStyleId", "devStatus", "children",
] as const;
const TEXT_BODY = ["characters", "textAlignHorizontal", "textAlignVertical", "textStyleId"] as const;
const GROUP = [
  ...SIZE, ...CHILD_LAYOUT, "blendMode", "targetAspectRatio", "rotation", "effects", "opacity",
  "effectStyleId", "children",
] as const;
const PLAIN = [...SIZE] as const;
const SLIDE_CONTAINER = [...SIZE, "children"] as const;
// The FigJam family: sized, painted at most, never laid out.
const FIGJAM_PAINTED = [...SIZE, "blendMode", "fills", "opacity", "fillStyleId"] as const;
function without<T extends string, D extends T>(fields: readonly T[], ...dropped: D[]): Exclude<T, D>[] {
  return fields.filter((field): field is Exclude<T, D> => !(dropped as string[]).includes(field));
}

/**
 * The fields each node type declares among those the snapshot reads. A type Figma adds after the
 * pinned typings isn't listed; `sceneFieldsOf` reads every field for it, as reads did before.
 */
export const SCENE_FIELDS_BY_TYPE = {
  DOCUMENT: ["children"],
  PAGE: ["children", "explicitVariableModes", "exportSettings"],
  SLICE: [...SIZE, ...CHILD_LAYOUT, "rotation"],
  FRAME,
  SLOT: FRAME,
  GROUP,
  TRANSFORM_GROUP: GROUP,
  COMPONENT_SET: [...SHAPE, ...AUTO_LAYOUT, ...PER_SIDE_STROKE, "cornerRadius", ...PER_CORNER, "gridStyleId", "devStatus", "children", "key", "description", "componentPropertyDefinitions"],
  COMPONENT: [...FRAME, "key", "description", "componentPropertyDefinitions"],
  INSTANCE: [...FRAME, "isExposedInstance", "componentProperties", "overrides"],
  SLIDE: [...SHAPE, ...AUTO_LAYOUT, ...PER_SIDE_STROKE, "cornerRadius", ...PER_CORNER, "gridStyleId", "devStatus", "children"],
  BOOLEAN_OPERATION: [...without(SHAPE, "annotations", "constraints"), "cornerRadius", "children"],
  VECTOR: [...SHAPE, "cornerRadius", "vectorPaths"],
  STAR: [...SHAPE, "cornerRadius"],
  ELLIPSE: [...SHAPE, "cornerRadius"],
  POLYGON: [...SHAPE, "cornerRadius"],
  LINE: without(SHAPE, "targetAspectRatio"),
  RECTANGLE: [...SHAPE, ...PER_SIDE_STROKE, "cornerRadius", ...PER_CORNER],
  TEXT: [...SHAPE, ...TEXT_BODY, "textAutoResize", "textTruncation", "maxLines"],
  TEXT_PATH: [...SHAPE, ...TEXT_BODY, "vectorPaths"],
  HIGHLIGHT: [...without(SHAPE, "annotations"), "cornerRadius", "vectorPaths"],
  STAMP: without(SHAPE, "annotations"),
  WASHI_TAPE: without(SHAPE, "annotations", "constraints"),
  STICKY: FIGJAM_PAINTED,
  TABLE: FIGJAM_PAINTED,
  CONNECTOR: [...SIZE, "blendMode", "rotation", ...STROKE, "opacity", "cornerRadius", "strokeStyleId"],
  SHAPE_WITH_TEXT: [...SIZE, "blendMode", "rotation", "fills", ...STROKE, "opacity", "cornerRadius", "fillStyleId", "strokeStyleId"],
  CODE_BLOCK: [...SIZE, "blendMode", "opacity"],
  SECTION: [...SIZE, "devStatus", "targetAspectRatio", "fills", ...STROKE, "cornerRadius", ...PER_CORNER, "fillStyleId", "strokeStyleId", "children"],
  WIDGET: PLAIN,
  EMBED: PLAIN,
  LINK_UNFURL: PLAIN,
  MEDIA: PLAIN,
  INTERACTIVE_SLIDE_ELEMENT: PLAIN,
  SLIDE_ROW: SLIDE_CONTAINER,
  SLIDE_GRID: SLIDE_CONTAINER,
} as const;

/** Every property the snapshot may read off a node, besides `id`, `name`, `type` and `parent`. */
export type SceneFieldName = Exclude<
  keyof SceneNodeLike,
  "id" | "name" | "type" | "parent" | "getStyledTextSegments" | "getMainComponentAsync" | "absoluteTransform"
>;

/**
 * Read only where a value asks for them, never up front: per-side and per-corner values behind a
 * mixed whole, grid tracks behind a GRID, definitions behind an owning component (a set's variant
 * throws on them), and children through the readability guard.
 */
const ON_DEMAND = new Set<SceneFieldName>([
  ...PER_SIDE_STROKE, ...PER_CORNER, "gridColumnSizes", "gridRowSizes", "componentPropertyDefinitions", "children",
]);

/** The fields read up front, each exactly once: a plain record the snapshot is built from. */
export type SceneFields = Partial<Pick<SceneNodeLike, SceneFieldName>>;

/**
 * How a node's parent places it, which decides whether its child-layout fields can mean anything.
 * Every type declares them, but Figma applies each only under one kind of parent, and so does the
 * core: `getChildStretch` reads `layoutGrow`/`layoutAlign` only on a flex axis, and grid placement
 * (`buildGridChildPositioning`, `computeGridChildOrder`) reads the grid-child fields only under a
 * GRID parent. A read root with no placement parent counts as free.
 *
 * Looks incomplete: `layoutPositioning` and `layoutSizing*` stay ungated. A free child's ABSOLUTE
 * still emits `position`, and sizing describes an auto-layout node's own hug or fill.
 */
export type SceneChildLayout = "flex" | "grid" | "free";

export function sceneChildLayoutOf(layoutMode: string | undefined): SceneChildLayout {
  if (layoutMode === "GRID") return "grid";
  return layoutMode === "HORIZONTAL" || layoutMode === "VERTICAL" ? "flex" : "free";
}

const FLEX_CHILD = new Set<SceneFieldName>(["layoutAlign", "layoutGrow"]);
const GRID_CHILD = new Set<SceneFieldName>([
  "gridColumnAnchorIndex", "gridRowAnchorIndex", "gridColumnSpan", "gridRowSpan",
  "gridChildHorizontalAlign", "gridChildVerticalAlign",
]);
export function sceneFieldAppliesUnder(field: SceneFieldName, layout: SceneChildLayout): boolean {
  if (FLEX_CHILD.has(field)) return layout === "flex";
  if (GRID_CHILD.has(field)) return layout === "grid";
  return true;
}

const ALL_FIELDS = [...new Set(Object.values(SCENE_FIELDS_BY_TYPE).flat())] as SceneFieldName[];
const LAYOUTS: readonly SceneChildLayout[] = ["flex", "grid", "free"];
const upFront = (fields: readonly SceneFieldName[], layout: SceneChildLayout) =>
  fields.filter((field) => !ON_DEMAND.has(field) && sceneFieldAppliesUnder(field, layout));
// Keyed `${type}:${layout}`, every combination built once up front.
const UP_FRONT = new Map<string, readonly SceneFieldName[]>(
  Object.entries(SCENE_FIELDS_BY_TYPE).flatMap(([type, fields]) =>
    LAYOUTS.map((layout) => [`${type}:${layout}`, upFront(fields as readonly SceneFieldName[], layout)] as const),
  ),
);
const UP_FRONT_UNKNOWN = new Map(LAYOUTS.map((layout) => [layout, upFront(ALL_FIELDS, layout)]));
const DECLARED = new Map<string, ReadonlySet<SceneFieldName>>(
  Object.entries(SCENE_FIELDS_BY_TYPE).map(([type, fields]) => [type, new Set(fields as readonly SceneFieldName[])]),
);

/** Whether this node type declares the field; an unlisted type is assumed to. */
export function sceneTypeDeclares(type: string, field: SceneFieldName): boolean {
  return DECLARED.get(type)?.has(field) ?? true;
}

/**
 * Read every up-front field this node's type declares and its parent's layout applies, once each.
 * A field the node answers with `undefined` is left out, so the record holds only what Figma stated.
 */
export function readSceneFields(node: SceneNodeLike, type: string, layout: SceneChildLayout): SceneFields {
  const fields: Record<string, unknown> = {};
  for (const field of UP_FRONT.get(`${type}:${layout}`) ?? UP_FRONT_UNKNOWN.get(layout)!) {
    const value = node[field];
    if (value !== undefined) fields[field] = value;
  }
  return fields as SceneFields;
}

/** `readSceneFields` narrowed to `wanted`, for a read that takes only some of a node's fields (slim-read.ts). */
export function readSceneFieldsOf(
  node: SceneNodeLike,
  type: string,
  layout: SceneChildLayout,
  wanted: readonly SceneFieldName[],
): SceneFields {
  const fields: Record<string, unknown> = {};
  for (const field of wanted) {
    if (!sceneTypeDeclares(type, field) || !sceneFieldAppliesUnder(field, layout)) continue;
    const value = node[field];
    if (value !== undefined) fields[field] = value;
  }
  return fields as SceneFields;
}
