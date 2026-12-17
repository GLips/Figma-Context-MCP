/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import type { WarningRecord } from "./warnings.js";
// schema — the TYPE and DOC of the agent-facing authoring surface. Which words exist, their enum values
// and which groups compose each node type are vocabulary.ts's (zod-free runtime data the sandbox gates
// read); this module gives each word its type and one-line doc, as zod field schemas carrying
// `.describe()` (the note a human/agent reads) and `.meta({ type })` (the displayed type label where the
// real TS type is looser than what we want to show, e.g. a `number | string` documented as `number | "Npx"`).
// Every field table is typed against its vocabulary group with an exact-key check (`fieldsFor`), so a
// word one side has and the other lacks fails to compile.
//
// THREE consumers:
//   1. TYPES — the compilers (compile-nodes.ts, compile-text.ts) infer their Props (`FrameProps`, `TextProps`, …) from these schemas via `z.infer`
//      and imports them as `import type` ONLY. Type-only imports are erased by esbuild, so this module's
//      zod NEVER enters the sandbox bundle (index.mjs fails the preamble build if it does). The
//      compilers stay the sole runtime; this file is type + doc metadata only.
//   2. DOCS — the server walks these schemas at startup to generate the execute_code quick-start and the
//      get_flcm_reference sections. A prop that isn't here can't be documented; a documented prop that's
//      deleted here also vanishes from the Props type, so the compilers stop compiling. Drift is structural,
//      not vigilance.
//   3. SHAPE CHECK — runtime.ts asserts the real verbs `satisfies Flcm`, so the typed public surface below
//      can't drift from the functions it describes; the compile-checked example files author against it.
//
// This module imports zod (runtime, server-side) but only `import type` from ir.js (the figma-free type
// hub) — never from css/paint/effects/bridge, which speak figma.* / plugin-typings and would poison a
// server-side typecheck. It is validation-free by design: author input is validated by the sandbox
// parsers (css.ts) at runtime, so the leaf schemas here exist for their TYPE and DOC, not to re-validate.

import { z } from "zod";
import { INPUT_ALIASES } from "./input-aliases.js";
import {
  WORD_GROUPS, NESTED_WORDS, WORD_VALUES, TYPE_WORD_GROUPS, SVG_WORD_GROUPS, BINDABLE_FIELDS,
  type WordGroup, type NestedWord, type EditWord,
} from "./vocabulary.js";
export { INPUT_ALIASES };
import type {
  FillInput, WriteImageUrl, WriteVideoUrl, Handle,
  ConstraintX, ConstraintY, Target, SlimHandle, FindQuery, ReadPredicate, RemoveResult, GetOptions, GetResult, ReadNode,
  PageInfo, PageCreated, ScreenshotOptions, ScreenshotTaken, ComponentPropertyInput, OverrideDeltaInput, ComponentPropertyDefinitions, VariantEntryInput, VariantAddEntryInput,
  ComponentPropertyDefinitionEdits, ComponentPropertyBindingEdit,
  VariableInput, StyleInput, TokenIdentityInput, DesignTokens, DesignTokenLibraryQuery, LibraryDesignTokens, DesignTokenUsedQuery, UsedDesignTokens, DesignTokenDefinition, DefinedDesignTokens,
} from "./ir.js";
// The read verbs return the canonical read shape the shared simplify core emits. Relative (not ~/) so the
// root toolchain, which imports this module for docs generation, resolves it without the plugin's paths.
import type { CssEffectsInput, PrototypeFlow, SimplifiedNode } from "@framelink/core";
import { CSS_FONT_WEIGHT_NAMES } from "@framelink/core";

// ---- Author leaf-input types the schema references but can't structurally model in zod (they're loose
// on purpose, or reference the typed currency). `z.custom<T>()` infers exactly T with no runtime check —
// perfect here, since these are never validated by zod, only inferred and documented. ----
type LengthInput = number | string; // a number or "Npx"
// A length a variable may stand in for: the read emits `{ variable: "name" }` (or `{ variable: { name, collection?, id? } }`) in a bound word's place.
type BindableLength = LengthInput | VariableInput;
export type PadInput =
  | number
  | string // the CSS box shorthand, in read's spelling: "12px" | "12px 16px" | "8px 8px 0px 0px"
  | VariableInput
  | { [K in NestedWord<"pad">]?: BindableLength };
type GapInput = number | string | VariableInput | { [K in NestedWord<"gap">]: BindableLength };
type SidesInput = { [K in NestedWord<"sides">]: BindableLength };
type CornersInput = { [K in NestedWord<"corners">]: BindableLength };

// The `effects` prop takes the bag a read prints (core's CssEffectsInput: CSS text, plus the
// beyond-CSS objects with every field optional), or "none", the surface-wide removal word.
export type EffectsInput = CssEffectsInput | "none";

// ---- fieldsFor(words)(fields) — a field table holding exactly the vocabulary's words: a missing word
// fails the `Record`, an extra one (spread in or written) fails the `never`. ----
function fieldsFor<W extends readonly string[]>(_words: W) {
  return <F extends { [K in W[number]]: z.ZodType }>(fields: F & { [K in Exclude<keyof F, W[number]>]: never }): F => fields;
}

// ---- prop() — one optional field carrying its note (.describe) and, when the shown type should differ
// from the inferred one, a display label (.meta.type). The generator reads .description + .meta().type. ----
function prop<T extends z.ZodType>(schema: T, note: string, type?: string) {
  const described = schema.optional().describe(note);
  return type ? described.meta({ type }) : described;
}

// Input conveniences remain typed, but only canonical words belong in prop tables.
// Their documentation is generated once from INPUT_ALIASES.
function inputAlias<T extends z.ZodType>(schema: T) {
  return schema.optional().meta({ inputOnly: true });
}

// A paint slot. Every one of them takes a STACK as well as a single paint — an array, top first, the
// same order a read returns — so the note here only has to say what the slot paints.
// A paint leaf may be a color variable ({ variable }); a node's own fill/stroke may instead be a whole
// paint style ({ style }), which the slot-level label adds.
const color = (note: string, type = "paint | paint[]") => prop(z.custom<FillInput>(), note, type);
const metric = (note: string) => prop(z.union([z.number(), z.string()]), note, 'number | "Npx"');
const variable = z.custom<VariableInput>();
const bindableMetric = (note: string) => prop(z.union([z.number(), z.string(), variable]), note, 'number | "Npx" | { variable }');
const degrees = (note: string) => prop(z.number(), note, "number (deg)");

// ---- Field groups. Each verb schema is composed from these by spread, so a field is authored once and
// reused across every verb it appears on. The reference tables render these same groups. ----

const ANNOTATION_FIELDS = fieldsFor(WORD_GROUPS.annotation)({
  annotations: prop(z.array(z.object(fieldsFor(NESTED_WORDS.annotationEntry)({
    text: z.string().optional(),
    category: z.string().trim().min(1).optional(),
    properties: z.array(z.string()).optional(),
  }))), "Native annotations. Omitted leaves annotations untouched; a supplied array replaces the whole collection; [] clears every one.", "{ text?: string; category?: string; properties?: string[] }[]"),
});

const SHARED_FIELDS = fieldsFor(WORD_GROUPS.shared)({
  name: prop(z.string(), "Layer name."),
  key: prop(z.string(), "Persistent metadata for find/findOne. Unique within one authored tree, and never spelled like a node id (12:34); id alone decides live identity."),
  opacity: prop(z.union([z.number(), variable]), "", "number (0–1) | { variable }"),
  mixBlendMode: prop(
    z.string(),
    "",
    '"normal" | "multiply" | "screen" | "overlay" | "soft-light" | … (CSS mix-blend-mode)',
  ),
  visible: prop(z.boolean(), "get and find still return hidden nodes, with their annotations."),
  locked: prop(z.boolean(), "Locks against pointer edits in Figma's UI; flcm.edit still writes to it."),
  exportSettings: prop(
    z.array(z.object(fieldsFor(NESTED_WORDS.exportSetting)({
      format: z.enum(WORD_VALUES.exportFormat),
      scale: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      suffix: z.string().optional(),
    }))),
    "The export presets in Figma's Export panel, in its order. A jpg or png takes at most one size: `scale` (default 1), or a `width` or `height` in px; an svg or pdf takes none. `suffix` is added to the file name. A supplied array replaces every preset, and [] clears them; Figma's other export options keep their defaults. A read prints them the same way, leaving out 1× and an empty suffix.",
    '{ format: "jpg" | "png" | "svg" | "pdf"; scale?: number; width?: number; height?: number; suffix?: string }[]',
  ),
});

// Native aliases describe the same authored values; normalization removes them before compilation.
const GRID_CHILD_ALIASES = {
  gridColumnAnchorIndex: inputAlias(z.number()),
  gridRowAnchorIndex: inputAlias(z.number()),
  gridColumnSpan: inputAlias(z.number()),
  gridRowSpan: inputAlias(z.number()),
  gridChildHorizontalAlign: inputAlias(z.enum(["AUTO", "MIN", "CENTER", "MAX"])),
  gridChildVerticalAlign: inputAlias(z.enum(["AUTO", "MIN", "CENTER", "MAX"])),
};
const NATIVE_GRID_TRACK = z.union([
  z.object({ type: z.literal("HUG"), value: z.number().optional() }),
  z.object({ type: z.literal("FLEX"), value: z.number().optional() }),
  z.object({ type: z.literal("FIXED"), value: z.number() }),
]);
const GRID_CONTAINER_ALIASES = {
  gridColumnsSizing: inputAlias(z.string()),
  gridRowsSizing: inputAlias(z.string()),
  gridColumnSizes: inputAlias(z.array(NATIVE_GRID_TRACK)),
  gridRowSizes: inputAlias(z.array(NATIVE_GRID_TRACK)),
};

// One read layout bag combines the node's own container settings and its placement in its parent.
// Leaves take only child fields; frame-like types compose both groups. Parent mode decides cell vs flow.
const CHILD_LAYOUT_FIELDS = fieldsFor(WORD_GROUPS.childLayout)({
  ...GRID_CHILD_ALIASES,
  gridColumn: prop(z.string(), 'Only "N", "span N" or "N / span N", 1-based. Omitted, Figma auto-places. A grid child sizes in px, "fill" (the cell) or "hug", never "N%".'),
  gridRow: prop(z.string(), 'As gridColumn. Rows the grid did not name grow to hold the placement.'),
  justifySelf: prop(z.enum(WORD_VALUES.justifySelf), 'Grid children only. "stretch" is rewritten to width: "fill" (Figma has no stretch alignment); "auto" restores Figma\'s.'),
  alignSelf: prop(z.enum(WORD_VALUES.alignSelf), 'In a grid, as justifySelf but vertical ("stretch" → height: "fill"). Flow children take only "stretch" (counter-axis fill): Figma has no other per-child alignment, so set the parent\'s alignItems or wrap the child in a fill-sized frame.'),
  zIndex: prop(z.number(), 'Not stacking order: a grid child\'s sibling index (a non-negative integer). Named indices reserve slots; the rest keep their relative order.'),
});

const CONTAINER_LAYOUT_FIELDS = fieldsFor(WORD_GROUPS.containerLayout)({
  ...GRID_CONTAINER_ALIASES,
  gridTemplateColumns: prop(z.string(), "Tracks are Npx, Nfr, auto or fit-content(100%); repeat() and minmax(0, Nfr) expand to native tracks, which is what reads return. Required to create a grid. Fr tracks divide this frame's own width, so give it a number or \"fill\" in the same call; a hugging width is refused."),
  gridTemplateRows: prop(z.string(), 'Same track syntax. Omitted, rows are implicit hug tracks that grow as children are added; named rows are fixed and stop growing.'),
  mode: prop(z.enum(WORD_VALUES.mode), '"row" and "column" are flex directions, "grid" is CSS grid, "none" (default) is free-form. The other container words need a mode. A new grid needs gridTemplateColumns.'),
  gap: prop(
    z.custom<GapInput>(),
    'Unequal "row-gap column-gap" (or { row, column }) needs grid or wrap. A variable binds a row or column gap, not a grid\'s.',
    'number | "Npx" | "Npx Npx" | { variable } | { row, column }',
  ),
  wrap: prop(z.boolean(), "Rows only."),
  padding: prop(
    z.custom<PadInput>(),
    'Also { x, y } (x = left and right, y = top and bottom) or per-edge; each edge takes a { variable } too.',
    'number | "12px 16px" | { variable } | { x?, y? } | { top?, right?, bottom?, left? }',
  ),
  justifyContent: prop(
    z.enum(WORD_VALUES.justifyContent),
    'Figma has no space-around or space-evenly: use space-between, or gap and padding, never spacer nodes.',
  ),
  alignItems: prop(
    z.enum(WORD_VALUES.alignItems),
    '"baseline" needs a row. "stretch" leaves a fixed cross-axis size alone.',
  ),
});

const LAYOUT_FIELDS = fieldsFor(WORD_GROUPS.layout)({ ...CONTAINER_LAYOUT_FIELDS, ...CHILD_LAYOUT_FIELDS });

// One note for all four bounds: they differ only in axis and direction.
const SIZE_BOUND_NOTE =
  'Positive px. Applies to auto-layout containers and their direct children. "none" clears it. A size the bound clamps still succeeds, with a warning.';

const SIZE_FIELDS = fieldsFor(WORD_GROUPS.size)({
  ...GRID_CHILD_ALIASES,
  layout: prop(z.object(CHILD_LAYOUT_FIELDS), 'Placement under an auto-layout parent: grid cell words, or alignSelf "stretch" in flow.', '{ gridColumn?, gridRow?, justifySelf?, alignSelf?, zIndex? }'),
  minWidth: prop(z.union([z.number(), z.literal("none"), variable]), SIZE_BOUND_NOTE, 'number | "none" | { variable }'),
  maxWidth: prop(z.union([z.number(), z.literal("none"), variable]), SIZE_BOUND_NOTE, 'number | "none" | { variable }'),
  minHeight: prop(z.union([z.number(), z.literal("none"), variable]), SIZE_BOUND_NOTE, 'number | "none" | { variable }'),
  maxHeight: prop(z.union([z.number(), z.literal("none"), variable]), SIZE_BOUND_NOTE, 'number | "none" | { variable }'),

  // A percent ("50%") widens the runtime type to `string`, so `"fill"`/`"hug"` no longer survive as
  // literals in the inferred type — hence an explicit .meta label to keep the doc precise.
  width: prop(
    z.union([z.number(), z.string(), variable]),
    '"N%" is of the parent\'s actual size. The root takes neither "N%" nor "fill" (the page is unbounded); "N%" is also refused on in-flow grid children and on an in-flow child whose parent hugs that axis. Only text and a container with a layout mode can "hug".',
    'number | "Npx" | "N%" | "fill" | "hug" | { variable }',
  ),
  height: prop(
    z.union([z.number(), z.string(), variable]),
    'As width. TEXT hugs its content by default; a fixed or "N%" height needs a width that doesn\'t hug.',
    'number | "Npx" | "N%" | "fill" | "hug" | { variable }',
  ),
  aspectRatio: prop(
    z.union([z.number().positive(), z.literal("none")]),
    'Width ÷ height, locked: one axis keeps its size (a "fill" or "N%" axis, else width) and the other follows, now and as layout resizes the node. A fixed width alone derives the height; both fixed must agree. Not beside "hug", and a TEXT needs a fixed box. "none" unlocks.',
    'number | "none"',
  ),
  // Placement is the read shape's own words: `left`/`top` are the offset in the parent, and naming
  // either lifts the node out of an auto-layout parent's flow (read reports that as `position:
  // "absolute"`). Under a free-form parent they are just the coordinates. `position` on its own lifts
  // without moving, or ("none", edit only) returns the node to the flow.
  left: prop(
    z.union([z.number(), z.string()]),
    'Naming `left` or `top` takes the node out of an auto-layout flow, like position: absolute. On a page root it is the page position, kept even over other content; with neither `left` nor `top`, the root lands clear of what is already on the page.',
    'number | "Npx" | "N%"',
  ),
  top: prop(z.union([z.number(), z.string()]), "As `left`.", 'number | "Npx" | "N%"'),
  position: prop(
    z.enum(WORD_VALUES.position),
    '"absolute" leaves the flow where the node stands. Under edit, "none" returns it to the flow and can\'t sit beside `left`/`top`.',
  ),
  constraints: prop(
    z.custom<{ [K in NestedWord<"constraints">]?: K extends "x" ? ConstraintX : ConstraintY } | "none">(),
    'Figma constraint: how the node follows a parent resize, overriding the automatic one. Applies under a free-form parent or out of flow; stored but inert on an in-flow child. Under edit, "none" restores the default. Never takes a node out of flow.',
    '{ x?, y? } | "none" — x: left/center/right/stretch/scale/none, y: top/center/bottom/stretch/scale/none',
  ),
});

// The placement words alone — what a LINE takes beside its width, and what edit compiles for one.
const PLACEMENT_FIELDS = fieldsFor(WORD_GROUPS.placement)({
  ...GRID_CHILD_ALIASES,
  layout: SIZE_FIELDS.layout,
  left: SIZE_FIELDS.left,
  top: SIZE_FIELDS.top,
  position: SIZE_FIELDS.position,
  constraints: SIZE_FIELDS.constraints,
});

const APPEARANCE_FIELDS = fieldsFor(WORD_GROUPS.appearance)({
  fill: color('A CSS color or gradient string, flcm.image(), a color { variable }, or an array stacked top first (see the values section). A paint { style } takes the whole slot. "none" removes it.', "paint | paint[] | { style }"),
  stroke: color('Border paint, or a stack. A paint { style } takes the whole slot. "none" removes it.', "paint | paint[] | { style }"),
  strokeWidth: prop(
    z.union([z.number(), z.string(), variable, z.custom<SidesInput>()]),
    'Per-side widths (the shorthand, or { top, right, bottom, left } whose sides may be variables) work on frames, rectangles, components and instances only; other types take one value.',
    'number | "Npx" | CSS shorthand | { variable } | { top, right, bottom, left }',
  ),
  strokeAlign: prop(z.enum(WORD_VALUES.strokeAlign), 'Default "inside", like a CSS border.'),
  borderRadius: prop(
    z.union([z.number(), z.string(), variable, z.custom<CornersInput>()]),
    'Frames and rectangles only. Corners are circular, so the elliptical "x / y" form is refused. Per-corner { topLeft, topRight, bottomRight, bottomLeft } takes variables per corner.',
    'number | "Npx" | CSS shorthand | { variable } | { topLeft, topRight, bottomRight, bottomLeft }',
  ),
  effects: prop(z.custom<EffectsInput | StyleInput>(), 'The effects bag a read prints: CSS shadows and blurs, plus the effects CSS has no word for (see Effects in the values section). Or an effect { style }. An effect\'s own fields don\'t bind variables. "none" removes all.', "effects bag | { style }"),
  rotation: degrees("Applied after layout sizing, about the centre: it turns the box, never resizes it."),
});

// An ELLIPSE has no corners, so its appearance vocabulary is the shared one minus `borderRadius` — a
// separate group (not a runtime filter) so the edit gate and the per-type doc list both compose it.
const ELLIPSE_FIELDS = fieldsFor(WORD_GROUPS.ellipse)({
  fill: APPEARANCE_FIELDS.fill,
  stroke: APPEARANCE_FIELDS.stroke,
  strokeWidth: APPEARANCE_FIELDS.strokeWidth,
  strokeAlign: APPEARANCE_FIELDS.strokeAlign,
  effects: APPEARANCE_FIELDS.effects,
  rotation: APPEARANCE_FIELDS.rotation,
});

const FRAME_FIELDS = fieldsFor(WORD_GROUPS.frame)({
  ...GRID_CONTAINER_ALIASES,
  ["clipsContent" satisfies keyof typeof INPUT_ALIASES]: inputAlias(z.boolean()),
  layout: prop(z.object(LAYOUT_FIELDS), 'Container settings plus placement under the parent; both tables follow.', '{ mode?, gridTemplateColumns?, gridTemplateRows?, gap?, wrap?, padding?, justifyContent?, alignItems?, gridColumn?, gridRow?, justifySelf?, alignSelf?, zIndex? }'),
  clip: prop(z.boolean(), "Default false."),
  overflow: prop(
    z.enum(WORD_VALUES.overflow),
    'Whether the frame scrolls (in a prototype) on both axes: "auto" scrolls, "visible" doesn\'t (default). Scrolling never clips: that is `clip`, so "hidden" is refused in favour of `clip: true`. A read prints the shortest form: `overflow` when both axes scroll, else `overflowX` or `overflowY`.',
  ),
  overflowX: prop(z.enum(WORD_VALUES.overflow), "As `overflow`, for the horizontal axis alone. Under edit, an axis the call doesn't name keeps its scrolling; beside `overflow`, the axis word wins."),
  overflowY: prop(z.enum(WORD_VALUES.overflow), "As `overflowX`, for the vertical axis."),
  variableModes: prop(
    z.record(z.string(), z.union([z.string(), z.null()])),
    "Which mode of a variable collection this frame and everything inside it shows, overriding the mode it inherits: collection → mode, each a name or an id, as a read prints them. Library collections work too. `null` hands a collection back to the parent's mode; collections left out keep theirs. A read shows only the modes a frame sets itself, never inherited ones.",
    '{ [collection]: mode | null }',
  ),
});

// Text style — the base every run layers over. The hybrid structure groups these under a `textStyle`
// object (canonical names: fontFamily/fontWeight/fontSize/textAlign), mirroring the read side. The text's
// paint is NOT here — it is the node-level `fill`, like every other node's (see TEXT_FIELDS).
// Core's weight names, so a name the codec adds or drops reaches the doc without a hand edit.
const FONT_WEIGHT_NAMES_DOC = ((names) => names.slice(0, -1).join(", ") + " or " + names[names.length - 1])(
  CSS_FONT_WEIGHT_NAMES.map((name) => JSON.stringify(name)),
);
const TEXTSTYLE_FIELDS = fieldsFor(WORD_GROUPS.textStyle)({
  style: prop(
    z.custom<TokenIdentityInput>(),
    "A shared text style, by name or id. It sets the font, size and spacing words itself, so only textAlign, textAlignVertical, hyperlink and lineClamp ride beside it, and runs may set only color and hyperlink.",
    "name | id | { id?, name? }",
  ),
  fontFamily: prop(z.union([z.string(), variable]), "An unknown family falls back to Inter. A STRING variable binds it.", "string | { variable }"),
  fontWeight: prop(
    z.union([z.number(), z.string(), variable]),
    "Snaps to the nearest style the family has. A name is " + FONT_WEIGHT_NAMES_DOC + ".",
    "number (1–1000) | name | { variable }",
  ),
  fontSize: prop(z.union([z.number(), variable]), "", "number | { variable }"),
  fontStyle: prop(
    z.enum(WORD_VALUES.fontStyle),
    'No oblique; snaps to the family\'s italic. "normal" only matters on a run, clearing an italic base.',
  ),
  lineHeight: prop(
    z.union([z.number(), z.string(), variable]),
    'A string means what CSS means: "1.5" (also "1.5em" or "150%") is 1.5× the font size, "24px" is px, and "normal" is the font default. A bare number is px, so 1.5 and "1.5" differ. A variable binds it in px.',
    'number(px) | "Npx" | "N" | "Nem" | "N%" | "normal" | { variable }',
  ),
  letterSpacing: prop(
    z.union([z.number(), z.string(), variable]),
    '"Nem" and "N%" are of the font size. A variable binds it in px.',
    'number(px) | "Npx" | "Nem" | "N%" | "normal" | { variable }',
  ),
  textDecoration: prop(
    z.enum(WORD_VALUES.textDecoration),
    '"none" only matters on a run, clearing an inherited decoration. Also inline: ~~text~~.',
  ),
  textAlign: prop(z.enum(WORD_VALUES.textAlign), ""),
  textAlignVertical: prop(
    z.enum(WORD_VALUES.textAlignVertical),
    'Whole node only, never per run.',
  ),
  textTransform: prop(
    z.enum(WORD_VALUES.textTransform),
    'Changes the displayed case, not the characters. Shares a Figma slot with fontVariant, so "none" clears both.',
  ),
  fontVariant: prop(
    z.enum(WORD_VALUES.fontVariant),
    'Shares a slot with textTransform, so naming both is refused.',
  ),
  paragraphSpacing: bindableMetric("Space between paragraphs."),
  paragraphIndent: bindableMetric("First-line indent."),
  listSpacing: metric("Space between list items."),
  hyperlink: prop(
    z.custom<string | { type: "URL"; url: string }>(),
    'Links the whole text node. Links to a node are read-only.',
    'string (url) | { type: "URL", url }',
  ),
  lineClamp: prop(
    z.union([z.number(), z.literal("none")]),
    'Ellipsis after N lines. Needs a `width` the text wraps against (a number, "fill" or "N%"); a hugging text is refused. "none" removes it.',
    'number (≥1) | "none"',
  ),
});

// text is content; fill is paint. boldWeight controls markdown emphasis, not base text style.
const TEXT_FIELDS = fieldsFor(WORD_GROUPS.text)({
  text: prop(
    z.custom<string | TextRunInput[]>(),
    "A string with markdown (**bold**, *italic*, ~~strike~~, [text](url); backslash-escape a literal *) or an array of styled runs. Read style tokens like {ts1}…{/ts1} are refused. Under edit it replaces the whole content. flcm loads every font it writes.",
    "string | run[]",
  ),
  textStyle: prop(
    z.object(TEXTSTYLE_FIELDS),
    "The text style base. Runs layer over it.",
    "{ style?, fontFamily?, fontWeight?, fontSize?, fontStyle?, lineHeight?, letterSpacing?, textDecoration?, textTransform?, fontVariant?, textAlign?, textAlignVertical?, paragraphSpacing?, paragraphIndent?, listSpacing?, hyperlink?, lineClamp? }",
  ),
  fill: color('The text color. A paint { style } takes the whole slot, and then runs can\'t set color. "none" removes it.', "paint | paint[] | { style }"),
  effects: prop(
    z.custom<EffectsInput | StyleInput>(),
    'As on any node, and a text\'s drop shadows are textShadow; its inner shadows are boxShadow, since text-shadow has no inset.',
    "effects bag | { style }",
  ),
  boldWeight: prop(
    z.union([z.number(), z.string()]),
    "What `**bold**` in `text` resolves to. Default 700; pass back the value `get` reports so a copy emphasizes like the original. Under edit it only matters beside `text`.",
    "number (100–900) | name",
  ),
});

// The rich-text run's style delta — the second element of a `[text, style]` run tuple (the array form of
// TEXT). Every field overrides the node-level `textStyle` base for just that span, so a run carries
// only what it changes. Canonical StyleDelta field names (fontWeight, not weight), reusing the TEXTSTYLE
// entries so a run styles exactly like the base and the two can't drift. `textAlign`,
// `textAlignVertical` and `lineClamp` are absent: alignment and clamping are whole-node properties in
// Figma (no setRange* exists for them), not per-run. `color` is the one delta-only field the base
// lacks — base color lives in the node's `fills`, like every other node's.
const RUN_FIELDS = fieldsFor(WORD_GROUPS.run)({
  fontWeight: TEXTSTYLE_FIELDS.fontWeight,
  fontSize: TEXTSTYLE_FIELDS.fontSize,
  fontFamily: TEXTSTYLE_FIELDS.fontFamily,
  fontStyle: TEXTSTYLE_FIELDS.fontStyle,
  lineHeight: TEXTSTYLE_FIELDS.lineHeight,
  letterSpacing: TEXTSTYLE_FIELDS.letterSpacing,
  textDecoration: TEXTSTYLE_FIELDS.textDecoration,
  textTransform: TEXTSTYLE_FIELDS.textTransform,
  fontVariant: TEXTSTYLE_FIELDS.fontVariant,
  paragraphSpacing: TEXTSTYLE_FIELDS.paragraphSpacing,
  paragraphIndent: TEXTSTYLE_FIELDS.paragraphIndent,
  listSpacing: TEXTSTYLE_FIELDS.listSpacing,
  color: color("Per-span text color."),
  // NOT TEXTSTYLE_FIELDS.hyperlink: `prop()` couples type and prose, and the base's prose says "over the
  // whole text node" — the opposite of what a run delta does (the bridge ranges it over this span alone).
  hyperlink: prop(
    z.custom<string | { type: "URL"; url: string }>(),
    'A URL over THIS span — inline `[text](url)` is usually simpler. Links to a NODE are read-only and fail loud.',
    'string (url) | { type: "URL", url }',
  ),
});

const RunStyleSchema = z.object(RUN_FIELDS);
export type StyleDeltaInput = z.infer<typeof RunStyleSchema>;

// A run is a bare string (a plain segment) or a `[text, style]` tuple (a styled span) — the canonical run
// model, identical to the read side's `Run = string | [text, style]`. The tuple's style is always an inline
// StyleDelta (never a styles-table ref — refs are read-only).
export type TextRunInput = string | [text: string, style: StyleDeltaInput];

// A line sizes ONLY along its length, which is its `width` (the read shape's word for it): a number,
// or "fill" under a row/column parent whose flow supplies the number — never "hug" or a percent,
// and there is no height word at all. So LineSchema does NOT
// spread the full SIZE_FIELDS — typing props the compiler drops would let a compile-checked example
// pass while rendering wrong (a real hole, since the example's whole job is to fail the build on API
// mismatch). It carries exactly what `line` reads.
const LINE_FIELDS = fieldsFor(WORD_GROUPS.line)({
  stroke: color('The line\'s paint. A paint { style } takes the whole slot. "none" removes it.', "paint | paint[] | { style }"),
  strokeWidth: bindableMetric("Thickness. Defaults to 1."),
  width: prop(
    z.union([z.number(), z.string(), variable]),
    'The length: a number or { variable }, or "fill" along an unrotated row or column parent. A rotated line needs a number; for a rule across a row use a 1px-wide RECTANGLE with height: "fill". No "hug" or percent.',
    'number | "Npx" | "fill" | { variable }',
  ),
  rotation: degrees('90 makes it vertical. Needs a numeric `width`.'),
  ...PLACEMENT_FIELDS,
});

// A single themeable vector (VECTOR with `d`/`vectorPaths`): the shared appearance vocabulary MINUS
// `borderRadius` (a vector has no corner radius — accepting it would be a documented no-op, which ADR-0003
// forbids) plus path geometry and its one size word. Reuses the APPEARANCE_FIELDS entries so a path
// themes exactly like a rect and the docs can't drift.
//
// Negative space: no `width`/`height` here. The path form is BARE GEOMETRY — its box is the path's
// bounding box — so a canvas-shaped size has nothing to mean but a non-uniform stretch of the art.
// `scale` is the size word that survives that; `svg` is the form that has a canvas. (The words are
// still accepted from a `get` round-trip and ignored with a warning — see compile-nodes.ts compilePath.)
const PATH_FIELDS = fieldsFor(WORD_GROUPS.path)({
  vectorPaths: prop(z.array(z.object(fieldsFor(NESTED_WORDS.vectorPath)({ data: z.string(), windingRule: z.enum(WORD_VALUES.windingRule) }))), "Native path records for multiple paths or even-odd winding. Use exactly one of d, vectorPaths, or svg.", 'Array<{ data: string; windingRule: "NONZERO" | "EVENODD" | "NONE" }>'),
  d: z
    .string()
    .optional()
    .describe(
      "SVG path data; relative and shorthand commands are normalized. The box is the path's bounding " +
        "box: `width`/`height` are ignored with a warning, so use `scale`. Use exactly one of d, vectorPaths or svg. " +
        "Under edit, new path data keeps the vector's current box unless `scale` is beside it.",
    ),
  scale: prop(
    z.number(),
    "Multiplies the natural bounding box. One positive number, so the art keeps its proportions; the path form's only size word. Under edit it goes beside d or vectorPaths and sizes the new path as render would.",
  ),
  fill: APPEARANCE_FIELDS.fill,
  stroke: APPEARANCE_FIELDS.stroke,
  strokeWidth: APPEARANCE_FIELDS.strokeWidth,
  strokeAlign: APPEARANCE_FIELDS.strokeAlign,
  effects: APPEARANCE_FIELDS.effects,
  rotation: APPEARANCE_FIELDS.rotation,
});

// An SVG import (VECTOR with `svg`): a canvas of art, so it takes the size/position words — and these
// two theme words. Figma parses the markup into a frame of vectors and flcm simply never touched them
// before, which is why colours looked baked in; `fill`/`stroke` repaint every vector inside.
// Negative space: no `strokeWidth`/`effects`/`borderRadius`. Stroke weight is part of the ART's proportions
// (the markup's own stroke-width is what makes a 1.5px icon a 1.5px icon), so overriding it per-import
// would silently redraw the drawing rather than recolour it.
const SVG_FIELDS = fieldsFor(WORD_GROUPS.svg)({
  svg: prop(z.string(), "The SVG markup to import: a whole <svg> document, parsed by Figma into a frame of vectors. Use exactly one of svg, d or vectorPaths."),
  fill: color('Repaints every vector inside the imported markup, overriding the colors written into it — how an icon takes your theme. "none" clears their fills.'),
  stroke: color('Repaints every vector\'s stroke inside the imported markup. "none" clears them.'),
});

// Instance controls use the read vocabulary. The component target is grouped separately below.
const INSTANCE_FIELDS = fieldsFor(WORD_GROUPS.instance)({
  exposed: prop(z.boolean(), "Expose this nested instance's existing controls in the enclosing instance panel. Writable only inside a component definition; false clears it."),
  componentProperties: prop(
    z.custom<Record<string, ComponentPropertyInput>>(),
    "Values by bare name (no `#id` suffix), as `get` reports them: a variant axis, a boolean, a text, or a component target for an instance_swap. A slot has no value here — its content goes under `slots`.",
    "{ [name]: string | boolean | component target }",
  ),
  overrides: prop(
    z.custom<Record<string, OverrideDeltaInput>>(),
    "Sublayer deltas keyed by layer name path (`\"Title\"`, `\"Copy/Title\"`: each name exact, anywhere under the one before, hidden layers and nested instances' layers included), which reaches the same layer in every variant and is refused when it matches two; or by the id path `get` prints (`\"11:9\"`, `\"11:9;11:14\"` inside a nested instance), which is per variant. Each delta is in that sublayer's edit vocabulary. At a nested INSTANCE's key the delta also takes that instance's own `componentId`, `componentProperties`, `overrides` and `slots`, and the keys inside it address the component it shows once they land: `\"11:9;11:14\"` and `overrides[\"11:9\"].overrides[\"11:14\"]` name the same layer. At a nested instance's SLOT the delta also takes `children`.",
    "{ [name path | id path]: delta }",
  ),
  slots: prop(
    // Typed node[] on NodeSpec's INSTANCE branch: a NodeSpec here would make NodeSpec its own input.
    z.custom<Record<string, unknown[]>>(),
    "Slot content by the slot's property name, as `get` reports it: the same name fills that slot in whichever variant the instance shows. Plain child specs: ids move and edit, omitted ids create, unmentioned content remains.",
    "{ [slot name]: node[] }",
  ),
});

// The fill word — the one word that exists ONLY inside an `overrides` entry, and only at a SLOT's
// path. Read words are write words: `get` republishes a filled NESTED instance's slot content as
// `children` under that slot's path (its own slots go under `slots`, by name), and that is exactly
// the spelling that fills one. Not an edit word on any node
// type (edit-plan's per-type gate never sees it): a SLOT's content is stated whole from the
// instance, or grown with the structural verbs, and the definition's bound frame grows with `append`.
const SLOT_CONTENT_FIELDS = fieldsFor(WORD_GROUPS.slotContent)({
  children: prop(
    z.custom<NodeSpec[]>(),
    "Plain child specs. Ids move and edit; omitted ids create. Unmentioned children remain. Use remove to delete content.",
    "node[]",
  ),
});

// The same target selects a new instance’s component and swaps a live instance’s component.
const SWAP_FIELDS = fieldsFor(WORD_GROUPS.swap)({
  componentId: prop(
    z.custom<Target>(),
    "Required on a new INSTANCE: its COMPONENT or COMPONENT_SET target. On a live instance, swaps to that component. See Changing an instance.",
    "component target",
  ),
});

// The BINDING word, on every node compiler: which component property drives which of this node's
// fields. The read's own `componentPropertyReferences`, with the read's own field spellings — so a
// component's children read back and author back in one vocabulary. It means something ONLY inside
// flcm.component (the verb that declares the properties in the same call); every other verb refuses
// a tree carrying one, by name. Which FIELDS a given type may bind is vocabulary.ts BINDABLE_FIELDS,
// enforced at construction (compile-component-words.ts compileBindingBag), not spelled in the type — a `slot` on a TEXT
// would be a frame's word on a node with no children.
const BINDING_FIELDS = fieldsFor(WORD_GROUPS.binding)({
  componentPropertyReferences: prop(
    z.object(fieldsFor(Object.keys(BINDABLE_FIELDS) as (keyof typeof BINDABLE_FIELDS)[])({
      visible: z.string().optional(),
      text: z.string().optional(),
      componentId: z.string().optional(),
      slot: z.string().optional(),
    })),
    "Which declared property drives this node's `visible`, `text`, `componentId` or `slot` (see Properties).",
    "{ visible?, text?, componentId?, slot? } — property names",
  ),
});


// The two words that reach a COMPONENT / COMPONENT_SET's own DEFINITION under edit — what the
// component declares, as opposed to what its root frame looks like. Edit-only: at create they ride
// flcm.component's options bag (COMPONENT_FIELDS below reuses `description` from here), and the
// per-type gate keeps them off every other node type by name.
const COMPONENT_DEFINITION_FIELDS = fieldsFor(WORD_GROUPS.componentDefinition)({
  description: prop(z.string(), "Shown beside the component in Figma's assets panel."),
  propertyDefinitions: prop(
    z.custom<ComponentPropertyDefinitionEdits>(),
    "COMPONENT / COMPONENT_SET, under edit: add (bound in the same editMany), rename or delete a property, or rename a set axis's values through variantOptions; a read's own entry restates as a no-op. See Changing a component.",
    "{ [name]: { type?, name?, variantOptions? } | null }",
  ),
});

// The flcm.edit(target, changes) delta — the ONE authoring vocabulary (no second dialect,
// invariant: same spellings, same parsers as create). Entries REUSE the create field objects (the
// RUN_FIELDS pattern), so a prop can't mean something different under edit. Which words apply to
// which node type is the runtime's per-type gate (edit-plan.ts, from vocabulary.ts TYPE_WORD_GROUPS) —
// this schema holds exactly the flat edit vocabulary (EditWord): every row's words minus the
// CREATE_ONLY_WORDS, whose absence is the contract (`key` is immutable under edit, …).
const EDIT_FIELDS = fieldsFor([] as EditWord[])({
  ...GRID_CONTAINER_ALIASES,
  ...ANNOTATION_FIELDS,
  name: SHARED_FIELDS.name,
  opacity: SHARED_FIELDS.opacity,
  mixBlendMode: SHARED_FIELDS.mixBlendMode,
  visible: SHARED_FIELDS.visible,
  locked: SHARED_FIELDS.locked,
  exportSettings: SHARED_FIELDS.exportSettings,
  fill: APPEARANCE_FIELDS.fill,
  stroke: APPEARANCE_FIELDS.stroke,
  strokeWidth: APPEARANCE_FIELDS.strokeWidth,
  strokeAlign: APPEARANCE_FIELDS.strokeAlign,
  borderRadius: APPEARANCE_FIELDS.borderRadius,
  effects: APPEARANCE_FIELDS.effects,
  rotation: APPEARANCE_FIELDS.rotation,
  clip: FRAME_FIELDS.clip,
  clipsContent: FRAME_FIELDS.clipsContent,
  overflow: FRAME_FIELDS.overflow,
  overflowX: FRAME_FIELDS.overflowX,
  overflowY: FRAME_FIELDS.overflowY,
  variableModes: FRAME_FIELDS.variableModes,
  minWidth: SIZE_FIELDS.minWidth,
  maxWidth: SIZE_FIELDS.maxWidth,
  minHeight: SIZE_FIELDS.minHeight,
  maxHeight: SIZE_FIELDS.maxHeight,
  width: SIZE_FIELDS.width,
  height: SIZE_FIELDS.height,
  aspectRatio: SIZE_FIELDS.aspectRatio,
  ...PLACEMENT_FIELDS,
  layout: FRAME_FIELDS.layout,
  text: TEXT_FIELDS.text,
  textStyle: TEXT_FIELDS.textStyle,
  boldWeight: TEXT_FIELDS.boldWeight,
  d: PATH_FIELDS.d,
  vectorPaths: PATH_FIELDS.vectorPaths,
  scale: PATH_FIELDS.scale,
  // The INSTANCE words. Reused from the compiler's group (not restated), because editing an
  // instance is the same vocabulary `get` reports on it and `INSTANCE` creates it with —
  // there is no separate "change the variant" verb. The per-type gate keeps them off every other
  // node type.
  exposed: INSTANCE_FIELDS.exposed,
  componentProperties: INSTANCE_FIELDS.componentProperties,
  overrides: INSTANCE_FIELDS.overrides,
  slots: INSTANCE_FIELDS.slots,
  ...SWAP_FIELDS,
  // The COMPONENT words. The binding word is the compiler's own statement — which property drives
  // which of this node's fields — restated here rather than reused, because edit alone can UNBIND
  // (`null` per field) and the type has to say so. The two definition words reach the COMPONENT
  // itself. The per-type gate keeps each off the types that can't carry it.
  componentPropertyReferences: prop(
    z.custom<ComponentPropertyBindingEdit>(),
    "On a live sublayer of a COMPONENT: which of its properties drives `visible` (any node), `text` (TEXT), `componentId` (INSTANCE) or `slot` (FRAME); `null` unbinds the field. See Binding a layer in the components section.",
    "{ visible?, text?, componentId?, slot? } — property names, or null to unbind",
  ),
  ...COMPONENT_DEFINITION_FIELDS,
});
const EditSchema = z.object(EDIT_FIELDS);
export type EditDelta = z.infer<typeof EditSchema>;
type CloneProps = Omit<EditDelta, "componentId" | "componentProperties" | "overrides" | "slots" | "exposed" | "componentPropertyReferences" | "description" | "propertyDefinitions">;

// One entry of an flcm.editMany batch — the plain-data node shape the whole surface uses: `id` is
// live identity (exactly as in a render spec), and every other key is an flcm.edit delta word. A key
// string or a handle is NOT an id: a batch mutates nodes you have ALREADY located, so locate them
// first (any object carrying an `id` — a find hit, a get result — supplies one). Structural ops stay
// out on purpose: mixing tree-shape and prop ops in one list is the `flcm.change` non-goal.
export type EditEntry = { id: string } & EditDelta;

// ---- The two verbs that MAKE a component. Read words are write words here too: `propertyDefinitions`
// and `componentPropertyReferences` are what a `get` reports on a COMPONENT, spelled the same way. ----

// flcm.component(nodeOrTarget, options?) options.
const COMPONENT_FIELDS = fieldsFor(WORD_GROUPS.componentOptions)({
  name: prop(z.string(), "Defaults to the authored node's or promoted node's own name."),
  description: COMPONENT_DEFINITION_FIELDS.description,
  propertyDefinitions: prop(
    z.custom<ComponentPropertyDefinitions>(),
    "The properties it exposes, by name — non-empty, unique in the call, each bound in it. See Properties.",
    '{ [name]: { type } }',
  ),
});

// One entry of `propertyDefinitions` — its own table, since the bag above documents only the map.
const PROPERTY_DEFINITION_FIELDS = fieldsFor(WORD_GROUPS.propertyDefinition)({
  type: z
    .enum(WORD_VALUES.propertyType)
    .describe("Required; each type drives one field (see Properties). No default: it is the bound layer's content."),
  // Deliberately absent at create: there the KEY is the name, and a `name` beside it would be two
  // names for one property. It exists only so an edit can rename — see COMPONENT_DEFINITION_FIELDS.
  name: prop(
    z.string(),
    "Edit only: renames the property. At create the key IS the name, so this fails loud.",
  ),
});

// One entry of flcm.variants — both fields required, so neither rides prop() (which optionals).
const VARIANT_ENTRY_FIELDS = fieldsFor(WORD_GROUPS.variantEntry)({
  component: z
    .custom<Target>()
    .describe("The standalone local COMPONENT that becomes this variant.")
    .meta({ type: "component target" }),
  variant: z
    .custom<Record<string, string>>()
    .describe('Which member of the set this component IS: { Size: "Large", State: "Default" }.')
    .meta({ type: "{ [axis]: value }" }),
});

const VARIANTS_FIELDS = fieldsFor(WORD_GROUPS.variantsOptions)({
  name: z.string().describe("Required."),
  description: COMPONENT_FIELDS.description,
});

// One entry of flcm.variants.add — both fields required, as for flcm.variants.
const VARIANT_ADD_ENTRY_FIELDS = fieldsFor(WORD_GROUPS.variantAddEntry)({
  from: z
    .custom<Target>()
    .describe("The variant of this set the new one is copied from, bindings and all.")
    .meta({ type: "component target" }),
  variant: z
    .custom<Record<string, string>>()
    .describe('The axes the copy changes: { Size: "Medium" }. Every other axis keeps from\'s value.')
    .meta({ type: "{ [axis]: value }" }),
});


const ComponentOptionsSchema = z.object(COMPONENT_FIELDS);
export type ComponentOptions = z.infer<typeof ComponentOptionsSchema>;
const VariantsOptionsSchema = z.object(VARIANTS_FIELDS);
export type VariantsOptions = z.infer<typeof VariantsOptionsSchema>;

// Image sources are URLs or local paths under the server’s asset root; options control paint mapping.
const IMAGE_FIELDS = fieldsFor(WORD_GROUPS.image)({
  scaleMode: prop(
    z.enum(WORD_VALUES.scaleMode),
    'How the image maps into the node box. Default "FILL" (cover). "FIT" contains it, "CROP" uses the crop transform, "TILE" repeats it.',
  ),
  placeholder: prop(
    z.boolean(),
    "Mark this as a stand-in, not a real asset. Persisted on the node so a later read can tell a placeholder from a real image (and not hardcode the stand-in url as the real src). Default false.",
  ),
  opacity: prop(z.number(), "Paint opacity, 0–1, independent of the node's own opacity. Default 1.", "number (0–1)"),
  rotation: prop(
    z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    "Turns the image inside the node in quarter turns. Default 0.",
    "0 | 90 | 180 | 270",
  ),
  filters: prop(
    z.object(fieldsFor(NESTED_WORDS.imageFilters)({
      exposure: z.number(), contrast: z.number(), saturation: z.number(), temperature: z.number(),
      tint: z.number(), highlights: z.number(), shadows: z.number(),
    })).partial(),
    "Figma's image adjustments, each -1 to 1 (0 is untouched). Unnamed ones stay 0.",
    "{ exposure?, contrast?, saturation?, temperature?, tint?, highlights?, shadows? }",
  ),
  blendMode: prop(
    z.string(),
    "How this paint blends with the paints beneath it — a CSS blend name, as in mixBlendMode. Default \"normal\".",
    '"multiply" | "screen" | "overlay" | … (CSS blend name)',
  ),
});
const ImageSchema = z.object(IMAGE_FIELDS);
export type ImageOpts = z.infer<typeof ImageSchema>;

// A video paint takes the image paint's adjustments. It has no placeholder: a stand-in clip is no
// case anyone builds, and its provenance isn't recorded.
const VIDEO_FIELDS = fieldsFor(WORD_GROUPS.video)({
  opacity: IMAGE_FIELDS.opacity,
  filters: IMAGE_FIELDS.filters,
  blendMode: IMAGE_FIELDS.blendMode,
  scaleMode: prop(
    z.enum(WORD_VALUES.scaleMode),
    'How the video maps into the node box. Default "FILL" (cover). "FIT" contains it, "CROP" uses the crop transform, "TILE" repeats it.',
  ),
  rotation: prop(
    z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    "Turns the video inside the node in quarter turns. Default 0.",
    "0 | 90 | 180 | 270",
  ),
});
const VideoSchema = z.object(VIDEO_FIELDS);
export type VideoOpts = z.infer<typeof VideoSchema>;

// ---- The effects bag, documented as its own field table: exactly what a read prints, so every
// key here is the canonical spelling. Top first, as CSS stacks. ----
const EFFECTS_FIELDS = fieldsFor(WORD_GROUPS.effects)({
  boxShadow: prop(
    z.string(),
    'CSS box-shadow: `[inset] <x> <y> [<blur> [<spread>]] <color>`, comma-separated, first on top. Lengths are px or a bare 0, in any order beside `inset` and the color, which is required. A read omits a 0 spread.',
    '"0px 4px 8px rgba(0, 0, 0, 0.25)"',
  ),
  textShadow: prop(
    z.string(),
    "TEXT only. CSS text-shadow: `<x> <y> [<blur>] <color>`, comma-separated, first on top. No inset and no spread: a text's inner shadows are boxShadow.",
    '"0px 1px 2px #000000"',
  ),
  filter: prop(z.string(), "`blur(Npx)`, a layer blur of the node itself, in CSS px. No other filter function.", '"blur(4px)"'),
  backdropFilter: prop(z.string(), "`blur(Npx)`, a background blur of what's behind the node (frosted glass), in CSS px. No other filter function.", '"blur(16px)"'),
  glass: prop(
    z.custom<CssEffectsInput["glass"]>(),
    "Figma's refractive glass pane. lightIntensity 0–1 (default 0.5), lightAngle in degrees (130), refraction 0–1 (0.25), depth ≥ 1 (12), dispersion 0–1 (0.08), radius ≥ 0, its frost in Figma px (4). Omitted fields take the default, so `{}` is a usable pane.",
    "{ lightIntensity?, lightAngle?, refraction?, depth?, dispersion?, radius? }",
  ),
  // Negative space: no per-noise blendMode. The runtime doesn't accept one, so it isn't offered.
  noise: prop(
    z.custom<CssEffectsInput["noise"]>(),
    'A grain overlay. type "monotone" (default), "duotone" or "multitone"; color (default "rgba(0, 0, 0, 0.4)"); noiseSize ≥ 0 (1); density 0–1 (0.2). `secondaryColor` belongs to duotone only (default "rgba(255, 255, 255, 0.4)") and `opacity` 0–1 to multitone only (0.5); either one on another type is refused.',
    "{ type?, color?, noiseSize?, density?, secondaryColor?, opacity? }",
  ),
  texture: prop(
    z.custom<CssEffectsInput["texture"]>(),
    "A textured surface. noiseSize ≥ 0 (default 3), radius ≥ 0 (6), clipToShape (true).",
    "{ noiseSize?, radius?, clipToShape? }",
  ),
  progressiveBlur: prop(
    z.custom<CssEffectsInput["progressiveBlur"]>(),
    "A layer blur that ramps from startRadius at startOffset to endRadius at endOffset. Radii are Figma px (twice a CSS blur()); offsets are { x, y } in the node's 0–1 box. Defaults: startRadius 0, endRadius 20, startOffset { x: 0, y: 0 }, endOffset { x: 0, y: 1 } (top to bottom).",
    "{ startRadius?, endRadius?, startOffset?, endOffset? }",
  ),
  progressiveBackgroundBlur: prop(
    z.custom<CssEffectsInput["progressiveBackgroundBlur"]>(),
    "A background blur that ramps, blurring what's behind the node. Same fields and defaults as progressiveBlur.",
    "{ startRadius?, endRadius?, startOffset?, endOffset? }",
  ),
});

// A spec is one of three shapes. A NEW node is discriminated by `type`, and takes exactly its type's
// row (vocabulary.ts TYPE_WORD_GROUPS) — `{ type: "LINE", height: 10 }` is a type error, as it is a
// runtime refusal. A LIVE node (`id`) is edited in place, so it takes the edit words, judged against
// its live type when it resolves. A READ node is a `get` result passed back whole or spread: its
// words are the read's, and the prelude judges them at runtime. Its children may be any spec, so a
// read with a new child appended is still one.
type NewNode<T extends string, P> = { type: T; id?: undefined } & P;
export type NodeSpec =
  | (NewNode<"FRAME", FrameProps> & { children?: NodeSpec[] })
  | NewNode<"TEXT", TextProps>
  | NewNode<"RECTANGLE", ShapeProps>
  | NewNode<"ELLIPSE", EllipseProps>
  | NewNode<"LINE", LineProps>
  | NewNode<"VECTOR", PathProps & { svg?: undefined }>
  | NewNode<"VECTOR", SvgProps & { svg: string }>
  | NewNode<"INSTANCE", InstanceProps & { componentId: Target; slots?: Record<string, NodeSpec[]> }>
  | ({ id: string; type?: string; children?: NodeSpec[] } & EditDelta)
  | (Omit<ReadNode, "children"> & { children?: NodeSpec[] });
// What a placement verb returns: the spec copied, with an id on every node — itself a spec, so it
// places again.
interface AuthoredIdentity { id: string; warnings?: WarningRecord[]; children?: AuthoredTree[] }
type AuthoredOf<S> = S extends unknown ? Omit<S, "id" | "children"> & AuthoredIdentity : never;
export type AuthoredTree = AuthoredOf<NodeSpec>;

// ---- The typed public surface. runtime.ts asserts the real verbs `satisfies Flcm`, so this can't
// drift from them; the example files author against it and fail the build if a signature moves. ----
export interface Flcm {
  detach(target: Target): Promise<Handle>;
  // Promotion returns authored data with type COMPONENT and the promoted root id.
  component(nodeOrTarget: NodeSpec | Target, options?: ComponentOptions): Promise<AuthoredTree>;
  // Fold standalone components into a COMPONENT_SET: each entry says which member of the set its
  // component IS, in the set's axes. The set lands where the first component sat, and the variant
  // axes become the set's own `variant` properties — the ones INSTANCE's `componentProperties`
  // then select by.
  // `add` grows a live set by copying its own members with every binding kept, the path a raw
  // node.clone() + appendChild silently loses slot, text and boolean bindings on.
  variants: {
    (entries: VariantEntryInput[], options: VariantsOptions): Promise<Handle>;
    add(set: Target, entries: VariantAddEntryInput[]): Promise<Handle[]>;
  };
  // A raster image fill value — a paint you pass to any node's `fill`. The bytes are fetched
  // server-side (the sandbox reaches nothing); an unfetchable/blocked/invalid url fails loud.
  image(url: string, opts?: ImageOpts): WriteImageUrl;
  // A video fill value, the same way: the server loads the MP4, MOV or WebM, and the mutation verb
  // uploads it to Figma before writing anything.
  video(src: string, opts?: VideoOpts): WriteVideoUrl;
  render(tree: NodeSpec): Promise<AuthoredTree>;
  // Nudge an existing node: apply a partial delta (same vocabulary as create — node-local props in
  // this slice) to the resolved target and return its updated Handle with fresh geometry. Atomic per
  // call: the whole delta validates before the first write, and a post-validation Figma refusal
  // rolls the verb back (commit-then-undo) — the canvas is never half-a-verb.
  edit(target: Target, changes: EditDelta | Partial<SimplifiedNode>): Promise<Handle>;
  // The atomic batch form: every id resolves and every delta validates before the first write,
  // so one invalid entry leaves the canvas untouched and the rejection names EVERY failing entry.
  // The whole set is one undo step, and cross-entry order doesn't matter (a parent turned
  // auto-layout settles before a child set to "fill", whichever way round they were written).
  editMany(entries: EditEntry[]): Promise<Handle[]>;
  // Ids select live nodes at every depth; each result is a copy of the spec with ids filled.
  append(parent: Target, thing: NodeSpec): Promise<AuthoredTree>;
  prepend(parent: Target, thing: NodeSpec): Promise<AuthoredTree>;
  insertBefore(sibling: Target, thing: NodeSpec): Promise<AuthoredTree>;
  insertAfter(sibling: Target, thing: NodeSpec): Promise<AuthoredTree>;
  remove(target: Target): Promise<RemoveResult>;
  // A faithful live duplicate — the copy path for subtrees a rebuild can't reproduce (anything
  // outside the authoring vocabulary). Lands at the end of `parent`, beside the original when omitted, and comes
  // back key-less: a raw node.clone() would copy the flcm/key and mint a duplicate address.
  clone(target: Target, parent?: Target): Promise<Handle>;
  clone(target: Target, props: CloneProps, parent?: Target): Promise<Handle>;
  measure(target: Target): Promise<{ x: number; y: number; width: number; height: number; lines?: number; oneLineWidth?: number; warnings?: WarningRecord[] }>;
  replace(target: Target, replacement: NodeSpec): Promise<AuthoredTree>;
  // Complete runtime tree, including hidden and inherited children, plus component definitions. With
  // `depth`, only that many levels of children; each node cut there carries `elided.depth`, counting what lies under it.
  get(target: Target, options?: GetOptions): Promise<GetResult>;
  // Locate: every node matching the query, as slim handles (identity + a cheap layout world-model). May be
  // empty; AND-combines the query keys (default scope: the working page). The query is a FILTER, not an
  // address — only `within` takes a target (id/key/handle); the other keys are match conditions, and a
  // bare string is rejected rather than guessed at. Dive into a hit with `get`. The query pre-filters live
  // nodes; a whole-scope simplify supplies predicate shapes and geometry.
  find(query?: FindQuery, predicate?: ReadPredicate): Promise<SlimHandle[]>;
  // Locate exactly one — throws on 0 or >1, naming the count (a blind agent must never silently act on the
  // first of several fuzzy-name matches). Same query+predicate as find.
  findOne(query?: FindQuery, predicate?: ReadPredicate): Promise<SlimHandle>;
  // The person's current selection, on the page they are viewing, as slim handles (same shape as find) — the on-ramp for "edit the selected …".
  selection(): Promise<SlimHandle[]>;
  // The prototype of a page or section (the working page when omitted): each screen's links in web
  // words, its starting points, dead ends, unreachable screens and broken links. Computed data.
  flow(target?: Target): Promise<PrototypeFlow>;
  // A PNG of a layer, or of a page when the target is one, returned beside the run's reply as an
  // image. The target is required: nothing captures a whole page unless asked to.
  screenshot(target: Target, options?: ScreenshotOptions): Promise<ScreenshotTaken>;
  // The variables and styles a write can bind: the file's own in full, plus counts of the library tokens
  // it uses and of its enabled libraries. Each entry's `reference` is what a read emits for a prop bound to it.
  designTokens(): Promise<DesignTokens>;
  // The library tokens the file uses, in full, narrowed to a collection or a type if given.
  designTokens(from: DesignTokenUsedQuery): Promise<UsedDesignTokens>;
  // One enabled library's variables, imported so they bind: the slow half, asked for by name.
  designTokens(from: DesignTokenLibraryQuery): Promise<LibraryDesignTokens>;
  // Create or update collections, variables and styles by name, taking what designTokens() lists, and
  // remove tokens. Every refusal comes before the first write.
  defineDesignTokens(definition: DesignTokenDefinition): Promise<DefinedDesignTokens>;
  // The document verbs — the only words about which PAGE the other verbs act on. Verbs without a
  // parent or `within` work on the session's working page, never on whichever page the person is
  // viewing, so this is how an agent finds out where it works and points it elsewhere.
  page: {
    // Where am I: the file name, the working page, the page the person is viewing when it differs, and every page.
    current(): Promise<PageInfo>;
    // Work on a page that already exists, by id or name, without moving the person's view. A miss lists the file's pages.
    target(target: string): Promise<PageInfo>;
    // Show the person an existing page and work on it. Moves their view, so only when they asked to be taken there.
    use(target: string): Promise<PageInfo>;
    // Make a page in the background: the working page does NOT change. page.target it, or write onto it by
    // its returned id (flcm.append(created.id, spec)). Refuses a name the file already uses (so a retry can't mint a twin).
    new: (name: string) => Promise<PageCreated>;
  };
}

// ---- Verb registry — the canonical verb list, for the verb table and the quick-start signatures.
// ----
// `category` groups verbs for the quick-start's compact per-group rendering (the ≤2KB budget can't afford a
// line per verb). The verb TABLE still lists each verb in full — only the quick-start groups.
export type VerbCategory = "value" | "render" | "edit" | "structure" | "component" | "read" | "tokens" | "page" | "target";

interface VerbDoc {
  signature: string;
  builds: string;
  args: string;
  category: VerbCategory;
  // The ≤2KB quick-start spelling, when the full signature doesn't fit its budget — written in the
  // same `await flcm.` form as `signature`, since the renderer strips both words from either.
  // `null` means "folded into the PREVIOUS entry's combined spelling": verbs that differ only in
  // where they place (append/prepend, insertBefore/insertAfter) print as one line. It also keeps
  // page.use out: the quick start teaches page.target, and only the full table offers moving the view. The verb TABLE
  // is unaffected — it always renders the full `signature`.
  quickStart?: string | null;
}

export const VERBS: VerbDoc[] = [
  {"category": "render", "signature": "await flcm.render(spec)", "builds": "the spec copied with ids on every node", "args": "Place on the working page; a new root with no left/top lands clear of existing content. An id moves and edits that live node; no id creates. Children follow the same rule. With an id and children, it adds several children to that live node in one call."},
  {"category": "structure", "signature": "await flcm.append(parent, spec)", "builds": "the spec copied with ids on every node", "args": "Place as the last child. Unmentioned live children remain."},
  {"category": "structure", "signature": "await flcm.prepend(parent, spec)", "builds": "the spec copied with ids on every node", "args": "Place as the first child."},
  {"category": "structure", "signature": "await flcm.insertBefore(sibling, spec)", "quickStart": "await flcm.insertBefore/After(sibling, spec)", "builds": "the spec copied with ids on every node", "args": "Place immediately before the sibling."},
  {"category": "structure", "signature": "await flcm.insertAfter(sibling, spec)", "quickStart": null, "builds": "the spec copied with ids on every node", "args": "Place immediately after the sibling."},
  {"category": "structure", "signature": "await flcm.replace(target, spec)", "builds": "the spec copied with ids on every node", "args": "Place in the target position, then remove the target. New roots inherit omitted placement and size; explicit props win."},
  {"category": "structure", "signature": "await flcm.remove(target)", "builds": "{ removedId, from? } or { absentId }", "args": "Delete the node and subtree. from is the former parent handle, absent for pages. An id or handle naming no live node changes nothing and returns { absentId }, so `for (const id of ids) await flcm.remove(id)` needs no try/catch. A key that matches nothing still throws."},
  {"category": "structure", "signature": "await flcm.clone(target, props?, parent?)", "builds": "the copy's handle", "args": "Faithful live copy, with optional root edits and destination. Keys are cleared. Default destination is the original parent. On a page, with no left/top in props, the copy lands beside what it would cover."},
  {"category": "component", "signature": "await flcm.component(specOrTarget, options?)", "builds": "the spec copied with ids and root type COMPONENT", "args": "Promote a FRAME to a COMPONENT. A live root stays in place; a new root lands on the working page as render's does. The returned root id is the component id. options declares name, description and propertyDefinitions."},
  {"category": "component", "signature": "await flcm.variants(entries, options)", "builds": "a COMPONENT_SET handle", "args": "Each entry is { component: target, variant: { axis: value } }. options names the set."},
  {"category": "component", "signature": "await flcm.variants.add(set, entries)", "builds": "the new variants' handles, in entry order", "args": "Grow a live set. Each entry is { from: variant, variant: { axis: value } }: a copy of that variant with every binding kept, changing only the axes named. An axis the set lacks is added; existing variants take \"Default\", and the reply names the call that renames it."},
  {"category": "component", "signature": "await flcm.detach(target)", "builds": "a FRAME handle", "args": "Detach an instance. Root and descendant ids change."},
  {"category": "edit", "signature": "await flcm.edit(target, changes)", "builds": "an updated handle", "args": "Apply only the named props. Structure changes use placement verbs."},
  {"category": "edit", "signature": "await flcm.editMany(entries)", "builds": "updated handles in entry order", "args": "One atomic batch. Each entry is { id, ...changes } — a live node id plus the same props edit takes."},
  {"category": "read", "signature": "await flcm.get(target, { depth? })", "builds": "{ node, components? }", "args": "Expanded read data. Pass node directly to a placement verb to move and edit it. components contains shared definitions. depth keeps that many levels of children; each node cut there gets elided.depth: { children, descendants }, so get(page, { depth: 1 }) shows which top-level frames are big before you open one."},
  {"category": "read", "signature": "await flcm.find(query?, predicate?)", "quickStart": "await flcm.find/findOne(query?, predicate?)", "builds": "slim handles[]", "args": "Query keys, the complete set: type, name, key, within, hasAnnotations. The optional predicate receives each candidate's full flcm read shape and can test any field in it."},
  {"category": "read", "signature": "await flcm.findOne(query?, predicate?)", "quickStart": null, "builds": "one slim handle", "args": "Like find; throws unless exactly one matches."},
  {"category": "read", "signature": "await flcm.selection()", "builds": "slim handles[]", "args": "The current selection."},
  {"category": "read", "signature": "await flcm.flow(target?)", "quickStart": "await flcm.flow(page?)", "builds": "{ scope, starts, screens, components?, elsewhere?, sections?, deadEnds, unreachable?, broken, note? }", "args": "The prototype of a page or section, the working page when omitted. Each screen lists its links, such as { from, on: \"click\", go: id, transition: \"push from-right 300ms ease-out\" }; links a component carries list once under components, and each screen holding it names it in inherits. deadEnds have no way out, unreachable screens no start reaches, broken names links to a deleted node. See Prototype flow."},
  {"category": "read", "signature": "await flcm.screenshot(target, { scale?, context?, margin? })", "quickStart": "await flcm.screenshot(target)", "builds": "{ screenshot, node, width, height, scale?, note? }", "args": "A PNG of the target, delivered with the run's reply (see Check what you built); the call returns only its description. The target is a layer, or a page for the whole page: flcm.screenshot((await flcm.page.current()).page)."},
  {"category": "read", "signature": "await flcm.measure(target)", "builds": "{ x, y, width, height, lines?, oneLineWidth? }", "args": "Measured pixels; x/y are relative to the containing frame or page, so a group's children measure from the frame around the group. On a TEXT, lines is how many lines it runs to at its width, left out where mixed sizes or spacing would make it a guess; oneLineWidth, only when it wraps, is the width its widest paragraph needs on one line."},
  {"category": "tokens", "signature": "await flcm.designTokens(from?)", "builds": "{ variables, styles, used, libraries }, { variables, styles } or { variables }", "args": "With no argument: the file's own variables and styles, with counts of the library tokens it uses and of its enabled libraries. With { used: true, collection?, type? }: the used library tokens. With { library, collection?, type? }: that library's variables. Each entry's reference pastes into a write: fill: entry.reference. See Variables and styles."},
  {"category": "tokens", "signature": "await flcm.defineDesignTokens(definition)", "builds": "{ collections, variables, styles, removed }", "args": "Create or update tokens by name, taking what designTokens() lists: { collections?, variables?, styles?, remove? }. A variable entry needs its collection; creating one needs its type and a value for every mode, a style its type and value. rename, renameModes and removeModes change what exists; remove takes references or { collection }. The reply lists each named token as designTokens() now would. See Variables and styles."},
  {"category": "value", "signature": "flcm.image(url, options?)", "quickStart": "flcm.image/video(src, opts?)", "builds": "a paint value", "args": "Raster fill from an https url, a path under the asset root, or an upload handle. Options: scaleMode, placeholder, opacity, rotation, filters, blendMode. Bytes are fetched through the host at the mutation verb."},
  {"category": "value", "signature": "flcm.video(src, options?)", "quickStart": null, "builds": "a paint value", "args": "Video fill from an MP4, MOV or WebM: a path under the asset root, an upload handle, or an https url. Options: scaleMode, opacity, rotation, filters, blendMode. The mutation verb uploads it to Figma before it writes."},
  {"category": "page", "signature": "await flcm.page.current()", "builds": "{ fileName, page, viewing?, pages }", "args": "The session's working page (null once deleted), the page the person is viewing when it is another, and every page."},
  {"category": "page", "signature": "await flcm.page.target(nameOrId)", "quickStart": "await flcm.page.target(page)", "builds": "{ fileName, page, viewing?, pages }", "args": "Work on an existing page. The person's view does not move."},
  {"category": "page", "signature": "await flcm.page.use(nameOrId)", "quickStart": null, "builds": "{ fileName, page, viewing?, pages }", "args": "Show the person an existing page and work on it. Moves their view: only when they asked to go there."},
  {"category": "page", "signature": "await flcm.page.new(name)", "builds": "{ created, page, note }", "args": "Create a uniquely named page in the background. The working page does not change; flcm.page.target(created.id) works on it."},
];

// Re-exported for the doc generator: the composition rows and create-only words the runtime gates
// read, so the per-type doc lists and the gates cannot drift. (Runtime values, but from zod-free
// vocabulary.ts — the purity gate is unaffected.)
export { TYPE_WORD_GROUPS, CREATE_ONLY_WORDS, editWordsOf, wordsOf } from "./vocabulary.js";
// The instance write policy, for the reference's "What an instance takes" section: the rules the
// authorization refuses with, and the words verified to land. Pure data, figma-free.
export { INSTANCE_WRITE_RULES, instanceWordsVerifiedToLand } from "./instance-write-policy.js";
// The reference's section ids, for the server's section table (reference.ts keys it by them).
export type { FlcmReferenceSection } from "./vocabulary.js";

// ---- Field-group registry — one field table per vocabulary group (exactly those, plus edit's flat
// table). The reference renders them as its prop tables (shared/size tables once, verb-specific tables
// per verb); the composed verb schemas below are built from the row groups.
//
// The row groups are their own object because a spec's TYPE is built from them, and `slotContent`'s
// field is typed by NodeSpec: composing from the whole registry would make NodeSpec its own input. ----
type RowGroup = (typeof TYPE_WORD_GROUPS)[keyof typeof TYPE_WORD_GROUPS][number] | (typeof SVG_WORD_GROUPS)[number];
const ROW_FIELD_GROUPS = {
  annotation: ANNOTATION_FIELDS,
  shared: SHARED_FIELDS,
  size: SIZE_FIELDS,
  appearance: APPEARANCE_FIELDS,
  ellipse: ELLIPSE_FIELDS,
  frame: FRAME_FIELDS,
  text: TEXT_FIELDS,
  line: LINE_FIELDS,
  path: PATH_FIELDS,
  svg: SVG_FIELDS,
  instance: INSTANCE_FIELDS,
  swap: SWAP_FIELDS,
  binding: BINDING_FIELDS,
  componentDefinition: COMPONENT_DEFINITION_FIELDS,
} as const satisfies Record<RowGroup, Record<string, z.ZodType>>;

export const FIELD_GROUPS = {
  ...ROW_FIELD_GROUPS,
  placement: PLACEMENT_FIELDS,
  layout: LAYOUT_FIELDS,
  childLayout: CHILD_LAYOUT_FIELDS,
  containerLayout: CONTAINER_LAYOUT_FIELDS,
  textStyle: TEXTSTYLE_FIELDS,
  run: RUN_FIELDS,
  edit: EDIT_FIELDS,
  slotContent: SLOT_CONTENT_FIELDS,
  componentOptions: COMPONENT_FIELDS,
  propertyDefinition: PROPERTY_DEFINITION_FIELDS,
  variantEntry: VARIANT_ENTRY_FIELDS,
  variantsOptions: VARIANTS_FIELDS,
  variantAddEntry: VARIANT_ADD_ENTRY_FIELDS,
  image: IMAGE_FIELDS,
  video: VIDEO_FIELDS,
  effects: EFFECTS_FIELDS,
} as const satisfies Record<WordGroup | "edit", Record<string, z.ZodType>>;

// ---- Composed verb schemas → inferred Props, one per composition row, spread in row order so a
// later group's field wins a shared word (FRAME's full `layout` over size's placement-only one), exactly
// as the type below computes. The compilers import these types (import type only). The Base/Size/Appearance
// sub-schemas exist so compile-nodes.ts's shared compilers type against the same fields the verbs are built from. ----
type RowFields = typeof ROW_FIELD_GROUPS;
type ComposedFields<R extends readonly RowGroup[], Acc = object> = R extends readonly [infer H extends RowGroup, ...infer T extends readonly RowGroup[]]
  ? ComposedFields<T, Omit<Acc, keyof RowFields[H]> & RowFields[H]>
  : Acc;
function composeRow<const R extends readonly RowGroup[]>(row: R): ComposedFields<R> {
  return Object.assign({}, ...row.map((group) => ROW_FIELD_GROUPS[group])) as ComposedFields<R>;
}

const BaseSchema = z.object(SHARED_FIELDS);
export const SizeSchema = z.object(SIZE_FIELDS);
// Appearance carries the shared base fields too (name/key/opacity) — compile-nodes.ts's appearance compiler runs
// base() over the same value, so the type it accepts must include them.
const AppearanceSchema = z.object({ ...SHARED_FIELDS, ...APPEARANCE_FIELDS });
export type BaseProps = z.infer<typeof BaseSchema>;
export type SizeProps = z.infer<typeof SizeSchema>;
export type AppearanceProps = z.infer<typeof AppearanceSchema>;

export const FrameSchema = z.object(composeRow(TYPE_WORD_GROUPS.FRAME));
export const TextSchema = z.object(composeRow(TYPE_WORD_GROUPS.TEXT));
export const ShapeSchema = z.object(composeRow(TYPE_WORD_GROUPS.RECTANGLE));
export const EllipseSchema = z.object(composeRow(TYPE_WORD_GROUPS.ELLIPSE));
export const LineSchema = z.object(composeRow(TYPE_WORD_GROUPS.LINE));
export const PathSchema = z.object(composeRow(TYPE_WORD_GROUPS.VECTOR));
export const SvgSchema = z.object(composeRow(SVG_WORD_GROUPS));
export const InstanceSchema = z.object(composeRow(TYPE_WORD_GROUPS.INSTANCE));

export type FrameProps = z.infer<typeof FrameSchema>;
export type InstanceProps = z.infer<typeof InstanceSchema>;
export type TextProps = z.infer<typeof TextSchema>;
export type ShapeProps = z.infer<typeof ShapeSchema>;
export type EllipseProps = z.infer<typeof EllipseSchema>;
export type LineProps = z.infer<typeof LineSchema>;
export type PathProps = z.infer<typeof PathSchema>;
export type SvgProps = z.infer<typeof SvgSchema>;
