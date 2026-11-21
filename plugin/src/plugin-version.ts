/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The plugin release: the figma-developer-mcp version that shipped it, defined by build.mjs at build
// time. Answered beside PROTOCOL_VERSION to the server's HELLO and shown in the panel. Informational:
// the server gates on the protocol alone, and decides whether to update the installed folder from its
// version.json, which the same build writes from the same number.
declare const FRAMELINK_PLUGIN_VERSION: string;

export const PLUGIN_VERSION: string = FRAMELINK_PLUGIN_VERSION;
