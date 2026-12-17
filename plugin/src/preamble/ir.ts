/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import type { WarningRecord } from "./warnings.js";
import type { NodeSpec } from "./schema.js";
import type { NestedWord, WordValue } from "./vocabulary.js";
// ir — the typed WriteNode currency: the ONE internal representation the whole preamble speaks. Every
// leaf is a real type (a number, a typed edge box, a discriminated paint/effect value), never a CSS
// string. The sugar (compile-*.ts) compiles terse author props straight into this; the bridge (bridge.ts)
// reads it and drives the plugin API. Nothing between them parses or re-serializes a string.
//
// WHY TYPED, NOT CSS-STRING LEAVES. The IR used to carry CSS strings (gap "8px", a "t r b l" padding
// box, "linear-gradient(...)") to be a verbatim sibling of figma-mcp's read-side SimplifiedNode — the
// idea being a `get` result could be tweaked and written back unchanged. But that read↔write unity only
// matters at the AGENT I/O BOUNDARY; internally the string form forced a number→string→number round-trip
// on the only path that ships today (authoring). So strings are now quarantined to css.ts (the input
// boundary), and the currency here is typed. The read-port promise is re-framed accordingly: a future
// `get` result (a SimplifiedNode of CSS strings) REBUILDS through the flcm compilers — the one
// validated compile; render refuses IR they didn't mint — rather than being rendered string-for-string.
//
// Read-compression refs (styles/template tables) and prototype words are deliberately absent. Design
// tokens ride the currency as TokenRefs (below): a compiled name-or-id that prepare resolves to a live
// variable or style before anything is written.
//
// This module is also the figma-free type hub for the agent-facing RETURN and QUERY shapes — Identity /
// Handle (render) and SlimHandle / FindQuery (the read verbs) — so schema.ts can type the public surface
// and read.ts (which speaks figma.*) supplies only the runtime. It's not purely the write currency.

// Type-only reach into the core's canonical vocabulary, for the read shapes (SlimHandle) the locate verbs
// return. Erased at build (esbuild drops `import type`), so the figma-free type hub gains no runtime edge.
import type { WriteAnnotation } from "./annotations.js";
import type {
  SimplifiedComponentEntry, SimplifiedDimension, SimplifiedLayout, SimplifiedNode,
  SimplifiedEffects, SimplifiedFill, SimplifiedTextStyle, StyleReference, VariableReference,
  CssBlendMode, CssEffect, CssPaint, FigmaBlendModeName, PrintedCssGradientLeaf, PrintedCssSolidLeaf,
} from "@framelink/core";

// The node types createable through the plugin API, enumerated explicitly. Not every figma-mcp/REST
// `type` round-trips to a create call, so the set is closed: bridge.ts's BUILDERS table is typed
// `Record<WriteType, …>` (TS enforces a builder per type) and render() rejects anything outside it with
// a specific error rather than letting a confusing plugin-API throw surface. INSTANCE is createable
// (INSTANCE stamps a component), but its content comes from the component, never from `children`.
export type WriteType = "FRAME" | "TEXT" | "RECTANGLE" | "ELLIPSE" | "LINE" | "VECTOR" | "INSTANCE";

// The node types edit has a per-type vocabulary for. A superset of WriteType on purpose: an INSTANCE
// is both, while the definition types (COMPONENT/COMPONENT_SET, and the SLOT an instance shows for a
// bound frame) are edited but never constructed — flcm.component PROMOTES a frame; no compiler
// builds one.
export type EditableType = WriteType | "COMPONENT" | "COMPONENT_SET" | "SLOT" | "POLYGON" | "STAR";

// ---- Token references. A compiled `{ variable }` / `{ style }` input: the author named a token by name
// (a variable's narrowed by its collection, if given), with an id hint a read adds where the name is
// ambiguous, or by id alone; the word it stands in for decides what kind it must be. Nothing here
// knows the live token — prepare resolves every ref (tokens.ts) and the appliers bind what it found.
//
// Negative space: variables on gradient stops, effect fields, grid gaps, `characters`/`visible` and
// fontStyle, per-run text styles, and creating variables or styles have no TokenRef — those inputs
// are refused at compile. Listing the tokens that exist is design-tokens.ts. ----
export interface VariableRef {
  token: "variable";
  id?: string;
  name?: string;
  collection?: string;
  /** The authored word, for every refusal: "fill", "layout.padding.top", "TEXT run[1].fontSize". */
  word: string;
  resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
}
export interface StyleRef {
  token: "style";
  id?: string;
  name?: string;
  word: string;
  styleType: "PAINT" | "EFFECT" | "TEXT";
}
/**
 * A `variableModes` entry: the collection (a name, or an id by Figma's `VariableCollectionId:` grammar)
 * and the mode it shows (a mode id or name), or null to inherit the parent's again. A token like the
 * others, so prepare resolves it with them and a bad name costs zero writes.
 */
export interface VariableModeRef {
  token: "variableMode";
  collection: string;
  mode: string | null;
  word: string;
}
export type TokenRef = VariableRef | StyleRef | VariableModeRef;

/** Which axes a frame scrolls on; an absent axis is one the write leaves as it stands. */
export interface ScrollAxes { x?: boolean; y?: boolean }
type FigmaOverflowDirection = "NONE" | "HORIZONTAL" | "VERTICAL" | "BOTH";

export function scrollAxesOf(direction: FigmaOverflowDirection | undefined): Required<ScrollAxes> {
  return { x: direction === "HORIZONTAL" || direction === "BOTH", y: direction === "VERTICAL" || direction === "BOTH" };
}

/** The direction `scrolls` lands as over a node now scrolling `live`. */
export function overflowDirectionFor(scrolls: ScrollAxes, live: FigmaOverflowDirection | undefined): FigmaOverflowDirection {
  const held = scrollAxesOf(live);
  const x = scrolls.x ?? held.x, y = scrolls.y ?? held.y;
  return x && y ? "BOTH" : x ? "HORIZONTAL" : y ? "VERTICAL" : "NONE";
}
// A leaf a variable can stand in for: the literal, or the variable bound in its place.
export type Bindable<T = number> = T | VariableRef;

export function isTokenRef(value: unknown): value is TokenRef {
  return typeof value === "object" && value !== null && "token" in value;
}

// Author input naming a token: its name (or an id, where a read could give no name), or the read's
// { name, collection?, id? } where the name alone doesn't pick one token.
export type TokenIdentityInput = string | { name: string; collection?: string; id?: string };
// `value` is the literal a read reports beside the token; a write ignores it and binds by identity.
export interface VariableInput { variable: TokenIdentityInput; value?: unknown }
export interface StyleInput { style: TokenIdentityInput; value?: unknown }

// A node's paint and effect style slots. The text style rides textStyle.style instead, beside the
// uncovered text words it keeps.
interface WriteStyles { fill?: StyleRef; stroke?: StyleRef; effect?: StyleRef }

// ---- Paint currency. A literal solid or gradient is the codec's CssPaint: a CSS gradient stays CSS
// until the paint flush resolves it against its node's final box (paint.ts). A bound solid is
// plugin-only: the bind writes the variable's value, so it carries no colour. `blendMode` on these
// is the Figma enum; absent means NORMAL. ----
export interface WriteBoundSolid { kind: "boundSolid"; colorVariable: VariableRef; opacity: number; blendMode?: WriteBlendMode }

// ---- Image paint currency. Unlike solid/gradient, an image paint is NOT self-contained: turning it into a
// plugin ImagePaint needs the raster BYTES, and the sandbox never touches the network (manifest
// allowedDomains:["none"]). So a WriteImage carries only the source url + intent, and the
// bridge resolves it to a paint at render, keyed by url, from bytes the trusted server fetched+validated
// and injected. `placeholder` records stand-in-vs-real; the bridge persists it on the node (pluginData) so
// a later read can tell them apart — the one content case whose semantics don't recover from geometry. ----
export type ImageScaleMode = "FILL" | "FIT" | "CROP" | "TILE";
// Figma's image adjustments, each -1..1 (0 = untouched). Field names are Figma's: no CSS filter maps
// onto temperature/tint/highlights/shadows, and the read emits these same names.
export interface WriteImageFilters {
  exposure?: number; contrast?: number; saturation?: number; temperature?: number;
  tint?: number; highlights?: number; shadows?: number;
}
// The paint-level adjustments both image sources share; each absent field is Figma's default.
// Figma accepts only quarter-turn rotations, so the type names them.
export interface WriteImageAdjustments {
  blendMode?: WriteBlendMode;
  opacity?: number;
  rotation?: 90 | 180 | 270;
  filters?: WriteImageFilters;
}
export interface WriteImageUrl extends WriteImageAdjustments { kind: "image"; url: string; scaleMode: ImageScaleMode; placeholder: boolean }
// ---- The OTHER image source: a paint whose bytes are already in the document, named by the
// imageHash a read shape carries (`{ type: "IMAGE", imageRef }`). Nothing needs fetching — in-plugin a
// paint can reference an existing hash directly — which is what lets a `get` result rebuild an image
// fill with no server round trip and no url the agent never had. The two forms are separate interfaces,
// not one shape with two optional sources, so "which source is this" is answered by the type
// (`"url" in paint`) and a byte collector cannot silently include a hash-backed paint. ----
export interface WriteImageHash extends WriteImageAdjustments {
  kind: "image";
  hash: string;
  scaleMode: ImageScaleMode;
  // TILE's repeat scale, carried only because the read shape does — a tile reproduced at natural size
  // is a visible divergence. Absent for every other scale mode.
  scalingFactor?: number;
}
export type WriteImage = WriteImageUrl | WriteImageHash;
// ---- Video paint currency: an image's twin. A url-backed clip is uploaded with createVideoAsync
// before the verb writes (media-prefetch.ts); a hash-backed one is a read's `videoRef` pasted back,
// already in the document. Split as the image sources are, for the same reason. ----
export interface WriteVideoUrl extends WriteImageAdjustments { kind: "video"; url: string; scaleMode: ImageScaleMode }
export interface WriteVideoHash extends WriteImageAdjustments {
  kind: "video";
  hash: string;
  scaleMode: ImageScaleMode;
  scalingFactor?: number;
}
export type WriteVideo = WriteVideoUrl | WriteVideoHash;
/**
 * A Figma-native paint pasted with `visible: false`. It lands hidden, so it stays editable in Figma.
 * Only a native paint spells one, so it never names a url image (nothing to prefetch).
 */
export interface WriteHiddenPaint { kind: "hidden"; paint: CssPaint | WriteBoundSolid | WriteImageHash }
export type WritePaint = CssPaint | WriteBoundSolid | WriteImage | WriteVideo | WriteHiddenPaint;

// A node's (or run's) paint for ONE slot: an ordered stack, TOP FIRST — index 0 paints over index 1 —
// which is CSS order and exactly the order a read emits, so a `get` result pastes straight back. A
// single paint is the one-element stack; an EMPTY stack is the compiled removal word ("none"), distinct
// from an absent one ("don't touch it"). Figma stores a stack the other way up (last element on top);
// bridge.ts's toFigmaPaintStack is the ONE place that flip is known.
export type WritePaintStack = WritePaint[];

/** One place a write lands a paint stack: the node's fills or strokes, or one text run's fills (by index). */
export type PaintSite =
  | { at: "fills" | "strokes"; stack: WritePaintStack }
  | { at: "runFills"; run: number; stack: WritePaintStack };

// THE enumeration of paint sites. The image prefetch fetches the url paints these yield and the
// bridge paints only stacks these yield, so a site added here is both fetched and painted — the two
// can't drift into a paint whose bytes were never asked for.
export function paintSitesOf(props: WriteProps): PaintSite[] {
  const sites: PaintSite[] = [];
  if (props.fills) sites.push({ at: "fills", stack: props.fills });
  if (props.strokes) sites.push({ at: "strokes", stack: props.strokes });
  props.runs?.forEach((run, i) => {
    if (run.fills) sites.push({ at: "runFills", run: i, stack: run.fills });
  });
  return sites;
}

// ---- Author input shapes for a fill/stroke leaf: a CSS color/gradient string, the read-form
// { type, gradient } / { type: "SOLID", color, blendMode } objects, a variable, a read image fill, or
// what flcm.image() returns. `blendMode` on a read-form leaf is a CSS blend keyword. They live here
// (the figma-free type hub) so the schema can source them without the parsers. ----
// Both are the codec's printed leaves, taken as input: a blend may also be written as normal (or
// omitted on a solid), which the read never prints.
export type WriteGradientFill = Omit<PrintedCssGradientLeaf, "blendMode"> & { blendMode?: CssBlendMode };
type ReadSolidFill = Omit<PrintedCssSolidLeaf, "blendMode"> & { blendMode?: CssBlendMode };
// The read shape's image-fill leaf. Named here (rather than sniffed inline at the parser) so the
// normalizer can type what it hands back; the extra read-only keys it carries (css hints,
// imageDownloadArguments) are irrelevant to the parse and deliberately unnamed.
export interface ReadImageFill {
  type: "IMAGE"; imageRef?: string; gifRef?: string; videoRef?: string; scaleMode?: string; scalingFactor?: number;
  blendMode?: string; opacity?: number; rotation?: number; filters?: WriteImageFilters;
}
// A solid whose color is a variable — the read's spelling when a bound solid carries its own opacity or blend.
interface BoundSolidFill { type: "SOLID"; color: VariableInput; opacity?: number; blendMode?: string }
export type FillLeaf = string | WriteGradientFill | ReadSolidFill | BoundSolidFill | ReadImageFill | VariableInput | WriteImageUrl | WriteVideoUrl;
// A paint slot takes one leaf, or an ARRAY of them — a paint stack, top first, the same order a read
// emits (WritePaintStack). The composite this exists for is a photograph under a legibility scrim:
// `fill: ["linear-gradient(…)", flcm.image(url)]`.
export type FillInput = FillLeaf | FillLeaf[] | StyleInput;

// ---- Effect currency: the codec's CssEffect, top first (CSS order); toFigmaEffects reverses it into
// Figma's bottom-first storage. A Figma-native effect pasted with `visible: false` lands hidden, so it
// stays editable in Figma; only a native effect spells one. ----
export interface WriteHiddenEffect { kind: "hidden"; effect: CssEffect }
export type WriteEffect = CssEffect | WriteHiddenEffect;

// ---- Text style currency (plugin-domain units). The boundary coerces author CSS ("32px", "-0.02em")
// into these {value,unit} forms; the bridge applies them with no further work. ----
export type WriteLineHeight = { value: number; unit: "PIXELS" | "PERCENT" } | { unit: "AUTO" };
export type WriteLetterSpacing = { value: number; unit: "PIXELS" | "PERCENT" };
export type TextAlign = WordValue<"textAlign">;
// CSS text-decoration-line, the realizable subset. "none" is a per-run INVERSE override only
// (clearing an inherited base decoration) — the base omits it; the bridge maps each to Figma's
// TextDecoration enum (UNDERLINE/STRIKETHROUGH/NONE).
export type TextDecoration = WordValue<"textDecoration">;
// Figma conflates CSS `text-transform` and `font-variant-caps` into ONE `textCase` enum, so the
// author's two words (`textTransform`, `fontVariant`) resolve to this single Figma-domain field at
// the css/sugar boundary — the same shape `blend` → `blendMode` takes. Resolving there is what makes
// "both named at once" unrepresentable in the currency instead of a rule the bridge re-checks.
export type WriteTextCase = "ORIGINAL" | "UPPER" | "LOWER" | "TITLE" | "SMALL_CAPS" | "SMALL_CAPS_FORCED";
// The seven variable-bindable words take a VariableRef in place of their literal.
export interface WriteTextStyle {
  fontFamily?: Bindable<string>;
  fontWeight?: Bindable<number>;
  fontSize?: Bindable;
  // CSS font-style. Resolved into the loaded font's italic variant (fonts.ts keys on it, the bridge
  // applies it via setRangeFontName — italic is a font-name concern in Figma, not a separate call).
  // "normal" appears only as a per-run inverse override on an italic base.
  fontStyle?: "italic" | "normal";
  lineHeight?: Bindable<WriteLineHeight>;
  letterSpacing?: Bindable<WriteLetterSpacing>;
  // Applied as a separate Figma call (node.textDecoration / setRangeTextDecoration), independent of
  // the font name — so a run carrying only a decoration change needs no per-range font.
  textDecoration?: TextDecoration;
  // CSS-named to match its siblings (fontStyle/textDecoration and WriteLayout.justifyContent/alignItems):
  // IR field NAMES mirror CSS; only the VALUES stay terse where a terse form exists — here the CSS values
  // (left/center/right/justify) already are the canonical spelling, so name and value both align.
  textAlign?: TextAlign;
  // Applied per range (setRangeTextCase), so a run carries it too. Requires the font loaded — the
  // reason a delta naming any text word preloads (fonts.ts textEditReflows).
  textCase?: WriteTextCase;
  // Vertical alignment inside the text box. Node-level in Figma — there is no setRangeTextAlignVertical
  // — so this is a BASE word only; a run delta naming it would have nowhere to land.
  textAlignVertical?: "top" | "center" | "bottom";
  // Paragraph metrics in px. Per-range in Figma (setRangeParagraph*/setRangeListSpacing), which is
  // why the read side surfaces them on run deltas and why runs carry them here.
  paragraphSpacing?: Bindable;
  paragraphIndent?: Bindable;
  listSpacing?: number;
  // A URL link over the whole node (setRangeHyperlink across every character). A RUN's own link lives
  // on WriteTextRun.hyperlink instead — there the span already IS the range, so it isn't a style leaf.
  hyperlink?: string;
  // The node's text style. A BASE word only (per-run text styles are out of scope), and the compiler
  // refuses it beside the words it covers — only textAlign, textAlignVertical, hyperlink and lineClamp ride along.
  style?: StyleRef;
}

// THE presence predicate behind "presence-gated" font writes, surface-wide: whether a style names any
// of the (family, weight, slant) triple — the trigger for writing a base/range fontName, enriching an
// edit delta from the live node, and preloading authored triples. One name so the three-field check
// can't decay into partial copies at its call sites.
export function namesFontIdentity(style: WriteTextStyle | undefined): style is WriteTextStyle {
  return !!style && (style.fontFamily !== undefined || style.fontWeight !== undefined || style.fontStyle !== undefined);
}

// ---- Rich text: a styled span within one text node. A `runs` array on a TEXT WriteNode carries the
// per-span content + overrides; the bridge concatenates the run texts into the node's characters and
// applies each run's style/fills over its slice via Figma's setRange* API. Omitted style fields inherit
// the node-level textStyle (the base), so a run only carries what it changes. `textAlign` is deliberately
// unused per-run — horizontal alignment is a paragraph (node) property in Figma, not per-range. ----
export interface WriteTextRun {
  text: string;
  style?: WriteTextStyle;
  fills?: WritePaintStack;
  // URL hyperlink over this span (author `[text](url)` markdown, or a run delta's `hyperlink`).
  // Applied via setRangeHyperlink({ type: "URL" }); NODE links are a read-only artifact with no
  // authored form, so only the URL string is carried here.
  hyperlink?: string;
}

/** The characters a TEXT node holds once its runs land: the bridge writes exactly this, and a bound layer's projected value reads it. */
export function textOfRuns(runs: readonly WriteTextRun[]): string {
  return runs.map((run) => run.text).join("");
}

// ---- Layout currency. Alignment and sizing are stored as terse INTENT, not plugin enums: which plugin
// axis a `justifyContent`/`alignItems`/`fill`/`hug` maps to depends on the frame's direction and
// parent/child context, so the bridge resolves it. One terse→plugin map lives there; the IR stays
// plugin-agnostic. The field names mirror CSS (justifyContent/alignItems), but the VALUES stay terse
// render intent — the CSS-total value spellings (flex-start/space-between) are an LLM-edge concern the
// sugar boundary (compile-*.ts) maps in, never pushed through the render layer. ----
export type Justify = "start" | "center" | "end" | "between";
export type Align = "start" | "center" | "end" | "stretch" | "baseline";
export type Sizing = "fixed" | "fill" | "hug";
export interface Edges<T = number> { top: T; right: T; bottom: T; left: T }
// Corner radii in Figma's own corner order (its four per-corner properties), which is also CSS's
// 4-value border-radius order. A uniform radius is four equal values, never a separate shape — one
// case for the bridge to apply and one for a round-trip to compare.
export interface CornerRadii<T = number> { topLeft: T; topRight: T; bottomRight: T; bottomLeft: T }

// ---- Constraint override (author `constraints`). Directional per axis so the axis is unambiguous at the boundary
// (x names an edge on the horizontal axis, y on the vertical); the bridge maps each to Figma's per-axis
// constraint enum. Governs how a positioned child reflows when its parent resizes — a free-form parent's
// children and an absolute child of any parent; inert on an in-flow auto-layout child. ----
// "none" is edit's per-axis clearing word: it restores MIN (Figma's default, pinned to the near
// edge) — the auto-derived constraint create chose isn't stored anywhere live, so the default is
// the stated inverse, not a recovered intent.
export type ConstraintX = WordValue<"constraintX">;
export type ConstraintY = WordValue<"constraintY">;

// ---- Blend mode (node `mixBlendMode`, image and bound-solid paint `blendMode`): the Figma enum a CSS
// mix-blend-mode keyword maps to. PASS_THROUGH (frame-grouping only) has no keyword, so it is absent. ----
export type WriteBlendMode = FigmaBlendModeName;

export interface WriteLayout {
  bounds?: Partial<Record<"minWidth" | "maxWidth" | "minHeight" | "maxHeight", Bindable | "none">>;
  mode?: "none" | "row" | "column" | "grid";
  gridTemplateColumns?: import("./grid-tracks.js").GridTrack[];
  gridTemplateRows?: import("./grid-tracks.js").GridTrack[];
  gridColumn?: { anchor?: number; span: number };
  gridRow?: { anchor?: number; span: number };
  // "stretch" is an ALIAS that never survives childLayout — it is rewritten to sizing.horizontal
  // "fill" (layout-mode normalizeChildLayoutAliases) before any applier sees the bag.
  justifySelf?: "MIN" | "CENTER" | "MAX" | "AUTO" | "stretch";
  alignSelf?: "center" | "stretch" | "start" | "end" | "auto";
  zIndex?: number;
  justifyContent?: Justify; // primary-axis distribution (author `layout.justifyContent`)
  alignItems?: Align;       // counter-axis alignment (author `layout.alignItems`)
  gap?: Bindable | { row: Bindable; column: Bindable };
  wrap?: boolean;
  padding?: Edges<Bindable>;
  sizing?: { horizontal?: Sizing; vertical?: Sizing };
  // A bound size sizes "fixed" and carries its variable here; the bind lands the number.
  dimensions?: { width?: Bindable; height?: Bindable };
  // Width ÷ height, held by Figma's proportion lock once every size has landed (bridge
  // settleAspectRatio); "none" unlocks.
  aspectRatio?: number | "none";
  // Percent INTENT — a `width`/`height`/`left`/`top` written as "N%" (0–100), resolved to pixels
  // against the parent's *realized* axis size in a post-walk pass (bridge.settleApplySpan): the node is
  // built at a provisional size first, then resized once the whole tree is assembled and every parent's
  // fill/hug size is readable off the canvas — the parent size isn't known at construction, and reading it
  // at walk time would predate the fill/hug pin. A percent SIZE also sets sizing.horizontal/vertical =
  // "fixed" (post-resolution it IS a fixed px); percent POSITION rides on the existing `position:"absolute"`.
  // Absent unless the author wrote a percent.
  percentSize?: { width?: number; height?: number };
  percentPos?: { x?: number; y?: number };
  // Explicit Figma-constraint override for a positioned child — how it responds when the parent resizes.
  // Overrides the constraint the bridge auto-derives from the child's size/position intent (fill→STRETCH,
  // "N%"→SCALE, percent position→CENTER, else pinned to the near edge). Absent unless the author wrote
  // `constraints`. Honored for a free-form parent's child and an absolute child; inert on an in-flow auto-layout
  // child (which reflows via fill/hug instead).
  constraints?: { x?: ConstraintX; y?: ConstraintY };
  // "absolute" is the out-of-flow flag: the author's own `position: "absolute"`, or implied by a
  // `left`/`top`. "none" is edit's return-to-flow word: the node rejoins its auto-layout parent's flow
  // (layoutPositioning AUTO). Create only ever sets "absolute".
  position?: "absolute" | "none";
  // Offset from the parent's top-left corner — the author's `left`/`top`, the read shape's words.
  // Presence-preserving per axis: an axis the author didn't name (or spelled as "N%" — see percentPos)
  // is absent, and the bridge leaves/reads the live coordinate.
  left?: number;
  top?: number;
}

// Where a VECTOR's art comes from. The two forms are NOT interchangeable spellings of one thing —
// they answer different questions, and the union keeps that in the type rather than in a
// "exactly one of three fields" convention every consumer has to re-check:
//   • `path` — bare geometry. The node's box IS the paths' bounding box; `scale` is the only word
//              that changes it (uniform by construction). One real VECTOR, so the shared appearance
//              props (fill/stroke/…) land on it directly, like any primitive.
//   • `svg`  — a CANVAS of art. figma.createNodeFromSvg parses the markup into a FRAME of vectors,
//              so a VECTOR-typed spec can render a FrameNode and the handle reports that real type.
//              Sizing words apply to the canvas; fills/strokes repaint the vectors INSIDE it.
// Both arms are normalized at compile time (path data is already Figma's absolute M/L/C/Q/Z subset
// by the time it reaches the bridge), so the render side never re-parses author input.
export type WriteVectorSource = PathVectorSource | { kind: "svg"; markup: string };
/** The path arm, which an edit of a live path also carries: with no `scale` there, the vector keeps its box. */
export type PathVectorSource = { kind: "path"; paths: Readonly<NonNullable<SimplifiedNode["vectorPaths"]>>; scale?: number };

/**
 * One export preset in Figma's own shape. Only a raster carries a constraint; the platform options
 * (contentsOnly, useAbsoluteBounds, colorProfile, svg*) are never written, so Figma's defaults hold.
 */
export interface WriteExportSetting {
  format: "JPG" | "PNG" | "SVG" | "PDF";
  constraint?: { type: "SCALE" | "WIDTH" | "HEIGHT"; value: number };
  suffix: string;
}

// A WriteNode's props without the `type` discriminant — the shape edit's partial delta compiles to
// (a delta nudges an existing node, so it never carries a createable type), and what the prop
// appliers/walkers consume (they read fields, never dispatch on type).
export interface WriteProps {
  annotations?: WriteAnnotation[];
  variableModes?: VariableModeRef[];
  name?: string;
  // Our pluginData('flcm/key') identity — the one field write ADDS over read. Optional in v1
  // (reconcile deferred): key the nodes you'll address, leave the rest anonymous.
  key?: string;
  text?: string;
  // Vector content, as ONE value rather than a set of optional fields where exactly one may be set —
  // the two authoring forms are different domains, not variants of each other (WriteVectorSource).
  vector?: WriteVectorSource;
  // Styled spans for a TEXT node. Mutually exclusive with a bare `text` string at the author boundary;
  // when present the bridge builds `characters` from the runs and `textStyle` is the base the runs layer
  // over. Absent for the plain-string form.
  runs?: WriteTextRun[];
  textStyle?: WriteTextStyle;
  // TEXT only: clamp the node to at most N lines, truncating with an ending ellipsis (textTruncation:
  // "ENDING" + maxLines:N in the bridge). The author boundary (TEXT) rejects it on a width-hugging
  // text — truncation needs a bounded width to wrap against — so a value here always has a wrap to bite.
  // "none" is edit's removal spelling: truncation DISABLED, maxLines null (create never compiles it).
  maxLines?: number | "none";
  fills?: WritePaintStack;
  strokes?: WritePaintStack;
  // A number is one weight for every side; Edges only when sides differ, and only on a type with
  // per-side weights (the compiler's gate) — the bridge writes strokeTop/Right/Bottom/LeftWeight.
  strokeWeight?: Bindable | Edges<Bindable>;
  strokeAlign?: "INSIDE" | "OUTSIDE" | "CENTER";
  effects?: WriteEffect[];
  // A style IS the slot's word (`fill: { style }`), so a styled slot carries no literal stack beside it.
  // The appliers land the style's own values in the sealed span; the link itself is queued for the lock.
  styles?: WriteStyles;
  opacity?: Bindable;
  blendMode?: WriteBlendMode; // author `blend` (CSS mix-blend-mode → Figma BlendMode); applied in buildNode (shared: every node has one)
  borderRadius?: CornerRadii<Bindable>;
  clip?: boolean;     // clipsContent
  // overflowDirection, per axis: an axis left out keeps the live node's, so the bridge merges.
  scrolls?: ScrollAxes;
  rotation?: number;  // degrees (write-add; read does not surface it)
  // On every SceneNode, like blendMode — part of the shared vocabulary edit allows even on node
  // types flcm can't create (GROUP/INSTANCE/…). The read side never surfaces either: find/get
  // cover the RENDERED document, so a hidden node is invisible to reads by design.
  visible?: boolean;
  locked?: boolean;
  exportSettings?: WriteExportSetting[];
  layout?: WriteLayout;
  children?: WriteChild[];
  // INSTANCE only — the three component words, carried RAW rather than compiled. A component
  // reference and a property value can only be resolved against the live document (which
  // definition owns the property, what the variant axes are, which node a swap target names),
  // and an override delta compiles against the TYPE of the sublayer it targets — none of which
  // a document-blind compiler can see. The compiler validates their SHAPE (an object, known delta
  // words); render's gate resolves and compiles them (instance.ts) before any write.
  exposed?: boolean;
  component?: Target;
  componentProperties?: Record<string, ComponentPropertyInput>;
  overrides?: Record<string, OverrideDeltaInput>;
  // Slot content by the slot's property name, compiled at construction; which path each name
  // reaches is the resolved variant's fact, so the gate folds them into `overrides` (instance.ts).
  slots?: Record<string, WriteChild[]>;
  // The BINDING half of the component words, kept raw for the same reason: which property a name
  // reaches is decided by the flcm.component call that declares them, not by the compiler. The
  // compiler judges the bag's SHAPE and which fields ITS node type can bind; the verb's prepare
  // resolves each name against that call's `propertyDefinitions`. Any other verb refuses a tree
  // carrying one (flcm.assertNoComponentPropertyBindings) — a binding with no declaring call is a
  // name pointing at nothing.
  componentPropertyReferences?: ComponentPropertyBinding;
}

// Which component property drives which of a node's fields — the read shape's own word, and its
// own field spellings (`text`, not Figma's wire key `characters`). Each value is a property NAME
// declared in the same flcm.component call. Per-node legality is the compiler's (`text` only on
// TEXT, `componentId` only on INSTANCE, `slot` only on FRAME, `visible` anywhere).
export interface ComponentPropertyBinding {
  visible?: string;
  text?: string;
  componentId?: string;
  slot?: string;
}

// One property an flcm.component call declares, in the read's own lowercase words. It carries no
// default: a property's default IS its bound layer's content (its text, its visibility, its
// instance's component), so every property is bound in the same call and read off that layer.
interface ComponentPropertyDefinitionInput {
  type: "boolean" | "text" | "instance_swap" | "slot";
}

export type ComponentPropertyDefinitions = Record<string, ComponentPropertyDefinitionInput>;

// One `propertyDefinitions` entry as an EDIT names it, keyed by the property's CURRENT name. Three
// shapes in one: a name the component doesn't have yet ADDS (create's own rules — bound by another
// entry of the same editMany), a name it has RENAMES (`name`), and `null` DELETES. `name` is the one
// word here with no read spelling: a read reports a property's name as the key, so renaming needs a
// word of its own. `type` may restate what a read reports, as a no-op. On a set's axis,
// `variantOptions` renames values, matched by name (component-edit.ts planVariantValueRenames).
export interface ComponentPropertyDefinitionEdit {
  type?: "boolean" | "text" | "instance_swap" | "slot" | "variant";
  variantOptions?: string[];
  name?: string;
}

export type ComponentPropertyDefinitionEdits = Record<string, ComponentPropertyDefinitionEdit | null>;

// The binding bag under EDIT: the same fields, plus `null` per field to UNBIND it — the field stops
// tracking the property and keeps whatever value it has. (At create there is nothing to unbind, so
// ComponentPropertyBinding above carries no null.)
export interface ComponentPropertyBindingEdit {
  visible?: string | null;
  text?: string | null;
  componentId?: string | null;
  slot?: string | null;
}

// The COMPONENT-side words an EDIT delta may carry, kept RAW for the same reason the INSTANCE words
// are: which definition a bare property name reaches, which component owns a sublayer's binding, and
// what an instance-swap default resolves to are all live-document facts. Split off the compiled patch
// by edit's stage 2 and resolved by the verb's prepare (component-edit.ts). `description` /
// `propertyDefinitions` reach a COMPONENT or COMPONENT_SET; `componentPropertyReferences` reaches any
// sublayer of one.
export interface ComponentEditWords {
  description?: string;
  propertyDefinitions?: ComponentPropertyDefinitionEdits;
  componentPropertyReferences?: ComponentPropertyBindingEdit;
}

// One member of an flcm.variants call: the standalone COMPONENT, and which member of the set it IS
// in the set's axes. One entry shape — the axes are what a set is made of, so there is no
// bare-component form to guess a name from.
export interface VariantEntryInput { component: Target; variant: Record<string, string> }
// `variant` names only the axes the copy changes; the rest are its `from`'s.
export interface VariantAddEntryInput { from: Target; variant: Record<string, string> }

// A component property value as authored: the read shape's own scalar (`Record<name, boolean |
// string>`), plus a Target for an instance-swap property — the read reports a swap value as the
// component's node id, and a handle from `find` names the same thing.
export type ComponentPropertyInput = boolean | string | Handle | SlimHandle;

// One sublayer's override delta as authored — the read's `overrides` entry (a partial node whose
// fields may be `null`) or an edit delta in the same words. Typed open here because the words a
// sublayer takes depend on ITS type, judged when the component resolves.
export type OverrideDeltaInput = Record<string, unknown>;

// The INSTANCE words an EDIT delta may carry, kept raw for exactly the reason WriteProps keeps them
// raw: which component a target names, which definition owns a property, and which sublayer a path
// reaches are all live-document facts. Split out of the compiled patch by edit's stage 2; the verb
// resolves their targets in prepare and plans them in its gate (instance.planInstanceEdit).
// componentId selects the destination component for a live instance swap.
export interface InstanceEditWords {
  exposed?: boolean;
  componentId?: Target;
  componentProperties?: Record<string, ComponentPropertyInput>;
  overrides?: Record<string, OverrideDeltaInput>;
  slots?: Record<string, WriteChild[]>;
}

/** A node this call builds: its compiled words. */
export type BuiltNode = WriteProps & {
  type: WriteType;
  liveId?: never;
  ignoredSize?: { width?: unknown; height?: unknown; aspectRatio?: unknown };
  source?: NodeSpec;
  sourcePath?: string;
};

/**
 * A live node an authored tree names by id — what the author wrote about it, and nothing else. It
 * is never resolved in place: its live type, compiled delta and projected values are the loaded
 * live tree's (live-tree.ts), so one value never mixes authored and document facts.
 */
export interface LiveRef {
  readonly liveId: string;
  readonly authoring: Readonly<Record<string, unknown>>;
  readonly children?: readonly WriteNode[];
  readonly source: NodeSpec;
  readonly sourcePath: string;
}

export type WriteNode = BuiltNode | LiveRef;

// Compiled children are private IR nodes; author input is validated before the walk.
export type WriteChild = WriteNode;

// A node's stable identity — the fields every returned reference shares, pulled out of the live node by
// identity.identityOf so render's Handle and the read verbs' SlimHandle can't drift on how they read
// name/key/text. `key` is our pluginData flcm/key (only on nodes stamped with one); `text` is present for
// TEXT nodes.
export interface Identity { warnings?: WarningRecord[]; id: string; type: string; name: string; key?: string; text?: string }

// Edit and clone return measured handles. Tree verbs return authored data with ids.
export interface Handle extends Identity {
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;

  // MEASURED px, always. render() just laid the tree out, so the settled number is ground truth and the
  // whole reason to look: a 35%-wide bar's real width, a hugged frame's real height. Always a number so the
  // obvious reach — `bar.width + 8` — is always right; the sizing RULE behind it lives in `intent`, where it
  // can't be mistaken for a measurement.
  width: number;
  height: number;
  // The sizing rule on an axis the LAYOUT owns, so an agent can tell a measurement it may reuse from one it
  // would be freezing: a "fill"/"hug" axis re-measures whenever its parent or content changes, and pinning
  // this number is how a responsive design becomes a fixed one. Absent on an axis that is plainly fixed —
  // there the measurement IS the intent, and a second field would only cost context.
  //
  // The words are the read side's own (core SimplifiedDimension), taken from the same mapper `find` uses
  // (core convertSizing), so `render`'s intent and `find`'s width/height can't disagree. Numbers are
  // excluded: a number is what `width` above already carries.
  intent?: { width?: Extract<SimplifiedDimension, "fill" | "hug">; height?: Extract<SimplifiedDimension, "fill" | "hug"> };
  position?: "absolute";
  left?: number;
  top?: number;
}

// A SlimHandle is what the locate verbs (find/findOne/selection) return: the identity core plus a cheap
// layout world-model, so an agent gets the lay of the land (containers, sizing intent, out-of-flow
// positioning) without paying for a full `get`. It is a SPARSE PROJECTION of the same canonical read shape
// `get` emits (Invariant 1) — every field's name and leaf format is the core's own: width/height are the
// vocabulary's SimplifiedDimension (a px number ONLY on an authored-fixed axis; "fill"/"hug"
// carry intent, never a misleading computed px), layout carries just the container mode, and
// position/left/top mirror NodeGeometry, emitted only when the node is out of its parent's auto-layout flow.
// Same geometry spelling as the write-side Handle, on the same emission rules. Where they part is the SHAPE
// of a size: slim folds intent and px into one field (a hugging axis reports "hug" and no number, because a
// computed px would mislead a codegen consumer into pinning it), while a Handle splits them — always a
// measured number in width/height, the rule beside it in `intent`. A render just measured what it built, so
// it can hand over both; a locate has only the design's own intent to report (see Handle above).
export interface SlimHandle extends Identity {
  visible?: false;
  // The same words `get` emits, so a bound size reads as its `{ variable }` here too.
  minWidth?: SimplifiedNode["minWidth"];
  maxWidth?: SimplifiedNode["maxWidth"];
  minHeight?: SimplifiedNode["minHeight"];
  maxHeight?: SimplifiedNode["maxHeight"];

  annotations?: SimplifiedNode["annotations"];
  /** Unresolved comment threads pointing at this node; read them with get_figma_comments. */
  comments?: number;
  artboard?: SimplifiedNode["artboard"];
  width?: SimplifiedNode["width"];
  height?: SimplifiedNode["height"];
  layout?: { mode: SimplifiedLayout["mode"] };
  position?: "absolute";
  left?: number;
  top?: number;
  childCount?: number;
}

// What `get` hands back. An ENVELOPE rather than a bare node because `components` is keyed by
// component id and is RESPONSE data, not node data: a component's children are the same bytes for
// every instance of it, so they are emitted here once and each INSTANCE carries only its
// `overrides` diff. Absent when the subtree touched no component. This is the shape REST already
// serves, so the two read edges stay one vocabulary.
// A read node as `get` returns it. The brand exists only in the type: it is what lets a spec carry the
// read's own words (NodeSpec's read arm) without reopening that arm to a hand-written literal — the
// prelude judges those words at runtime, so a type that admitted any SimplifiedNode-shaped literal
// would let `{ type: "LINE", height: 10 }` type-check.
declare const READ_NODE: unique symbol;
export type ReadNode = Omit<SimplifiedNode, "children"> & { readonly [READ_NODE]: true; children?: ReadNode[] };
// `depth`: how many levels of children to keep below the target, counted as get_figma_data counts its
// depth. Each node cut there carries `elided.depth: { children, descendants }`, in the sandbox as on the wire.
export interface GetOptions { depth?: number }
// `note` is core's ARTBOARD_READ_NOTE, present only when the read holds an artboard.
export interface GetResult { node: ReadNode; components?: Record<string, SimplifiedComponentEntry>; note?: string }

// `remove` can't hand back a handle for a node that no longer exists, so it names the id it
// deleted — enough for the agent to scrub any handle it was still holding.
// absentId: the id or handle named no live node, so nothing was removed (the node was already gone).
export type RemoveResult = { removedId: string; from?: Handle } | { absentId: string };

// A page, named the two ways anything addresses one. NOT a Handle: a page is not a SceneNode, has no
// geometry, and can't be a placement parent — verbs without one act on the session's WORKING page,
// which is what the page verbs point.
export interface PageSummary { id: string; name: string }

// What every page verb answers with: the file, the working page (null once it was deleted), the page
// the person is viewing when it is another one, and what else is in the document.
export interface PageInfo { fileName: string; page: PageSummary | null; viewing?: PageSummary; pages: PageSummary[] }

// What page.new answers with. `page`, the working page, is unchanged by the call; `note` says so in
// prose, because an agent skimming the fields could read `created` as where it now is.
export interface PageCreated { created: PageSummary; page: PageSummary | null; note: string }

// flcm.screenshot's options and answer. The PNG itself travels beside the reply, never in it: `screenshot`
// is its place among the run's images, 1-based. `scale` and `note` appear only when the capture was
// scaled down to fit the longest side a screenshot may have.
export interface ScreenshotOptions { scale?: number; context?: boolean; margin?: number }
export interface ScreenshotTaken {
  screenshot: number;
  node: { type: string; name: string; id: string };
  width: number;
  height: number;
  scale?: number;
  note?: string;
}

// flcm.designTokens — the tokens a write can bind. Each entry's `reference` is the exact value a read
// emits for a prop bound to that token, so it pastes into a write as-is. Values use the read's
// spellings: hex/rgba colors, rounded numbers, and an alias as the reference to the variable it points at.
export type DesignTokenVariableValue = string | number | boolean | VariableReference;
export interface DesignTokenVariable {
  reference: VariableReference;
  /** By name; also what defineDesignTokens creates the variable in. */
  collection: string;
  /** The enabled library it comes from; absent for a local variable or one from a library Figma doesn't name. */
  library?: string;
  type: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
  /** By mode name, in the collection's mode order. */
  values: Record<string, DesignTokenVariableValue>;
  /** Omitted when the variable may be used everywhere (Figma's ALL_SCOPES). */
  scopes?: string[];
  /** Its name per code platform, as Figma's Dev Mode shows it; omitted when none is set. */
  codeSyntax?: DesignTokenCodeSyntax;
  /** Omitted when empty. */
  description?: string;
  /** Present (true) when the variable comes from a library rather than this file. */
  remote?: true;
}
export type DesignTokenCodeSyntax = { WEB?: string; ANDROID?: string; iOS?: string };
/** A local variable collection and its modes, in Figma's order; the first is its default mode. */
export interface DesignTokenCollection { name: string; modes: string[] }
export interface DesignTokenStyle {
  reference: StyleReference;
  type: "PAINT" | "EFFECT" | "TEXT";
  /** Absent for a style with nothing visible in it (an empty or all-hidden paint or effect stack). */
  value?: SimplifiedFill | SimplifiedFill[] | SimplifiedEffects | SimplifiedTextStyle;
  /** Omitted when empty. */
  description?: string;
  remote?: true;
}
/** One collection of an enabled library, counted rather than listed: loading it imports every variable. */
interface DesignTokenLibraryCollection { name: string; variables: number }
export interface DesignTokenLibrary { name: string; collections: DesignTokenLibraryCollection[] }
/**
 * Library tokens something in the file is bound to, counted. `library` is named only for a collection
 * of an enabled library: Figma tells a plugin nothing else about where a remote token came from.
 */
export interface DesignTokenUsedCollection { name: string; library?: string; variables: number }
interface DesignTokenUsedStyles { type: DesignTokenStyle["type"]; styles: number }
export interface DesignTokensUsed { collections: DesignTokenUsedCollection[]; styles: DesignTokenUsedStyles[] }
/** The default listing: the file's own tokens in full; used library tokens and enabled libraries counted. */
export interface DesignTokens {
  /** Every local collection, empty ones included. */
  collections: DesignTokenCollection[];
  variables: DesignTokenVariable[];
  styles: DesignTokenStyle[];
  used: DesignTokensUsed;
  libraries: DesignTokenLibrary[];
}
/** Which enabled-library variables to load: one library, narrowed to a collection or a type if given. */
// ---- flcm.defineDesignTokens: the listing's own entries, each optional field left as it is when
// omitted, plus the words that rename or remove. ----
export interface DesignTokenCollectionDefinition {
  name: string;
  /** Modes it must have; ones it lacks are added. A new collection's first mode is the first listed. */
  modes?: string[];
  rename?: string;
  /** { oldName: newName }. */
  renameModes?: Record<string, string>;
  /** Never the default (first) mode, which Figma can't remove. */
  removeModes?: string[];
}
export interface DesignTokenVariableDefinition {
  reference: VariableReference;
  /** The collection it is in, or is created in; may instead ride on the reference. */
  collection?: string;
  /** Required to create one. */
  type?: DesignTokenVariable["type"];
  /** By mode name, or one value for every mode. Creating needs every mode. */
  values?: DesignTokenVariableValue | Record<string, DesignTokenVariableValue>;
  /** Replaces the whole set. */
  scopes?: string[];
  /** Replaces the whole set: a platform left out is cleared. */
  codeSyntax?: DesignTokenCodeSyntax;
  description?: string;
  rename?: string;
  library?: string;
  /** A library entry, skipped: Figma never edits a library's tokens from a file that uses them. */
  remote?: true;
}
export interface DesignTokenStyleDefinition {
  reference: StyleReference;
  /** Required to create one, and picks between same-named styles of different types. */
  type?: DesignTokenStyle["type"];
  /** A fill (PAINT), effects (EFFECT) or textStyle words (TEXT), as a node takes them. Required to create one. */
  value?: unknown;
  description?: string;
  rename?: string;
  remote?: true;
}
export type DesignTokenRemoval = VariableReference | StyleReference | { collection: string };
export interface DesignTokenDefinition {
  collections?: DesignTokenCollectionDefinition[];
  variables?: DesignTokenVariableDefinition[];
  styles?: DesignTokenStyleDefinition[];
  remove?: DesignTokenRemoval[];
  /** A listing's counts, accepted so a whole listing pastes in, and ignored. */
  used?: unknown;
  libraries?: unknown;
}
export type RemovedDesignToken = { variable: { name: string; collection: string } } | { style: string } | { collection: string };
/** What the call left: each token it named as designTokens() now lists it, and what it removed. */
export interface DefinedDesignTokens {
  collections: DesignTokenCollection[];
  variables: DesignTokenVariable[];
  styles: DesignTokenStyle[];
  removed: RemovedDesignToken[];
}

export interface DesignTokenLibraryQuery { library: string; collection?: string; type?: DesignTokenVariable["type"] }
/** Which used library tokens to load: all of them, or one collection's variables, or one variable or style type. */
export interface DesignTokenUsedQuery { used: true; collection?: string; type?: DesignTokenVariable["type"] | DesignTokenStyle["type"] }
export interface LibraryDesignTokens { variables: DesignTokenVariable[] }
export interface UsedDesignTokens { variables: DesignTokenVariable[]; styles: DesignTokenStyle[] }

// A locate query: the declarative facets find/findOne match, AND-combined. `type` and `key` are exact;
// `name` is a case-insensitive substring (layer names are fuzzy — findOne's cardinality guard catches an
// over-broad match). `within` scopes the scan to a subtree (target-by-shape, default: the working page).
export interface FindQuery { type?: string; name?: string | RegExp; key?: string; within?: Target; hasAnnotations?: boolean }

// find's optional second arg: a caller closure over a candidate's FULL EXPANDED read shape — the same
// SimplifiedNode `get` returns, with values inline (Invariant 3), so `n.fill` is a value (a hex like
// "#FFFFFF") and never a "fill_…" styles ref. It runs in-sandbox; the query pre-filter narrows what reaches
// it, and only candidates the core actually materialized are passed (a dropped/collapsed node never is).
// Returns anything truthy, or a Promise of it (find awaits each verdict, so an async predicate can call flcm).
export type ReadPredicate = (node: SimplifiedNode) => unknown;

// What any target-taking verb (get/find/edit) accepts, resolved by shape (target.ts resolveTarget):
// a bare string (a node id when spelled like one, otherwise an flcm/key), or any handle-shaped object carrying an `id` — a render Handle, a find/selection SlimHandle, a read
// POJO. SlimHandle is named in the union (not just assignable) because it's what the locate verbs
// actually return, and the runtime accepts any `{ id }` regardless.
export type Target = string | { id: string };
