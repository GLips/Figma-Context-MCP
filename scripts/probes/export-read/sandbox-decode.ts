/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The export-read probe's in-sandbox decoder: the REST adapter's decode and the core's simplify,
// bundled as one IIFE the probe prepends to its run, so the export path's cost is measured in
// QuickJS rather than in Node.
export { parseRestResponse } from "../../../src/adapters/rest/decode/response.js";
export { simplify, offTreeComponentIds } from "@framelink/core";
