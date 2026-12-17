import { isFrameFamily, isRectangleCornerRadii, pixelRound } from "./utils.js";
import { buildSimplifiedLayout, gridFacts, type GridFacts } from "./transformers/layout.js";
import { buildStrokeGeometry, paintSlot } from "./transformers/style.js";
import {
  cssBlendModeFromFigma,
  cssCornerRadiiFromSnapshot,
  printCssBorderRadius,
  printCssPx,
} from "./css-values/index.js";
import { buildSimplifiedEffects } from "./transformers/effects.js";
import { bindNumber, bindParts } from "./transformers/bound-values.js";
import { styleReference } from "./tokens.js";
import {
  buildFormattedText,
  extractTextStyle,
  hasTextStyle,
  isTextNode,
} from "./transformers/text.js";
import {
  simplifyComponentProperties,
  simplifyPropertyDefinitions,
  simplifyPropertyReferences,
} from "./transformers/component.js";
import { rememberRead, type ReadContext } from "./read-context.js";
import { depthCutCounts } from "./depth-cut.js";
import { simplifyExportSettings } from "./export-settings.js";
import {
  createComponentNotes,
  componentCatalog,
  describeInstanceChanges,
  noteComponent,
} from "./components.js";
import type { ComponentNotes } from "./components.js";
import type { NodeSnapshot } from "./snapshot.js";
import type {
  NodeCounter,
  SimplifiedComponentEntry,
  SimplifiedNode,
  StyleValue,
  TemplateBody,
  WalkScheduler,
} from "./types.js";

export interface SimplifyOptions {
  scheduler?: WalkScheduler;
  nodeCounter?: NodeCounter;
  /** Definitions for components the snapshots instantiate but don't contain (`offTreeComponentIds`). */
  componentDefinitions?: NodeSnapshot[];
  /** Each targeted root's placement, keyed by the root's id; a root without one reads with no parent. */
  placements?: ReadonlyMap<string, PlacementContext>;
  /**
   * Levels of children kept below each root (and below each definition's own root). A node at the
   * limit is still simplified from its full snapshot, so its own words can depend on its children,
   * but emits none: it carries `elided.depth` instead, so the tree an agent holds is the cut tree.
   */
  maxDepth?: number;
}

/**
 * Where a targeted read's roots sit, never emitted, so a nested node keeps the fill/hug/fixed sizing
 * and parent-relative position it has when read through its parent. A page or section parent also
 * marks a FRAME root as an artboard.
 */
export interface PlacementContext {
  /** Without `children`: the parent's child list is `siblings`, stated on its own. */
  parent: Omit<NodeSnapshot, "children">;
  /**
   * The parent's children in order, the roots among them. Only a GRID reads it — it places each
   * cell against every in-flow sibling, so there it must be the complete list. Absent, the parent
   * holds the root alone, which is all any other parent needs.
   */
  siblings?: readonly NodeSnapshot[];
}

export interface SimplifyResult {
  elided?: { id: string; elided: import("./types.js").Elision }[];
  nodes: SimplifiedNode[];
  /**
   * Hoisted styles. Compressed: values shared by 2+ nodes under content-addressed keys.
   * Expanded: always empty — every value (run deltas included) emits inline.
   */
  styles: Record<string, StyleValue>;
  /** Deduplicated node bodies (compression only; empty when expanded). */
  templates: Record<string, TemplateBody>;
  /** Component definitions alongside the intact runtime trees. */
  components: Record<string, SimplifiedComponentEntry>;
}

/**
 * The core entry: `NodeSnapshot`s in, canonical `SimplifiedNode`s out.
 *
 * It takes the snapshots: each becomes its node's `readOnlySource`, shared rather than copied, so
 * once the walk is done its `children` move into the read's context (`ReadContext.childrenOf`). A
 * snapshot is simplified once; read its child list through the context afterwards.
 *
 * One transform authority for every producer — the REST adapter feeds it
 * `restNodeToSnapshot` output, the plugin adapter feeds it
 * `sceneNodeToSnapshot` output — so the raw→CSS conversion can never fork.
 *
 * Deliberately async: the walk awaits an injected cooperative-yield
 * scheduler (`options.scheduler`) so the REST server can keep heartbeats and
 * SIGINT live on large files. Callers without that need (the plugin sandbox)
 * simply omit the scheduler and await the promise — QuickJS supports
 * microtasks; there is no sync variant to drift from.
 */
export async function simplify(
  snapshots: NodeSnapshot[],
  options: SimplifyOptions = {},
): Promise<SimplifyResult> {
  const notes = createComponentNotes();
  const context: ReadContext = {
    notes,
    snapshots: new Map(),
    childrenOf: new Map(),
    definitions: [],
  };
  const nodes = await walkNodes(snapshots, options, notes, context, options.placements);
  context.definitions = await walkNodes(
    options.componentDefinitions ?? [],
    options,
    notes,
    context,
  );
  const components = componentCatalog(nodes, notes, context.definitions);
  describeInstanceChanges(nodes, components, context.definitions);
  const result = { nodes, styles: {}, templates: {}, components };
  rememberRead(result, context);
  for (const [node, snapshot] of context.snapshots) {
    rememberRead(node, context);
    if (node.children) rememberRead(node.children, context);
    // Last, so every walk above read the tree whole: readOnlySource states the node, never its children.
    if (snapshot.children) context.childrenOf.set(snapshot, snapshot.children);
    if ("children" in snapshot) delete snapshot.children;
  }
  return result;
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

/** Walker state threaded through the recursion. */
interface SimplifyContext {
  /** Component provenance sink — the components pass reads it after the walk (see ComponentNotes). */
  components: ComponentNotes;
  parent?: NodeSnapshot;
  /**
   * The node's real parent is a page or section, which marks an artboard. It decides nothing about
   * layout: a section places its children like any parent with a box, and a page has no box.
   */
  canvasLevelParent?: boolean;
  /** `parent`'s grid facts, computed once for all its children rather than per child. */
  parentGrid?: GridFacts;
  /** This node's distance from its read root, for `SimplifyOptions.maxDepth`. */
  depth: number;
  read: ReadContext;
  /**
   * Per-call mutable counter shared with the caller. Lives on the context so
   * the recursion can increment it without touching module-global state —
   * concurrent walks (e.g. overlapping HTTP requests) each own their counter
   * and never collide.
   */
  nodeCounter: NodeCounter;
}

// Await the injected scheduler every N nodes so heartbeats, SIGINT, and other
// async work can run during large file processing — when the caller supplies
// one. The core itself never touches the event loop (Invariant 4).
const YIELD_INTERVAL = 100;

// Counts the node, and returns the scheduler's promise only when one is due, so the walk awaits
// nothing on every other node: in the plugin's interpreter each await costs a turn of the job queue.
function yieldIfDue(
  counter: NodeCounter,
  scheduler: WalkScheduler | undefined,
): void | Promise<void> {
  counter.count++;
  return scheduler && counter.count % YIELD_INTERVAL === 0 ? scheduler() : undefined;
}

/** Preserve every node and its sibling order; only a depth limit cuts here, projection owns the rest. */
async function walkNodes(
  nodes: NodeSnapshot[],
  options: SimplifyOptions,
  notes: ComponentNotes,
  read: ReadContext,
  placements?: ReadonlyMap<string, PlacementContext>,
): Promise<SimplifiedNode[]> {
  const context: SimplifyContext = {
    components: notes,
    depth: 0,
    read,
    nodeCounter: options.nodeCounter ?? { count: 0 },
  };

  const processedNodes: SimplifiedNode[] = [];
  for (const node of nodes) {
    const placement = placements?.get(node.id);
    const parent = placement && rootParent(node, placement);
    processedNodes.push(
      await extractNode(
        node,
        parent
          ? {
              ...context,
              parent,
              parentGrid: gridFacts(parent),
              canvasLevelParent: isCanvasLevelParentType(parent.type),
            }
          : context,
        options,
      ),
    );
  }

  return processedNodes;
}

// A page (REST's CANVAS, the plugin's PAGE) or a section: a FRAME directly inside one is an
// artboard, a screen drawn at a fixed size. A targeted root reads under one exactly as it does
// inside a tree read of that page or section, so `get`, find and the tree agree on its position.
const CANVAS_LEVEL_PARENT_TYPES = new Set(["CANVAS", "PAGE", "SECTION"]);

/** Whether a node of `type` is canvas-level: its children sit directly on a page or section. */
export function isCanvasLevelParentType(type: string): boolean {
  return CANVAS_LEVEL_PARENT_TYPES.has(type);
}

/** The artboard rule: a FRAME directly inside a page or section is a screen. */
export function isArtboard(type: string, parentType: string): boolean {
  return type === "FRAME" && isCanvasLevelParentType(parentType);
}

/**
 * Said once by a read that holds an artboard, beside the data: an artboard's width alone reads as a
 * constraint, and coding agents hardcode it. It states the fact rather than ordering "responsive",
 * so a genuinely fixed design (a modal, a print page) stays fixed.
 */
export const ARTBOARD_READ_NOTE =
  "Figma artboards are always fixed-size, even in responsive designs: the width is the screen it was drawn at, not necessarily a constraint.";

/** Whether any node in these trees is an artboard, so the read owes `ARTBOARD_READ_NOTE`. */
export function readHasArtboard(nodes: readonly SimplifiedNode[]): boolean {
  return nodes.some((node) => node.artboard || readHasArtboard(node.children ?? []));
}

/**
 * The placement parent as the root's own parent, with the root standing in for its entry among the
 * siblings: grid placement finds a child by identity (`parent.children.indexOf`).
 */
function rootParent(root: NodeSnapshot, { parent, siblings }: PlacementContext): NodeSnapshot {
  const children = siblings?.map((child) => (child.id === root.id ? root : child)) ?? [root];
  return { ...parent, children };
}

/**
 * Extract one node: base metadata, then the four domain extractions in
 * sequence, then children.
 */
async function extractNode(
  node: NodeSnapshot,
  context: SimplifyContext,
  options: SimplifyOptions,
): Promise<SimplifiedNode> {
  const due = yieldIfDue(context.nodeCounter, options.scheduler);
  if (due) await due;

  const result: SimplifiedNode = {
    id: node.id,
    name: node.name,
    type: node.type,
  };
  if (node.type === "FRAME" && context.canvasLevelParent) result.artboard = true;

  context.read.snapshots.set(result, node);
  extractLayout(node, result, context);
  extractText(node, result);
  extractVisuals(node, result);
  extractComponent(node, result, context);

  result.readOnlySource = node;
  if (node.visible === false) result.visible = false;
  if (node.locked) result.locked = true;
  if (node.exportSettings?.length)
    result.exportSettings = simplifyExportSettings(node.exportSettings);
  if (isFrameFamily(node) && node.clipsContent !== undefined) result.clip = node.clipsContent;
  // The CSS-canonical print: the shorthand when both axes scroll.
  const scrolls = node.overflowDirection;
  if (isFrameFamily(node) && scrolls === "HORIZONTAL_AND_VERTICAL_SCROLLING")
    result.overflow = "auto";
  if (isFrameFamily(node) && scrolls === "HORIZONTAL_SCROLLING") result.overflowX = "auto";
  if (isFrameFamily(node) && scrolls === "VERTICAL_SCROLLING") result.overflowY = "auto";
  const mixBlendMode = cssBlendModeFromFigma(node.blendMode);
  if (mixBlendMode) result.mixBlendMode = mixBlendMode;
  if (node.constraints) {
    const x = HORIZONTAL_CONSTRAINTS[node.constraints.horizontal];
    const y = VERTICAL_CONSTRAINTS[node.constraints.vertical];
    result.constraints = { ...(x ? { x } : {}), ...(y ? { y } : {}) };
  }
  if (node.vectorPaths?.length) {
    if (node.vectorPaths.length === 1 && node.vectorPaths[0].windingRule === "NONZERO")
      result.d = node.vectorPaths[0].data;
    else result.vectorPaths = node.vectorPaths;
  }
  const atDepthLimit = options.maxDepth !== undefined && context.depth >= options.maxDepth;
  // Where the producer stopped short of the limit, its missing list is a cut all the same.
  if (atDepthLimit || (options.maxDepth !== undefined && !node.children)) {
    const counts = depthCutCounts(node);
    if (counts) result.elided = { depth: counts };
  }
  if (node.children && !atDepthLimit) {
    const childContext = {
      ...context,
      parent: node,
      parentGrid: gridFacts(node),
      canvasLevelParent: isCanvasLevelParentType(node.type),
      depth: context.depth + 1,
    };
    result.children = [];
    for (const child of node.children)
      result.children.push(await extractNode(child, childContext, options));
  }
  return result;
}

// ---------------------------------------------------------------------------
// The four domain extractions
// ---------------------------------------------------------------------------

/**
 * Extracts layout-related properties from a node: per-node geometry onto the
 * node top level (hybrid structure) and container config as the `layout` group.
 */
function extractLayout(node: NodeSnapshot, result: SimplifiedNode, context: SimplifyContext): void {
  const { layout, geometry } = buildSimplifiedLayout(node, context.parent, context.parentGrid);
  Object.assign(result, geometry);
  // A free-form container with nothing else to say (`{ mode: "none" }`) is the default and is
  // omitted; a row/column is information even when every other word is at its default.
  if (
    Object.keys(layout).some((key) => key !== "mode") ||
    (layout.mode && layout.mode !== "none")
  ) {
    result.layout = layout;
  }
}

/**
 * Extracts text content and text styling from a node.
 */
function extractText(node: NodeSnapshot, result: SimplifiedNode): void {
  // Decoded runs remain in readOnlySource; the authoring field uses markdown and inline run deltas.
  if (isTextNode(node)) {
    const rich = buildFormattedText(node);
    if (rich.text !== undefined) {
      result.text = rich.text;
    }
    if (rich.boldWeight !== undefined) {
      result.boldWeight = rich.boldWeight;
    }
  }

  // Extract text style
  if (hasTextStyle(node)) {
    const textStyle = extractTextStyle(node);
    if (textStyle) {
      result.textStyle = textStyle;
    }
  }
}

/**
 * Extracts visual appearance properties (fills, strokes, effects, opacity, border radius).
 */
function extractVisuals(node: NodeSnapshot, result: SimplifiedNode): void {
  const hasChildren = !!node.children?.length;
  const fill = paintSlot(node, "fill", { fold: false, hasChildren });
  if (fill !== undefined) result.fill = fill;

  // Only the stroke paint is interned as a shared style. A paint style covers the
  // paint alone, not stroke width / dashes / per-side weights, so those stay as
  // plain sibling fields beside a `{ style }` and are never deduplicated.
  const stroke = paintSlot(node, "stroke", { fold: false, hasChildren });
  if (stroke !== undefined) {
    result.stroke = stroke;
    if (stroke !== "none") Object.assign(result, buildStrokeGeometry(node));
  }

  // effects — an effect style replaces the whole slot. Variable-bound effect fields are out of
  // scope: they read as their literals.
  const effects = buildSimplifiedEffects(node);
  if (node.styles?.effect) {
    result.effects = styleReference(
      node.styles.effect,
      Object.keys(effects).length ? effects : undefined,
    );
  } else if (Object.keys(effects).length) {
    result.effects = effects;
  }

  // opacity — a bound opacity emits even at 1, since the binding is intent rather than the default.
  const bound = node.boundVariables;
  if (bound?.opacity) {
    result.opacity = bindNumber(node.opacity ?? 1, bound.opacity);
  } else if (typeof node.opacity === "number" && pixelRound(node.opacity) !== 1) {
    result.opacity = pixelRound(node.opacity);
  }

  // border radius — zero is the CSS default, so a literal cornerRadius: 0 (or
  // all-zero per-corner radii) is omitted rather than emitted as "0px".
  if (
    (node.cornerRadius ?? 0) === 0 &&
    !node.rectangleCornerRadii &&
    !bound?.topLeftRadius &&
    !bound?.topRightRadius &&
    !bound?.bottomRightRadius &&
    !bound?.bottomLeftRadius
  )
    return;
  const corners = isRectangleCornerRadii(node.rectangleCornerRadii)
    ? node.rectangleCornerRadii
    : new Array<number>(4).fill(node.cornerRadius ?? 0);
  const boundRadius = bindParts([
    ["topLeft", corners[0], bound?.topLeftRadius],
    ["topRight", corners[1], bound?.topRightRadius],
    ["bottomRight", corners[2], bound?.bottomRightRadius],
    ["bottomLeft", corners[3], bound?.bottomLeftRadius],
  ]);
  if (boundRadius) {
    result.borderRadius = boundRadius;
  } else if (
    isRectangleCornerRadii(node.rectangleCornerRadii) &&
    node.rectangleCornerRadii.some(Boolean)
  ) {
    const [topLeft, topRight, bottomRight, bottomLeft] = corners;
    result.borderRadius = printCssBorderRadius(
      cssCornerRadiiFromSnapshot({ topLeft, topRight, bottomRight, bottomLeft }),
    );
  } else if (typeof node.cornerRadius === "number" && pixelRound(node.cornerRadius) !== 0) {
    result.borderRadius = printCssPx(node.cornerRadius);
  }
}

/**
 * Extracts component-related properties from nodes.
 * Handles four cases: INSTANCE property values, property references on any node,
 * property definitions on COMPONENT/COMPONENT_SET nodes, and the override marker on
 * any node the enclosing instance lists.
 */
function extractComponent(
  node: NodeSnapshot,
  result: SimplifiedNode,
  context: SimplifyContext,
): void {
  // Instance nodes: componentId + simplified componentProperties. The component's own name,
  // key, set and properties go to the SIDECAR — an off-tree definition has no node to carry
  // them, so the sidecar is the one place both cases can be named.
  if (node.type === "INSTANCE") {
    if (node.isExposedInstance) result.exposed = true;
    if (node.componentId) {
      result.componentId = node.componentId;
      if (node.mainComponent) {
        noteComponent(context.components, node.componentId, {
          type: "COMPONENT",
          name: node.mainComponent.name,
          key: node.mainComponent.key,
          componentSetId: node.mainComponent.set?.id,
        });
        if (node.mainComponent.set) {
          const set = node.mainComponent.set;
          noteComponent(context.components, set.id, {
            type: "COMPONENT_SET",
            name: set.name,
            key: set.key,
            description: set.description,
          });
        }
      }
    }
    if (node.componentProperties) {
      const props = simplifyComponentProperties(node.componentProperties);
      if (Object.keys(props).length > 0) {
        result.componentProperties = props;
      }
    }
    // How hand-edited this instance is, for donor selection only (see ComponentNotes).
    let edits = 0;
    for (const entry of node.overrides ?? []) edits += entry.fields.length;
    context.components.instanceEdits.set(node.id, edits);
  }

  if (node.annotations?.length) result.annotations = node.annotations;
  if (node.devStatus) result.devStatus = node.devStatus;
  if (node.variableModes?.length) {
    result.variableModes = Object.fromEntries(
      node.variableModes.map((m) => [m.collectionName ?? m.collectionId, m.modeName ?? m.modeId]),
    );
  }
  if (node.comments) result.comments = node.comments;

  // Any node with property references: annotate with simplified refs
  if (node.componentPropertyReferences) {
    const refs = simplifyPropertyReferences(node.componentPropertyReferences);
    if (Object.keys(refs).length > 0) {
      result.componentPropertyReferences = refs;
    }
  }

  // A definition in the tree names itself into the same sidecar an instance would — same entry,
  // better provenance (this is the node's own reading, not an instance's second-hand copy).
  if (node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
    if (node.definitionUnverified) context.components.unverifiedDefinitions.add(node.id);
    const definitions = node.componentPropertyDefinitions
      ? simplifyPropertyDefinitions(node.componentPropertyDefinitions)
      : undefined;
    noteComponent(context.components, node.id, {
      type: node.type,
      name: node.name,
      key: node.componentKey,
      description: node.componentDescription,
      propertyDefinitions:
        definitions && Object.keys(definitions).length > 0 ? definitions : undefined,
    });
    // A set names its variants' membership. The variant node itself can't: nothing on a
    // COMPONENT says which set owns it, and REST reads that from a table the plugin has no
    // equivalent of — but a set's children ARE its variants, which both producers can see.
    if (node.type === "COMPONENT_SET") {
      for (const variant of node.children ?? []) {
        if (variant.type !== "COMPONENT") continue;
        noteComponent(context.components, variant.id, {
          type: "COMPONENT",
          name: variant.name,
          key: variant.componentKey,
          componentSetId: node.id,
        });
      }
    }
  }
}

const HORIZONTAL_CONSTRAINTS: Record<string, NonNullable<SimplifiedNode["constraints"]>["x"]> = {
  MIN: "left",
  CENTER: "center",
  MAX: "right",
  STRETCH: "stretch",
  SCALE: "scale",
};
const VERTICAL_CONSTRAINTS: Record<string, NonNullable<SimplifiedNode["constraints"]>["y"]> = {
  MIN: "top",
  CENTER: "center",
  MAX: "bottom",
  STRETCH: "stretch",
  SCALE: "scale",
};
