import type { NodeSnapshot } from "../snapshot.js";

/** The px box a CSS value resolves against: a node's own (pre-rotation) width and height. */
export interface CssBox {
  readonly width: number;
  readonly height: number;
}

/** The box of a value with no node behind it (a paint style, a variable): normalized space. */
export const UNIT_CSS_BOX: CssBox = { width: 1, height: 1 };

/**
 * The one rule for which box a node's CSS values mean: its own size, else its page-space AABB, else
 * the unit box. Warning: the AABB is only the own box when the node is unrotated. REST omits own
 * size near odd multiples of 45°, where the plugin always has it, so the two producers can describe
 * such a node against different boxes.
 */
export function resolveNodeCssBox(
  node: Pick<NodeSnapshot, "ownSize" | "absoluteBoundingBox">,
): CssBox {
  return node.ownSize ?? node.absoluteBoundingBox ?? UNIT_CSS_BOX;
}
