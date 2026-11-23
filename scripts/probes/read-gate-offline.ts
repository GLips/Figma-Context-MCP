/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The read gate's offline half: the reference checkout's read code and this checkout's, loaded as two
// separate module graphs, read ONE figma mock document. Every case runs on both and compares whole
// values: the in-sandbox read, its egress copy as the agent receives it, and the warnings it raised.
//
// Two graphs share the mock through the `figma` global, which each graph's scene access reads afresh;
// every other piece of run state (egress registrations, warnings, comment pins) is module-level, so
// each graph keeps its own and nothing leaks between them.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  diffValues,
  formatDifferences,
  partitionDifferences,
  referenceCheckout,
  summarizeExpected,
} from "./read-gate-support.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- the graphs load by runtime path, untyped */
type Flcm = Record<string, (...args: any[]) => Promise<any>>;

interface ReadGraph {
  label: string;
  flcm: Flcm;
  overTheWire(figma: unknown, value: unknown): Promise<unknown>;
  warnings: {
    checkpoint(): { events: number };
    discardFrom(checkpoint: { events: number; conditions: Map<string, unknown> }): void;
    events: readonly unknown[];
  };
}

async function loadReadGraph(label: string, root: string): Promise<ReadGraph> {
  const load = (file: string) =>
    import(pathToFileURL(join(root, "plugin/src/preamble", file)).href) as Promise<any>;
  const [flcm, wire, { warnings }] = await Promise.all([
    load("runtime.ts"),
    load("test-support/paste-back.ts"),
    load("warnings.ts"),
  ]);
  return { label, flcm, overTheWire: wire.overTheWire, warnings };
}

/** What one graph's read answered: the raw value, the agent's egress copy, the warnings it raised. */
interface ReadOutcome {
  raw: unknown;
  egress: unknown;
  warnings: unknown[];
  error?: string;
}

async function readWith(
  graph: ReadGraph,
  figma: unknown,
  read: (flcm: Flcm) => Promise<unknown>,
): Promise<ReadOutcome> {
  const from = graph.warnings.checkpoint().events;
  try {
    const value = await read(graph.flcm);
    const raw = JSON.parse(JSON.stringify(value ?? null));
    const egress = await graph.overTheWire(figma, value);
    return { raw, egress, warnings: graph.warnings.events.slice(from) };
  } catch (error) {
    return {
      raw: null,
      egress: null,
      warnings: graph.warnings.events.slice(from),
      error: String((error as Error)?.message ?? error),
    };
  }
}

interface GateCase {
  name: string;
  read: (flcm: Flcm) => Promise<unknown>;
  /** Run before the read on the mock itself (selection), since it is the user's state, not flcm's. */
  arrange?: () => Promise<void>;
}

// Comment pins the host serves, anchored on scene nodes once they exist.
const commentPins: { nodeId: string; x: number; y: number }[] = [];

function installGateHost(): void {
  (globalThis as any).__flcmHost = {
    callStarted: () => 0,
    callSettled: () => {},
    runCancellation: () => null,
    onCancelled: () => () => {},
    isRunFinished: () => false,
    scratchNodeCreated: () => {},
    scratchNodeRemoved: () => {},
    callServer: async (capability: string) => {
      if (capability === "comments.pins") return { pins: commentPins };
      throw new Error(`the gate host serves no ${capability}`);
    },
  };
}

/** Builds every scene on one page with the CURRENT graph; returns the ids the cases read. */
async function buildScenes(flcm: Flcm, figma: any) {
  const ids: Record<string, string> = {};
  const keyed = (tree: any, key: string): string => {
    const found = (node: any): any =>
      node.key === key ? node : (node.children ?? []).map(found).find(Boolean);
    return found(tree).id;
  };

  // Auto-layout column of rows, an absolute child, hidden nodes, mixed-style text and annotations.
  const layout = await flcm.render({
    type: "FRAME",
    key: "layout",
    width: 360,
    layout: { mode: "column", gap: 12, padding: 16 },
    annotations: [{ text: "The main card" }],
    children: [
      {
        type: "FRAME",
        key: "row",
        width: "fill",
        layout: { mode: "row", gap: 8 },
        children: [
          {
            type: "RECTANGLE",
            key: "chip",
            width: 40,
            height: 40,
            fill: "#ff0000",
            borderRadius: 6,
          },
          {
            type: "TEXT",
            key: "label",
            text: "plain **bold** text",
            annotations: [{ text: "Copy TBD" }],
          },
          { type: "RECTANGLE", key: "hidden-rect", width: 10, height: 10, visible: false },
        ],
      },
      {
        type: "FRAME",
        key: "hidden-frame",
        width: "fill",
        height: 20,
        visible: false,
        children: [{ type: "TEXT", text: "under hidden" }],
      },
      {
        type: "RECTANGLE",
        key: "floaty",
        left: 5,
        top: 7,
        width: 10,
        height: 10,
        stroke: "#00ff00",
        strokeWidth: 2,
      },
      { type: "TEXT", key: "wrap", width: "fill", text: "a wrapping paragraph of text" },
    ],
  });
  ids.layout = layout.id;
  ids.row = keyed(layout, "row");
  ids.label = keyed(layout, "label");
  ids.floaty = keyed(layout, "floaty");
  ids.hiddenFrame = keyed(layout, "hidden-frame");

  // A grid with spanning and aligned cells.
  const grid = await flcm.render({
    type: "FRAME",
    key: "grid",
    width: 300,
    height: 158,
    left: 400,
    top: 0,
    layout: {
      mode: "grid",
      gridTemplateColumns: "80px 1fr",
      gridTemplateRows: "60px 90px",
      gap: "8px 12px",
    },
    children: [
      { type: "RECTANGLE", key: "cell-a", width: "fill", height: "fill" },
      {
        type: "RECTANGLE",
        key: "cell-b",
        width: 20,
        height: 30,
        layout: { justifySelf: "center", alignSelf: "end" },
      },
      {
        type: "FRAME",
        key: "cell-c",
        width: "fill",
        height: "fill",
        layout: { mode: "grid", gridTemplateColumns: "1fr", gridTemplateRows: "1fr" },
        children: [{ type: "RECTANGLE", width: "fill", height: "fill" }],
      },
    ],
  });
  ids.grid = grid.id;
  ids.cellB = keyed(grid, "cell-b");

  // Components: a set with two variants, a plain component nesting an instance, both defined at
  // canvas level, and instances of them (with overrides) inside a frame elsewhere on the page.
  const small = await flcm.component(
    {
      type: "FRAME",
      width: 96,
      height: 32,
      fill: "#111111",
      layout: { mode: "row", padding: 8 },
      children: [{ type: "TEXT", key: "small-label", text: "Go" }],
    },
    { name: "Button" },
  );
  const large = await flcm.component(
    {
      type: "FRAME",
      width: 128,
      height: 44,
      fill: "#111111",
      layout: { mode: "row", padding: 12 },
      children: [{ type: "TEXT", key: "large-label", text: "Go" }],
    },
    { name: "Button" },
  );
  const set = await flcm.variants(
    [
      { component: small, variant: { Size: "Small" } },
      { component: large, variant: { Size: "Large" } },
    ],
    { name: "Button" },
  );
  ids.set = set.id;
  const smallLabel = (await figma.getNodeByIdAsync(small.id)).children[0].id;
  const card = await flcm.component(
    {
      type: "FRAME",
      width: 200,
      layout: { mode: "column", gap: 4 },
      children: [
        { type: "TEXT", key: "card-title", text: "Card" },
        {
          type: "INSTANCE",
          componentId: small.id,
          overrides: { [smallLabel]: { text: "Nested" } },
        },
      ],
    },
    { name: "Card" },
  );
  ids.card = card.id;
  const cardTitle = (await figma.getNodeByIdAsync(card.id)).children[0].id;
  const uses = await flcm.render({
    type: "FRAME",
    key: "uses",
    left: 0,
    top: 600,
    width: 500,
    layout: { mode: "row", gap: 16 },
    children: [
      {
        type: "INSTANCE",
        key: "use-card",
        componentId: card.id,
        overrides: { [cardTitle]: { text: "Edited", fill: "#00ff00" } },
      },
      { type: "INSTANCE", key: "use-large", componentId: large.id },
      { type: "INSTANCE", key: "use-card-plain", componentId: card.id },
    ],
  });
  ids.uses = uses.id;
  ids.useCard = keyed(uses, "use-card");

  // An icon: a free-form frame of vectors only, which projection collapses to IMAGE-SVG.
  const icon = await flcm.render({
    type: "FRAME",
    key: "icon-holder",
    left: 0,
    top: 900,
    width: 100,
    layout: { mode: "row" },
    children: [
      {
        type: "FRAME",
        key: "icon",
        width: 24,
        height: 24,
        children: [
          { type: "VECTOR", key: "icon-path", d: "M0 0 L24 0 L12 24 Z", fill: "#123456" },
          { type: "ELLIPSE", width: 6, height: 6, left: 9, top: 9, fill: "#ffffff" },
        ],
      },
    ],
  });
  ids.iconHolder = icon.id;
  ids.iconPath = keyed(icon, "icon-path");

  // A rotated group and a section holding a frame — neither is authorable through flcm, so the mock's
  // own node constructor builds them.
  const specimen = figma.createFrame();
  const SceneNode = Object.getPrototypeOf(specimen).constructor;
  specimen.remove();
  const holder = figma.createFrame();
  holder.name = "group-holder";
  holder.x = 800;
  holder.y = 0;
  holder.resize(200, 200);
  figma.currentPage.appendChild(holder);
  const group = new SceneNode("GROUP");
  group.name = "rotated-group";
  holder.appendChild(group);
  for (const [x, y] of [
    [10, 10],
    [60, 30],
  ]) {
    const rect = figma.createRectangle();
    rect.x = x;
    rect.y = y;
    rect.resize(30, 20);
    group.appendChild(rect);
  }
  group.rotation = 25;
  ids.groupHolder = holder.id;
  ids.group = group.id;
  const section = new SceneNode("SECTION");
  section.name = "section";
  figma.currentPage.appendChild(section);
  section.x = 0;
  section.y = 1200;
  const inSection = figma.createFrame();
  inSection.name = "artboard-in-section";
  inSection.resize(320, 200);
  section.appendChild(inSection);
  ids.section = section.id;
  ids.inSection = inSection.id;

  // Comment pins: one on the card's label, one on the grid's cell.
  commentPins.push({ nodeId: ids.layout, x: 30, y: 30 }, { nodeId: ids.grid, x: 2, y: 2 });
  return ids;
}

function gateCases(ids: Record<string, string>, figma: any): GateCase[] {
  const page = figma.currentPage.id;
  const select =
    (...nodeIds: string[]) =>
    async () => {
      figma.currentPage.selection = await Promise.all(
        nodeIds.map((id) => figma.getNodeByIdAsync(id)),
      );
    };
  const cases: GateCase[] = [];
  for (const id of [
    "layout",
    "row",
    "label",
    "floaty",
    "hiddenFrame",
    "grid",
    "cellB",
    "set",
    "card",
    "uses",
    "useCard",
    "iconHolder",
    "iconPath",
    "groupHolder",
    "group",
    "section",
    "inSection",
  ])
    cases.push({ name: `get ${id}`, read: (flcm) => flcm.get(ids[id]) });
  cases.push({ name: "get page", read: (flcm) => flcm.get(page) });
  for (const type of [
    "TEXT",
    "FRAME",
    "INSTANCE",
    "RECTANGLE",
    "VECTOR",
    "ELLIPSE",
    "COMPONENT",
    "GROUP",
  ])
    cases.push({ name: `find type ${type}`, read: (flcm) => flcm.find({ type }) });
  cases.push(
    { name: "find name", read: (flcm) => flcm.find({ name: "card" }) },
    { name: "find name regexp", read: (flcm) => flcm.find({ name: /^(Text|Rectangle)/ }) },
    { name: "find key", read: (flcm) => flcm.find({ key: "chip" }) },
    { name: "find hasAnnotations", read: (flcm) => flcm.find({ hasAnnotations: true }) },
    { name: "find within row", read: (flcm) => flcm.find({ within: ids.row }) },
    { name: "find within uses", read: (flcm) => flcm.find({ within: ids.uses }) },
    { name: "find within icon", read: (flcm) => flcm.find({ within: ids.iconHolder }) },
    { name: "find within section", read: (flcm) => flcm.find({ within: ids.section }) },
    { name: "find everything", read: (flcm) => flcm.find() },
    {
      name: "find predicate solid fill",
      read: (flcm) =>
        flcm.find({}, (node: any) => typeof node.fill === "string" && node.fill.startsWith("#")),
    },
    {
      name: "find predicate textStyle",
      read: (flcm) => flcm.find({ type: "TEXT" }, (node: any) => !!node.textStyle),
    },
    {
      name: "find predicate instances",
      read: (flcm) => flcm.find({}, (node: any) => !!node.componentId),
    },
    {
      name: "find predicate within uses",
      read: (flcm) => flcm.find({ within: ids.uses }, () => true),
    },
    {
      name: "find predicate hidden",
      read: (flcm) => flcm.find({}, (node: any) => node.visible === false),
    },
    { name: "findOne key", read: (flcm) => flcm.findOne({ key: "floaty" }) },
    { name: "findOne predicate", read: (flcm) => flcm.findOne({ type: "GROUP" }, () => true) },
    { name: "selection empty", arrange: select(), read: (flcm) => flcm.selection() },
    {
      name: "selection few",
      arrange: select(ids.label, ids.cellB, ids.useCard, ids.iconPath),
      read: (flcm) => flcm.selection(),
    },
    {
      name: "selection roots",
      arrange: select(ids.layout, ids.inSection, ids.group),
      read: (flcm) => flcm.selection(),
    },
  );
  return cases;
}

// Says what was compared, so a pass over nothing (an empty find, a thrown read) can't pass unnoticed.
function outcomeSize({ egress, warnings, error }: ReadOutcome): string {
  if (error) return `both threw: ${error}`;
  const items = Array.isArray(egress) ? `${egress.length} handle(s), ` : "";
  return `${items}${JSON.stringify(egress).length} chars, ${warnings.length} warning(s)`;
}

export async function runOfflineReadGate(): Promise<void> {
  const reference = referenceCheckout();
  const here = join(import.meta.dirname, "../..");
  const [referenceGraph, currentGraph] = await Promise.all([
    loadReadGraph(`reference ${reference.ref}`, reference.root),
    loadReadGraph("current", here),
  ]);
  const { createFigmaMock } = await import(
    pathToFileURL(join(here, "plugin/harness/figma-mock.mjs")).href
  );
  installGateHost();
  const figma = createFigmaMock();
  const ids = await buildScenes(currentGraph.flcm, figma);
  // Building the scenes is writing, and a write's canvas conditions stay held on its nodes for the
  // run. Only the current graph wrote; the reads being compared start from no warnings on both.
  currentGraph.warnings.discardFrom({ events: 0, conditions: new Map() });

  // Read off the document itself, so the allow-list can't drift from the scenes.
  const sectionChildIds = new Set<string>(
    figma.root.children.flatMap((page: any) =>
      page
        .findAllWithCriteria({ types: ["SECTION"] })
        .flatMap((section: any) => section.children.map((child: any) => child.id)),
    ),
  );

  // A read root's parent layout, for the parent gate: every node's live parent, by id.
  const parentLayoutById = new Map<string, string | undefined>(
    figma.root.children.flatMap((page: any) =>
      page
        .findAllWithCriteria({ types: [] })
        .map((node: any) => [node.id, node.parent?.layoutMode] as const),
    ),
  );
  const rootParentLayout = (id: string) => parentLayoutById.get(id);

  let failed = 0;
  let expectedCount = 0;
  const cases = gateCases(ids, figma);
  for (const gateCase of cases) {
    await gateCase.arrange?.();
    const before = await readWith(referenceGraph, figma, gateCase.read);
    await gateCase.arrange?.();
    const after = await readWith(currentGraph, figma, gateCase.read);
    const { expected, unexpected } = partitionDifferences(
      diffValues(before, after),
      sectionChildIds,
      rootParentLayout,
      "offline",
    );
    if (process.env.READ_GATE_DUMP === gateCase.name) console.log(JSON.stringify(after, null, 1));
    if (unexpected.length) {
      failed++;
      console.log(`FAIL ${gateCase.name}\n${formatDifferences(unexpected)}`);
    } else if (expected.length) {
      expectedCount++;
      console.log(
        `EXPECTED ${gateCase.name} — ${summarizeExpected(expected)}\n${formatDifferences(expected, 4)}`,
      );
    } else console.log(`PASS ${gateCase.name} — ${outcomeSize(after)}`);
  }
  console.log(
    `\n${cases.length - failed}/${cases.length} cases match ${reference.ref} (${reference.sha.slice(0, 12)}), ` +
      `${expectedCount} of them only by listed differences.`,
  );
  process.exitCode = failed ? 1 : 0;
}
