/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The read gate's shared pieces: the reference checkout, and comparing whole values (read-gate.ts).

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SCENE_FIELDS_BY_TYPE } from "../../plugin/src/preamble/scene-fields.js";

/** The read path before fig-176 changed it. */
const DEFAULT_REFERENCE = "c3b3795";

export interface ReferenceCheckout {
  ref: string;
  sha: string;
  root: string;
}

/**
 * The reference ref checked out with its dependencies installed, made on first use and reused after.
 * It lives under the repo's .agent_cache (gitignored) so it never lands outside the project.
 */
export function referenceCheckout(): ReferenceCheckout {
  const ref = process.env.READ_GATE_REFERENCE ?? DEFAULT_REFERENCE;
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const sha = git("rev-parse", "--verify", `${ref}^{commit}`);
  const root = join(
    git("rev-parse", "--show-toplevel"),
    ".agent_cache",
    "worktrees",
    `read-gate-${sha.slice(0, 12)}`,
  );
  if (!existsSync(join(root, "node_modules"))) {
    if (!existsSync(root)) git("worktree", "add", "--detach", root, sha);
    // Offline: the store already holds this lockfile's packages from the main checkout's install.
    execFileSync("pnpm", ["install", "--frozen-lockfile", "--offline"], {
      cwd: root,
      stdio: "inherit",
    });
  }
  return { ref, sha, root };
}

/** One difference between two values, at a JSON path. */
export interface ValueDifference {
  path: string;
  /** The last path step, and the current side's object holding it (for allow-listing by node id). */
  key?: string;
  holder?: unknown;
  /** The current side's containers from the root down to `holder`, each with the key that left it. */
  trail?: readonly { key: string; value: unknown }[];
  reference: unknown;
  current: unknown;
}

const MISSING = Symbol("missing");

/** Every leaf where the two values differ; keys present on one side only show the other as missing. */
export function diffValues(
  reference: unknown,
  current: unknown,
  path = "$",
  step?: { key: string; holder: unknown; trail: readonly { key: string; value: unknown }[] },
): ValueDifference[] {
  if (isDeepStrictEqual(reference, current)) return [];
  const bothObjects =
    reference !== null &&
    current !== null &&
    typeof reference === "object" &&
    typeof current === "object" &&
    Array.isArray(reference) === Array.isArray(current);
  if (!bothObjects) return [{ path, ...step, reference, current }];
  const left = reference as Record<string, unknown>;
  const right = current as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].flatMap((key) =>
    diffValues(
      key in left ? left[key] : MISSING,
      key in right ? right[key] : MISSING,
      Array.isArray(reference) ? `${path}[${key}]` : `${path}.${key}`,
      { key, holder: current, trail: [...(step?.trail ?? []), { key, value: current }] },
    ),
  );
}

/**
 * The listed fig-176 change: a SECTION is a layout parent, so its direct child now reads with
 * `left`/`top` against it wherever it is read alone. Only that pair, only added (never changed or
 * removed), and only on a node object whose id names a section's direct child in this document.
 */
export function isExpectedSectionChildPlacement(
  difference: ValueDifference,
  sectionChildIds: ReadonlySet<string>,
): boolean {
  const { key, holder, reference, current } = difference;
  if (reference !== MISSING || current === MISSING || (key !== "left" && key !== "top"))
    return false;
  const id = (holder as { id?: unknown } | null)?.id;
  return typeof id === "string" && sectionChildIds.has(id);
}

/**
 * The tables the snapshot-field rule reads, from THIS checkout's scene-fields.ts. A snapshot field
 * built from other plugin properties names them; every other field is its own property.
 */
export const SNAPSHOT_GATE_TABLES = {
  declared: SCENE_FIELDS_BY_TYPE as Record<string, readonly string[]>,
  sources: { ownSize: ["width", "height"], ownOrigin: ["x", "y"] } as Record<string, string[]>,
  flex: ["layoutAlign", "layoutGrow"],
  grid: [
    "gridColumnAnchorIndex",
    "gridRowAnchorIndex",
    "gridColumnSpan",
    "gridRowSpan",
    "gridChildHorizontalAlign",
    "gridChildVerticalAlign",
  ],
};

/**
 * Why a snapshot field may be absent now where the reference copied it, or null. JavaScript source,
 * because the live gate runs this same rule in the sandbox to strip the raw value before hashing.
 * (a) the node's type doesn't declare the property: the reference copied a value Figma (or the mock)
 * served anyway; (b) a child-layout property its parent's layout doesn't apply.
 */
export const SNAPSHOT_GATE_RULE_JS = `function snapshotGateReason(tables, snapshotType, field, parentLayoutMode) {
  const type = snapshotType === "REGULAR_POLYGON" ? "POLYGON" : snapshotType === "CANVAS" ? "PAGE" : snapshotType;
  const declared = tables.declared[type];
  const sources = tables.sources[field] || [field];
  if (declared && !sources.some((source) => declared.includes(source))) return "type-gated field";
  const layout = parentLayoutMode === "GRID" ? "grid"
    : parentLayoutMode === "HORIZONTAL" || parentLayoutMode === "VERTICAL" ? "flex" : "free";
  if (tables.flex.includes(field) && layout !== "flex") return "parent-gated field";
  if (tables.grid.includes(field) && layout !== "grid") return "parent-gated field";
  return null;
}`;

type SnapshotGateReason = "type-gated field" | "parent-gated field";
const snapshotGateReason = new Function(`return ${SNAPSHOT_GATE_RULE_JS}`)() as (
  tables: typeof SNAPSHOT_GATE_TABLES,
  snapshotType: string,
  field: string,
  parentLayoutMode: string | undefined,
) => SnapshotGateReason | null;

/**
 * Where a read node sits, for the parent gate: the node holding a `children` array it is in (that
 * node's snapshot layoutMode), else it is a read root, whose parent the document answers.
 */
export type RootParentLayout = (nodeId: string) => string | undefined;

/** Which gate run is comparing: the figma mock's reads, or the live file's. */
export type ReadGateMode = "offline" | "live";

/** A listed difference's label, or null when the difference fails the gate. */
export function expectedDifferenceReason(
  difference: ValueDifference,
  sectionChildIds: ReadonlySet<string>,
  rootParentLayout: RootParentLayout,
  mode: ReadGateMode,
): string | null {
  if (isExpectedSectionChildPlacement(difference, sectionChildIds))
    return "section child placement";
  const { key, trail = [], reference, current } = difference;
  // The session-budget notice names how much the read held in the sandbox. The snapshot leaving out
  // fields its node lacks holds less; only a smaller number is allowed.
  const held = (value: unknown) =>
    typeof value === "string"
      ? /^\[warn\] session\.last was dropped: this session held ([\d.]+) MB/.exec(value)
      : null;
  const [before, after] = [held(reference), held(current)];
  if (before && after && Number(after[1]) < Number(before[1])) return "smaller session notice";
  // A cut's size is the JSON length of the in-sandbox data it stands for, so gated fields leaving
  // that data shrink it. Only a smaller size is allowed: the data itself is compared (offline) or
  // hashed (live) whole elsewhere, so a real loss still fails there.
  if (
    trail.at(-2)?.key === "elided" &&
    typeof reference === "number" &&
    typeof current === "number" &&
    current < reference
  )
    return "smaller cut size";
  // The mock answers every property on every node, so the reference read finds a value Figma never
  // declares on that type. Live, Figma answers only what the type declares, so a derived field that
  // goes missing there is a real loss.
  const derived = mode === "offline" ? derivedFromGatedField(difference) : null;
  if (derived) return derived;
  // Only `<node>.readOnlySource.<field>`, present before and absent now.
  if (reference === MISSING || current !== MISSING || key === undefined) return null;
  const node = trail.at(-2);
  if (node?.key !== "readOnlySource") return null;
  const source = trail.at(-1)!.value as { type?: unknown };
  if (typeof source.type !== "string") return null;
  const list = trail.at(-3);
  const owner = trail.at(-4);
  const ownerSource =
    list && Array.isArray(list.value) && owner?.key === "children"
      ? (owner.value as { readOnlySource?: { layoutMode?: string } }).readOnlySource
      : undefined;
  const parentLayout = ownerSource
    ? ownerSource.layoutMode
    : rootParentLayout((node.value as { id: string }).id);
  return snapshotGateReason(SNAPSHOT_GATE_TABLES, source.type, key, parentLayout);
}

// The simplified fields the core derives from one snapshot property each, which a type-gated property
// takes with it: `constraints` from constraints, `mixBlendMode` from blendMode.
export const DERIVED_FROM: Record<string, string> = {
  constraints: "constraints",
  mixBlendMode: "blendMode",
};

function derivedFromGatedField({
  key,
  trail = [],
  reference,
  current,
}: ValueDifference): string | null {
  if (reference === MISSING || current !== MISSING || !key || !(key in DERIVED_FROM)) return null;
  const node = trail.at(-1)?.value as { readOnlySource?: { type?: unknown } } | undefined;
  const type = node?.readOnlySource?.type;
  if (typeof type !== "string") return null;
  return snapshotGateReason(SNAPSHOT_GATE_TABLES, type, DERIVED_FROM[key], undefined) ===
    "type-gated field"
    ? "type-gated field"
    : null;
}

/** Splits differences into the expected (listed, labelled) ones and the rest, which fail the gate. */
export function partitionDifferences(
  differences: ValueDifference[],
  sectionChildIds: ReadonlySet<string>,
  rootParentLayout: RootParentLayout,
  mode: ReadGateMode,
): { expected: (ValueDifference & { reason: string })[]; unexpected: ValueDifference[] } {
  const expected: (ValueDifference & { reason: string })[] = [];
  const unexpected: ValueDifference[] = [];
  for (const difference of differences) {
    const reason = expectedDifferenceReason(difference, sectionChildIds, rootParentLayout, mode);
    if (reason) expected.push({ ...difference, reason });
    else unexpected.push(difference);
  }
  return { expected, unexpected };
}

/** "3 section child placement, 40 parent-gated field": what an EXPECTED line allowed. */
export function summarizeExpected(expected: readonly { reason: string }[]): string {
  const counts = new Map<string, number>();
  for (const { reason } of expected) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].map(([reason, count]) => `${count} ${reason}`).join(", ");
}

const shown = (value: unknown) =>
  value === MISSING ? "(missing)" : (JSON.stringify(value)?.slice(0, 160) ?? "undefined");

/** A readable diff, capped so one bad scene can't bury the rest. */
export function formatDifferences(differences: ValueDifference[], limit = 12): string {
  const lines = differences
    .slice(0, limit)
    .map(
      (d) =>
        `    ${d.path}\n      reference: ${shown(d.reference)}\n      current:   ${shown(d.current)}`,
    );
  if (differences.length > limit) lines.push(`    … and ${differences.length - limit} more`);
  return lines.join("\n");
}
