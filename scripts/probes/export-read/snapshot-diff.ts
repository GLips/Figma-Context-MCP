/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// OFFLINE (fig-204): every node's snapshot as the export path builds it, against the snapshot
// today's walk built for the same node (its `readOnlySource` in a saved read). Decodes a saved
// `JSON_REST_V1` export through the shared decoder and the plugin's shaping, so a rule can be
// checked against real files without the plugin. Differences group by node type and field.
//   pnpm tsx scripts/probes/export-read/snapshot-diff.ts <today-read.json> <export.raw.json> [--raw]
// `--raw` skips the plugin's shaping, to see what the decoder alone gives.

import { readFileSync } from "node:fs";
import type { Node as FigmaDocumentNode, Style } from "@figma/rest-api-spec";
import type { NodeSnapshot } from "@framelink/core/snapshot";
import { componentTablesOf, restNodeToSnapshot } from "@framelink/rest-decode";
import { sceneShapedSnapshot } from "../../../plugin/src/preamble/exported-snapshot.js";

interface ReadNode {
  id: string;
  type: string;
  readOnlySource?: Record<string, unknown>;
  children?: ReadNode[];
}

const [todayPath, exportPath] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const raw = process.argv.includes("--raw");

const todayReads = JSON.parse(readFileSync(todayPath, "utf8")) as
  | { nodes: ReadNode[] }
  | { nodes: ReadNode[] }[];
const today = new Map<string, Record<string, unknown>>();
const index = (node: ReadNode) => {
  if (node.readOnlySource && !today.has(node.id)) today.set(node.id, node.readOnlySource);
  node.children?.forEach(index);
};
for (const read of Array.isArray(todayReads) ? todayReads : [todayReads]) read.nodes.forEach(index);

const exported = JSON.parse(readFileSync(exportPath, "utf8")) as {
  document: FigmaDocumentNode;
  styles?: Record<string, Style>;
};
const decoded = restNodeToSnapshot(exported.document, {
  styles: exported.styles,
  tables: componentTablesOf(exported as never),
});
const shaped = raw
  ? decoded
  : sceneShapedSnapshot(decoded, { layout: "free", underComponent: false });

interface Group {
  count: number;
  examples: string[];
}
const groups = new Map<string, Group>();
let compared = 0;
const note = (key: string, example: string) => {
  const group = groups.get(key) ?? { count: 0, examples: [] };
  group.count++;
  if (group.examples.length < 2) group.examples.push(example);
  groups.set(key, group);
};
const clip = (value: unknown) => {
  const text = JSON.stringify(value);
  return text === undefined ? "undefined" : text.length > 140 ? `${text.slice(0, 140)}…` : text;
};

function compare(a: unknown, b: unknown, path: string, type: string, id: string): void {
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  const objects = a && b && typeof a === "object" && typeof b === "object";
  const sameArrays =
    Array.isArray(a) && Array.isArray(b)
      ? a.length === b.length
      : !Array.isArray(a) && !Array.isArray(b);
  if (objects && sameArrays) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      compare(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${Array.isArray(a) ? "[]" : key}`,
        type,
        id,
      );
    return;
  }
  note(`${type} ${path}`, `${id}${path}: today ${clip(a)} | export ${clip(b)}`);
}

// Key order is left out: a script reads fields by name.
const visit = (node: NodeSnapshot) => {
  const expected = today.get(node.id);
  if (expected) {
    compared++;
    const own: Partial<NodeSnapshot> = { ...node };
    delete own.children;
    compare(expected, JSON.parse(JSON.stringify(own)), "", node.type, node.id);
  }
  node.children?.forEach(visit);
};
visit(shaped);

console.log(
  `compared ${compared} nodes of ${today.size} read today; ${groups.size} difference groups`,
);
for (const [key, group] of [...groups].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`${group.count}× ${key}`);
  for (const example of group.examples) console.log(`   ${example}`);
}
