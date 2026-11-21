/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The Figma plugin's installed folder. The user imports its manifest into Figma desktop once; Figma
// re-reads a dev plugin's manifest and files from disk on every run, so a server that replaces the
// files updates the plugin with no re-import (tested live, fig-157). The plugin open during an update
// keeps its old code until the user closes and reopens it.
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveStateDir } from "~/commercial/state-dir.js";
import { Logger } from "~/utils/logger.js";

// The last file written, so a folder an install died in still reads as the older release, and the
// next server to start finishes the job.
const VERSION_FILE = "version.json";
// A lock held longer than this belongs to a server that died mid-install.
const STALE_LOCK_MS = 30_000;
const LOCK_WAIT_MS = 10_000;
const LOCK_POLL_MS = 100;

/** Where the plugin lives on this machine: one folder every server on this state dir shares. */
export function figmaPluginDir(): string {
  return join(resolveStateDir(), "figma-plugin");
}

/** The file a user imports into Figma desktop. */
export function figmaPluginManifestPath(): string {
  return join(figmaPluginDir(), "manifest.json");
}

/**
 * The plugin this package ships, beside the bundle (tsup.config.ts builds it into dist/). Running
 * from source, as tests do, there is none.
 */
export function shippedFigmaPluginDir(): string {
  return fileURLToPath(new URL("./figma-plugin/", import.meta.url));
}

/**
 * Install the shipped plugin in the background, logging what happened. Every relay start calls it
 * (PluginBridge.start): each command that can meet a plugin can also tell its user to import or
 * reopen it, which is only true once the folder holds this release.
 */
export function startFigmaPluginInstall(): void {
  installFigmaPlugin({ shippedDir: shippedFigmaPluginDir(), pluginDir: figmaPluginDir() }).then(
    (install) => {
      const line = describeFigmaPluginInstall(install);
      if (line) Logger.log(line);
    },
    (err: Error) =>
      Logger.log(`Couldn't install the Figma plugin in ${figmaPluginDir()}: ${err.message}`),
  );
}

// Running from source ships nothing to install, so that says nothing.
function describeFigmaPluginInstall(install: FigmaPluginInstall): string | null {
  const dir = figmaPluginDir();
  switch (install.kind) {
    case "installed":
      return install.replaced
        ? `Updated the Figma plugin in ${dir} from v${install.replaced} to v${install.version}.`
        : `Installed the Figma plugin v${install.version} in ${dir}.`;
    case "current":
      return `The Figma plugin in ${dir} is v${install.version}, this server's own.`;
    case "newer-kept":
      return `Kept the newer Figma plugin v${install.installed} in ${dir}; this server ships v${install.shipped}.`;
    case "nothing-shipped":
      return null;
  }
}

export type FigmaPluginInstall =
  | { kind: "installed"; version: string; replaced: string | null }
  | { kind: "current"; version: string }
  | { kind: "newer-kept"; installed: string; shipped: string }
  | { kind: "nothing-shipped" };

/**
 * Bring the installed folder up to the shipped plugin, never down: a server pinned to an older
 * release would otherwise roll back a newer one on every start, and two servers would keep
 * replacing each other's plugin. Each file is written whole under a temporary name and renamed into
 * place, so Figma never reads a torn file, and version.json goes last. Servers starting together
 * take turns through a lock, so two releases' files never mix in one folder.
 */
export async function installFigmaPlugin({
  shippedDir,
  pluginDir,
}: {
  shippedDir: string;
  pluginDir: string;
}): Promise<FigmaPluginInstall> {
  const shipped = await readPluginVersion(shippedDir);
  if (shipped === null) return { kind: "nothing-shipped" };
  const release = await lockPluginFolder(`${pluginDir}.lock`);
  try {
    const installed = await readPluginVersion(pluginDir);
    if (installed !== null) {
      const order = compareReleaseVersions(installed, shipped);
      if (order === 0) return { kind: "current", version: shipped };
      if (order > 0) return { kind: "newer-kept", installed, shipped };
    }
    const files = (await readdir(shippedDir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(shippedDir, join(entry.parentPath, entry.name)))
      .filter((file) => file !== VERSION_FILE);
    for (const file of [...files, VERSION_FILE])
      await replaceFile(join(pluginDir, file), await readFile(join(shippedDir, file)));
    return { kind: "installed", version: shipped, replaced: installed };
  } finally {
    await release();
  }
}

async function replaceFile(target: string, contents: Buffer): Promise<void> {
  const tmp = `${target}.${process.pid}.tmp`;
  await mkdir(dirname(target), { recursive: true });
  try {
    await writeFile(tmp, contents);
    await rename(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

/** The release a plugin folder holds, or null when it holds none (or an unreadable one). */
async function readPluginVersion(dir: string): Promise<string | null> {
  try {
    const { version } = JSON.parse(await readFile(join(dir, VERSION_FILE), "utf8")) as {
      version?: unknown;
    };
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

/** Take the folder's lock (a directory, which mkdir creates or fails on atomically); returns its release. */
async function lockPluginFolder(lock: string): Promise<() => Promise<void>> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  await mkdir(dirname(lock), { recursive: true });
  for (;;) {
    try {
      await mkdir(lock);
      return () => rm(lock, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const held = await stat(lock).then(
      (s) => Date.now() - s.mtimeMs,
      () => 0,
    );
    if (held > STALE_LOCK_MS) await rm(lock, { recursive: true, force: true });
    else if (Date.now() > deadline)
      throw new Error(`another server has held ${lock} for over ${LOCK_WAIT_MS / 1000}s`);
    else await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
}

/**
 * Order two npm release versions (`major.minor.patch`, optionally `-prerelease`): negative when `a`
 * is older. A version that doesn't parse is older than any that does, so a damaged version.json is
 * replaced rather than kept forever.
 */
export function compareReleaseVersions(a: string, b: string): number {
  const pa = parseReleaseVersion(a);
  const pb = parseReleaseVersion(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i];
  if (pa.pre === pb.pre) return 0;
  // A release outranks its own prereleases.
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  return comparePrerelease(pa.pre, pb.pre);
}

function parseReleaseVersion(version: string): { core: number[]; pre: string | null } | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!match) return null;
  return { core: [match[1], match[2], match[3]].map(Number), pre: match[4] ?? null };
}

// Semver's rule: dot-separated identifiers, numeric ones compared as numbers and below alphanumeric.
function comparePrerelease(a: string, b: string): number {
  const ia = a.split(".");
  const ib = b.split(".");
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    if (ia[i] === undefined) return -1;
    if (ib[i] === undefined) return 1;
    const na = /^\d+$/.test(ia[i]) ? Number(ia[i]) : null;
    const nb = /^\d+$/.test(ib[i]) ? Number(ib[i]) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (na !== null) return -1;
    else if (nb !== null) return 1;
    else if (ia[i] !== ib[i]) return ia[i] < ib[i] ? -1 : 1;
  }
  return 0;
}
