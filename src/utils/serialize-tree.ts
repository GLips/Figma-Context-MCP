import type { SimplifiedNode } from "@framelink/core";
import type { SerializableDesign } from "./serializable-design.js";
import { dumpYaml } from "./yaml-dump.js";

/**
 * Render the simplified design as a token-efficient indented tree.
 *
 * Structural keys (id, name, type, children) are encoded positionally on each
 * node line, eliminating the YAML/JSON overhead of repeating those keys for
 * every node. Style values stay deduplicated in a STYLES block at the top,
 * so identical styling across many nodes still pays once — the win over
 * inline-only formats grows with how much style reuse the design has.
 *
 * Node line format:
 *   [TYPE] "name" #id key=value key=value ...
 *
 * Every field a read carries is printed (TREE_FIELDS); this is a serialization change only.
 */
export function serializeAsTree(design: SerializableDesign): string {
  const sections: string[] = [];

  // Quote the design name — designers can use anything, including ":" or
  // whitespace, which would otherwise produce a malformed `NAME: foo: bar` line.
  sections.push(`NAME: ${quote(design.metadata.name)}`);
  if (design.metadata.note) sections.push(`NOTE: ${design.metadata.note}`);

  if (Object.keys(design.styles).length > 0) {
    sections.push(`\nSTYLES:\n${dumpYaml(design.styles)}`);
  }

  // Deduplicated node bodies referenced by node `template=` fields below.
  if (design.templates && Object.keys(design.templates).length > 0) {
    sections.push(`TEMPLATES:\n${dumpYaml(design.templates)}`);
  }

  // One table for components and component sets alike — each entry names its own `type`, and a
  // component's children live here rather than being re-copied into every instance of it.
  if (Object.keys(design.metadata.components).length > 0) {
    sections.push(`COMPONENTS:\n${dumpYaml(design.metadata.components)}`);
  }

  if (design.metadata.elided) sections.push(`ELIDED: ${JSON.stringify(design.metadata.elided)}`);
  const lines: string[] = ["NODES:"];
  for (const node of design.nodes) {
    renderNode(node, 0, lines, design.templates);
  }
  sections.push(lines.join("\n"));

  return sections.join("\n");
}

function renderNode(
  node: SimplifiedNode,
  depth: number,
  out: string[],
  templates: SerializableDesign["templates"],
): void {
  const indent = "  ".repeat(depth);
  const parts: string[] = [];

  // A template reference carries no body of its own — its type and styling live
  // in the shared template. Render the type label from there so the line keeps
  // the familiar `[TYPE] "name" #id` shape, then point at the template.
  const template = node.template ? templates?.[node.template] : undefined;
  parts.push(`[${template?.type ?? node.type}]`);
  // Name is dropped upstream (wrapForSerialization) when it is noise, so the
  // token is conditional and the line collapses to `[TYPE] #id ...`.
  if (node.name !== undefined) parts.push(quote(node.name));
  parts.push(`#${node.id}`);
  for (const field of TREE_FIELD_ORDER) {
    const value = node[field];
    if (value === undefined) continue;
    const rendered = (TREE_FIELDS[field] as TreeFieldRender<typeof field>)?.(value as never);
    if (rendered !== undefined) parts.push(`${field}=${rendered}`);
  }
  out.push(indent + parts.join(" "));

  if (node.children) {
    for (const child of node.children) {
      renderNode(child, depth + 1, out, templates);
    }
  }
}

/** Fields every node line states positionally (`[TYPE] "name" #id`), or as indented lines below it. */
type PositionalField = "id" | "name" | "type" | "children";
type TreeField = Exclude<keyof SimplifiedNode, PositionalField>;
type TreeFieldRender<K extends TreeField> = (
  value: NonNullable<SimplifiedNode[K]>,
) => string | undefined;

const json = (value: unknown): string => JSON.stringify(value);

/**
 * How each node field prints as `key=value`, in line order (high-signal first). Typed over every
 * key of SimplifiedNode, so a new field fails to compile until it is printed here or marked `null`:
 * the tree format is the default read, and a field missing here vanishes from it silently.
 */
const TREE_FIELDS: { [K in TreeField]: TreeFieldRender<K> | null } = {
  template: (template) => template,
  // Bare when unannotated (`devStatus=READY_FOR_DEV`); with the designer's note, the whole record as JSON.
  devStatus: (status) => (status.description === undefined ? status.type : json(status)),
  comments: (count) => String(count),
  width: renderStyleValue,
  height: renderStyleValue,
  minWidth: renderStyleValue,
  maxWidth: renderStyleValue,
  minHeight: renderStyleValue,
  maxHeight: renderStyleValue,
  artboard: () => "true",
  aspectRatio: (ratio) => String(ratio),
  position: (position) => position,
  left: (left) => String(left),
  top: (top) => String(top),
  rotation: (rotation) => String(rotation),
  constraints: json,
  layout: renderStyleValue,
  clip: (clip) => String(clip),
  overflow: (axis) => axis,
  overflowX: (axis) => axis,
  overflowY: (axis) => axis,
  variableModes: json,
  fill: renderStyleValue,
  stroke: renderStyleValue,
  strokeWidth: renderStyleValue,
  strokeDashes: (dashes) => dashes.join(","),
  strokeAlign: (align) => align,
  effects: renderStyleValue,
  opacity: renderStyleValue,
  mixBlendMode: (mode) => mode,
  borderRadius: renderStyleValue,
  exposed: () => "true",
  componentId: (id) => id,
  componentProperties: json,
  componentPropertyReferences: json,
  visible: (visible) => (visible ? undefined : "false"),
  locked: () => "true",
  overrides: json,
  slots: json,
  textStyle: renderStyleValue,
  boldWeight: (weight) => String(weight),
  // Plain text quotes as a JSON string; run segments render as a JSON array.
  text: (text) => (typeof text === "string" ? quote(text) : json(text)),
  annotations: json,
  exportSettings: json,
  elided: json,
  // Code mode's records, which a read's projection never delivers: the producer's raw decode,
  // the canvas warnings a write leaves, and vector path data (a read exports vectors as SVG files).
  readOnlySource: null,
  warnings: null,
  d: null,
  vectorPaths: null,
};

const TREE_FIELD_ORDER = Object.keys(TREE_FIELDS) as TreeField[];

// Style fields hold either a styles-table reference (a short scalar id) or, for
// single-use values after the compression pass, the inline value itself. Refs render
// bare; inline objects/arrays — token references included — render as compact JSON
// (consistent with how componentProperties is rendered), keeping the whole node on one line.
function renderStyleValue(value: unknown): string {
  return typeof value === "string" ? maybeQuote(value) : JSON.stringify(value);
}

// Always JSON-quote name and text so embedded whitespace, quotes, or newlines
// can't break the line-per-node parse contract.
function quote(s: string): string {
  return JSON.stringify(s);
}

// Quote only when the value would otherwise break the space-separated
// `key=value` parse — keeps short scalar refs (`layout_ABC`, `12px`) unquoted.
function maybeQuote(s: string): string {
  return /[\s"]/.test(s) ? JSON.stringify(s) : s;
}
