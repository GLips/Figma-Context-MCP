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
  "gridStyleId", "children",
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
  PAGE: ["children"],
  SLICE: [...SIZE, ...CHILD_LAYOUT, "rotation"],
  FRAME,
  SLOT: FRAME,
  GROUP,
  TRANSFORM_GROUP: GROUP,
  COMPONENT_SET: [...SHAPE, ...AUTO_LAYOUT, ...PER_SIDE_STROKE, "cornerRadius", ...PER_CORNER, "gridStyleId", "children", "key", "description", "componentPropertyDefinitions"],
  COMPONENT: [...FRAME, "key", "description", "componentPropertyDefinitions"],
  INSTANCE: [...FRAME, "isExposedInstance", "componentProperties", "overrides"],
  SLIDE: [...SHAPE, ...AUTO_LAYOUT, ...PER_SIDE_STROKE, "cornerRadius", ...PER_CORNER, "gridStyleId", "children"],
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
  SECTION: [...SIZE, "targetAspectRatio", "fills", ...STROKE, "cornerRadius", ...PER_CORNER, "fillStyleId", "strokeStyleId", "children"],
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
  "id" | "name" | "type" | "parent" | "getStyledTextSegments" | "getMainComponentAsync"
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

const ALL_FIELDS = [...new Set(Object.values(SCENE_FIELDS_BY_TYPE).flat())] as SceneFieldName[];
const UP_FRONT = new Map<string, readonly SceneFieldName[]>(
  Object.entries(SCENE_FIELDS_BY_TYPE).map(([type, fields]) => [type, (fields as readonly SceneFieldName[]).filter((field) => !ON_DEMAND.has(field))]),
);
const UP_FRONT_UNKNOWN = ALL_FIELDS.filter((field) => !ON_DEMAND.has(field));
const DECLARED = new Map<string, ReadonlySet<SceneFieldName>>(
  Object.entries(SCENE_FIELDS_BY_TYPE).map(([type, fields]) => [type, new Set(fields as readonly SceneFieldName[])]),
);

/** Whether this node type declares the field; an unlisted type is assumed to. */
export function sceneTypeDeclares(type: string, field: SceneFieldName): boolean {
  return DECLARED.get(type)?.has(field) ?? true;
}

/**
 * Read every up-front field this node's type declares, once each. A field the node answers with
 * `undefined` is left out, so the record holds only what Figma stated.
 */
export function readSceneFields(node: SceneNodeLike, type: string): SceneFields {
  const fields: Record<string, unknown> = {};
  for (const field of UP_FRONT.get(type) ?? UP_FRONT_UNKNOWN) {
    const value = node[field];
    if (value !== undefined) fields[field] = value;
  }
  return fields as SceneFields;
}
