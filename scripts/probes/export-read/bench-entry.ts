/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The plugin's export read minus its live calls (fig-208): decode a saved export as
// exported-read.ts does, reshape it as the walk would read it, and simplify the result.
export { restExportToSnapshot } from "@framelink/rest-decode";
export { simplify } from "@framelink/core";
export { sceneShapedSnapshot } from "../../../plugin/src/preamble/exported-snapshot.js";
