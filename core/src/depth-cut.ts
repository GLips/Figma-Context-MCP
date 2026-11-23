import type { DepthCutCounts, NodeSnapshot } from "./snapshot.js";

/**
 * What a depth limit leaves out under a node the read stops at, or undefined when nothing is left
 * out (a leaf, an empty container). Counted on the snapshot tree; where the producer stopped further
 * down, its own counts stand in for the unread rest. A container whose list the producer never
 * fetched (a whole-file REST read) counts as unknown, never as empty.
 */
export function depthCutCounts(snapshot: NodeSnapshot): DepthCutCounts | undefined {
  if (snapshot.children?.length) {
    return { children: snapshot.children.length, descendants: descendantsOf(snapshot) };
  }
  if (snapshot.depthCutCounts) return { ...snapshot.depthCutCounts };
  if (snapshot.children === undefined && CONTAINER_TYPES.has(snapshot.type)) {
    return { children: null, descendants: null };
  }
  return undefined;
}

function descendantsOf(node: NodeSnapshot): number | null {
  if (node.children) {
    let total = 0;
    for (const child of node.children) {
      const below = descendantsOf(child);
      if (below === null) return null;
      total += 1 + below;
    }
    return total;
  }
  if (node.depthCutCounts) return node.depthCutCounts.descendants;
  return CONTAINER_TYPES.has(node.type) ? null : 0;
}

const CONTAINER_TYPES = new Set([
  "DOCUMENT",
  "CANVAS",
  "PAGE",
  "FRAME",
  "GROUP",
  "INSTANCE",
  "COMPONENT",
  "COMPONENT_SET",
  "SECTION",
  "SLOT",
  "BOOLEAN_OPERATION",
]);
