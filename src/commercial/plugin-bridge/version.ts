/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { join } from "node:path";
import { PROTOCOL_VERSION, type HelloReply } from "@framelink/plugin/protocol";

// The compatibility policy for the hello exchange. On connect the plugin reports its versions
// (HELLO → HELLO_RESULT); the server gates them here and, on any mismatch, REFUSES to drive it and
// tells the human which side to update. The protocol and its changelog live in the plugin's protocol
// module, built into both sides from one file, so the server requires exactly the version it was
// built with — a newer plugin's FlcmHost is as foreign to this server's preamble as an older one's.
// pluginVersion is the release string, shown to the human; gating is by protocol.

/**
 * The refusal text for a plugin this server won't drive, or null when it speaks this server's exact
 * protocol. `null` is a plugin that never answered HELLO with a HELLO_RESULT (one predating it
 * ERRORs, a silent one times out, a malformed answer parses to nothing).
 *
 * Every missing version is the FLOOR (protocol 0) and refused like any other older plugin: a
 * runtime that can't name its wire contract is exactly the runtime agent code must not run against.
 * A nudge appended to a result the plugin already executed would tell the human to update AFTER the
 * wrong runtime touched their document.
 *
 * `installed` is the protocol of the plugin folder this server installs into (plugin-folder.ts), or
 * null when it holds none: reopening an older plugin only helps once that folder speaks this
 * server's protocol, so the refusal says so only then.
 */
export function refuseProtocolSkew(
  version: HelloReply | null,
  installed: { dir: string; protocol: number | null },
): string | null {
  const protocol = version?.protocolVersion ?? 0;
  if (protocol === PROTOCOL_VERSION) return null;
  const reported = version?.pluginVersion
    ? `plugin v${version.pluginVersion} (protocol v${protocol})`
    : `the connected plugin (protocol v${protocol})`;
  const holds =
    installed.protocol === null ? "holds no plugin" : `holds protocol v${installed.protocol}`;
  const fix =
    protocol > PROTOCOL_VERSION
      ? `is newer, so nothing was run. Fix: update this Framelink MCP server to the latest ` +
        `figma-developer-mcp, restart it, then retry.`
      : installed.protocol === PROTOCOL_VERSION
        ? `is older, so nothing was run. Fix: this server has already updated the plugin's files, ` +
          `so in Figma, close the Framelink plugin and open it again, then retry.`
        : `is older, so nothing was run, and reopening it won't help: the plugin folder this server ` +
          `installs into, ${installed.dir}, ${holds}, not this server's protocol. Fix: update this ` +
          `Framelink MCP server to the latest figma-developer-mcp and restart it (its log says why ` +
          `the folder wasn't updated), then in Figma close the Framelink plugin and open it again.`;
  return (
    `⚠️ Framelink won't drive this Figma plugin: the server speaks protocol v${PROTOCOL_VERSION} and ` +
    `${reported} ${fix}`
  );
}

/**
 * The refusal for a plugin running another build than `expected`, the one a live probe just
 * installed into `folder`, or null when it runs that build or nothing is expected. Same protocol, so
 * the skew check passed, but Figma loads a new build only when the plugin is opened again. Reopening
 * helps only if Figma loads that folder and nothing has replaced its build since, so both are said.
 */
export function refuseStalePluginBuild(
  version: HelloReply | null,
  expected: string | undefined,
  folder: { dir: string; build: string | null },
): string | null {
  if (expected === undefined || version?.pluginBuild === expected) return null;
  const replaced =
    folder.build === expected
      ? ""
      : ` That folder no longer holds it: it now holds ${folder.build === null ? "no plugin" : `build ${folder.build}`}, so another server replaced it; stop that server or rerun.`;
  return (
    `The Framelink plugin is still running build ${version?.pluginBuild ?? "(unnamed)"}, not ` +
    `${expected}, which this checkout just installed, so nothing was run. Reopen the Framelink ` +
    `plugin imported from ${join(folder.dir, "manifest.json")}, then rerun; if it is still stale, ` +
    `another server may have replaced that folder.${replaced}`
  );
}
