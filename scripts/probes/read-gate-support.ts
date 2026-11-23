/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The read gate's shared pieces: the reference checkout, and comparing whole values (read-gate.ts).

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

/** The read path before fig-176 changed it. */
const DEFAULT_REFERENCE = "513ad1a";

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
  reference: unknown;
  current: unknown;
}

const MISSING = Symbol("missing");

/** Every leaf where the two values differ; keys present on one side only show the other as missing. */
export function diffValues(reference: unknown, current: unknown, path = "$"): ValueDifference[] {
  if (isDeepStrictEqual(reference, current)) return [];
  const bothObjects =
    reference !== null &&
    current !== null &&
    typeof reference === "object" &&
    typeof current === "object" &&
    Array.isArray(reference) === Array.isArray(current);
  if (!bothObjects) return [{ path, reference, current }];
  const left = reference as Record<string, unknown>;
  const right = current as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].flatMap((key) =>
    diffValues(
      key in left ? left[key] : MISSING,
      key in right ? right[key] : MISSING,
      Array.isArray(reference) ? `${path}[${key}]` : `${path}.${key}`,
    ),
  );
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
