/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// THE READ GATE (fig-176): the plugin's reads must return exactly what the reference read returns,
// apart from a short list of expected differences. The reference is a git ref, never a copied module:
// it is checked out once into a cached worktree, and its read code (offline) or preamble (live) runs
// side by side with this checkout's against the same document.
//
//   pnpm read-gate offline   both read graphs over one figma mock, every scene and verb compared
//   pnpm read-gate live      both preambles against the live file's big pages, compared and timed
//
// READ_GATE_REFERENCE picks the reference ref (default: the branch before fig-176's read changes).
// Delete this gate once the live run matches: it exists only to prove that change.

const mode = process.argv[2];
if (mode === "offline") await (await import("./read-gate-offline.js")).runOfflineReadGate();
else if (mode === "live") await (await import("./read-gate-live.js")).runLiveReadGate();
else {
  console.error("usage: pnpm read-gate offline | live");
  process.exit(2);
}
