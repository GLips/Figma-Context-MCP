/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// OFFLINE (fig-202): every difference between today's in-script read and the export path's, as the
// live probe saved them (export-read.ts). Nodes pair by id; each difference is grouped under the
// node's type and its field path with array indices dropped, counted, and shown by two examples.
//   pnpm tsx scripts/probes/export-read/diff.ts <today.json> <export-path.json>
// Each file holds `{ nodes, components }`, or an array of them (the Website subtrees).

import { readFileSync } from "node:fs";

interface Read {
  nodes: Node[];
  components?: Record<string, unknown>;
}
interface Node {
  id: string;
  type: string;
  children?: Node[];
  [key: string]: unknown;
}

const [todayPath, exportPath] = process.argv.slice(2);
const load = (path: string): Read[] => {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Read | Read[];
  return Array.isArray(parsed) ? parsed : [parsed];
};
const today = load(todayPath);
const exported = load(exportPath);

interface Group {
  count: number;
  examples: { id: string; path: string; today: unknown; exported: unknown }[];
}
const groups = new Map<string, Group>();
const note = (group: string, id: string, path: string, a: unknown, b: unknown) => {
  const entry = groups.get(group) ?? { count: 0, examples: [] };
  entry.count++;
  if (entry.examples.length < 2)
    entry.examples.push({ id, path, today: clip(a), exported: clip(b) });
  groups.set(group, entry);
};
const clip = (value: unknown) => {
  const text = JSON.stringify(value);
  return text === undefined || text.length <= 160 ? value : `${text.slice(0, 160)}…`;
};

function index(reads: Read[]): Map<string, Node> {
  const byId = new Map<string, Node>();
  const walk = (node: Node) => {
    byId.set(node.id, node);
    for (const child of node.children ?? []) walk(child);
  };
  for (const read of reads) for (const node of read.nodes) walk(node);
  return byId;
}

function compare(a: unknown, b: unknown, path: string, node: Node): void {
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  const group = `${node.type} ${path.replace(/\.\d+/g, "[]")}`;
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) {
      note(`${group} (length)`, node.id, path, a.length, b.length);
      return;
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      // Children pair by id below, not by position.
      if (path === "" && key === "children") continue;
      compare(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${key}`,
        node,
      );
    }
    return;
  }
  note(group, node.id, path, a, b);
}

const todayNodes = index(today);
const exportNodes = index(exported);
for (const [id, node] of todayNodes) {
  const twin = exportNodes.get(id);
  if (!twin) note(`${node.type} (only in today's read)`, id, "", node.name, undefined);
  else {
    compare(node, twin, "", node);
    const childIds = (n: Node) => (n.children ?? []).map((c) => c.id);
    if (JSON.stringify(childIds(node)) !== JSON.stringify(childIds(twin)))
      note(
        `${node.type} children (ids or order)`,
        id,
        ".children",
        childIds(node).length,
        childIds(twin).length,
      );
  }
}
for (const [id, node] of exportNodes)
  if (!todayNodes.has(id))
    note(`${node.type} (only in the export path)`, id, "", undefined, node.name);

const components = (reads: Read[]) =>
  Object.assign({}, ...reads.map((r) => r.components ?? {})) as Record<string, unknown>;
const todayComponents = components(today);
const exportComponents = components(exported);
for (const key of new Set([...Object.keys(todayComponents), ...Object.keys(exportComponents)]))
  compare(todayComponents[key], exportComponents[key], ".entry", {
    id: `components.${key}`,
    type: "components",
  });

console.log(
  `today ${todayNodes.size} nodes, export path ${exportNodes.size} nodes, ${groups.size} difference groups`,
);
for (const [group, { count, examples }] of [...groups].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`\n${count}× ${group}`);
  for (const example of examples)
    console.log(
      `   ${example.id}${example.path}: today ${JSON.stringify(example.today)} | export ${JSON.stringify(example.exported)}`,
    );
}
