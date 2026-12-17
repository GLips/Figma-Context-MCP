/**
 * `NodeSnapshot` — the plan-neutral, core-owned INPUT to `simplify`.
 *
 * This is the raw structural form the transform consumes: the wire encodings are
 * decoded (text as runs, uniform image ref, normalized gradient, resolved
 * style/component metadata, no top-level tables), but the values are still raw
 * (RGBA floats, numeric sizes, raw layout traits) — CSS conversion + dedup is
 * `simplify`'s sole job, never an adapter's (Invariant 5). One core, two live
 * producers: `restNodeToSnapshot` (server) and `sceneNodeToSnapshot` (plugin)
 * both feed this identical shape (Invariant 2).
 *
 * The ~1:1 fields keep Figma's names and compatible value types, so each adapter's
 * decode of them is a plain field copy. It carries NO `@figma/rest-api-spec`
 * import — the core module graph must stay Figma-free (Invariant 2).
 */
/** A node's own width/height in px (Figma plugin `node.width`/`node.height`). */
export interface SnapshotSize {
  width: number;
  height: number;
}

/** A point in px within some node's coordinate space (Figma plugin `node.x`/`node.y`). */
export interface SnapshotPoint {
  x: number;
  y: number;
}

/**
 * Axis-aligned box in absolute coordinates (Figma `Rectangle`, decoupled). Its
 * two halves are the vocabulary above, declared rather than restated: a producer
 * that can supply only one half (`ownSize` without `ownOrigin`, say) still hands
 * the core a value the same call sites accept.
 */
export interface SnapshotRect extends SnapshotPoint, SnapshotSize {}

/** Per-side stroke weights (Figma `StrokeWeights`, decoupled). */
export interface SnapshotStrokeWeights {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Straight-alpha RGBA, channels 0..1 (Figma `RGBA`, decoupled). */
export interface SnapshotColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** 2D point in normalized (0..1) paint space (Figma `Vector`, decoupled). */
export interface SnapshotVector {
  x: number;
  y: number;
}

/**
 * 2x3 affine image-crop matrix, row-major
 * (`[[scaleX, skewX, translateX], [skewY, scaleY, translateY]]`). Mirrors Figma's
 * `Transform` (`number[][]`) exactly so the value passes through to the image
 * download path (which still speaks `Transform`) without conversion.
 */
export type SnapshotTransform = number[][];

// ---------------------------------------------------------------------------
// Paints — DECODED from the wire: solid/pattern map ~1:1, but the image ref is
// uniform (`ref`, not REST's `imageRef`) and the gradient is normalized to
// {stops, handles} (not REST's gradientHandlePositions). This is a decode the
// adapter owns; the plugin adapter derives the same shape from its own wire
// form. See ADR/plan: {stops, handles} keeps simplify's
// gradient math (which works off handle vectors) behavior-identical.
// ---------------------------------------------------------------------------
export interface SnapshotSolidPaint {
  type: "SOLID";
  /** The literal the paint renders; still present when `colorVariable` binds it. */
  color: SnapshotColor;
  /** The variable the color is bound to. The read emits it in place of `color`. */
  colorVariable?: SnapshotTokenRef;
  opacity?: number;
  /** Raw Figma BlendMode; NORMAL/PASS_THROUGH are the default the read omits. */
  blendMode?: string;
  visible?: boolean;
}

export interface SnapshotGradientPaint {
  type: "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "GRADIENT_ANGULAR" | "GRADIENT_DIAMOND";
  stops: { position: number; color: SnapshotColor }[];
  /** Gradient line/handle vectors in normalized paint space (REST gradientHandlePositions). */
  handles: SnapshotVector[];
  opacity?: number;
  blendMode?: string;
  visible?: boolean;
}

/** Figma `ImageFilters`, each -1..1 with 0 the unfiltered default. */
export interface SnapshotImageFilters {
  exposure?: number;
  contrast?: number;
  saturation?: number;
  temperature?: number;
  tint?: number;
  highlights?: number;
  shadows?: number;
}

export interface SnapshotImagePaint {
  type: "IMAGE";
  /** Uniform image asset ref (REST `imageRef`). */
  ref?: string;
  /** Animated-GIF ref (REST `gifRef`). */
  gifRef?: string;
  /**
   * A video fill's clip hash. Only the plugin sees one: REST and Figma's export show a video fill as
   * an image of its poster frame, and no API serves the clip, so a video paint carries no `ref`.
   */
  videoRef?: string;
  scaleMode: "FILL" | "FIT" | "TILE" | "STRETCH";
  scalingFactor?: number;
  /** Crop transform matrix (REST `imageTransform`), present when the image is cropped. */
  crop?: SnapshotTransform;
  opacity?: number;
  blendMode?: string;
  /** Degrees, a multiple of 90 in 0..270 (Figma refuses any other). The plugin omits it on a cropped paint. */
  rotation?: number;
  filters?: SnapshotImageFilters;
  visible?: boolean;
}

export interface SnapshotPatternPaint {
  type: "PATTERN";
  sourceNodeId: string;
  scalingFactor: number;
  horizontalAlignment?: "START" | "CENTER" | "END";
  verticalAlignment?: "START" | "CENTER" | "END";
  visible?: boolean;
}

/** One grid track: hugs its content, a fixed px size, or a flexible fraction of the free space. */
export type SnapshotGridTrack =
  | { readonly kind: "hug" }
  | { readonly kind: "fixed"; readonly px: number }
  | { readonly kind: "flex"; readonly fr: number };

export type SnapshotPaint =
  | SnapshotSolidPaint
  | SnapshotGradientPaint
  | SnapshotImagePaint
  | SnapshotPatternPaint;

/**
 * A visual effect, raw Figma-domain values (Figma `Effect` subset, decoupled), one member per
 * `type`. A blur's `radius` is Figma's (twice CSS blur()); a progressive blur's is its END radius,
 * ramped from `startRadius` along `startOffset`→`endOffset` in the node's 0–1 object space.
 * Shadow `blendMode`/`showShadowBehindNode` and effect variable bindings are not carried.
 */
export type SnapshotEffect =
  | SnapshotDropShadowEffect
  | SnapshotInnerShadowEffect
  | SnapshotLayerBlurEffect
  | SnapshotBackgroundBlurEffect
  | SnapshotGlassEffect
  | SnapshotNoiseEffect
  | SnapshotTextureEffect;

interface SnapshotShadowFields {
  visible?: boolean;
  color: SnapshotColor;
  offset: SnapshotVector;
  radius: number;
  spread?: number;
}
export interface SnapshotDropShadowEffect extends SnapshotShadowFields {
  type: "DROP_SHADOW";
}
export interface SnapshotInnerShadowEffect extends SnapshotShadowFields {
  type: "INNER_SHADOW";
}

/** A blur's own shape, uniform or progressive, shared by both blur types. */
export type SnapshotBlurShape =
  | { visible?: boolean; blurType?: "NORMAL"; radius: number }
  | {
      visible?: boolean;
      blurType: "PROGRESSIVE";
      radius: number;
      startRadius: number;
      startOffset: SnapshotVector;
      endOffset: SnapshotVector;
    };
export type SnapshotLayerBlurEffect = { type: "LAYER_BLUR" } & SnapshotBlurShape;
export type SnapshotBackgroundBlurEffect = { type: "BACKGROUND_BLUR" } & SnapshotBlurShape;

/** Plugin-only: the REST API has no glass effect. */
export interface SnapshotGlassEffect {
  type: "GLASS";
  visible?: boolean;
  lightIntensity: number;
  lightAngle: number;
  refraction: number;
  depth: number;
  dispersion: number;
  radius: number;
}

/** `secondaryColor` belongs to DUOTONE and `opacity` to MULTITONE; the other types ignore them. */
export interface SnapshotNoiseEffect {
  type: "NOISE";
  visible?: boolean;
  noiseType: "MONOTONE" | "DUOTONE" | "MULTITONE";
  color: SnapshotColor;
  noiseSize: number;
  density: number;
  secondaryColor?: SnapshotColor;
  opacity?: number;
}

export interface SnapshotTextureEffect {
  type: "TEXTURE";
  visible?: boolean;
  noiseSize: number;
  radius: number;
  clipToShape: boolean;
}

// ---------------------------------------------------------------------------
// Text — DECODED from the wire. The REST override tables
// (characterStyleOverrides + styleOverrideTable) are resolved by the adapter
// into per-line runs, each carrying its own style delta against the base; the
// core only classifies + renders these. The wire tables never reach the core
// (Invariant 2) — the plugin adapter derives the same runs from its own form
// rather than faking a REST override table.
// ---------------------------------------------------------------------------

/** Link on a text run/style (Figma `Hyperlink`, decoupled). */
export interface SnapshotHyperlink {
  type: "URL" | "NODE";
  url?: string;
  nodeID?: string;
}

/**
 * A text style — the subset of Figma `TypeStyle` the text transform reads,
 * decoupled from the wire type. Used both as a text node's base style and (as a
 * per-run delta) for the properties a run overrides. `fills` is decoded to
 * `SnapshotPaint` so the core never touches REST paints. Values are raw (numeric
 * weights/sizes, enum tags); CSS conversion is the core's job.
 */
export interface SnapshotTextStyle {
  fontFamily?: string;
  fontStyle?: string;
  fontWeight?: number;
  fontSize?: number;
  lineHeightPx?: number;
  lineHeightUnit?: string;
  lineHeightPercent?: number;
  lineHeightPercentFontSize?: number;
  letterSpacing?: number;
  textCase?: string;
  textAlignHorizontal?: string;
  textAlignVertical?: string;
  /** Node-level, like the alignments: "ENDING" truncates with an ellipsis. Base style only. */
  textTruncation?: string;
  /** The line count a truncating text grows to before it cuts off. Base style only. */
  maxLines?: number;
  italic?: boolean;
  textDecoration?: string;
  hyperlink?: SnapshotHyperlink;
  opentypeFlags?: Record<string, number>;
  paragraphSpacing?: number;
  paragraphIndent?: number;
  listSpacing?: number;
  fills?: SnapshotPaint[];
  /**
   * Variables bound to this style's fields. Each field's literal above stays present; the read
   * emits the reference in its place. In a run delta, a binding differs from the base like any
   * other field.
   */
  boundVariables?: SnapshotTextVariables;
}

/** The text fields a variable can bind that the vocabulary carries (fontStyle has no flcm word). */
export type SnapshotTextVariableField =
  | "fontFamily"
  | "fontSize"
  | "fontWeight"
  | "lineHeight"
  | "letterSpacing"
  | "paragraphSpacing"
  | "paragraphIndent";
export type SnapshotTextVariables = Partial<Record<SnapshotTextVariableField, SnapshotTokenRef>>;

/** A run of characters sharing one style delta against the node's base style. */
export interface SnapshotTextRun {
  text: string;
  /** Only the properties that differ from the base style. */
  delta: SnapshotTextStyle;
}

/**
 * Decoded text content of a TEXT node. `lines` holds the merged runs per line
 * (line boundaries at `\n` / paragraph separator), aligned index-for-index with
 * `lineTypes` / `lineIndentations`. `lines` is empty when the node has no base
 * style (the core then emits the characters as plain escaped text).
 */
export interface SnapshotText {
  characters: string;
  style: SnapshotTextStyle;
  lines: SnapshotTextRun[][];
  lineTypes: Array<"NONE" | "ORDERED" | "UNORDERED">;
  lineIndentations: number[];
}

// ---------------------------------------------------------------------------
// Tokens — named styles and variables, DECODED from the wire. REST scatters
// styles across the node's `styles` map (slot → styleId) and the top-level
// `styles` table (styleId → { name, ... }); the adapter joins them on-node.
// Variables arrive as aliases on the node, its paints and its text styles.
// Neither wire table reaches the core (Invariant 2).
// ---------------------------------------------------------------------------

/**
 * A token a value is bound to: a named style or a variable. `name` is present when the producer
 * could resolve it — the plugin always can; REST can name styles (from the file response) but
 * never variables, whose names need an Enterprise-only endpoint.
 */
export interface SnapshotTokenRef {
  id: string;
  name?: string;
  /** A variable's collection, by name, when the producer knows it. */
  collection?: string;
  /**
   * What the producer checked binds this token when written back: its name alone, or its name
   * within `collection`. The read then drops the id. Absent, the id rides along as a hint.
   */
  bindsBy?: "name" | "collection";
}

/**
 * Node fields a variable can bind, in the snapshot's own field names. Producers normalize their
 * wire spellings onto these: REST `size.x`/`size.y` → width/height, `rectangleCornerRadii.*` and
 * the plugin's corner fields → the four `*Radius` names, and a whole-node `strokeWeight` binding →
 * all four side weights. Grid gaps are absent on purpose: REST carries no binding for them.
 */
export type SnapshotNodeVariableField =
  | "width"
  | "height"
  | "minWidth"
  | "maxWidth"
  | "minHeight"
  | "maxHeight"
  | "paddingTop"
  | "paddingRight"
  | "paddingBottom"
  | "paddingLeft"
  | "itemSpacing"
  | "counterAxisSpacing"
  | "topLeftRadius"
  | "topRightRadius"
  | "bottomRightRadius"
  | "bottomLeftRadius"
  | "strokeTopWeight"
  | "strokeRightWeight"
  | "strokeBottomWeight"
  | "strokeLeftWeight"
  | "opacity";
export type SnapshotNodeVariables = Partial<Record<SnapshotNodeVariableField, SnapshotTokenRef>>;

/** A node's style slots. REST's plural spellings (`fills`, `strokes`, `effects`) normalize to these. */
export type SnapshotStyleSlot = "fill" | "stroke" | "text" | "effect" | "grid";

// ---------------------------------------------------------------------------
// Component metadata — ~1:1 structural records (Figma component traits), typed
// snapshot-locally so the core reads them without a REST import. The top-level
// components/componentSets *tables* are a separate adapter concern (decoded under
// rest-decode/src/); these are the per-node fields the walk reads.
// ---------------------------------------------------------------------------

/**
 * An INSTANCE's resolved component-property value (Figma `ComponentPropertyValue` subset).
 * `type` is BOOLEAN / TEXT / INSTANCE_SWAP / VARIANT. An INSTANCE_SWAP value is the main
 * component's node id on both producers (REST verified live; the plugin's `setProperties`
 * takes the same id).
 *
 * SLOT entries never reach the snapshot: the wire value is a `{ guid }` object naming the
 * slot's content container, and the SLOT node in the instance's subtree already IS that
 * content. Both adapters drop them.
 */
export interface SnapshotComponentPropertyValue {
  type: string;
  value: boolean | string;
}

/**
 * A COMPONENT/COMPONENT_SET property definition (Figma `ComponentPropertyDefinition` subset).
 * `type` is BOOLEAN / TEXT / INSTANCE_SWAP / VARIANT / SLOT. Figma keeps these on the SET for
 * a variant's properties — a variant COMPONENT under a set carries none on either producer.
 */
export interface SnapshotComponentPropertyDefinition {
  type: string;
  /** VARIANT only: every value this axis can take. */
  variantOptions?: string[];
}

/**
 * One sublayer of an INSTANCE that the designer changed by hand, and which of its
 * wire fields differ from the main component (Figma `Overrides`, decoupled). Field
 * names are the PRODUCER's spelling — REST says `characterStyleOverrides`, the plugin
 * says `styledTextSegments` — the core maps them onto output fields.
 */
export interface SnapshotOverride {
  /** The overridden node's id — the instance itself, or a descendant (`I<inst>;<child>`). */
  id: string;
  fields: string[];
}

/**
 * Provenance for the component an INSTANCE resolves to, folded on-node by the adapter.
 *
 * This is the one thing the core cannot derive for itself when the definition sits outside
 * the fetched subtree, and it is what lets BOTH producers name a component. REST reads it
 * from the response's `components`/`componentSets` tables; the plugin reads it off the
 * `getMainComponentAsync()` node it already resolves for `componentId`, so the plugin needs
 * no response table it has nowhere to put.
 *
 * Carrying `name` here is also what makes an instance's VARIANT recoverable on the plugin:
 * `componentId` plus this `name` ("Variant=Primary") says which variant resolved, so the
 * variant values themselves never have to be re-emitted per instance.
 */
export interface SnapshotComponentRef {
  /** Publish key. Absent on a component that was never published. */
  key?: string;
  name: string;
  /** The variant set this component belongs to, when it is a variant. */
  set?: { id: string; key?: string; name: string; description?: string };
}

/**
 * One collection this node sets a mode for, overriding what it inherits (Figma's
 * `explicitVariableModes`). Each side is named only when the producer checked that the name
 * finds it again on a write; otherwise the read prints the id. REST can't name either (variable
 * names need an Enterprise-only endpoint), so it gives ids.
 */
export interface SnapshotVariableMode {
  collectionId: string;
  collectionName?: string;
  modeId: string;
  modeName?: string;
}

/**
 * One export preset on a node, as both producers store it (Figma's `exportSettings`), less the
 * platform options a read doesn't carry (contentsOnly, useAbsoluteBounds, colorProfile, svg*).
 * Defaults are absent: `constraint` only on a raster sized other than 1×, `suffix` only when set.
 */
export interface SnapshotExportSetting {
  format: "JPG" | "PNG" | "SVG" | "PDF";
  constraint?: { type: "SCALE" | "WIDTH" | "HEIGHT"; value: number };
  suffix?: string;
}

/**
 * A node's Dev Mode handoff mark ("Ready for dev" or "Completed") and the designer's optional
 * note. Figma marks only a node directly under a page or section. Both producers leave it absent
 * when the node is unmarked (REST's `NONE`, the plugin's `null`) and drop an empty note.
 */
export interface SnapshotDevStatus {
  type: "READY_FOR_DEV" | "COMPLETED";
  description?: string;
}

export interface SnapshotAnnotation {
  text?: string;
  category?: string;
  properties?: string[];
}

/**
 * How much lies under a node a depth limit cut: its direct children and everything below them,
 * hidden layers included, counted before SVG collapse or hidden filtering, the node itself
 * excluded. `null` means the producer can't know (a whole-file REST read), never zero.
 */
export interface DepthCutCounts {
  children: number | null;
  descendants: number | null;
}

export interface NodeSnapshot {
  vectorPaths?: { data: string; windingRule: "NONZERO" | "EVENODD" | "NONE" }[];
  locked?: boolean;
  blendMode?: string;
  constraints?: { horizontal: string; vertical: string };
  annotations?: SnapshotAnnotation[];
  devStatus?: SnapshotDevStatus;
  /** The modes this node sets itself, never the ones it inherits. Absent when it sets none. */
  variableModes?: SnapshotVariableMode[];
  /** The node's export presets, in their panel order. Absent or empty when it has none. */
  exportSettings?: SnapshotExportSetting[];
  /** Unresolved comment threads assigned to this node (see comment-pin.ts). Plugin reads only. */
  comments?: number;
  id: string;
  name: string;
  /** Raw Figma node type (e.g. FRAME, TEXT, VECTOR). Only project maps VECTOR to IMAGE-SVG. */
  type: string;
  visible?: boolean;
  /**
   * Component-property references, node field → property name
   * (e.g. `{ visible: "Show Badge#341:0" }`). Four fields occur on the wire:
   * `visible`, `characters`, `mainComponent` (a nested INSTANCE driven by an
   * INSTANCE_SWAP prop) and `slotContentId` (a SLOT node → its SLOT prop; on both
   * producers live, though neither spec lists it). Projection reads `visible` to
   * retain property-controlled hidden nodes inside component definitions; the component extractor
   * renames the rest onto the output fields they drive.
   */
  isExposedInstance?: boolean;
  componentPropertyReferences?: Record<string, string>;
  /**
   * Absent and empty differ: absent means the node holds no child list (a leaf) or the producer
   * didn't descend (a depth limit); `[]` is a container's own empty list. Never collapse one into
   * the other — the components pass tells an emptied container from an untouched one by it.
   */
  children?: NodeSnapshot[];
  /**
   * Set by a producer that stopped reading below this node (a depth-limited plugin read): how much
   * it holds, counted without reading it. `children` is then absent, and projection reports these
   * counts rather than mistaking the node for a leaf.
   */
  depthCutCounts?: DepthCutCounts;

  // ------------------------------------------------------------------------
  // Layout traits — a node's own box and how it sits in its parent's layout.
  // Field names/unions mirror Figma's HasLayoutTrait so the adapters copy them
  // across; the values are raw (px numbers, enum tags), and the CSS mapping is
  // simplify's job (Invariant 5).
  // ------------------------------------------------------------------------
  absoluteBoundingBox?: SnapshotRect | null;
  /**
   * The node's OWN size, in its own (pre-rotation) frame — what it was authored
   * at. Distinct from `absoluteBoundingBox`, which is the page-space
   * axis-aligned box: for a rotated node that box is the node's shadow, wider
   * and taller than the node itself. This is the canonical source for the
   * emitted `width`/`height` (see `NodeGeometry`); the AABB stays the source for
   * page-space questions like grid child-overlap.
   *
   * Optional because the REST producer has to SOLVE for it — the wire carries no
   * `size` without `geometry=paths`, and that inversion has no answer near every
   * odd multiple of 45° (see `DEGENERATE_DETERMINANT`, `rest-decode/src/own-box.ts`).
   * The plugin producer reads it straight off the live node. Absent → consumers
   * fall back to the AABB.
   */
  ownSize?: SnapshotSize;
  /**
   * The node's transform translation in its PARENT's frame — the plugin API's
   * `node.x`/`node.y`, the corner Figma's own rotation turns about. Emitted
   * `left`/`top` are the unrotated corner derived from it (core's
   * `unrotatedCorner`, since flcm turns about the centre). Absent → consumers
   * recover that corner from the AABB centre less half the own size.
   */
  ownOrigin?: SnapshotPoint;
  minWidth?: number | null;
  maxWidth?: number | null;
  minHeight?: number | null;
  maxHeight?: number | null;
  /** Absent outside an auto-layout flow (or on a node with no sizing at all) reads as fixed. */
  layoutSizingHorizontal?: "FIXED" | "HUG" | "FILL";
  layoutSizingVertical?: "FIXED" | "HUG" | "FILL";
  layoutAlign?: "INHERIT" | "STRETCH" | "MIN" | "CENTER" | "MAX";
  layoutGrow?: 0 | 1;
  layoutPositioning?: "AUTO" | "ABSOLUTE";
  preserveRatio?: boolean;
  /**
   * TEXT only: which of the text box's axes follow its content (Figma `textAutoResize`).
   * HEIGHT grows the height to the wrapped content; WIDTH_AND_HEIGHT grows both; NONE and
   * TRUNCATE hold a fixed box. Needed because Figma reports `layoutSizing*: FIXED` for every
   * child of a free-form parent, content-driven or not.
   */
  textAutoResize?: "NONE" | "HEIGHT" | "WIDTH_AND_HEIGHT" | "TRUNCATE";
  /**
   * Degrees, counterclockwise-positive, relative to the emitted parent; absent when
   * unrotated in that frame. Producers normalize both units and coordinate space:
   * REST wire angles are radians, and both APIs state group-child angles against
   * the container above the group. No wire angle convention reaches the core.
   */
  rotation?: number;
  gridColumnAnchorIndex?: number;
  gridRowAnchorIndex?: number;
  gridColumnSpan?: number;
  gridRowSpan?: number;
  gridChildHorizontalAlign?: "AUTO" | "MIN" | "CENTER" | "MAX";
  gridChildVerticalAlign?: "AUTO" | "MIN" | "CENTER" | "MAX";

  // ------------------------------------------------------------------------
  // Frame / auto-layout container traits (Figma HasFramePropertiesTrait). Core reads these only on
  // the frame family, classified by `type` (`isFrameFamily`), never by which of them are present.
  // ------------------------------------------------------------------------
  clipsContent?: boolean;
  layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL" | "GRID";
  overflowDirection?:
    | "HORIZONTAL_SCROLLING"
    | "VERTICAL_SCROLLING"
    | "HORIZONTAL_AND_VERTICAL_SCROLLING"
    | "NONE";
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  primaryAxisAlignItems?:
    | "MIN"
    | "CENTER"
    | "MAX"
    | "SPACE_BETWEEN"
    | "SPACE_AROUND"
    | "SPACE_EVENLY";
  counterAxisAlignItems?: "MIN" | "CENTER" | "MAX" | "BASELINE";
  counterAxisAlignContent?: "AUTO" | "SPACE_BETWEEN";
  layoutWrap?: "NO_WRAP" | "WRAP";
  itemSpacing?: number;
  counterAxisSpacing?: number;
  /** A grid's tracks, one per track: each producer expands its own spelling (REST's repeat()). */
  gridColumnTracks?: SnapshotGridTrack[];
  gridRowTracks?: SnapshotGridTrack[];
  gridRowGap?: number;
  gridColumnGap?: number;

  // ------------------------------------------------------------------------
  // Visuals — paints/effects are decoded (see SnapshotPaint/SnapshotEffect);
  // the scalar appearance fields are raw ~1:1 structural values.
  // ------------------------------------------------------------------------
  fills?: SnapshotPaint[];
  strokes?: SnapshotPaint[];
  strokeWeight?: number;
  strokeDashes?: number[];
  strokeAlign?: "INSIDE" | "OUTSIDE" | "CENTER";
  individualStrokeWeights?: SnapshotStrokeWeights;
  effects?: SnapshotEffect[];
  opacity?: number;
  cornerRadius?: number;
  rectangleCornerRadii?: number[];

  // ------------------------------------------------------------------------
  // Text — present on TEXT nodes; the override tables are already resolved
  // into runs (see SnapshotText). Absent on every other node type.
  // ------------------------------------------------------------------------
  text?: SnapshotText;

  // ------------------------------------------------------------------------
  // Tokens. `styles` is keyed by slot (`fill`, `stroke`, `text`, `effect`,
  // `grid`); a style the producer couldn't name still appears, id only.
  // `boundVariables` covers node fields; paint and text bindings live on
  // the paint and the text style. Literals stay on their own fields — the
  // core's layout and paint logic reads them; only emission swaps in the
  // reference.
  // ------------------------------------------------------------------------
  styles?: Partial<Record<SnapshotStyleSlot, SnapshotTokenRef>>;
  boundVariables?: SnapshotNodeVariables;

  // ------------------------------------------------------------------------
  // Component metadata — raw structural records; present on INSTANCE /
  // COMPONENT / COMPONENT_SET nodes, absent elsewhere.
  // ------------------------------------------------------------------------
  componentId?: string;
  componentProperties?: Record<string, SnapshotComponentPropertyValue>;
  componentPropertyDefinitions?: Record<string, SnapshotComponentPropertyDefinition>;
  /** INSTANCE only: who `componentId` names (see SnapshotComponentRef). */
  mainComponent?: SnapshotComponentRef;
  /**
   * COMPONENT / COMPONENT_SET only: the defining node's own publish key and description.
   * Both producers have these first-hand — REST from the response tables, the plugin from
   * the live node — so the components sidecar can name an in-tree definition as fully as an
   * off-tree one.
   */
  componentKey?: string;
  /**
   * Set on a definition subtree the producer fetched SEPARATELY from the document being read, when
   * it cannot prove the two agree. A published library serves its current state, while a file pins
   * the component version it last accepted — so a layer the library added since reads as a layer
   * every instance hides. Plan-neutral on purpose: it states a fact about provenance, not a Figma
   * concept, and a producer that resolves the adopted version (the plugin does) never sets it.
   */
  definitionUnverified?: boolean;
  componentDescription?: string;
  /**
   * INSTANCE only: the direct overrides Figma reports at this instance level, on the
   * instance itself and its sublayers. The core folds every enclosing level's list
   * together and hands each entry to the node it names, so it does not matter which
   * level a nested instance's edit is reported on.
   */
  overrides?: SnapshotOverride[];
}

/** The edge a directional prototype transition names, as Figma's enum spells it. */
export type SnapshotTransitionDirection = "LEFT" | "RIGHT" | "TOP" | "BOTTOM";

/** A prototype transition's curve: Figma's named curves and springs, or its custom ones with their numbers. */
export type SnapshotEasing =
  | {
      type:
        | "EASE_IN"
        | "EASE_OUT"
        | "EASE_IN_AND_OUT"
        | "LINEAR"
        | "EASE_IN_BACK"
        | "EASE_OUT_BACK"
        | "EASE_IN_AND_OUT_BACK"
        | "GENTLE"
        | "QUICK"
        | "BOUNCY"
        | "SLOW";
    }
  | { type: "CUSTOM_CUBIC_BEZIER"; bezier: { x1: number; y1: number; x2: number; y2: number } }
  | {
      type: "CUSTOM_SPRING";
      spring: { mass: number; stiffness: number; damping: number; initialVelocity: number };
    };

/**
 * A prototype transition (Figma `Transition`, decoupled), its duration in ms whatever the wire
 * used. Only the directional kinds carry a direction and matchLayers.
 */
export type SnapshotTransition =
  | {
      type: "DISSOLVE" | "SMART_ANIMATE" | "SCROLL_ANIMATE";
      durationMs: number;
      easing: SnapshotEasing;
    }
  | {
      type: "MOVE_IN" | "MOVE_OUT" | "PUSH" | "SLIDE_IN" | "SLIDE_OUT";
      direction: SnapshotTransitionDirection;
      matchLayers: boolean;
      durationMs: number;
      easing: SnapshotEasing;
    };
