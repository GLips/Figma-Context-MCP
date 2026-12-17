import type {
  DepthCutCounts,
  NodeSnapshot,
  SnapshotAnnotation,
  SnapshotDevStatus,
} from "./snapshot.js";
import type { SimplifiedTextStyle, StyledTextStyle, TextRun } from "./transformers/text.js";
import type { NodeGeometry, SimplifiedLayout } from "./transformers/layout.js";
import type { SimplifiedFill } from "./transformers/style.js";
import type { SimplifiedEffects } from "./transformers/effects.js";
import type { SimplifiedPropertyDefinition } from "./transformers/component.js";
import type { BoundCorners, BoundSides } from "./transformers/bound-values.js";
import type { StyleReference, VariableReference } from "./tokens.js";

/** Anything compression can hoist. A token reference hoists by content like any other value. */
export type StyleValue =
  | SimplifiedTextStyle
  | StyledTextStyle
  | SimplifiedFill
  | SimplifiedFill[]
  | StyleReference
  | SimplifiedLayout
  | SimplifiedEffects
  | string;

/**
 * The namespaces auto-generated style ref ids are minted under
 * (`fill_a1b2c3d4`). Closed set: the four value kinds compression interns.
 */
export type StyleRefPrefix = "layout" | "style" | "fill" | "effect";

/**
 * Cooperative-yield hook awaited by the walker every N nodes. Injected rather
 * than hardcoded because the core must not touch Node builtins (Invariant 4):
 * the REST server passes an event-loop yield (`setImmediate`) so heartbeats and
 * SIGINT stay live during large files; the plugin bundle omits it or supplies
 * its own.
 */
export type WalkScheduler = () => void | Promise<void>;

/**
 * Mutable progress counter passed into traversal. Callers can read `count`
 * during traversal (for live progress indicators) and after it returns
 * (as the final node-walked metric).
 */
export type NodeCounter = { count: number };

export interface TraversalOptions {
  maxDepth?: number;
  /**
   * Optional caller-supplied counter. The walker increments it as it processes
   * nodes, so callers that need a live readout (e.g. progress heartbeats) or a
   * post-call metric can read from the same object. If omitted, the walker
   * creates its own internal counter.
   */
  nodeCounter?: NodeCounter;
  /** Cooperative-yield hook, awaited every YIELD_INTERVAL nodes. No yield when omitted. */
  scheduler?: WalkScheduler;
}

/**
 * One component (or component set) the read referenced, named ONCE.
 *
 * The sidecar exists because a component's `children` are the same bytes for every instance
 * of it: emitting them here once and each instance as a diff is the whole point of the shape.
 * It is keyed by component id and sits BESIDE the node tree — it is response data, not node
 * data, which is why `flcm.get` returns `{ node, components }` rather than hanging a
 * root-only field off the node it hands back.
 *
 * Both producers fill it. REST reads provenance from its response tables; the plugin reads it
 * off the `getMainComponentAsync()` node it already resolves. That symmetry is what retired
 * the REST-only `components`/`componentSets` tables (parity pin 2) and what makes an
 * instance's variant recoverable through the plugin — `componentId` plus this `name`.
 */
export interface SimplifiedComponentEntry {
  /** COMPONENT or COMPONENT_SET. A set owns the variant axes; its variants are separate entries. */
  type: string;
  name: string;
  /** Publish key. Absent on a component that was never published. */
  key?: string;
  /** COMPONENT: the variant set it belongs to, when it is a variant. */
  componentSetId?: string;
  /** COMPONENT_SET only. */
  description?: string;
  /**
   * The properties this definition owns. Figma keeps a variant's definitions on the SET, so a
   * variant COMPONENT carries none. Lives here rather than on the defining node because an
   * off-tree component has no node to carry them.
   */
  propertyDefinitions?: Record<string, SimplifiedPropertyDefinition>;
  /**
   * The definition's subtree, emitted once. Absent when nothing in the read could supply it —
   * a component referenced only by name, with no definition fetched and no instance to donate.
   *
   * The node's OWN styling is not here: every instance already carries its own fills/layout/
   * radius on the instance node, and an in-tree definition carries them on its node.
   */
  children?: SimplifiedNode[];
  /**
   * Present ONLY when `children` were donated by an instance rather than read from the
   * definition — the id of the instance they came from. A warning with a name: that instance's
   * own edits are baked into these children, so they are a worked example rather than the
   * pristine component. Absent means the children ARE the definition's.
   */
  childrenFrom?: string;
  /**
   * Present when `children` came from a published library at its CURRENT version, which this
   * document may not have adopted. It is the reader's warning that a `visible: false` in an
   * instance's `overrides` under this component might be a layer the library ADDED rather than one
   * the designer hid. Absent means the children are this document's own reading of the component.
   */
  childrenUnverified?: true;
}

/**
 * One entry of an instance's `overrides`: a PARTIAL node whose fields may be `null`.
 *
 * Not a `SimplifiedNode` — it is neither complete (no `id`; the path is the key) nor
 * non-nullable, and `null` is load-bearing here in a way it is nowhere else in the read shape.
 *
 * How a consumer applies one, in order, per node:
 *   1. take the component's child at that path
 *   2. DELETE every field the delta gives as `null`
 *   3. REPLACE every other field the delta names, whole — never a deep merge
 *   4. only then resolve any nested instance inside it, against its own component
 * Step 4 last is what keeps a nested `overrides` map intact: it is a field value like any other,
 * so it replaces rather than merging with the component's, and its own nulls survive to be applied
 * at their own level rather than being consumed here.
 */
export type NodeDelta = {
  [K in keyof SimplifiedNode]?: SimplifiedNode[K] | null;
};

export interface SimplifiedDesign {
  elided?: { id: string; elided: Elision }[];
  name: string;
  /** `ARTBOARD_READ_NOTE`, present only when the read holds an artboard. */
  note?: string;
  nodes: SimplifiedNode[];
  /** Every component and component set the read referenced (see SimplifiedComponentEntry). */
  components: Record<string, SimplifiedComponentEntry>;
  /** Hoisted styles: values shared by 2+ nodes, under content-addressed ref keys. */
  styles: Record<string, StyleValue>;
  /**
   * Deduplicated node bodies, keyed by content hash (`EL-xxxxxxxx`). Populated
   * by the compression pass: when a node body (everything except id/name/children)
   * appears 2+ times, it is emitted here once and each occurrence is replaced by
   * a compact `template` reference. Empty when nothing repeats.
   */
  templates: Record<string, TemplateBody>;
}

/**
 * A node body with the per-instance keys removed. This is what gets hoisted into
 * `SimplifiedDesign.templates` and referenced by `SimplifiedNode.template`. `type`
 * is part of the body (it's intrinsic to the template), so a template reference
 * carries no `type` of its own — consumers resolve it via the template entry.
 */
export type TemplateBody = Omit<SimplifiedNode, "id" | "name" | "children" | "template">;

/**
 * What a read left out of one node. Every entry but `depth` is the omitted field's size in JSON
 * characters; `depth` counts nodes, so a size and a count never share a key.
 */
export interface Elision {
  d?: number;
  vectorPaths?: number;
  /** Children dropped by SVG collapse or hidden filtering. */
  children?: number;
  /** A root the projection dropped whole (a hidden root). */
  node?: number;
  /** Children a depth limit cut, counted. */
  depth?: DepthCutCounts;
}

/** A null id belongs to the run, including diagnostics about a parent/child relationship. */
export type WarningRecord = { id: string | null; message: string } & (
  | { prop: string; authored: unknown; realized: unknown }
  | { prop?: never; authored?: never; realized?: never }
);

/**
 * One export preset, in the shape a write takes back: a raster's size is at most one of `scale`
 * (absent at 1×), `width` or `height` in px; `suffix` is absent when empty.
 */
export interface SimplifiedExportSetting {
  format: "jpg" | "png" | "svg" | "pdf";
  scale?: number;
  width?: number;
  height?: number;
  suffix?: string;
}

// Per-node geometry (width/height/position/rotation/…) sits at the node top
// level per the canonical vocabulary's hybrid structure — inherited from
// NodeGeometry so the extractor and the type can't drift.
export interface SimplifiedNode extends NodeGeometry {
  warnings?: WarningRecord[];
  /** Producer data before CSS conversion, excluding recursive children. Read-only metadata. */
  readOnlySource?: Omit<NodeSnapshot, "children">;
  elided?: Elision;
  d?: string;
  vectorPaths?: { data: string; windingRule: "NONZERO" | "EVENODD" | "NONE" }[];
  locked?: boolean;
  clip?: boolean;
  /**
   * The axes a frame scrolls on (Figma's overflowDirection), as CSS prints them: `overflow` for both,
   * `overflowX` or `overflowY` for one. Absent means it scrolls on neither. Clipping is `clip`'s.
   */
  overflow?: "auto";
  overflowX?: "auto";
  overflowY?: "auto";
  mixBlendMode?: string;
  constraints?: {
    x?: "left" | "center" | "right" | "stretch" | "scale";
    y?: "top" | "center" | "bottom" | "stretch" | "scale";
  };
  annotations?: SnapshotAnnotation[];
  devStatus?: SnapshotDevStatus;
  /**
   * Collection → mode, for each collection this node sets a mode for. Only the node that sets it
   * carries the field: its children inherit and say nothing. Each side is a name, or an id where
   * the producer couldn't name it so a write finds it again.
   */
  variableModes?: Record<string, string>;
  exportSettings?: SimplifiedExportSetting[];
  comments?: number;
  id: string;
  // Always populated during simplification, but the serialization pass drops it
  // when it is noise (auto-generated like `Rectangle 12`, or redundant with the
  // node's `text`), so the output shape treats it as optional.
  name?: string;
  type?: string; // e.g. FRAME, TEXT, INSTANCE, RECTANGLE, etc. Absent on template refs (type lives in the template body).
  /**
   * A FRAME directly on a page or in a section: a screen drawn at a fixed size, which its width and
   * height state. Read-only context; never `false`, absent on every other node.
   */
  artboard?: true;
  /**
   * Reference into `SimplifiedDesign.templates`. When set, the node's body lives
   * in the shared template and only id/name/children/template are kept here.
   */
  template?: string;
  // container config (grouped) — a styles ref or the inline value
  layout?: string | SimplifiedLayout;
  // text — a plain string, or run segments when some span carries a style
  // markdown can't express (see TextRun)
  text?: string | TextRun[];
  textStyle?: string | SimplifiedTextStyle | StyledTextStyle;
  /**
   * The numeric font weight that `**bold**` inside `text` maps to. Only emitted
   * when a text node has per-character bold overrides heavier than its base
   * `style.fontWeight`, so the consumer knows how to realize markdown bold.
   */
  boldWeight?: number;
  // appearance — each style field holds either a styles-table reference (when
  // the value is shared by 2+ nodes) or the inline value itself (single-use
  // values, after the compression pass).
  //
  // A paint slot names the SLOT, not the count (CSS `background`): ONE paint
  // when that is what a viewer sees, an array only for a genuinely stacked
  // paint that can't flatten (see foldPaintStack). The array is TOP FIRST (CSS
  // order, not Figma's own bottom-first storage), which is the order the write
  // surface authors a stack in — so a read pastes back unchanged. A ref string
  // and an inline color are both strings — a reader tells them apart by looking
  // the value up in the design's `styles` table, never by shape. A paint style
  // is the whole slot's `{ style }`; a bound solid layer is its `{ variable }`.
  fill?:
    | string
    | SimplifiedFill
    | SimplifiedFill[]
    | StyleReference<SimplifiedFill | SimplifiedFill[]>;
  stroke?:
    | string
    | SimplifiedFill
    | SimplifiedFill[]
    | StyleReference<SimplifiedFill | SimplifiedFill[]>;
  // Stroke geometry stays beside a stroke `{ style }`: a paint style covers only the paint.
  strokeWidth?: string | VariableReference<number> | BoundSides;
  strokeDashes?: number[];
  strokeAlign?: "outside" | "center";
  effects?: string | SimplifiedEffects | StyleReference<SimplifiedEffects>;
  opacity?: number | VariableReference<number>;
  borderRadius?: string | VariableReference<number> | BoundCorners;
  // component data — an INSTANCE names its main component and the property values it
  // resolved; the definition's own properties and children live in the components sidecar
  // (SimplifiedComponentEntry), keyed by that id, which is the one place both an in-tree and
  // an off-tree definition can be named. Any component sublayer names the property that
  // drives one of its fields, keyed by that output field
  // (`visible` / `text` / `componentId` / `slot`).
  exposed?: boolean;
  componentId?: string;
  componentProperties?: Record<string, boolean | string>;
  componentPropertyReferences?: Record<string, string>;
  /** Hidden nodes explicitly report false; visible nodes omit the default. */
  visible?: boolean;
  /**
   * INSTANCE only: how this instance differs from its component's `children`, so the instance
   * itself carries none. Keyed by COMPONENT-RELATIVE PATH — the sublayer's id with its
   * enclosing instance stripped (`11:9`, `11:9;11:14`), which is the same path in every
   * instance of the component and in the definition itself. Two reconstructions, one rule each:
   * the live node is `I<instanceId>;<path>`, and the definition's node is `<path>` for a single
   * segment or `I<path>` for two or more (Figma carries exactly one leading `I`).
   *
   * Each value is a partial node: only the fields that differ. Three readings, and only three:
   *   - a field with a VALUE — the instance has that value where the component has another
   *   - a field with `null` — the field is ABSENT on the instance, though the component has it.
   *     The read shape omits defaults, so "back to the default" (opacity 1, radius 0, a paint
   *     removed) has no value to state; without `null` the reader would rebuild the component's
   *     value on a node that lost it. An omitted field always means "same as the component".
   *   - `visible: false` — the definition has the node and the instance hides it
   * A sublayer whose child LIST differs (a filled slot, or content the designer resequenced)
   * carries its whole `children` array rather than a per-child diff, because that is new content
   * or a new order rather than a field-by-field edit. A filled slot of the instance's OWN
   * component is the exception: its content is under `slots` instead.
   */
  overrides?: Record<string, NodeDelta>;
  /**
   * INSTANCE only: the content of each slot of its own component that differs from the
   * component's, keyed by the slot's property name (bare, no `#id`). A name is the same in every
   * variant, where the slot's path is not. Slots of a NESTED instance stay under `overrides`, at
   * the nested slot's path: their names are the nested component's, not this one's.
   */
  slots?: Record<string, SimplifiedNode[]>;
  // children
  children?: SimplifiedNode[];
}
