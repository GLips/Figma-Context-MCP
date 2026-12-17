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
 * All SimplifiedNode fields are preserved; this is a serialization change only.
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
  if (node.template !== undefined) parts.push(`template=${node.template}`);
  // Bare when unannotated (`devStatus=READY_FOR_DEV`); with the designer's note, the whole record as JSON.
  if (node.devStatus !== undefined) {
    parts.push(
      `devStatus=${node.devStatus.description === undefined ? node.devStatus.type : JSON.stringify(node.devStatus)}`,
    );
  }

  // Order chosen to put high-signal properties first
  if (node.width !== undefined) parts.push(`width=${renderStyleValue(node.width)}`);
  if (node.height !== undefined) parts.push(`height=${renderStyleValue(node.height)}`);
  if (node.artboard) parts.push("artboard=true");
  if (node.aspectRatio !== undefined) parts.push(`aspectRatio=${node.aspectRatio}`);
  if (node.position !== undefined) parts.push(`position=${node.position}`);
  if (node.left !== undefined) parts.push(`left=${node.left}`);
  if (node.top !== undefined) parts.push(`top=${node.top}`);
  if (node.rotation !== undefined) parts.push(`rotation=${node.rotation}`);
  if (node.layout !== undefined) parts.push(`layout=${renderStyleValue(node.layout)}`);
  if (node.fill !== undefined) parts.push(`fill=${renderStyleValue(node.fill)}`);
  if (node.stroke !== undefined) parts.push(`stroke=${renderStyleValue(node.stroke)}`);
  if (node.strokeWidth !== undefined)
    parts.push(`strokeWidth=${renderStyleValue(node.strokeWidth)}`);
  if (node.strokeDashes !== undefined) parts.push(`strokeDashes=${node.strokeDashes.join(",")}`);
  if (node.strokeAlign !== undefined) parts.push(`strokeAlign=${node.strokeAlign}`);
  if (node.effects !== undefined) parts.push(`effects=${renderStyleValue(node.effects)}`);
  if (node.opacity !== undefined) parts.push(`opacity=${renderStyleValue(node.opacity)}`);
  if (node.borderRadius !== undefined)
    parts.push(`borderRadius=${renderStyleValue(node.borderRadius)}`);
  if (node.componentId !== undefined) parts.push(`componentId=${node.componentId}`);
  if (node.componentProperties !== undefined) {
    parts.push(`componentProperties=${JSON.stringify(node.componentProperties)}`);
  }
  if (node.componentPropertyReferences !== undefined) {
    parts.push(`componentPropertyReferences=${JSON.stringify(node.componentPropertyReferences)}`);
  }
  if (node.visible === false) parts.push("visible=false");
  if (node.overrides !== undefined) parts.push(`overrides=${JSON.stringify(node.overrides)}`);
  if (node.slots !== undefined) parts.push(`slots=${JSON.stringify(node.slots)}`);
  if (node.textStyle !== undefined) parts.push(`textStyle=${renderStyleValue(node.textStyle)}`);
  if (node.boldWeight !== undefined) parts.push(`boldWeight=${node.boldWeight}`);
  if (node.text !== undefined) {
    // Plain text quotes as a JSON string; run segments render as a JSON array
    // (consistent with every other inline structure on the line).
    parts.push(
      `text=${typeof node.text === "string" ? quote(node.text) : JSON.stringify(node.text)}`,
    );
  }

  if (node.elided) parts.push(`elided=${JSON.stringify(node.elided)}`);
  out.push(indent + parts.join(" "));

  if (node.children) {
    for (const child of node.children) {
      renderNode(child, depth + 1, out, templates);
    }
  }
}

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
