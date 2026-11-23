import type { NodeSnapshot, SnapshotEffect } from "../snapshot.js";
import {
  cssEffectFromSnapshot,
  printCssEffectStack,
  type PrintedCssEffects,
} from "../css-values/index.js";
import { isVisible } from "../utils.js";

/** A node's `effects` as the read spells it: the effects codec's printed bag. */
export type SimplifiedEffects = PrintedCssEffects;

export function buildSimplifiedEffects(n: NodeSnapshot): SimplifiedEffects {
  return n.effects ? simplifyEffectStack(n.effects, n.type === "TEXT") : {};
}

/**
 * An effect stack in the read's `effects` spelling — a node's own, or an effect style's value.
 * Figma stores effects bottom-first and CSS lists them top-first, so the stack reverses once here;
 * a hidden effect has no CSS spelling and is left out.
 */
export function simplifyEffectStack(stack: SnapshotEffect[], onText: boolean): SimplifiedEffects {
  const effects = stack.filter(isVisible).reverse().map(cssEffectFromSnapshot);
  return printCssEffectStack(effects, { text: onText });
}
