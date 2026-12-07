/**
 * The REST decode: a Figma REST node (or Figma's own `JSON_REST_V1` export, the same shape) into
 * the core's `NodeSnapshot`. Both producers read through it: the server over HTTP, and the plugin
 * from `exportAsync`. Envelopes, response selection and logging stay with each caller.
 */
export { restNodeToSnapshot, type RestDecodeOptions } from "./node-to-snapshot.js";
export {
  componentTablesOf,
  mainComponentOf,
  type RestComponentTables,
} from "./component-tables.js";
export type { RestDropReporter } from "./paint.js";
