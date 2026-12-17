/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { warnings } from "./warnings.js";
import { AXES, LAYOUT_MODES, CONSTRAINT_H, CONSTRAINT_V, layoutModeOf, effectiveLayoutMode, childLayout, placementKind, fillReading, type Axis, type ChildLayout, type LayoutMode } from "./layout-mode.js";
import { behaviorForMode, layoutBehavior, applySiblingOrder, growImplicitGridRows } from "./layout-native.js";
import { aNodeOfType, hasContainerLayout } from "./vocabulary.js";
import type { LiveTreeNode } from "./live-tree.js";
import type { LiveTreeLanding } from "./edit-apply.js";
import { sceneFigma as figma } from "./scene-access.js";
import type { ExposureWrite } from "./instance-exposure.js";
import type { OverridePlan } from "./instance.js";
import type { NodeSpec } from "./schema.js";
import { applyBounds, assertBounds } from "./size-bounds.js";
import { resizeToPlannedSize, restoreSizeAfterFlip, trackSizing, type SizingAuthority } from "./sizing-diagnostics.js";
import { concedeRealization } from "./obligation.js";
import { settleAspectRatio, lockBuiltPathAspectRatio } from "./aspect-ratio.js";
import {
  mintAuthorizedBuiltLayout, type AuthorizedLayout, type AuthorizedBuiltLayout, type AuthorizedLiveLayout, type AuthorizedEditPlan,
} from "./instance-write-authorization.js";
import { liveNodeSizingFacts, planNodeSizing, builtNodeSizingFacts, type NodeSizingPlan, type ResolvedLiveLayout } from "./sizing-plan.js";
import { warnBackgroundBlurWithoutFill } from "./background-blur-diagnostics.js";
// bridge — the ONE mutation authority: every property lands on a live Figma node through the appliers
// here, whether the node was just built (the render walk below) or resolved as a live edit target.
// Every mutating verb drives these same exported appliers — never a parallel application path, so a
// paint compiled for create and for edit cannot diverge. It consumes ONLY the typed IR currency — it
// never sees a CSS string leaf and never imports css.ts; the boundary parsed everything into types
// upstream, so here a gap is already a number, a fill already a WritePaint, an effect already an
// WriteEffect. The compilers (compile-*.ts) only build plain frozen POJOs.
//
// Appliers touch only the fields PRESENT on their node, and a `'prop' in node` guard skips only
// vocabulary a node KIND lacks (an ellipse has no cornerRadius). A Figma refusal on a field the node
// does carry THROWS — the plugin's own error names the setter — and the aftermath belongs to the
// mutating-verb scaffold (mutation-lock.ts, where the commit-then-undo rollback lands), never to a
// catch here. A deliberate skip must be a named, documented rule, never a swallowed catch.
//
// Nodes are typed `any` deliberately: the plugin typings model dozens of SceneNode variants, but the
// appliers cover a small additive vocabulary, so fighting the union with casts at every line would add
// noise without safety.

import { applyAnnotations } from "./annotation-categories.js";
import { WriteType, WriteNode, BuiltNode, LiveRef, WriteProps, WriteLayout, TextAlign, TextDecoration, Sizing, Identity, Handle, WritePaint, WritePaintStack, PaintSite, WriteImage, WriteImageUrl, WriteVideoUrl, paintSitesOf, ComponentPropertyBinding, CornerRadii, Edges, Bindable, VariableRef, namesFontIdentity, isTokenRef, textOfRuns, overflowDirectionFor, type PathVectorSource } from "./ir.js";
import { mediaKey, type MediaHashes } from "./media-prefetch.js";
import { writeBindable, unbindField, variableFor, variableLiteral, styleFor, variableModeFor, type ResolvedTokens } from "./tokens.js";
import { applyVariableModes } from "./variable-modes.js";
import { queueStyleLink, queuePaintWrite, settlePivot, type ApplySpan } from "./apply-span.js";
import { own } from "./validate.js";
import {
  assertLayoutRealizableForType, assertGridSizing, assertPercentResolvable, assertSizingResolvesAgainstParentFrame, ParentFlowFacts,
  assertTextFillHeightInFlow, assertLineSizingInFlow, assertLineFillUnrotated,
} from "./layout-legality.js";
import { toFigmaPaint, boundSolidPlaceholder, imagePaintAdjustments, paintBoxOf, type PaintBox } from "./paint.js";
import { toFigmaEffects } from "./effects.js";
import { resolveFont, resolveFontStrict, fontDivergences, textStyleFont, FontMap } from "./fonts.js";
import { writeKey, identityOf, type InstanceContextFacts } from "./identity.js";
import { pixelRound, convertSizing } from "@framelink/core";
import { locateBuiltNodeFailure } from "./verb-error.js";
import { FlcmError, describeFailure } from "./flcm-error.js";
import { unrotatedCornerOf } from "./pivot.js";
import { viewingPage } from "./working-page.js";

// The resource half of the walk context — what an applier resolves against, split out so an exported
// applier demands only what it reads: `fonts` is the preloaded FontMap, `media` the Figma hash each
// image or video paint's source was uploaded as (media-prefetch.ts). An edit caller supplies these for a live target without fabricating walk state. The verb's
// gate builds it; apply adds the lock's span (ApplyResources).
export interface RenderResources {
  live: ReadonlyMap<LiveRef, LiveTreeNode>;
  fonts: FontMap;
  media: MediaHashes;
  // Every token the verb's IR names, resolved in prepare — the apply span binds from here, never looks up.
  tokens: ResolvedTokens;
  // Instance plans are keyed by the private IR node that the build walk consumes.
  instances: InstancePlans;
  /** The schedule of the live nodes the walk places, made at the gate; absent when it places none. */
  liveLanding?: LiveTreeLanding;
  /**
   * Record what a node the walk built owes once it sits under `parent`, and the fill a parent's
   * `alignItems: "stretch"` gave it (a closure: obligations are an upper tier's).
   */
  recordBuiltWords(wn: BuiltNode, node: SceneNode, parent: BaseNode, stretched?: BuiltStretch): void;
}

/** The resources inside the sealed span: what the gate resolved, plus the span the appliers defer into. */
export interface ApplyResources extends RenderResources {
  span: ApplySpan;
}

export type InstancePlans = ReadonlyMap<WriteNode, InstancePlan>;

// What render needs to stamp one instance. `component` is the exact main component (a variant
// already selected — the property values that pick it are not repeated in `properties`);
// `properties` are ready for setProperties, in Figma's own suffixed names. `applyOverrides` is a
// closure rather than data because an override is an edit of one sublayer, applied through
// edit-plan.ts's staged appliers — and edit-plan.ts imports FROM this module, so the stages arrive here as
// a function instead of an import. It takes the whole walk context, not just the resources: an
// override at a SLOT's path builds that slot's content through attachBuiltChild, whose keys
// and pending percents belong to the SAME walk as the instance's siblings.
export interface InstancePlan {
  component: any;
  properties: Record<string, string | boolean>;
  applyOverrides: (instance: any, ctx: RenderCtx) => void;
  /** What applyOverrides writes, for the obligations each override's words owe. */
  overrides: readonly OverridePlan[];
}

// Keys detect duplicate addresses; binding records connect compiled property references to the
// live nodes that receive them. Pending geometry is the span's (settleApplySpan).
export interface RenderCtx extends ApplyResources {
  exposures: ExposureWrite[];
  keys: Set<string>;
  // The id each placed node's spec gets back, by spec: the verb's AuthoredTree is a copy of the
  // spec with these filled in (compile-tree.ts placedTreeOf), never the IR written over.
  placedIds: Map<NodeSpec, string>;
  // Every node the walk built that carries a `componentPropertyReferences` bag, paired with it.
  // Collected DURING the walk along with keys because only the walk knows which live node a compiled
  // node became — a built→live pairing recovered afterwards would have to guess past falsy children
  // and an svg's synthesized frame.
  //
  // OPTIONAL on purpose, and the absence is the enforcement: only a verb with a declaring component
  // behind it — flcm.component, or an insert landing inside one — has anywhere for a binding to
  // point, so only those pass a list. Every other tree-taking verb omits it (and so does an insert
  // landing anywhere else), and buildNode then throws on a bound node rather than
  // pushing it into a list nobody reads — a dropped authoring word would be wrong pixels with no
  // error, which is the one outcome this surface never allows. Their prepares refuse the tree first
  // (assertNoComponentPropertyBindings); this is the backstop for the next verb that forgets to.
  bindings?: BoundLiveNode[];
}

/** One built node and the raw binding bag the WriteNode behind it carried. */
export interface BoundLiveNode { node: any; refs: ComponentPropertyBinding }

const TEXT_ALIGN: Record<TextAlign, "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED"> = { left: "LEFT", center: "CENTER", right: "RIGHT", justify: "JUSTIFIED" };
// CSS text-decoration-line → Figma's TextDecoration enum. "none" is the enum's own NONE, used by a
// per-run inverse override that clears an inherited base decoration.
export const DECORATION: Record<TextDecoration, "UNDERLINE" | "STRIKETHROUGH" | "NONE"> = { underline: "UNDERLINE", "line-through": "STRIKETHROUGH", none: "NONE" };
// The author's vertical-alignment words → Figma's enum. Node-level only (no setRange* counterpart),
// unlike every other text word here — see WriteTextStyle.textAlignVertical.
const VERTICAL_ALIGN: Record<"top" | "center" | "bottom", "TOP" | "CENTER" | "BOTTOM"> = { top: "TOP", center: "CENTER", bottom: "BOTTOM" };

function isAutoLayout(node: any): boolean { return layoutModeOf(node).kind !== "free"; }
function isFrameLike(node: any): boolean { return hasContainerLayout(node.type); }

// A node's geometry in the read verbs' spelling (ir.Handle). width/height are the measured px, rounded the
// way the core rounds every number it emits so both producers hand the agent one currency. left/top (and
// the `position` marker) are emitted ONLY when the parent's auto-layout doesn't already place the node —
// the exact rule read.projectSlim inherits from core's NodeGeometry (isInAutoLayoutFlow). A page child gets
// neither: its parent has no box to be relative to, so the coordinates would be canvas trivia.
//
// The numbers are the node's OWN geometry — width/height exclude rotation (relativeTransform has unit axes,
// so a rotated node's size is unchanged) and left/top are its UNROTATED corner's container-parent offset —
// flcm turns about the centre (pivot.ts), so that corner, not Figma's translation, is what left/top author.
// That is also what the read side means by width/height/left/top, so a 40px-wide rect rotated 15° reads back 40 wide and writes back
// 40 wide. The page-space AABB (44.85 for that rect) belongs to neither side: read carries it separately on
// the snapshot for the questions that genuinely want a page-space box.
//
// That container-parent offset derives from the raw node.x/node.y, which Figma states relative to the nearest FRAME
// and NOT to an intervening GROUP — where the read side subtracts the group's own corner instead. The two
// can't disagree here: every node render creates enters the doc on the page and is reparented only into a
// frame render built itself, so a minted handle never has a group above it. find/get take their left/top
// from the core's simplified node (read.projectSlim), which is already the group-aware answer.
function geometryOf(node: any): Omit<Handle, keyof Identity> {
  const geometry: Omit<Handle, keyof Identity> = { width: pixelRound(node.width), height: pixelRound(node.height) };
  if (node.minWidth != null) geometry.minWidth = pixelRound(node.minWidth);
  if (node.maxWidth != null) geometry.maxWidth = pixelRound(node.maxWidth);
  if (node.minHeight != null) geometry.minHeight = pixelRound(node.minHeight);
  if (node.maxHeight != null) geometry.maxHeight = pixelRound(node.maxHeight);
  const intent = intentOf(node);
  if (intent) geometry.intent = intent;
  const parent = node.parent;
  const parentPlacesIt = !!parent && isAutoLayout(parent) && node.layoutPositioning !== "ABSOLUTE";
  if (parent && parent.type !== "PAGE" && !parentPlacesIt) {
    if (node.layoutPositioning === "ABSOLUTE") geometry.position = "absolute";
    const corner = unrotatedCornerOf(node);
    geometry.left = pixelRound(corner.x);
    geometry.top = pixelRound(corner.y);
  }
  return geometry;
}

// The sizing rule behind a node's measured size, on the axes the layout owns. Only "fill" and "hug" are
// reported: those are the axes that will re-measure on their own, so an agent needs to know the number it's
// holding is a snapshot. A FIXED axis says nothing (the measurement is the intent) and neither does an axis
// Figma reports nothing for. The words come from the core's own convertSizing over the live sizing flags,
// which is EXACTLY how the read side reaches fill/hug (resolveAxisDimension returns the word before any of
// its fixed/root machinery runs) — so this is the same answer `find` gives, not a parallel derivation.
function intentOf(node: any): Handle["intent"] {
  const intent: NonNullable<Handle["intent"]> = {};
  const horizontal = convertSizing(node.layoutSizingHorizontal);
  const vertical = convertSizing(node.layoutSizingVertical);
  if (horizontal === "fill" || horizontal === "hug") intent.width = horizontal;
  if (vertical === "fill" || vertical === "hug") intent.height = vertical;
  return intent.width || intent.height ? intent : undefined;
}

// Mint the JSON-safe reference for one live node. Identity (id/name/type/key/text) comes from identityOf —
// the shared reader, so a render Handle and a read SlimHandle can't disagree on how key/text are pulled;
// `key` is read back from the pluginData stampKey wrote during the walk. Exported for edit, which
// returns the target's handle with FRESH post-apply geometry — same mint, one currency.
export function mintHandle(node: any): Handle {
  return { ...identityOf(node), ...geometryOf(node) };
}

// Mint every handle render() returns, AFTER the walk. Timing is the whole point: nothing geometric is
// settled while the tree is being built — buildFrame re-covers fill/percent/absolute children in the
// post-applyOwnSizing cover pass, frames hug their content bottom-up as the walk unwinds, and every node
// is created as a page child and reparented only when it's appended (so mid-walk even "does the parent
// place this node?" — which decides whether left/top exist at all — answers wrong). Minting once here is
// what keeps a returned handle from ever carrying a provisional value.
function stampKey(node: any, wn: BuiltNode, ctx: RenderCtx): void {
  if (typeof wn.key !== "string") return;
  // No verb name: the same walk runs under render AND under every structural insert verb, and
  // naming the wrong one sends the agent looking at a call it didn't make.
  if (ctx.keys.has(wn.key)) throw new FlcmError("authoring", 'another node in this call already has the key "' + wn.key + '". Keys must be unique within one call: rename one of them.');
  writeKey(node, wn.key);
  ctx.keys.add(wn.key);
}

// Resolve one WritePaint to a plugin Paint. An image or video paint names the hash its source was
// uploaded as before the verb wrote (ctx.media), so it lives HERE in the bridge, not in the
// figma-free paint.ts. Every other paint maps purely.
function paintOf(paint: WritePaint, box: PaintBox, ctx: PaintResources): Paint {
  if (paint.kind === "image") return imagePaint(paint, ctx);
  if (paint.kind === "video") {
    const videoHash = "url" in paint ? uploadedHash(paint, ctx) : paint.hash;
    const tile = "scalingFactor" in paint && paint.scalingFactor !== undefined ? { scalingFactor: paint.scalingFactor } : {};
    return { type: "VIDEO", scaleMode: paint.scaleMode, videoHash, ...tile, ...imagePaintAdjustments(paint) };
  }
  if (paint.kind === "hidden") return { ...paintOf(paint.paint, box, ctx), visible: false };
  // A bound solid is bound on the PAINT, before the stack is assigned: a literal paint written over a
  // bound one drops the binding, so the bound paint has to be the one that lands.
  if (paint.kind === "boundSolid") {
    return figma.variables.setBoundVariableForPaint(boundSolidPlaceholder(paint), "color", variableFor(paint.colorVariable, ctx.tokens));
  }
  return toFigmaPaint(paint, box);
}

// THE order flip, and the only place either side of it is known. An authored stack is TOP FIRST (CSS
// order, and the order a read emits); Figma stores a node's `fills`/`strokes` bottom first, so the last
// element is what you see on top. Walking backwards is that reversal. An empty stack maps to `[]` — the
// compiled removal word — with no branch of its own. It takes a SITE, never a bare stack: only a
// stack paintSitesOf yields had its media uploaded.
function toFigmaPaintStack({ stack }: PaintSite, box: PaintBox, ctx: RenderResources): Paint[] {
  return toFigmaPaints(stack, box, ctx);
}

/** What a paint stack resolves against: uploaded media hashes, and the tokens its bound solids name. */
export type PaintResources = Pick<RenderResources, "media" | "tokens">;

/**
 * A stack as Figma stores it, for a holder that is not a node site: a paint style, whose stack names
 * no url image (the caller refuses one) and lands on the unit box a style's read prints against.
 */
export function toFigmaPaints(stack: WritePaintStack, box: PaintBox, ctx: PaintResources): Paint[] {
  const paints: Paint[] = [];
  for (let i = stack.length - 1; i >= 0; i--) paints.push(paintOf(stack[i], box, ctx));
  return paints;
}

function imagePaint(paint: WriteImage, ctx: PaintResources): Paint {
  // A hash-backed paint names bytes the document already holds (a read-form fill rebuilt through the
  // compilers), so there is nothing to fetch and nothing to create — the paint just points at it.
  if ("hash" in paint) {
    const tile = paint.scalingFactor != null ? { scalingFactor: paint.scalingFactor } : {};
    return { type: "IMAGE", scaleMode: paint.scaleMode, imageHash: paint.hash, ...tile, ...imagePaintAdjustments(paint) };
  }
  return { type: "IMAGE", scaleMode: paint.scaleMode, imageHash: uploadedHash(paint, ctx), ...imagePaintAdjustments(paint) };
}

function uploadedHash(paint: WriteImageUrl | WriteVideoUrl, ctx: PaintResources): string {
  const hash = ctx.media[mediaKey(paint)];
  if (typeof hash !== "string") {
    // Every source on a paint site (paintSitesOf) is uploaded before any node is built, so a miss is
    // a paint that reached here some other way — fail loud rather than paint a blank fill.
    throw new FlcmError("internal", "the " + paint.kind + ' at "' + paint.url + '" was not uploaded before the call built this layer.');
  }
  return hash;
}

// Persist an image fill's source + placeholder flag on the node (pluginData) so a later read/codegen pass
// can tell a stand-in from a real asset and recover its src — the one content case whose semantics don't
// survive geometry alone. Only the fill (a node's background) is recorded; an image stroke is exotic.
//
// The stack's TOPMOST url-backed image is the node's image: the composite this serves is a photo under a
// legibility scrim, where the photo is not entry 0, and a stack of two photographs has one provenance
// slot to describe both anyway.
const namesImageSource = (paint: WritePaint): paint is WriteImageUrl => paint.kind === "image" && "url" in paint;

function stampImageData(node: any, wn: WriteProps): void {
  if (!wn.fills) return; // no fill in this write — whatever provenance exists still describes the live paint
  const fill = wn.fills.find(namesImageSource);
  if (!fill) {
    // An edit replaced an image fill with a solid/gradient — or cleared it (fill:"none" compiles to
    // an empty array): the provenance no longer describes the live paint, so wipe it ("" deletes
    // the pluginData entry) instead of leaving a stale url. A HASH-backed image lands here too, and
    // deliberately: it was rebuilt from a read shape, which carries no source url, so there is no
    // src to record — and leaving the previous node's url would describe the wrong asset.
    node.setPluginData("flcm/image", "");
    return;
  }
  node.setPluginData("flcm/image", JSON.stringify({ url: fill.url, placeholder: fill.placeholder }));
}

// Figma refuses a pasted-back clip whose hash a plugin can't reuse (one pasted in, or from a library)
// with only "Invalid SHA1 hash"; nothing tells such a hash apart beforehand, so the refusal is named here.
function writeSitePaints(node: any, site: PaintSite, paints: Paint[]): void {
  try {
    node[site.at] = paints;
  } catch (err) {
    if (!site.stack.some((paint) => paint.kind === "video" && "hash" in paint) || !/Invalid SHA1 hash/.test(describeFailure(err))) throw err;
    throw new FlcmError("figma",
      "Figma won't let a plugin reuse this video's clip (videoRef): it came into the file some other way, such as a paste or a library. Duplicate the node with flcm.clone to keep the video, or place the clip again from its file with flcm.video(src).",
    );
  }
}

/**
 * Write the node's own fill and stroke stacks, its text runs' fills, and the image provenance they
 * carry, against the box it has now. Run it only once that box is final: applyPaint queues it on the
 * span, and an edit queues its own write point that calls it.
 */
export function writeNodePaintStacks(node: any, wn: WriteProps, ctx: ApplyResources): void {
  const box = paintBoxOf(node);
  const runRanges = wn.runs ? textRunRanges(wn.runs) : [];
  // paintSitesOf yields the base fill before the run fills, so the runs paint over it.
  // A PRESENT-but-empty stack is the compiled removal word ("none") — write the clear; skipping
  // empties would make removal an unspeakable intent (the ADR-0003 silent no-op).
  for (const site of paintSitesOf(wn)) {
    if (site.at !== "runFills") writeSitePaints(node, site, toFigmaPaintStack(site, box, ctx));
    // Figma refuses a zero-width range, and an empty run has no characters to paint.
    else if (runRanges[site.run][1] > runRanges[site.run][0]) node.setRangeFills(...runRanges[site.run], toFigmaPaintStack(site, box, ctx));
  }
  stampImageData(node, wn);
  if (wn.fills) ctx.span.paintDiagnostics.add(node);
}

// Each run's [start, end) in the characters its runs join into.
function textRunRanges(runs: NonNullable<WriteProps["runs"]>): [number, number][] {
  let at = 0;
  return runs.map((run) => [at, (at += run.text.length)]);
}

// Additive appearance: only fields present on the WriteNode are touched. Property guards skip what a node
// kind lacks (an ellipse has no cornerRadius). Creation defaults (omitted fill -> transparent) live in
// the builders, NOT here — so an edit patch through this applier can never turn key-absence into a write.
// The paint stacks wait on the span for the node's final box; everything else lands now.
export function applyPaint(node: any, wn: WriteProps, ctx: ApplyResources, fail?: (cause: unknown) => unknown): void {
  const sites = paintSitesOf(wn);
  // Live 2026-11-22: under strokesIncludedInLayout an INSIDE stroke's visible paints count toward hug
  // (50×30 grew to 70×50 at weight 10, the child moved 10,10); a hidden paint didn't count, and an
  // opacity-0 one did. So the stack lands now, for the settles to size against, and again once the box is final.
  const strokes = sites.find((site) => site.at === "strokes");
  if (strokes && node.strokesIncludedInLayout === true) node.strokes = toFigmaPaintStack(strokes, paintBoxOf(node), ctx);
  if (sites.length) queuePaintWrite(ctx.span, node, (target) => writeNodePaintStacks(target, wn, ctx), fail);
  if (wn.strokeWeight != null) applyStrokeWeight(node, wn.strokeWeight, ctx.tokens);
  if (wn.strokeAlign != null && "strokeAlign" in node) node.strokeAlign = wn.strokeAlign;
  if (wn.borderRadius) applyCornerRadii(node, wn.borderRadius, ctx.tokens);
  if (wn.effects && "effects" in node) node.effects = toFigmaEffects(wn.effects);
  applyStyleSlots(node, wn, ctx);
  // The `in` guard matters for edit targets: a SliceNode carries no MinimalBlendMixin at all.
  if (wn.opacity !== undefined && "opacity" in node) writeBindable(node, "opacity", wn.opacity, ctx.tokens);
  if (typeof wn.clip === "boolean" && "clipsContent" in node) node.clipsContent = wn.clip;
  if (wn.scrolls && "overflowDirection" in node) node.overflowDirection = overflowDirectionFor(wn.scrolls, node.overflowDirection);
  // Judged after the paints land, and only when this write was about appearance: the diagnostic asks
  // the LIVE node whether blur and fill ended up contradicting each other, so an edit naming one of
  // them is judged against the other's existing value. Gated on presence so a layout-only edit doesn't
  // re-report a node's standing state on every touch. A fill marks it when written.
  if (wn.effects) ctx.span.paintDiagnostics.add(node);
}

// Strokes split like corners: `strokeWeight` sets every side at once, the four per-side properties
// (IndividualStrokesMixin) are the only route to differing sides. The compiler only emits Edges for
// a type that has them, so there is no per-side fallback here.
const STROKE_SIDE_FIELDS = ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"] as const;
const CORNER_FIELDS = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"] as const;

function applyStrokeWeight(node: any, w: Bindable | Edges<Bindable>, tokens: ResolvedTokens | undefined): void {
  if (typeof w === "number" || isTokenRef(w)) {
    // A uniform literal replaces per-side bindings too, which unbinding strokeWeight alone leaves.
    if (typeof w === "number") for (const side of STROKE_SIDE_FIELDS) unbindField(node, side);
    if ("strokeWeight" in node) writeBindable(node, "strokeWeight", w, tokens);
    return;
  }
  writeBindable(node, "strokeTopWeight", w.top, tokens);
  writeBindable(node, "strokeRightWeight", w.right, tokens);
  writeBindable(node, "strokeBottomWeight", w.bottom, tokens);
  writeBindable(node, "strokeLeftWeight", w.left, tokens);
}

// Figma splits one concept over two APIs: `cornerRadius` writes all four at once (and READS back as
// figma.mixed once they differ), while the four per-corner properties are the only route to differing
// corners — RectangleCornerMixin, which every type flcm lets carry a radius has. Uniform still goes
// through `cornerRadius` so a corner-bearing node outside that mixin (POLYGON, STAR, VECTOR) keeps
// working if the edit vocabulary ever widens to it.
function applyCornerRadii(node: any, r: CornerRadii<Bindable>, tokens: ResolvedTokens | undefined): void {
  if (r.topLeft === r.topRight && r.topRight === r.bottomRight && r.bottomRight === r.bottomLeft) {
    // As with strokes: a uniform literal replaces per-corner bindings that unbinding cornerRadius leaves.
    if (!isTokenRef(r.topLeft)) for (const corner of CORNER_FIELDS) unbindField(node, corner);
    if ("cornerRadius" in node) writeBindable(node, "cornerRadius", r.topLeft, tokens);
    return;
  }
  if (!("topLeftRadius" in node)) {
    throw new FlcmError("authoring", aNodeOfType(node.type) + " has one radius for all four corners, so per-corner borderRadius can't apply to it. Give borderRadius one number.");
  }
  writeBindable(node, "topLeftRadius", r.topLeft, tokens);
  writeBindable(node, "topRightRadius", r.topRight, tokens);
  writeBindable(node, "bottomRightRadius", r.bottomRight, tokens);
  writeBindable(node, "bottomLeftRadius", r.bottomLeft, tokens);
}

// Each style slot lands its values now, in the sealed span, so everything apply measures after this
// sees the styled node; the link itself is queued for the lock (async-only under dynamic-page).
export function applyStyleSlots(node: any, wn: WriteProps, ctx: ApplyResources): void {
  const styles = wn.styles;
  if (!styles) return;
  if (styles.fill) {
    node.fills = (styleFor(styles.fill, ctx.tokens) as PaintStyle).paints;
    if ("setPluginData" in node) node.setPluginData("flcm/image", ""); // a style's paints carry no flcm image source
    queueStyleLink(ctx.span, node, "fill", styleFor(styles.fill, ctx.tokens));
  }
  if (styles.stroke) {
    node.strokes = (styleFor(styles.stroke, ctx.tokens) as PaintStyle).paints;
    queueStyleLink(ctx.span, node, "stroke", styleFor(styles.stroke, ctx.tokens));
  }
  if (styles.effect && "effects" in node) {
    node.effects = (styleFor(styles.effect, ctx.tokens) as EffectStyle).effects;
    queueStyleLink(ctx.span, node, "effect", styleFor(styles.effect, ctx.tokens));
  }
}

function applyContainer(node: any, authorized: AuthorizedLayout, tokens: ResolvedTokens | undefined): void {
  if (!isFrameLike(node)) return;
  const layout = authorized.child.layout;
  const previous = layoutModeOf(node);
  const next = effectiveLayoutMode(layout, node);
  // Disable wrapping under the old mode before a direction change; only live rows accept the setter.
  if (layout.wrap === false && previous.word === "row") node.layoutWrap = "NO_WRAP";
  const ownBeforeFlip = previous.word !== next.word ? flipLayoutMode(node, previous, next) : undefined;
  layoutBehavior(node).container(node, layout, previous, tokens);
  // After the container words: a grid hugs only once its tracks allow it.
  if (ownBeforeFlip && next.kind !== "free") behaviorForMode(next).ownSize(node, hugWordsOf(ownBeforeFlip));
  if (layout.padding) {
    const p = layout.padding;
    writeBindable(node, "paddingTop", p.top, tokens);
    writeBindable(node, "paddingRight", p.right, tokens);
    writeBindable(node, "paddingBottom", p.bottom, tokens);
    writeBindable(node, "paddingLeft", p.left, tokens);
  }
}

const AXIS_NAMES = ["horizontal", "vertical"] as const;

type OwnAxisBeforeFlip = { axis: Axis; word: string | undefined; px: number };

// A flip moves every in-flow child to a new placement at once, so each child's fill follows the
// move rule (fillAxesLostToPlacement): kept and re-aimed between row, column and grid, pinned to its
// px into free-form. The frame's own sizing keeps its word per literal axis: Figma stores it as
// primary/counter and doesn't re-aim them, so a row↔column flip swaps width and height, and a
// free-form frame gaining a direction hugs its new main axis [verified live:
// scripts/probes/layout-flip.ts rowHugToCol, freeToRow]. Returns
// that sizing, whose hugs the caller writes once the container words allow them.
function flipLayoutMode(node: any, previous: LayoutMode, next: LayoutMode): readonly OwnAxisBeforeFlip[] {
  const own = AXIS_NAMES.map(axis => ({ axis, word: ownWordBeforeFlip(node, axis, previous), px: node[AXES[axis].dimension] as number }));
  const children = (node.children ?? []).filter((child: any) => child.layoutPositioning !== "ABSOLUTE").map((child: any) => {
    // A free-form child has no fill word: a mark parked on it is inert, and STRETCH constraints describe the box.
    const filled = previous.kind === "free" ? [] : AXIS_NAMES.filter(axis => convertSizing(child[AXES[axis].sizing]) === "fill");
    const lost = fillAxesLostToPlacement(child, filled, previous.kind, next.kind);
    const hugs = AXIS_NAMES.filter(axis => convertSizing(child[AXES[axis].sizing]) === "hug");
    return { child, kept: filled.filter(axis => !lost.includes(axis)), lost, hugs, size: { width: child.width as number, height: child.height as number } };
  });
  // Cleared under the OLD mode, where each mark still means the axis it filled: Figma re-reads a
  // mark on the new axes the moment the mode changes (a row's grow fills height once it turns
  // column), and that size outlives clearing it after [verified live, fig-125;
  // scripts/probes/layout-flip.ts rowGrowToCol]. FREE's clear is the guard against UI-parked marks.
  layoutBehavior(node).clearChildren(node);
  node.layoutMode = next.native;
  fixOwnSizing(node, next, own);
  // Before the container words, so an alignItems in the same delta has the last word on cross fill.
  for (const { child, kept, lost, hugs, size } of children) {
    if (kept.length && next.kind !== "free") behaviorForMode(next).fill(node, child, fillContextFor(next, kept), false);
    if (lost.length) pinAxesAt(child, lost, hugs, size);
  }
  return own;
}

// A free-form frame hugs nothing, whatever raw axis modes it left parked when it left a layout.
function ownWordBeforeFlip(node: any, axis: Axis, previous: LayoutMode): string | undefined {
  const word = convertSizing(node[AXES[axis].sizing]);
  return previous.kind === "free" && word === "hug" ? "fixed" : word;
}

// Every axis but a fill is fixed at the px it showed, so the container words (a grid's track and
// sizing checks) read sizes that are the author's, not raw modes the flip swapped. A filled axis
// gets only what stretch() itself writes: a main-axis FIXED, since a primary hug beats a stretch.
// Hugs come back after the container words (hugWordsOf). Into free-form nothing hugs at all.
function fixOwnSizing(node: any, next: LayoutMode, own: readonly OwnAxisBeforeFlip[]): void {
  const [horizontal, vertical] = own;
  restoreSizeAfterFlip(node, { width: horizontal.word === "fill" ? node.width : horizontal.px, height: vertical.word === "fill" ? node.height : vertical.px });
  if (next.kind === "free") return;
  const words: NonNullable<WriteLayout["sizing"]> = {};
  for (const { axis, word } of own) if (word !== "fill" || (next.kind === "flow" && next.main === axis)) words[axis] = "fixed";
  behaviorForMode(next).ownSize(node, words);
}

function hugWordsOf(own: readonly OwnAxisBeforeFlip[]): NonNullable<WriteLayout["sizing"]> {
  return Object.fromEntries(own.filter(({ word }) => word === "hug").map(({ axis }) => [axis, "hug"]));
}

function fillContextFor(mode: Exclude<LayoutMode, { kind: "free" }>, axes: readonly Axis[]): ChildLayout {
  const layout: WriteLayout = { sizing: Object.fromEntries(axes.map(axis => [axis, "fill"])) };
  return mode.kind === "flow" ? { kind: "flow", mode, layout } : { kind: "grid", layout };
}

// A fill that cannot carry over keeps the px it had: fixed on its own axis, or a hug it fell back
// to (a cross-stretched child's restored hug) would re-measure it to its content. The child's own
// hugs on other axes are written back after the resize, which fixes every axis it touches.
function pinAxesAt(child: any, lost: readonly Axis[], hugs: readonly Axis[], size: { width: number; height: number }): void {
  const own = layoutModeOf(child);
  if (own.kind !== "free") behaviorForMode(own).ownSize(child, Object.fromEntries(lost.map(axis => [axis, "fixed"])));
  restoreSizeAfterFlip(child, { width: lost.includes("horizontal") ? size.width : child.width, height: lost.includes("vertical") ? size.height : child.height });
  if (own.kind !== "free") behaviorForMode(own).ownSize(child, Object.fromEntries(hugs.filter(axis => !lost.includes(axis)).map(axis => [axis, "hug"])));
}

// Own-axis sizing, applied AFTER children so a `hug` axis measures real content. Carries out the
// node's sizing plan (sizing-plan.ts), deciding nothing: the native modes (which axis is primary
// depends on the node's own direction, read LIVE — applyContainer already set it), a text's
// auto-resize, then the px resizes the plan names. An axis the plan leaves alone keeps its live mode.
function applyOwnSizing(node: any, layout: AuthorizedLayout, tokens: ResolvedTokens | undefined): void {
  const plan = layout.sizing;
  const dims = dimensionsForResize(node, plan, tokens);
  if (plan.role === "container") layoutBehavior(node).ownSize(node, { horizontal: plan.horizontal.native, vertical: plan.vertical.native });
  // BEFORE the resize, or an auto-resizing text snaps straight back to its content.
  if (plan.textAutoResize) writeTextAutoResize(node, plan.textAutoResize);
  const { width, height } = dims;
  if (width !== undefined || height !== undefined) {
    // A LINE's height is exactly 0 by Figma contract; the 0.01 floor keeps area nodes off resize(0).
    resizeToPlannedSize(node, layout, { width: Math.max(width ?? node.width, 0.01), height: plan.isLine ? 0 : Math.max(height ?? node.height, 0.01) },
      { width: width !== undefined, height: height !== undefined });
  }
  bindDimensions(node, plan, tokens);
}

// Bounds go BEFORE the resize, so a clamped size is the bound's. Figma refuses a min/max outside
// auto layout: the node must be auto-layout or sit in an auto-layout parent [verified live, fig-170].
// A fresh node still on the page is neither unless it is auto-layout itself, so a builder writes
// only those here and attachBuiltChild writes the rest once the node lands.
function applyBuiltOwnSizing(node: any, layout: AuthorizedLayout, tokens: ResolvedTokens | undefined): void {
  if (layout.sizing.bounds && isAutoLayout(node)) applyOwnBounds(node, layout, tokens);
  applyOwnSizing(node, layout, tokens);
}

function applyOwnBounds(node: any, layout: AuthorizedLayout, tokens: ResolvedTokens | undefined): void {
  trackSizing(node);
  applyBounds(node, layout, tokens);
}

const PLAN_AXES = [["horizontal", "width"], ["vertical", "height"]] as const;

// A bound dimension resizes to its variable's default-mode value first, so hug/fill and the sizing
// diagnostics see a real number; bindDimensions then hands the size to the variable. A literal
// dimension drops a standing binding before the resize, or the variable would keep driving it.
// Only the plan's px axes: a number echoed beside hug or fill neither resizes nor unbinds.
function dimensionsForResize(node: any, plan: NodeSizingPlan, tokens: ResolvedTokens | undefined): { width?: number; height?: number } {
  const out: { width?: number; height?: number } = {};
  for (const [axis, dim] of PLAN_AXES) {
    const resize = plan[axis].resize;
    if (resize?.kind !== "px") continue;
    if (isTokenRef(resize.value)) out[dim] = Number(variableLiteral(resize.value, tokens));
    else { unbindField(node, dim); out[dim] = resize.value; }
  }
  return out;
}

function bindDimensions(node: any, plan: NodeSizingPlan, tokens: ResolvedTokens | undefined): void {
  for (const [axis, dim] of PLAN_AXES) {
    const resize = plan[axis].resize;
    if (resize?.kind === "px" && isTokenRef(resize.value)) writeBindable(node, dim, resize.value, tokens);
  }
}

// Resize a child to the parent's box on the axes its plan covers, instead of letting fill collapse to
// ~0: an ABSOLUTE child (out of the flow, so fill is the natural full-bleed cover / scrim), and any
// child of a FREE-FORM parent (no auto-layout to grow against). Run once at append (against the
// parent's provisional hug size) and again after the parent has its final size.
function applyCoverSizing(parent: any, child: any, layout: AuthorizedLayout): void {
  const plan = layout.sizing;
  const width = plan.horizontal.resize?.kind === "cover", height = plan.vertical.resize?.kind === "cover";
  if (!width && !height) return;
  layoutBehavior(child).ownSize(child, { horizontal: width ? "fixed" : undefined, vertical: height ? "fixed" : undefined });
  // A LINE keeps height 0 [verified, plugin-typings 1.133: resize throws on anything else].
  resizeToPlannedSize(child, layout, {
    width: Math.max(width ? parent.width : child.width, 0.01),
    height: plan.isLine ? 0 : Math.max(height ? parent.height : child.height, 0.01),
  }, { width, height: height && !plan.isLine });
}

// Lift an out-of-flow child (author `left`/`top`, or `position: "absolute"`) out of an auto-layout
// parent's flow (so the coordinates are honored, it can overlap siblings, and it extends past a clip)
// and apply its location. Outside auto-layout, x/y are native and the flag is inert. position:"none"
// (edit) is the inverse: the child rejoins the flow and the layout re-places it — in a free-form
// parent there is no flow to rejoin, so it's inert there.
function applyChildPosition(parent: any, child: any, layout: WriteLayout): void {
  if (layout.position === "none") {
    if ("layoutPositioning" in child) child.layoutPositioning = "AUTO";
    return;
  }
  if (layout.position !== "absolute") return;
  if (isAutoLayout(parent)) child.layoutPositioning = "ABSOLUTE";
  if (typeof layout.left === "number") child.x = layout.left;
  if (typeof layout.top === "number") child.y = layout.top;
}

// Derive one axis's Figma constraint from the child's ORIGINAL size/position intent, so a resized free-form
// parent reflows it sensibly: fill→STRETCH (grows with the parent), a percent size→SCALE (scales
// proportionally), a percent absolute position→CENTER (holds its relative spot), else MIN (pinned to the
// leading edge — Figma's default). An explicit `constraints` word wins over the derived choice.
function axisConstraint(sizing: Sizing | undefined, percentSize: number | undefined, percentPos: number | undefined, explicit: string | undefined, words: Record<string, string>): string {
  if (explicit != null) return words[explicit]; // validated at the flcm boundary
  if (sizing === "fill") return "STRETCH";
  if (percentSize != null) return "SCALE";
  if (percentPos != null) return "CENTER";
  return "MIN";
}

// Set a child's Figma constraints so a resized parent reflows it. Runs for every child that Figma governs
// by constraints: a free-form parent's children, and an ABSOLUTE (out-of-flow) child of an auto-layout
// parent. An IN-FLOW auto-layout child is skipped (it reflows via layoutGrow/STRETCH, and constraints are
// inert on it). Keys off the percent* / sizing INTENT (percentSize→SCALE, percentPos→CENTER, fill→STRETCH),
// which is why percent resolution never mutates the layout in place — the intent stays readable here even
// though the live node has already been resized to a fixed px by settleApplySpan.
function applyConstraints(child: any, rawLayout: WriteLayout | undefined): void {
  if (!("constraints" in child)) return; // an exotic node without the constraint mixin
  const l = rawLayout || {};
  const sizing = l.sizing || {};
  const pSize = l.percentSize || {};
  const pPos = l.percentPos || {};
  const explicit = l.constraints || {};
  child.constraints = {
    horizontal: axisConstraint(sizing.horizontal, pSize.width, pPos.x, explicit.x, CONSTRAINT_H),
    vertical: axisConstraint(sizing.vertical, pSize.height, pPos.y, explicit.y, CONSTRAINT_V),
  };
}

// Edit-side constraint delta, presence-preserving per axis: applyConstraints above derives and
// writes BOTH axes from create-time intent, so an edit naming only constraints.x would silently
// reset constraints.y — this reads the untouched axis and re-writes it unchanged instead.
// Deliberately NEVER re-derives constraints from a delta's size/position words the way create's
// applyConstraints does (fill→STRETCH, "N%"→SCALE): a live node may carry an authored constraint, and a
// width edit that silently rewrote it would clobber intent the delta never spoke. Under edit,
// only an explicit `constraints` word touches them.
function applyConstraintsDelta(child: any, explicit: NonNullable<WriteLayout["constraints"]>): void {
  if (!("constraints" in child)) return; // an exotic node without the constraint mixin
  const cur = child.constraints;
  child.constraints = {
    horizontal: explicit.x != null ? CONSTRAINT_H[explicit.x] : cur.horizontal,
    vertical: explicit.y != null ? CONSTRAINT_V[explicit.y] : cur.vertical,
  };
}

// (The layout legality rules — percent-hug cycle, page-parent fill/percent, TEXT fill-height,
// per-type realizability — live in layout-legality.ts, the one home both verbs consult.)

/**
 * Open a build walk over `resources`. ONE per verb, never per node or per entry: the walk's key set
 * is where duplicate keys collide, so a key is unique across an editMany batch's slot content
 * exactly as it is across a rendered tree. `bindings` is opted into only by a verb with a declaring
 * component behind it (see RenderCtx.bindings).
 */
export function beginRenderWalk(resources: ApplyResources, opts?: { bindings?: boolean }): RenderCtx {
  const ctx: RenderCtx = { ...resources, keys: new Set(), exposures: [], placedIds: new Map() };
  if (opts && opts.bindings) ctx.bindings = [];
  return ctx;
}

function queueSiblingOrder(span: ApplySpan, parent: any, child: any, index: number | undefined): void {
  if (index === undefined) return;
  let edits = span.siblingOrder.get(parent);
  if (!edits) span.siblingOrder.set(parent, edits = new Map());
  edits.set(child, index);
}

/**
 * Settle everything the span deferred, in the one order geometry allows: sibling order first (a
 * grid reorder moves cells), then the sizes — percents against the parent's REALIZED size and
 * aspect ratios — in ONE pass, shallowest first, so a child's percent reads its parent's settled
 * box, ratio included; a node's own percent lands before its ratio, which it may drive. Then the
 * centre pivots, which read the final box. Each queue is drained, so the lock's closing settle
 * after a verb's own is a no-op.
 */
export function settleApplySpan(span: ApplySpan): void {
  for (const [parent, edits] of span.siblingOrder) applySiblingOrder(parent, [...edits].map(([child, index]) => ({ child, index })));
  span.siblingOrder.clear();
  const sizes = [
    ...span.percents.splice(0).map((p) => ({ node: p.node, settle: () => resolvePercentLayout(p.parent, p.node, p.layout) })),
    ...span.ratios.splice(0).map((r) => ({ node: r.node, settle: () => settleAspectRatio(r.node, r.layout) })),
  ].map((entry, order) => ({ ...entry, order, depth: depthOf(entry.node) }));
  for (const s of sizes.sort((a, b) => a.depth - b.depth || a.order - b.order)) s.settle();
  for (const p of span.pivots.splice(0)) settlePivot(span, p.node, p.layout);
  // Last: nothing after this moves a box, so every paint resolves against the one its node keeps.
  for (const p of span.paints.splice(0)) {
    try {
      p.write(p.node);
    } catch (cause) {
      throw p.fail ? p.fail(cause) : cause;
    }
  }
  for (const node of span.paintDiagnostics) warnBackgroundBlurWithoutFill(node);
  span.paintDiagnostics.clear();
}

function depthOf(node: any): number {
  let d = 0;
  for (let p = node.parent; p; p = p.parent) d++;
  return d;
}

// A percent (0–100) of a parent axis length — the one place "N%" becomes pixels, post-walk.
function pctOf(pct: number, parentDim: number): number {
  return (pct / 100) * parentDim;
}

// Fold one child's percent size / percent position into concrete pixels against its parent's
// realized size, through the deferred settleApplySpan pass above (an edit's live node settles through
// settleLiveNodePercentSize/Position instead). Parameter order matches the sibling child-appliers
// (parent, child, layout).
function resolvePercentLayout(parent: any, child: any, layout: AuthorizedLayout): void {
  settlePercentSizing(parent, child, layout);
  resolvePercentPosition(parent, child, layout.child.layout);
}

// The SIZE half — it PRODUCES geometry, so it runs before anything that measures. The plan's text
// auto-resize lands again first: a text ignores a resize on any axis it auto-sizes.
function settlePercentSizing(parent: any, child: any, layout: AuthorizedLayout): void {
  const { horizontal, vertical, textAutoResize } = layout.sizing;
  const width = horizontal.resize?.kind === "percent" ? horizontal.resize.percent : undefined;
  const height = vertical.resize?.kind === "percent" ? vertical.resize.percent : undefined;
  if (width === undefined && height === undefined) return;
  const words = layout.child.layout;
  assertPercentResolvable({ ...words, position: child.layoutPositioning === "ABSOLUTE" ? "absolute" : words.position }, parentHugFacts(parent), undefined);
  if (textAutoResize) writeTextAutoResize(child, textAutoResize);
  resizeToPlannedSize(child, layout, {
    width: Math.max(width !== undefined ? pctOf(width, parent.width) : child.width, 0.01),
    height: Math.max(height !== undefined ? pctOf(height, parent.height) : child.height, 0.01),
  }, { width: width !== undefined, height: height !== undefined });
}

// The POSITION half — it CONSUMES geometry (the parent's realized size), so it runs last of everything.
// Absolute children only (percentPos is never set otherwise). Each axis is the percent resolved against
// the parent, else the authored number re-landed; an axis with neither is never touched.
function resolvePercentPosition(parent: any, child: any, layout: WriteLayout): void {
  if (layout.position !== "absolute" || !layout.percentPos) return;
  const pp = layout.percentPos;
  if (pp.x != null || layout.left != null) child.x = pp.x != null ? pctOf(pp.x, parent.width) : layout.left!;
  if (pp.y != null || layout.top != null) child.y = pp.y != null ? pctOf(pp.y, parent.height) : layout.top!;
}

// Apply an authorized layout delta to a LIVE node the way the create walk applies a fresh child —
// the SAME appliers in the same roles, re-run against the live parent. One applier per write point
// (operation-schedule.ts), so an edit can decide each one where it lands; applyLiveNodeLayout is
// their order: container words first (they may change the node's own direction, which own-size
// mapping reads), then placement (in/out of flow decides which appliers govern the node), own
// sizing, cover, constraints. The percent tail is settleLiveNodePercentSize/Position, deliberately
// NOT called here — both measure, so the caller owns when they run (see those functions).
type LiveLayoutResources = { span: ApplySpan; tokens?: ResolvedTokens };

/** Start the sizing diagnostics for a node whose layout words can resize it, before anything does. */
export function trackLiveSizing(layout: AuthorizedLiveLayout): void {
  const wl = layout.child.layout;
  if (wl.sizing || wl.bounds || wl.percentSize) trackSizing(layout.node as any);
}

export function applyLiveContainer(layout: AuthorizedLiveLayout, resources: LiveLayoutResources): void {
  trackLiveSizing(layout);
  applyContainer(layout.node, layout, resources.tokens);
}

export function applyLivePlacement(layout: AuthorizedLiveLayout, resources: LiveLayoutResources): void {
  const node: any = layout.node;
  const parent = node.parent;
  if (!parent) return; // a parentless node (the page itself can't get here) has no child-side context
  trackLiveSizing(layout);
  const context = layout.child;
  const wl = context.layout;
  // Un-fill BEFORE the position write, and regardless of the child's CURRENT positioning: an axis
  // the delta re-sizes to fixed/hug must lose the grow/stretch mark fill installed there, even when
  // the mark sits parked and inert on an absolute child — otherwise `width: 80` on it (or
  // `{ position: "none", width: 80 }` in one delta) leaves the mark to resurrect the fill the delta
  // explicitly replaced. Clearing an inert mark is free; the parent policy touches only named axes.
  if (isAutoLayout(parent)) layoutBehavior(parent).clearFill(parent, node, wl);
  applyChildPosition(parent, node, wl);
  layoutBehavior(parent).place(parent, node, context);
  queueSiblingOrder(resources.span, parent, node, wl.zIndex);
  // crossStretch is the container's own alignItems edit, never a child's.
  if (context.kind !== "free") layoutBehavior(parent).fill(parent, node, context, false);
}

export function applyLiveOwnSizing(layout: AuthorizedLiveLayout, resources: LiveLayoutResources): void {
  if (!layout.node.parent) return;
  trackLiveSizing(layout);
  // An edit writes bounds wherever it is asked to: Figma's own refusal names the problem, and "none" clears a stale one.
  if (layout.sizing.bounds) applyOwnBounds(layout.node, layout, resources.tokens);
  applyOwnSizing(layout.node, layout, resources.tokens);
}

export function applyLiveCover(layout: AuthorizedLiveLayout): void {
  const node: any = layout.node;
  if (node.parent && layout.child.kind === "free") applyCoverSizing(node.parent, node, layout);
}

export function applyLiveConstraints(layout: AuthorizedLiveLayout): void {
  const wl = layout.child.layout;
  if (layout.node.parent && wl.constraints) applyConstraintsDelta(layout.node, wl.constraints);
}

export function applyLiveNodeLayout(layout: AuthorizedLiveLayout, resources: LiveLayoutResources): void {
  applyLiveContainer(layout, resources);
  applyLivePlacement(layout, resources);
  applyLiveOwnSizing(layout, resources);
  applyLiveCover(layout);
  applyLiveConstraints(layout);
}

/**
 * The two halves of a live layout delta's percent tail, split out so a verb can order them
 * across MORE than one node. Everything that resolves a percent is a measurement, and
 * a measurement taken while writes are still landing is a number about to move: an entry centering
 * a hugging panel reads a width that another entry's content change is about to grow, and the
 * panel ends up centered on the size it used to be.
 *
 * The split is by what each half does to geometry — size PRODUCES it, position CONSUMES it — which
 * is what lets a batch interleave the text clamp (also a producer) between them. `flcm.edit` calls
 * the pair in order and sees exactly the behavior it always had.
 */
export function settleLiveNodePercentSize(layout: AuthorizedLiveLayout): void {
  const node: any = layout.node;
  if (node.parent) settlePercentSizing(node.parent, node, layout);
}

export function settleLiveNodePercentPosition(layout: AuthorizedLiveLayout): void {
  const node: any = layout.node;
  if (node.parent && layout.child.layout.percentPos) resolvePercentPosition(node.parent, node, layout.child.layout);
}

// The live-parent facts assertPercentResolvable needs (create computes them from the authored
// node; edit reads them off the canvas). EFFECTIVE sizing (layoutSizing*), not the internal axis
// modes: an AUTO-mode axis that the grandparent stretches reports FILL — the parent's size is
// realized from above, the child's percent resolves against it, and no cycle exists. Reading
// primary/counterAxisSizingMode here would reject that valid case as a hug.
function parentHugFacts(parent: any): ParentFlowFacts {
  const parentIsAuto = !!parent && isAutoLayout(parent);
  if (!parentIsAuto) return { mode: LAYOUT_MODES.none, hugW: false, hugH: false };
  return {
    mode: layoutModeOf(parent),
    hugW: convertSizing(parent.layoutSizingHorizontal) === "hug",
    hugH: convertSizing(parent.layoutSizingVertical) === "hug",
  };
}

// Every parent-side fact the shared layout rules consult, gathered into one value. It exists
// because the parent a child is judged against is not always the parent on the canvas: inside a
// batch the SAME call may be changing that parent, and the entries must be legal against the
// canvas the batch is creating, not the one it found.
interface ParentLayoutFacts extends ParentFlowFacts { isPage: boolean }

function liveParentLayoutFacts(parent: any): ParentLayoutFacts {
  return {
    ...parentHugFacts(parent),
    isPage: !!parent && parent.type === "PAGE",
  };
}

// Every layout delta the current verb is applying, by node id.
export type BatchLayoutDeltas = Record<string, WriteLayout>;

/**
 * The parent's facts as they will stand once the verb's own deltas have landed. With no delta for
 * this parent it is exactly the live reading.
 *
 * Both directions matter and neither is cosmetic. A child set to `"fill"` under a parent the batch
 * turns into a row is LEGAL and must not be refused (the plan's done-when: order doesn't matter);
 * the same child under a parent the batch turns free-form is NOT, and Figma won't say so — it
 * stores the mark and silently never honors it, the one outcome this surface rejects everywhere
 * else. Answering from the pre-batch canvas gets both backwards.
 *
 * Two levels, ADR-0013's bound: the parent's own delta, and the grandparent's alignItems. A flip
 * keeps each literal axis's word, a free-form frame gaining a direction keeps its fixed size, and a
 * grandparent's flip re-aims the parent's fill (or pins it at px, never a hug), so an unnamed axis
 * hugs after exactly when it hugs now, unless the grandparent's alignItems re-states the cross fill.
 */
function projectedParentLayoutFacts(parent: any, deltas: BatchLayoutDeltas | undefined): ParentLayoutFacts {
  const live = liveParentLayoutFacts(parent);
  const parentDelta = parent && deltas ? deltas[parent.id] : undefined;
  const realigned = crossFillRealignedByGrandparent(parent, deltas);
  if (!parentDelta && !realigned) return live;
  const mode = parentDelta ? effectiveLayoutMode(parentDelta, parent) : live.mode;
  const parentIsAuto = mode.kind !== "free";
  const sizing = parentDelta?.sizing || {};
  const hugs = (axis: Axis, liveHug: boolean) => sizing[axis] !== undefined ? sizing[axis] === "hug" : realigned?.axis === axis ? realigned.hugs : liveHug;
  return {
    isPage: live.isPage, // a props-only delta never reparents
    mode,
    hugW: parentIsAuto && hugs("horizontal", live.hugW),
    hugH: parentIsAuto && hugs("vertical", live.hugH),
  };
}

// A grandparent's alignItems in the same batch re-states every in-flow child's cross fill:
// "stretch" fills it, any other word clears the STRETCH, and the parent then hugs that axis if its
// own flow restores a hug there (restoreCrossHug, or a counter hug the stretch left standing).
function crossFillRealignedByGrandparent(parent: any, deltas: BatchLayoutDeltas | undefined): { axis: Axis; hugs: boolean } | undefined {
  const grandparent = parent?.parent;
  const alignItems = grandparent && deltas ? deltas[grandparent.id]?.alignItems : undefined;
  if (!alignItems || parent.layoutPositioning === "ABSOLUTE") return undefined;
  const grandparentMode = effectiveLayoutMode(deltas![grandparent.id], grandparent);
  if (grandparentMode.kind !== "flow") return undefined;
  const axis = grandparentMode.cross;
  if (alignItems === "stretch") return { axis, hugs: false };
  if (convertSizing(parent[AXES[axis].sizing]) !== "fill") return undefined;
  const own = layoutModeOf(parent);
  return { axis, hugs: own.kind === "flow" && (own.main === axis || behaviorForMode(own).rawHugs(parent, axis)) };
}

// The live-facts gate every mutating verb consults before its entry seal — one question ("can
// these layout words land on this node under THAT parent?"), asked against an EXPLICIT
// destination. The RULES all live in layout-legality.ts (the one authority, so verbs cannot
// drift); this function's job is purely to supply the facts the pure rules can't read.
// The parent's facts are a PARAMETER, not read from `node.parent`, because that is exactly what a
// structural verb changes — a moved node's layout was legal where it sat, not necessarily where it
// lands — and what a batch verb projects.
//
//   `isContainer`   — will the node itself lay out row/column children (edit: live-or-delta mode).
//   `isOutOfFlow`   — the node's EFFECTIVE positioning after this call. A delta rarely names
//                     a placement word, so an already-ABSOLUTE child threads its live positioning: out
//                     of flow it doesn't feed the parent's hug, and the percent cycle can't form.
function assertLayoutLandsUnderParent(
  parent: ParentLayoutFacts, nodeType: string, wl: WriteLayout, isContainer: AutoLayoutMixin["layoutMode"] | undefined, isOutOfFlow: boolean, subject: string, nodeLocalValidated = false, liveWrap = false,
): ChildLayout {
  const context = childLayout(parent.mode, wl, isOutOfFlow, subject);
  wl = context.layout;
  if (parent.isPage) {
    assertSizingResolvesAgainstParentFrame(wl, false, subject);
  }
  if (!nodeLocalValidated) assertLayoutRealizableForType(nodeType, wl, isContainer, subject, liveWrap);
  assertTextFillHeightInFlow(nodeType, wl, parent.mode.kind !== "free", isOutOfFlow, subject);
  assertLineSizingInFlow(nodeType, wl, parent.mode, isOutOfFlow, subject);
  if (wl.percentSize) {
    assertPercentResolvable({ ...wl, position: isOutOfFlow ? "absolute" : wl.position }, parent, subject);
  }
  return context;
}

// ---- The three verb-facing spellings of the gate. Each derives the facts itself, so a caller
// never assembles them (two adjacent booleans a call site could swap) and never needs the
// primitives above. ----

// What an INSTANCE's own container becomes when the same call retargets it first: a swap or a
// variant change re-points the instance before its root words land.
export interface BecomesContainer { readonly mode: LayoutMode; readonly wrap: boolean }

// Edit: the destination is where the node already sits. `subject` is the delta's spec path
// ("flcm.edit", "flcm.editMany[2]"), which a rejection is located at. `deltas` is every
// layout delta THIS verb is applying, keyed by node id, so the ancestors this node is judged
// against are the ones the call is creating (see projectedParentLayoutFacts); a lone `edit` passes
// none and is judged against the live canvas. `becomes` is the node's OWN container after a
// retarget in the same call: its `layout` words are legal or not by the incoming component's mode,
// never the outgoing one's. Returns the words resolved against that parent, for the authorization.
export function resolveLiveLayoutDelta(node: any, wl: WriteLayout, subject: string, deltas?: BatchLayoutDeltas, becomes?: BecomesContainer): ResolvedLiveLayout {
  assertBounds(wl.bounds, node, subject);
  const outOfFlow = wl.position === "absolute" || (wl.position !== "none" && node.layoutPositioning === "ABSOLUTE");
  const parent = projectedParentLayoutFacts(node.parent, deltas);
  const mode = becomes ? becomes.mode.native : node.layoutMode;
  assertGridSizing(wl, { layoutMode: mode, layoutSizingHorizontal: node.layoutSizingHorizontal, layoutSizingVertical: node.layoutSizingVertical, gridColumnSizes: node.gridColumnSizes, gridRowSizes: node.gridRowSizes }, subject);
  const child = assertLayoutLandsUnderParent(parent, node.type, wl, mode, outOfFlow, subject, false, becomes ? becomes.wrap : node.layoutWrap === "WRAP");
  return { child, sizingFacts: liveNodeSizingFacts(node, becomes?.mode) };
}

// A structural verb placing a LIVE node: ask whether the words it already wears stay legal under
// `destination`, and hand them back resolved there — they're also what the post-move re-aim
// replays, and reading them twice would risk reading them AFTER the reparent, when they no longer
// mean the old axes. `becomes` as for resolveLiveLayoutDelta: a placed instance its delta retargets.
// `carried` names the axes whose "fill" in `overrides` is the one the node already wears (carriedFillAxes).
export function assertLiveNodeLandsUnderParent(
  node: any, destination: any, subject: string, overrides?: WriteLayout, becomes?: BecomesContainer, carried: ReadonlySet<Axis> = NO_CARRIED_AXES,
): ResolvedLiveLayout {
  const facts = liveParentLayoutFacts(destination);
  const live = liveParentRelativeWords(node);
  const wl: WriteLayout = { ...live, ...overrides };
  if (live.sizing || overrides?.sizing) wl.sizing = { ...live.sizing, ...overrides?.sizing };
  if (live.dimensions || overrides?.dimensions) wl.dimensions = { ...live.dimensions, ...overrides?.dimensions };
  rederiveCarriedFill(node, wl, overrides, carried, placementKind(facts.mode, wl.position === "absolute"));
  assertBounds(wl.bounds, node, subject);
  const child = assertLayoutLandsUnderParent(facts, node.type, wl, becomes ? becomes.mode.native : node.layoutMode, wl.position === "absolute", subject);
  return { child, sizingFacts: liveNodeSizingFacts(node, becomes?.mode) };
}

const NO_CARRIED_AXES: ReadonlySet<Axis> = new Set();

// A carried `fill` meant a share of its old layout. Where the node lands may read fill as the
// whole parent box instead — free-form, the page, absolute — and a 480×102 tile came out 480×2600;
// there it keeps the px it has now, the one realization its "fill" word accepts (conceded here, so
// the call's write point and finalizer hold it to that px). Between layouts (row, column, grid) it
// is re-aimed instead. A fill this call writes over another sizing is read fresh wherever it lands.
function rederiveCarriedFill(node: any, wl: WriteLayout, overrides: WriteLayout | undefined, carried: ReadonlySet<Axis>, landing: ChildLayout["kind"]): void {
  const filled = AXIS_NAMES.filter(axis => wl.sizing?.[axis] === "fill" && (overrides?.sizing?.[axis] === undefined || carried.has(axis)));
  const from = placementKind(layoutModeOf(node.parent), node.layoutPositioning === "ABSOLUTE");
  for (const axis of fillAxesLostToPlacement(node, filled, from, landing)) {
    const dim = AXES[axis].dimension;
    wl.sizing![axis] = "fixed";
    wl.dimensions = { ...wl.dimensions, [dim]: node[dim] };
  }
}

// THE answer to what a node's fill means once its placement changes, for a move and a flip alike:
// kept where both placements read fill as a layout share, otherwise lost at the px it has now —
// conceded here, so the call's write point and finalizer hold it to that px. Returns the lost axes.
function fillAxesLostToPlacement(node: any, filled: readonly Axis[], from: ChildLayout["kind"], to: ChildLayout["kind"]): readonly Axis[] {
  if (fillReading(from) === fillReading(to)) return [];
  for (const axis of filled) concedeRealization(node, { kind: "carried-fill", axis: AXES[axis].dimension, realized: node[AXES[axis].dimension] });
  return filled;
}

/**
 * The axes on which `delta` says the "fill" the live node already wears: the fill its read printed,
 * so a pasted read moves the node with its fill carried (rederiveCarriedFill) rather than covering
 * where it lands. A fill typed over an axis the node doesn't fill is the author's, and covers.
 */
export function carriedFillAxes(node: any, delta: { width?: unknown; height?: unknown }): ReadonlySet<Axis> {
  const worn = liveParentRelativeWords(node).sizing;
  const carried = new Set<Axis>();
  if (delta.width === "fill" && worn?.horizontal === "fill") carried.add("horizontal");
  if (delta.height === "fill" && worn?.vertical === "fill") carried.add("vertical");
  return carried;
}

// A structural verb placing a compiled node: only its ROOT meets the destination — the interior children
// are checked against their own authored parents inside the build walk, exactly as at create.
// `deltas` is the same projection a batch hands resolveLiveLayoutDelta: a slot's content is
// judged against the slot as the SAME override's own layout words will leave it, not as it stands.
export function assertBuiltRootLandsUnderParent(destination: any, wn: BuiltNode, subject: string, deltas?: BatchLayoutDeltas): void {
  // Instance planning validates node-local words against the resolved component/selected variant,
  // including recursively planned slot content. This gate only adds destination-relative checks.
  const wl = wn.layout || {};
  assertLayoutLandsUnderParent(projectedParentLayoutFacts(destination, deltas), wn.type, wl, undefined, wl.position === "absolute", subject, wn.type === "INSTANCE");
}

// The layout words a LIVE node carries that MEAN SOMETHING ABOUT ITS PARENT — the only intent a
// reparent invalidates, and the only intent readable back off the canvas. "fill" survives as the
// flow marks (layoutGrow/STRETCH, reported through layoutSizing*) and out-of-flow survives as
// layoutPositioning; a percent was folded to pixels at apply and a fixed/hug axis is node-local,
// so neither is here. Feeds both halves of a structural move: the destination gate above, and the
// re-aim that re-applies the intent against the new parent's axes.
function liveParentRelativeWords(node: any): WriteLayout {
  const wl: WriteLayout = {};
  const sizing: { horizontal?: Sizing; vertical?: Sizing } = {};
  if (convertSizing(node.layoutSizingHorizontal) === "fill") sizing.horizontal = "fill";
  if (convertSizing(node.layoutSizingVertical) === "fill") sizing.vertical = "fill";
  if (sizing.horizontal || sizing.vertical) wl.sizing = sizing;
  if (node.layoutPositioning === "ABSOLUTE") wl.position = "absolute";
  return wl;
}

// Attach a live node through `place`, dropping the flow marks it wore under its OLD parent first.
// layoutGrow means "the parent's PRIMARY axis" and STRETCH "its COUNTER axis", and Figma applies a
// mark the moment the node lands: a column's width-STRETCH becomes a row's height-STRETCH, and the
// stretched size outlives clearing the mark afterwards [verified live, fig-125]. Cleared where it
// sits, the node keeps the px it has. NOT lifted, as the parent policy doesn't lift it on a
// direction flip: the hug-beats-stretch primaryAxisSizingMode pin, indistinguishable from an
// authored fixed size once written. A node re-placed under the parent it already has keeps its
// marks: they mean the same there, and toggling one on a component's child re-lays out every
// instance, leaving size overrides on them [verified live, fig-206].
export function attachLiveNode(parent: any, layout: AuthorizedLiveLayout, place: (node: any) => void): void {
  if (place === staysInPlace) return;
  const node: any = layout.node;
  growImplicitGridRows(parent, layout.child.layout);
  if (node.parent !== parent) {
    node.layoutGrow = 0;
    if (node.layoutAlign === "STRETCH") node.layoutAlign = "INHERIT";
  }
  place(node);
}

/**
 * The `place` of a live child already where its list puts it: no attach at all. Re-attaching one
 * resets its flow words, and Figma re-mints an inherited slot placeholder it moves.
 */
export const staysInPlace = (_node: SceneNode): void => {};

/**
 * How each child of `list` lands under live `parent` when every one is appended in order: `append`,
 * or staysInPlace for the leading run already at its final index. Children `list` doesn't name stay
 * ahead of it, so that run is in place only while they lead and it follows them unbroken.
 */
export function liveListPlacements(parent: BaseNode & ChildrenMixin, list: readonly WriteNode[], ctx: RenderCtx, append: (node: SceneNode) => void): (index: number) => (node: SceneNode) => void {
  const listed = list.map((wn) => (wn.liveId !== undefined ? ctx.live.get(wn)?.node.id : undefined));
  const named = new Set(listed.filter((id) => id !== undefined));
  const current = parent.children.map((child) => child.id);
  const unnamed = current.filter((id) => !named.has(id)).length;
  let kept = 0;
  if (current.slice(0, unnamed).every((id) => !named.has(id))) {
    while (kept < list.length && listed[kept] !== undefined && current[unnamed + kept] === listed[kept]) kept++;
  }
  return (index) => (index < kept ? staysInPlace : append);
}

// Settle a node attachLiveNode just placed: re-apply its parent-relative intent against the new
// parent through the create/edit appliers.
export function resettleMovedNode(layout: AuthorizedLiveLayout, resources: { span: ApplySpan; tokens?: ResolvedTokens }): void {
  applyLiveNodeLayout(layout, resources);
  settleLiveNodePercentSize(layout);
  settleLiveNodePercentPosition(layout);
}

/** The axis a built parent's stretch filled a child along, and that parent's call site. */
export interface BuiltStretch { axis: Axis; by: string }

/** One positioned child waiting on its parent's final size — cover its "fill" axes, then constrain it. */
interface PositionedChildSettlement { child: any; layout: AuthorizedLayout }

// The parent-side facts a compiled child is settled against. The flow facts are ParentFlowFacts (the
// percent rule's own shape); `crossStretch` rides along because container-level `alignItems:
// "stretch"` intent is never stored — not by Figma, not by us (see the flow policy) — so
// only a caller holding the parent's own WriteNode can state it. A caller inserting into a LIVE parent
// passes false and says so in its docs: the marks are re-synthesized by editing the container.
interface AttachParentFacts extends ParentFlowFacts {
  crossStretch: boolean;
  /** The call site of the built parent whose stretch `crossStretch` states. */
  stretchedBy?: string;
  widthIsBounded: boolean;
  subject: string; // the spec path the shared legality rules locate their rejections at
  // Where a parent the walk is still assembling will sit: it is a page child until its own parent takes it.
  context?: InstanceContextFacts;
}

// The same facts read off a LIVE destination, for the structural insert verbs. `crossStretch` is
// FALSE here and that is a stated rule, not a reading gap: an inserted child does NOT inherit a
// stretch container's stretch, because there is nothing to inherit FROM — see AttachParentFacts
// above. The remedy is `edit(parent, { layout: { alignItems: "stretch" } })`, which re-synthesizes
// the marks over every child including the new one.
export function liveParentAttachFacts(parent: any, subject: string): AttachParentFacts {
  const flow = parentHugFacts(parent);
  return { ...flow, crossStretch: false, widthIsBounded: !flow.hugW, subject };
}

// The flow facts a built FRAME's children are judged against, from its AUTHORED words alone — the
// frame's own sizing modes don't exist until applyOwnSizing runs after the children (see
// assertPercentResolvable's contract). Pure, so the gate can judge the interior before the seal.
function childFlowFactsOf(wn: BuiltNode): ParentFlowFacts & { crossStretch: boolean } {
  const layout = wn.layout || {};
  // Placement kind is the frame's own parent's question; hug reads the same either way.
  return childFlowFactsFromPlan(planNodeSizing({ kind: "free", layout }, builtNodeSizingFacts(wn)), layout);
}

function childFlowFactsFromPlan(plan: NodeSizingPlan, layout: WriteLayout): ParentFlowFacts & { crossStretch: boolean } {
  return {
    mode: plan.ownMode,
    hugW: plan.horizontal.native === "hug",
    hugH: plan.vertical.native === "hug",
    crossStretch: layout.alignItems === "stretch",
  };
}

/**
 * Judge every built child of a built parent in `tree` against that parent's authored facts — the
 * same verdict the build walk reaches, reached in the verb's gate so a bad interior child refuses
 * with zero writes. A root meets its destination elsewhere (assertBuiltRootLandsUnderParent), and
 * slot content is judged where its instance is planned (instance.ts). A live parent's children stay
 * the walk's: its own delta can change its layout before they attach.
 */
export function assertBuiltInteriorLegal(tree: WriteNode): void {
  const facts = tree.liveId === undefined ? childFlowFactsOf(tree) : undefined;
  for (const child of tree.children ?? []) {
    if (facts && child.liveId === undefined) legalChildLayout(child, child.layout || {}, { ...facts, subject: child.sourcePath });
    assertBuiltInteriorLegal(child);
  }
}

// The child-side legality checks run inside the PARENT's buildNode, so they're attributed to the
// child here — and flagged as flcm's own refusal, which their path-prefixed messages can't say. The
// gate judges authored words (assertBuiltInteriorLegal), the walk words with the text-fill default:
// that default is legal wherever it applies, so the verdict is the same.
function legalChildLayout(wn: BuiltNode, words: WriteLayout, facts: ParentFlowFacts & { subject: string | undefined }): ChildLayout {
  try {
    const context = childLayout(facts.mode, words, words.position === "absolute", facts.subject);
    const cl = context.layout;
    // Fail loud on the one unresolvable percent (in-flow %-size against a hugging auto-layout parent)
    // before building the node, so a bad node doesn't orphan a live node on the canvas. Every other
    // percent is recorded and resolved in the post-walk pass (settleApplySpan) against realized size.
    assertPercentResolvable(cl, facts, facts.subject);
    assertTextFillHeightInFlow(wn.type, cl, facts.mode.kind !== "free", cl.position === "absolute", facts.subject);
    assertLineSizingInFlow(wn.type, cl, facts.mode, cl.position === "absolute", facts.subject);
    assertLineFillUnrotated(wn.type, cl.sizing?.horizontal === "fill", wn.rotation, facts.subject);
    return context;
  } catch (cause) {
    if (!wn.sourcePath) throw cause;
    throw locateBuiltNodeFailure(cause, wn);
  }
}

// THE attach-then-size entry: build one compiled child and settle it into `parent`. Shared by the
// create walk (parent = the frame it is assembling) and the structural insert verbs (parent = a
// live destination), so a subtree lands the same way whichever verb placed it.
//
// The ORDER is invariant 3's hazard in miniature and the whole reason this is one function: the
// child is attached BEFORE any child-side sizing runs, because "fill"/"hug" are only legal once
// the node is inside the parent that resolves them. `place` performs the attachment — appending
// at the end for create, at an index for prepend/insertBefore — so WHERE stays the caller's while
// the ordering stays here.
export function attachBuiltChild(
  parent: any, wn: WriteNode, ctx: RenderCtx, facts: AttachParentFacts, place: (child: any) => void,
  settleAfterParentSize?: PositionedChildSettlement[],
): any {
  if (wn.liveId !== undefined) return ctx.live.get(wn)!.place(parent, place, ctx);
  facts = { ...facts, subject: wn.sourcePath ?? facts.subject };
  const authored = wn.layout || {};
  const defaultTextFill = wn.type === "TEXT" && authored.sizing?.horizontal === undefined && authored.position !== "absolute" && facts.mode.word === "column" && facts.widthIsBounded;
  const words: WriteLayout = defaultTextFill ? { ...authored, sizing: { ...authored.sizing, horizontal: "fill" } } : authored;
  const context = legalChildLayout(wn, words, facts);
  const cl = context.layout;
  // The text-fill default rides the sizing plan: a fill width on a fresh text plans its HEIGHT handshake.
  const layout = authorizeBuiltChild(parent, wn, context, facts, ctx);
  const child = buildNode(wn, ctx, layout, facts.widthIsBounded);
  // BEFORE the attach: Figma auto-places the child the moment it lands, and a grid with no free
  // cell left grows a FIXED row of its own.
  growImplicitGridRows(parent, cl);
  place(child);
  layoutBehavior(parent).place(parent, child, context);
  // The bounds applyBuiltOwnSizing held back while the child sat on the page, written before the
  // fill so the fill resolves against them. Under a free-form parent Figma still refuses them, rightly.
  if (layout.sizing.bounds && !isAutoLayout(child)) applyOwnBounds(child, layout, ctx.tokens);
  queueSiblingOrder(ctx.span, parent, child, cl.zIndex);
  if (cl.percentSize || cl.percentPos) {
    ctx.span.percents.push({ node: child, layout, parent });
  }
  if (cl.position === "absolute") applyChildPosition(parent, child, cl);
  let stretched: BuiltStretch | undefined;
  if (context.kind === "free") {
    applyCoverSizing(parent, child, layout);
    // A constraint is how the child reflows when the parent's box CHANGES, so writing it before the
    // parent has its final size makes Figma reflow the child by that difference — a STRETCH child
    // authored 200 wide under a still-provisional frame comes out 200 + the frame's growth. A caller
    // that will size the parent afterwards takes the marks in its own post-size pass; one attaching
    // into an already-sized live parent has no delta coming and writes them here.
    if (settleAfterParentSize) settleAfterParentSize.push({ child, layout });
    else applyConstraints(child, wn.layout);
  } else {
    const axis = layoutBehavior(parent).fill(parent, child, context, facts.crossStretch);
    if (axis) stretched = { axis, by: facts.stretchedBy ?? facts.subject };
    // An explicit constraint is STORED even in flow — constraints are inert on an in-flow auto-layout
    // child, but they govern the moment it leaves the flow, and edit's applyConstraintsDelta writes
    // the word unconditionally. applyConstraintsDelta, NOT applyConstraints: in flow, fill rides
    // layoutGrow, so deriving the unnamed axis from sizing intent (fill→STRETCH) would store a
    // constraint the author never spoke — and one the same word through edit would leave at the default.
    if (cl.constraints) applyConstraintsDelta(child, cl.constraints);
  }
  ctx.recordBuiltWords(wn, child, parent, stretched);
  return child;
}

// A parent the walk is still assembling sits on the page until its own parent takes it, so its
// lock comes from the facts it hands down, never from where it sits now.
function authorizeBuiltChild(parent: any, wn: BuiltNode, child: ChildLayout, facts: AttachParentFacts, ctx: RenderCtx): AuthorizedBuiltLayout {
  const componentMode = wn.type === "INSTANCE" ? layoutModeOf(ctx.instances.get(wn)?.component) : undefined;
  try {
    return mintAuthorizedBuiltLayout(facts.subject, wn, child, facts.context ?? parent, componentMode);
  } catch (cause) {
    if (!wn.sourcePath) throw cause;
    throw locateBuiltNodeFailure(cause, wn);
  }
}

function buildFrame(wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedLayout, enclosingWidthBounded = false): any {
  const f = figma.createFrame();
  viewingPage().appendChild(f); // enter the doc; reparented when appended to a parent frame
  // CSS default overflow is VISIBLE; Figma's createFrame() defaults clipsContent = true. Default it off so
  // authored overflow (escaping shadows, a knob past its track, a badge past a corner) isn't silently
  // clipped — a silent divergence from the CSS mental model. applyPaint re-applies an explicit `clip`.
  f.clipsContent = false;
  const words = layout.child.layout;
  applyContainer(f, layout, ctx.tokens);
  if (!wn.fills) f.fills = []; // omitted fill -> transparent, not a surprise white box
  applyPaint(f, wn, ctx, builtNodeFailure(wn));

  const flow = childFlowFactsFromPlan(layout.sizing, words);
  const width = layout.sizing.horizontal;
  // Fixed in px bounds the width outright; filled or a percent, only as far as the enclosing frame does.
  const fillsOrPercent = width.fill !== undefined || width.resize?.kind === "cover" || width.resize?.kind === "percent";
  const facts: AttachParentFacts = {
    ...flow,
    widthIsBounded: flow.mode.kind === "free" || (width.native === "fixed" && width.resize?.kind !== "percent") || (fillsOrPercent && enclosingWidthBounded),
    subject: "flcm",
    stretchedBy: wn.sourcePath,
    context: layout.context,
  };
  // Every positioned child (absolute, or any child of a free-form parent) settles only once the frame
  // has its FINAL size: a w/h:"fill" must be re-resized against it, and a constraint must not be
  // written against the provisional one. An INSERT into a live parent needs no such pass — its
  // destination is already sized.
  const settlements: PositionedChildSettlement[] = [];
  for (const rawChild of wn.children || []) {
    if (!rawChild) continue;
    attachBuiltChild(f, rawChild, ctx, facts, (c) => f.appendChild(c), settlements);
  }

  // A fresh auto-layout frame HUGS every axis it leaves unnamed (CSS fit-content): the sizing plan
  // carries that creation default (builtNodeSizingFacts), so an edit omitting an axis leaves it alone.
  applyBuiltOwnSizing(f, layout, ctx.tokens);
  // Settle every positioned child now that the frame has its final size (at append it was hug-sized).
  for (const s of settlements) { applyCoverSizing(f, s.child, s.layout); applyConstraints(s.child, s.layout.child.layout); }
  return f;
}

// Stamp a component. Everything the node DOESN'T name stays the component's — no clip/fill/hug
// defaults (buildFrame's are creation defaults for a blank frame; on an instance each would be a
// root-level override the author never wrote, silently unlinking that field from the component).
// Order: properties before overrides, since a property can swap a nested instance or hide a
// sublayer and the override paths were resolved against the tree the properties produce. The
// child-side words (position, fill, constraints) are attachBuiltChild's, after the caller places the node.
function buildInstance(wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedLayout): any {
  const plan = ctx.instances.get(wn);
  if (!plan) throw new FlcmError("internal", "this instance's component wasn't looked up before the call built it.");
  const inst = plan.component.createInstance();
  viewingPage().appendChild(inst); // enter the doc; reparented when appended to a parent frame
  if (Object.keys(plan.properties).length) inst.setProperties(plan.properties);
  applyPaint(inst, wn, ctx, builtNodeFailure(wn));
  if (wn.layout) {
    applyContainer(inst, layout, ctx.tokens);
    applyBuiltOwnSizing(inst, layout, ctx.tokens);
  }
  if (wn.exposed !== undefined) ctx.exposures.push({ node: inst, value: wn.exposed });
  plan.applyOverrides(inst, ctx);
  return inst;
}

// Layer each rich-text run's style over its slice of the already-set characters via Figma's per-range
// API. Offsets track the concatenation order the runs were joined in (buildText). A run only carries the
// fields it overrides, so we touch only those ranges — the rest inherit the node's base style. A run's font
// resolves STRICTLY (resolveFontStrict): an unloaded run font fails loud rather than silently rendering base.
// Run fills are paint: writeNodePaintStacks lays them once the box is final.
function applyRuns(t: any, runs: NonNullable<WriteProps["runs"]>, ctx: ApplyResources): void {
  // Read once: a literal run write clears a binding only where the node has one, so plain text
  // pays no extra writes. Runs never overlap, so a binding laid by an earlier run is never in the way.
  const bound = t.boundVariables || {};
  const unbindRange = (start: number, end: number, field: VariableBindableTextField): void => {
    if (bound[field]) t.setRangeBoundVariable(start, end, field, null);
  };
  let start = 0;
  for (const run of runs) {
    const end = start + run.text.length;
    if (end > start) {
      const s = run.style;
      if (s) {
        // Italic is a font-name concern in Figma (the style string, e.g. "Bold Italic"), so a run that
        // changes family, weight, OR slant needs a per-range font — resolved STRICTLY against the exact
        // (family, weight, italic) fonts.ts preloaded.
        if (namesFontIdentity(s)) {
          const italic = s.fontStyle === "italic";
          const font = resolveFontStrict(ctx.fonts, s.fontFamily, s.fontWeight, italic);
          if (s.fontFamily !== undefined && !isTokenRef(s.fontFamily)) unbindRange(start, end, "fontFamily");
          if (s.fontWeight !== undefined && !isTokenRef(s.fontWeight)) unbindRange(start, end, "fontWeight");
          t.setRangeFontName(start, end, font);
          warnFontDivergences(t, "a run", fontDivergences(s.fontFamily, s.fontWeight, italic, font));
        }
        const range = (field: VariableBindableTextField, value: Bindable<unknown> | undefined, write: () => void): void => {
          if (value === undefined) return;
          if (isTokenRef(value)) t.setRangeBoundVariable(start, end, field, variableFor(value as VariableRef, ctx.tokens));
          else {
            unbindRange(start, end, field);
            write();
          }
        };
        // After the font name, which a bound family or weight then binds over.
        range("fontFamily", isTokenRef(s.fontFamily) ? s.fontFamily : undefined, () => {});
        range("fontWeight", isTokenRef(s.fontWeight) ? s.fontWeight : undefined, () => {});
        range("fontSize", s.fontSize, () => t.setRangeFontSize(start, end, s.fontSize));
        range("lineHeight", s.lineHeight, () => t.setRangeLineHeight(start, end, s.lineHeight));
        range("letterSpacing", s.letterSpacing, () => t.setRangeLetterSpacing(start, end, s.letterSpacing));
        if (s.textDecoration) t.setRangeTextDecoration(start, end, DECORATION[s.textDecoration]);
        // Casing and paragraph metrics are per-range in Figma exactly as the font is, which is why
        // they are run words at all (the read side surfaces them per segment for the same reason).
        if (s.textCase) t.setRangeTextCase(start, end, s.textCase);
        range("paragraphSpacing", s.paragraphSpacing, () => t.setRangeParagraphSpacing(start, end, s.paragraphSpacing));
        range("paragraphIndent", s.paragraphIndent, () => t.setRangeParagraphIndent(start, end, s.paragraphIndent));
        if (typeof s.listSpacing === "number") t.setRangeListSpacing(start, end, s.listSpacing);
      }
      if (run.hyperlink) t.setRangeHyperlink(start, end, { type: "URL", value: run.hyperlink });
    }
    start = end;
  }
}

// A substituted family or snapped weight still renders, so it is a warning rather than an error: the
// agent learns the text is not in the font it wrote, without losing a build over a missing font.
export function warnFontDivergences(t: { id: string }, where: string, divergences: ReturnType<typeof fontDivergences>): void {
  for (const { prop, authored, realized } of divergences) {
    warnings.add({
      id: t.id, prop: "textStyle." + prop, authored, realized,
      message: "No available font matches " + where + "'s " + prop + ", so flcm used the nearest one Figma has.",
    });
  }
}

// The text-word applier both carriers ride — buildText for a fresh node, edit for a live one —
// so a text style compiled for create and for edit cannot land differently. Presence-only: the
// base font writes ONLY when the style names a font-identity word (an edit's fontSize nudge must
// not re-write fontName from a default triple; buildText writes the creation default itself when
// the node names none). Order is load-bearing: font before characters (Figma refuses characters on
// an unloaded font; the caller preloaded exactly this triple), characters before runs (the setRange
// offsets address slices of them). Fills, the base's and the runs', are paint and land later
// (writeNodePaintStacks).
export function applyTextProps(t: any, wn: WriteProps, ctx: ApplyResources): void {
  const ts = wn.textStyle || {};
  const textStyle = ts.style ? (styleFor(ts.style, ctx.tokens) as TextStyle) : undefined;
  if (ts.style) t.fontName = textStyleFont(ctx.fonts, ts.style);
  else if (namesFontIdentity(ts)) {
    // A literal family or weight replaces its binding; a bound one binds over the font below.
    if (ts.fontFamily !== undefined && !isTokenRef(ts.fontFamily)) unbindField(t, "fontFamily");
    if (ts.fontWeight !== undefined && !isTokenRef(ts.fontWeight)) unbindField(t, "fontWeight");
    const italic = ts.fontStyle === "italic";
    t.fontName = resolveFont(ctx.fonts, ts.fontFamily, ts.fontWeight, italic);
    warnFontDivergences(t, "the text", fontDivergences(ts.fontFamily, ts.fontWeight, italic, t.fontName));
  }
  if (wn.runs) t.characters = textOfRuns(wn.runs);
  else if (wn.text != null) t.characters = String(wn.text);
  // A bound family or weight binds over the literal font written above (both are loaded in every mode).
  if (isTokenRef(ts.fontFamily)) writeBindable(t, "fontFamily", ts.fontFamily, ctx.tokens);
  if (isTokenRef(ts.fontWeight)) writeBindable(t, "fontWeight", ts.fontWeight, ctx.tokens);
  if (ts.fontSize !== undefined) writeBindable(t, "fontSize", ts.fontSize, ctx.tokens);
  if (ts.lineHeight) writeBindable(t, "lineHeight", ts.lineHeight, ctx.tokens);
  if (ts.letterSpacing) writeBindable(t, "letterSpacing", ts.letterSpacing, ctx.tokens);
  if (textStyle) applyTextStyleValues(t, textStyle);
  if (ts.textAlign && TEXT_ALIGN[ts.textAlign]) t.textAlignHorizontal = TEXT_ALIGN[ts.textAlign];
  if (ts.textAlignVertical) t.textAlignVertical = VERTICAL_ALIGN[ts.textAlignVertical];
  // Base decoration/casing/paragraph metrics first (whole node); runs then override their slice via
  // the matching setRange* below.
  if (ts.textDecoration) t.textDecoration = DECORATION[ts.textDecoration];
  if (ts.textCase) t.textCase = ts.textCase;
  if (ts.paragraphSpacing !== undefined) writeBindable(t, "paragraphSpacing", ts.paragraphSpacing, ctx.tokens);
  if (ts.paragraphIndent !== undefined) writeBindable(t, "paragraphIndent", ts.paragraphIndent, ctx.tokens);
  if (typeof ts.listSpacing === "number") t.listSpacing = ts.listSpacing;
  // A whole-node link is a range write like a run's — over every character. Guarded on non-empty
  // characters because Figma refuses a zero-width range, and an empty text has nothing to link.
  if (ts.hyperlink && t.characters.length) t.setRangeHyperlink(0, t.characters.length, { type: "URL", value: ts.hyperlink });
  if (wn.runs) applyRuns(t, wn.runs, ctx);
  if (textStyle) queueStyleLink(ctx.span, t, "text", textStyle);
}

// What a text style sets, written now so the text measures styled inside the sealed span; the lock's
// queued link (setTextStyleIdAsync) then attaches the style itself. The compiler refused every word
// this covers, so nothing authored is overwritten.
function applyTextStyleValues(t: any, style: TextStyle): void {
  t.fontSize = style.fontSize;
  t.lineHeight = style.lineHeight;
  t.letterSpacing = style.letterSpacing;
  t.textDecoration = style.textDecoration;
  t.textCase = style.textCase;
  t.paragraphSpacing = style.paragraphSpacing;
  t.paragraphIndent = style.paragraphIndent;
  if (style.listSpacing !== undefined) t.listSpacing = style.listSpacing;
}

// Figma drops a text's line clamp on ANY textAutoResize write, the same value included [verified
// live, fig-206]. So an unchanged mode is not written, and a changed one that still bounds the width
// carries the live clamp over; a call that also clears or sets the clamp writes it after sizing.
function writeTextAutoResize(t: any, mode: TextNode["textAutoResize"]): void {
  if (t.textAutoResize === mode) return;
  const clamp = t.textTruncation === "ENDING" ? t.maxLines : null;
  t.textAutoResize = mode;
  if (clamp != null && mode !== "WIDTH_AND_HEIGHT") applyTextClamp(t, clamp);
}

// TEXT clamp writes, applied AFTER sizing (truncation needs the wrap to exist). Setting: "ENDING"
// must precede maxLines — Figma rejects a non-null maxLines while truncation is "DISABLED".
// Removal ("none", edit's word) reverses that order: null the count while truncation still
// stands, then disable.
export function applyTextClamp(t: any, maxLines: WriteProps["maxLines"]): void {
  if (maxLines == null) return;
  if (maxLines === "none") {
    t.maxLines = null;
    t.textTruncation = "DISABLED";
    return;
  }
  t.textTruncation = "ENDING";
  t.maxLines = maxLines;
}

function buildText(wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedLayout): any {
  const t = figma.createText();
  viewingPage().appendChild(t);
  // The creation default is the builder's: a fresh text ALWAYS ends up with a written base font —
  // applyTextProps's font write is presence-gated (edit's rule), so when the node names no identity
  // word, create writes the resolveFont fallback triple itself (loadFontsForTree preloaded it).
  if (!wn.textStyle?.style && !namesFontIdentity(wn.textStyle)) t.fontName = resolveFont(ctx.fonts, undefined, undefined, false);
  // An omitted fill keeps createText's seeded black — the text default, unlike a shape's transparent one.
  applyPaint(t, wn, ctx, builtNodeFailure(wn));
  applyTextProps(t, { ...wn, text: wn.text == null ? "" : wn.text }, ctx);
  applyBuiltOwnSizing(t, layout, ctx.tokens);
  // TEXT guarantees a bounded width when maxLines is set (the handshake above gave it a
  // wrap), so the truncation always has real lines to bite.
  applyTextClamp(t, wn.maxLines);
  return t;
}


function buildShape(node: any, wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedLayout): any {
  viewingPage().appendChild(node);
  if (!wn.fills) node.fills = []; // omitted fill -> transparent
  applyPaint(node, wn, ctx, builtNodeFailure(wn));
  applyBuiltOwnSizing(node, layout, ctx.tokens);
  return node;
}

function buildLine(wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedLayout): any {
  const l = figma.createLine();
  viewingPage().appendChild(l);
  // An omitted stroke keeps createLine's seeded black; the weight's creation default is 1.
  applyPaint(l, { ...wn, strokeWeight: wn.strokeWeight ?? 1 }, ctx, builtNodeFailure(wn));
  applyBuiltOwnSizing(l, layout, ctx.tokens);
  return l;
}

// A VECTOR WriteNode carries one WriteVectorSource (ir.ts), and each arm drives a different plugin call:
// svg → createNodeFromSvg (a FRAME of vectors); path → createVector + vectorPaths (one themeable vector).
// Both fail loud on unparseable input rather than leaving a silent empty node.
function buildVector(wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedLayout): any {
  const source = wn.vector;
  if (!source) throw new FlcmError("internal", "this VECTOR reached the build with no svg markup or path data to build from.");
  return source.kind === "svg" ? buildSvg(wn, source.markup, ctx, layout) : buildPath(wn, source, ctx, layout);
}

function buildSvg(wn: BuiltNode, markup: string, ctx: RenderCtx, layout: AuthorizedLayout): any {
  let frame: any;
  try {
    frame = figma.createNodeFromSvg(markup);
  } catch (e) {
    throw new FlcmError("figma", "Figma could not parse the svg markup (" + describeFailure(e) + "). Fix or simplify the markup, then re-run the call.");
  }
  viewingPage().appendChild(frame);
  // createNodeFromSvg returns a FrameNode, which inherits Figma's clipsContent=true default — so vector art
  // that bleeds past its viewBox gets clipped. The generic clip-default fix lives in buildFrame (the
  // createFrame path); this frame never traverses it, so clear it here too (CSS overflow is visible by
  // default). See buildFrame for the rationale.
  frame.clipsContent = false;
  // BEFORE applyOwnSizing: Figma applies a child's constraints during the parent's resize, so art that
  // gets SCALE only afterwards is art the authored width/height already stranded at its import size.
  themeImportedArt(frame, wn, ctx);
  applyBuiltOwnSizing(frame, layout, ctx.tokens);
  if (wn.opacity !== undefined) writeBindable(frame, "opacity", wn.opacity, ctx.tokens);
  return frame;
}

// The imported frame is a CANVAS: resizing it must scale the art, and the author's fill/stroke must reach
// the art rather than the canvas. Both are the same walk, so they share it.
//
// Constraints: createNodeFromSvg's whole typing is `(svg: string): FrameNode` — the plugin docs state no
// default constraint at all, and say nothing about what the importer leaves on the vectors it parses. The
// editor's default for a layer is Top/Left (MIN/MIN), which would leave a 24px glyph in the top-left of a
// frame resized to 48. So set SCALE ourselves on every descendant (each is constrained against its OWN
// parent, so nested <g> frames need it too) and `edit(icon, { width: 48, height: 48 })` scales the drawing.
// Paints: only the vectors, never the containers — painting a <g>'s frame would put a backdrop behind the
// art instead of recolouring it. A present-but-empty array is the compiled "none", same as applyPaint.
// Each vector's paint waits on the span and resolves against that vector's own final box.
function themeImportedArt(frame: any, wn: BuiltNode, ctx: RenderCtx): void {
  const sites = paintSitesOf(wn).filter((site) => site.at !== "runFills");
  const fail = builtNodeFailure(wn);
  const paintVector = (vector: any): void => {
    for (const site of sites) vector[site.at] = toFigmaPaintStack(site, paintBoxOf(vector), ctx);
  };
  const walk = (node: any): void => {
    if ("constraints" in node) node.constraints = { horizontal: "SCALE", vertical: "SCALE" };
    if (node.type === "VECTOR" && sites.length) queuePaintWrite(ctx.span, node, paintVector, fail);
    if (node.children) for (const child of node.children) walk(child);
  };
  for (const child of frame.children ?? []) walk(child);
}

/**
 * New path data on a live vector. With `scale` it is sized as render sizes it, its natural box times
 * scale; without, it keeps the box it had, and a size word in the same spec lands after it.
 */
export function writeLivePathGeometry(node: VectorNode, source: PathVectorSource, authorized: SizingAuthority): void {
  const { width, height } = node;
  writePathData(node, source.paths);
  if (source.scale !== undefined) scaleDrawnPath(node, source.scale, authorized);
  else resizeToPlannedSize(node as SceneNode as any, authorized, { width, height });
}

// Setting vectorPaths snaps the vector's box to the new geometry's bounds: its natural size.
function writePathData(node: VectorNode, paths: VectorPaths): void {
  try {
    node.vectorPaths = paths;
  } catch (e) {
    // Already normalized to Figma's absolute M/L/C/Q/Z subset at compile (compile-nodes.ts compilePathSource); reaching
    // here means the parser rejected something the normalizer emitted, so show what it actually sent.
    throw new FlcmError(
      "figma",
      'Figma could not parse the path data "' + paths.map(p => p.data).join(" ") + '" (' + describeFailure(e) + "). Fix the path data, or pass the shape as svg markup instead.",
    );
  }
}

// resize, not rescale: strokeWidth/effects are authored in the same breath and mean the number the
// author wrote, not that number times `scale`.
function scaleDrawnPath(node: VectorNode, scale: number, authorized: SizingAuthority): void {
  resizeToPlannedSize(node as SceneNode as any, authorized, { width: Math.max(node.width * scale, 0.01), height: Math.max(node.height * scale, 0.01) });
}

function buildPath(wn: BuiltNode, source: PathVectorSource, ctx: RenderCtx, layout: AuthorizedLayout): any {
  const v: any = figma.createVector();
  viewingPage().appendChild(v);
  if (!wn.fills) v.fills = []; // omitted fill -> transparent, like the other primitives (no surprise default)
  // figma.createVector() seeds a new vector with a default black 1px stroke (createRectangle/Frame don't).
  // Clear it when the author passed no stroke, else a fill-only path renders silently outlined — a
  // surprise-default that breaks rect/frame parity and the "path is like a rect with no fill" mental model.
  if (!wn.strokes) v.strokes = [];
  writePathData(v, source.paths);
  applyPaint(v, wn, ctx, builtNodeFailure(wn));
  applyBuiltOwnSizing(v, layout, ctx.tokens);
  // AFTER the paths (which set the natural box) and the own sizing. A path is never auto-layout, so
  // its min/max land after attachment and clamp the scaled size then; the finish diagnostics report it.
  if (source.scale !== undefined) scaleDrawnPath(v, source.scale, layout);
  return v;
}

// The createable allow-list AND the dispatch in one table — `Record<WriteType, …>` makes TS reject any
// createable type that lacks a builder (or a builder for a non-createable type), so the two can't drift.
// A type outside the table falls through to the loud error in buildNode.
const BUILDERS: Record<WriteType, (wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedLayout, enclosingWidthBounded?: boolean) => any> = {
  FRAME: (wn, ctx, layout, bounded) => buildFrame(wn, ctx, layout, bounded),
  TEXT: (wn, ctx, layout) => buildText(wn, ctx, layout),
  RECTANGLE: (wn, ctx, layout) => buildShape(figma.createRectangle(), wn, ctx, layout),
  ELLIPSE: (wn, ctx, layout) => buildShape(figma.createEllipse(), wn, ctx, layout),
  LINE: (wn, ctx, layout) => buildLine(wn, ctx, layout),
  VECTOR: (wn, ctx, layout) => buildVector(wn, ctx, layout),
  INSTANCE: (wn, ctx, layout) => buildInstance(wn, ctx, layout),
};

// A queued paint's throw names the built node it was queued for, as buildNode names one it meets.
function builtNodeFailure(wn: BuiltNode): ((cause: unknown) => unknown) | undefined {
  return wn.sourcePath ? (cause) => locateBuiltNodeFailure(cause, wn) : undefined;
}

// Build one node and its subtree. Percent size/position is NOT resolved here — the node is built at a
// provisional size and attachBuiltChild records it on the span for the post-walk settleApplySpan pass (which
// needs the fully-assembled tree to read realized parent sizes). Returns the live node. `layout` is the
// node's words authorized where it will land (attachBuiltChild mints it before building).
export function buildNode(wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedBuiltLayout, enclosingWidthBounded?: boolean): any {
  try { return buildCompiledNode(wn, ctx, layout, enclosingWidthBounded); }
  catch (cause) {
    // Innermost wins (locateFailure keeps a site already set): the deepest node that failed is the
    // one the error names.
    if (!wn.sourcePath) throw cause;
    throw locateBuiltNodeFailure(cause, wn);
  }
}

function buildCompiledNode(wn: BuiltNode, ctx: RenderCtx, layout: AuthorizedBuiltLayout, enclosingWidthBounded?: boolean): any {
  const build = own(BUILDERS, wn.type);
  if (!build) {
    throw new FlcmError("authoring", 'flcm can\'t create a "' + wn.type + '" node. Use one of the types it creates: ' + Object.keys(BUILDERS).join(", ") + ".");
  }
  const node = build(wn, ctx, layout, enclosingWidthBounded);
  if (wn.source) ctx.placedIds.set(wn.source, node.id);
  for (const prop of ["width", "height"] as const) {
    const authored = wn.ignoredSize?.[prop];
    // A `get` round-trip re-authors the read's own (pixel-rounded) size, so a match is no divergence.
    if (authored === undefined || (typeof authored === "number" && pixelRound(authored) === pixelRound(node[prop]))) continue;
    warnings.add({
      id: node.id, prop, authored, realized: node[prop],
      message: "A VECTOR path is bare geometry; " + prop + " was ignored. Use `scale` for uniform sizing, or `svg` with a viewBox for a sized canvas.",
    });
  }
  const lockedPath = wn.ignoredSize?.aspectRatio;
  if (lockedPath !== undefined) {
    // A path's box is its geometry, so a ratio can only be the one it already has: a paste-back's
    // own locks again, any other is ignored like width/height.
    if (!lockBuiltPathAspectRatio(node, layout, lockedPath)) warnings.add({
      id: node.id, prop: "aspectRatio", authored: lockedPath, realized: pixelRound(node.width / node.height),
      message: "A VECTOR path is bare geometry; aspectRatio was ignored. Its proportions are the path's own.",
    });
  }
  if (layout.sizing.aspect) ctx.span.ratios.push({ node, layout });
  applySceneProps(node, wn);
  applyAuthorizedRotation(node, layout);
  if (wn.rotation) ctx.span.pivots.push({ node });
  applyAnnotations(node, wn.annotations);
  applyVariableModes(node, wn.variableModes?.map((ref) => variableModeFor(ref, ctx.tokens)));
  stampKey(node, wn, ctx);
  if (wn.componentPropertyReferences) {
    if (!ctx.bindings) {
      throw new FlcmError(
        "internal",
        "this layer binds `componentPropertyReferences`, and this call has no component for the binding to point at (flcm.component, or an insert inside a component), " +
          "so the call should have been refused before it built anything.",
      );
    }
    ctx.bindings.push({ node, refs: wn.componentPropertyReferences });
  }
  return node;
}

// The props every SceneNode carries (name/blendMode/visible/locked), applied once after the node is
// built and sized — never per-builder. Create reaches this through buildNode; edit drives it
// directly on a resolved target (this is the applier a GROUP/INSTANCE edit lands through — the
// non-createable subset is mostly these words). Rotation is a transform the instance policy judges,
// so it lands through applyAuthorizedRotation instead, even when `wn` still carries it.
export function applySceneProps(node: any, wn: Omit<WriteProps, "rotation">): void {
  if (typeof wn.name === "string") node.name = wn.name;
  // The value is already the Figma enum (parseFigmaBlendMode mapped the CSS spelling at the boundary).
  // The `in` guard: a SliceNode has no blendMode (no MinimalBlendMixin).
  if (typeof wn.blendMode === "string" && "blendMode" in node) node.blendMode = wn.blendMode;
  if (typeof wn.visible === "boolean") node.visible = wn.visible;
  if (typeof wn.locked === "boolean") node.locked = wn.locked;
  if (wn.exportSettings) node.exportSettings = wn.exportSettings;
}

// The one rotation write. The canonical (authored) rotation is CSS clockwise-positive, but Figma's
// raw `node.rotation` is COUNTERclockwise-positive, so NEGATE on write: the read side negates on
// emit, and a read value re-authored verbatim must not flip. This native setter turns about the
// top-left; the apply span pivots it to the centre after (pivot.ts, settlePivot).
export function applyAuthorizedRotation(node: any, authorized: AuthorizedEditPlan | AuthorizedBuiltLayout): void {
  if (typeof authorized.rotation === "number" && "rotation" in node) node.rotation = -authorized.rotation;
}
