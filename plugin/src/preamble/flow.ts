/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flow — flcm.flow(), the read of a page's or section's prototype: its screens, the links out of
// each, its starting points, and what no viewer can reach or leave. Screenshots can't show a link
// and `get` carries none, so without this an agent wires links it has never seen fire.
//
// The plugin's half is the decode: live reactions into the core's FlowSnapshot. Every word and every
// graph check is the core's (describePrototypeFlow), so a REST producer would read the same.
//
// Units: the plugin API stores transition durations in SECONDS where REST stores ms (the typings'
// own example reads 0.2), so the decode converts. Trigger timers and delays are read as seconds too,
// as the app-prototype session wrote them, though Figma's Trigger page says "Both timeout and delay
// are stored in milliseconds" (text it shares with REST). [unverified: scripts/probes/flow.ts settles it]
import { sceneFigma as figma } from "./scene-access.js";
import { resolveTarget } from "./target.js";
import { FlcmError } from "./flcm-error.js";
import {
  describePrototypeFlow, flowInstanceIdOf, flowVariantChangesOf, isCanvasLevelParentType,
  type FlowSnapshot, type FlowSnapshotAction, type FlowSnapshotReaction, type FlowSnapshotTrigger, type PrototypeFlow, type SnapshotEasing, type SnapshotTransition,
} from "@framelink/core";
import type { Target } from "./ir.js";

type FlowScopeNode = PageNode | SectionNode;
type ReactingNode = SceneNode & ReactionMixin;

export async function flow(target?: Target): Promise<PrototypeFlow> {
  const scope = target === undefined ? figma.currentPage : await flowScope(target);
  const page = pageOf(scope);
  await page.loadAsync();

  const canvas: FlowSnapshot["canvas"] = [];
  const walkCanvas = (container: FlowScopeNode) => {
    for (const child of container.children) {
      canvas.push({ id: child.id, name: child.name, type: child.type, parentId: container.id, parentType: container.type });
      if (child.type === "SECTION") walkCanvas(child);
    }
  };
  walkCanvas(scope);

  const reacting = scope.findAll((node) => reactionsOf(node).length > 0) as ReactingNode[];
  const sources: FlowSnapshot["sources"] = [];
  for (const node of reacting) {
    const reactions = reactionsOf(node).map(decodeReaction);
    sources.push({ id: node.id, name: node.name, type: node.type, canvasId: canvasIdOf(node), ...await variantSetFacts(node, reactions), reactions });
  }

  const instanceComponents: FlowSnapshot["instanceComponents"] = {};
  const components: FlowSnapshot["components"] = {};
  for (const source of sources) {
    const instanceId = flowInstanceIdOf(source);
    if (!instanceId || instanceId in instanceComponents) continue;
    const instance = await figma.getNodeByIdAsync(instanceId) as InstanceNode | null;
    const main = instance && await instance.getMainComponentAsync();
    // A library component's links point into the library file, so they can't be compared here: the
    // instance's links list on its screen instead.
    if (!main || main.remote) {
      instanceComponents[instanceId] = null;
      continue;
    }
    instanceComponents[instanceId] = main.id;
    if (!components[main.id]) components[main.id] = await decodeComponent(main);
  }

  // A variant change shows another state of a component, and that state's links go live with it, so
  // every variant one reaches is read too, each once. A library's can't be read here.
  const changesOf = (reactionLists: readonly (readonly FlowSnapshotReaction[])[]) =>
    reactionLists.flatMap((reactions) => reactions.flatMap((reaction) => flowVariantChangesOf(reaction.actions)));
  const componentReactions = (component: FlowSnapshot["components"][string]) => Object.values(component.reactions).map((node) => node.reactions);
  const pendingStates = changesOf([...sources.map((source) => source.reactions), ...Object.values(components).flatMap(componentReactions)]);
  const unreadable = new Set<string>();
  while (pendingStates.length) {
    const id = pendingStates.shift()!;
    if (!id || components[id] || unreadable.has(id)) continue;
    const node = await figma.getNodeByIdAsync(id);
    if (!node || node.removed || node.type !== "COMPONENT" || node.remote) {
      unreadable.add(id);
      continue;
    }
    components[id] = await decodeComponent(node);
    pendingStates.push(...changesOf(componentReactions(components[id])));
  }

  const destinations: FlowSnapshot["destinations"] = {};
  const reactionLists = [...sources.map((source) => source.reactions), ...Object.values(components).flatMap((c) => Object.values(c.reactions).map((n) => n.reactions))];
  for (const reactions of reactionLists) for (const reaction of reactions) for (const id of destinationIdsOf(reaction.actions)) {
    if (id in destinations) continue;
    const node = await figma.getNodeByIdAsync(id) as SceneNode | null;
    destinations[id] = node && !node.removed ? describeDestination(node) : null;
  }

  return describePrototypeFlow({
    scope: { id: scope.id, name: scope.name, type: scope.type },
    canvas, sources, instanceComponents, components, destinations,
    starts: startsOf(page),
  });
}

async function flowScope(target: Target): Promise<FlowScopeNode> {
  const node = await resolveTarget(target) as SceneNode | PageNode;
  if (node.type === "PAGE" || node.type === "SECTION") return node;
  throw new FlcmError(
    "authoring",
    `a prototype flow is read over a page or a section, not a ${node.type} (${JSON.stringify(node.name)}, ${node.id}). Pass its section or page, or nothing for the current page.`,
  );
}

function pageOf(node: BaseNode): PageNode {
  let at: BaseNode | null = node;
  while (at && at.type !== "PAGE") at = at.parent;
  return at as PageNode;
}

// The node holding `node` directly on a page or section: the screen a link on it belongs to.
function canvasIdOf(node: BaseNode): string {
  let at = node;
  while (at.parent && !isCanvasLevelParentType(at.parent.type)) at = at.parent;
  return at.id;
}

function reactionsOf(node: BaseNode): readonly Reaction[] {
  return "reactions" in node ? (node as ReactingNode).reactions : [];
}

// Flow starting points live on the page. prototypeStartNode is deprecated in both APIs, read only
// when a page has no starting points (an old file's single start).
function startsOf(page: PageNode): FlowSnapshot["starts"] {
  if (page.flowStartingPoints.length) return page.flowStartingPoints.map((start) => ({ nodeId: start.nodeId, name: start.name }));
  return page.prototypeStartNode ? [{ nodeId: page.prototypeStartNode.id }] : [];
}

async function decodeComponent(main: ComponentNode): Promise<FlowSnapshot["components"][string]> {
  const reactions: FlowSnapshot["components"][string]["reactions"] = {};
  for (const node of [main, ...main.findAll((n) => reactionsOf(n).length > 0)]) {
    const own = reactionsOf(node).map(decodeReaction);
    if (own.length) reactions[node.id] = { name: node.name, ...await variantSetFacts(node, own), reactions: own };
  }
  // A variant is named by its axis values; its set's name says which component it is.
  const name = main.parent?.type === "COMPONENT_SET" ? `${main.parent.name}, ${main.name}` : main.name;
  return { id: main.id, name, reactions };
}

function describeDestination(node: SceneNode): FlowSnapshot["destinations"][string] {
  const set = node.type === "COMPONENT" && node.parent?.type === "COMPONENT_SET" ? node.parent : null;
  return { name: node.name, type: node.type, canvasId: canvasIdOf(node), ...(set ? { variant: { ...(node as ComponentNode).variantProperties }, setId: set.id } : {}) };
}

// The set a variant change on `node` changes unless it names another: its nearest instance's or
// component's. Read only for a node that changes a variant, since an instance's costs a lookup.
async function variantSetFacts(node: BaseNode, reactions: readonly FlowSnapshotReaction[]): Promise<{ variantSetId?: string }> {
  if (!reactions.some((reaction) => flowVariantChangesOf(reaction.actions).length)) return {};
  let at: BaseNode | null = node;
  while (at && at.type !== "INSTANCE" && at.type !== "COMPONENT") at = at.parent;
  const component = at?.type === "INSTANCE" ? await at.getMainComponentAsync() : at;
  return component?.parent?.type === "COMPONENT_SET" ? { variantSetId: component.parent.id } : {};
}

function destinationIdsOf(actions: readonly FlowSnapshotAction[]): string[] {
  return actions.flatMap((action) => {
    if (action.type === "NODE") return action.destinationId ? [action.destinationId] : [];
    if (action.type === "CONDITIONAL") return action.blocks.flatMap((block) => destinationIdsOf(block.actions));
    return [];
  });
}

// ---- decode: plugin reactions → plan-neutral snapshot ----

const seconds = (value: number) => value * 1000;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function decodeReaction(reaction: Reaction): FlowSnapshotReaction {
  // `action` is the deprecated single-action form; a reaction written by an old plugin may carry only it.
  const actions = reaction.actions ?? (reaction.action ? [reaction.action] : []);
  return { trigger: reaction.trigger && decodeTrigger(reaction.trigger), actions: actions.map(decodeAction) };
}

function decodeTrigger(trigger: Trigger): FlowSnapshotTrigger {
  switch (trigger.type) {
    case "AFTER_TIMEOUT": return { type: trigger.type, timeoutMs: seconds(trigger.timeout) };
    case "MOUSE_ENTER": case "MOUSE_LEAVE": case "MOUSE_UP": case "MOUSE_DOWN":
      return { type: trigger.type, delayMs: seconds(trigger.delay) };
    case "ON_KEY_DOWN": return { type: trigger.type, device: trigger.device, keyCodes: [...trigger.keyCodes] };
    case "ON_MEDIA_HIT": return { type: trigger.type, mediaHitTimeMs: seconds(trigger.mediaHitTime) };
    default: return { type: trigger.type };
  }
}

function decodeAction(action: Action): FlowSnapshotAction {
  switch (action.type) {
    case "BACK": case "CLOSE": return { type: action.type };
    case "URL": return { type: "URL", url: action.url, ...(action.openInNewTab ? { openInNewTab: true } : {}) };
    case "SET_VARIABLE":
      return { type: "SET_VARIABLE", variableId: action.variableId, ...(action.variableValue !== undefined ? { value: plain(action.variableValue) } : {}) };
    case "SET_VARIABLE_MODE": return { type: "SET_VARIABLE_MODE", collectionId: action.variableCollectionId, modeId: action.variableModeId };
    case "UPDATE_MEDIA_RUNTIME":
      return {
        type: "UPDATE_MEDIA_RUNTIME", destinationId: action.destinationId ?? null, mediaAction: action.mediaAction,
        ...("amountToSkip" in action ? { amountToSkip: action.amountToSkip } : {}),
        ...("newTimestamp" in action ? { newTimestamp: action.newTimestamp } : {}),
      };
    case "CONDITIONAL":
      return {
        type: "CONDITIONAL",
        blocks: action.conditionalBlocks.map((block) => ({
          ...(block.condition !== undefined ? { condition: plain(block.condition) } : {}),
          actions: block.actions.map(decodeAction),
        })),
      };
    case "NODE": {
      // preserveScrollPosition is the deprecated inverse of resetScrollPosition.
      const resetScrollPosition = action.resetScrollPosition ?? (action.preserveScrollPosition === undefined ? undefined : !action.preserveScrollPosition);
      return {
        type: "NODE", destinationId: action.destinationId, navigation: action.navigation,
        transition: action.transition && decodeTransition(action.transition),
        ...(resetScrollPosition !== undefined ? { resetScrollPosition } : {}),
        ...(action.resetVideoPosition !== undefined ? { resetVideoPosition: action.resetVideoPosition } : {}),
        ...(action.resetInteractiveComponents !== undefined ? { resetInteractiveComponents: action.resetInteractiveComponents } : {}),
        ...(action.overlayRelativePosition ? { overlayRelativePosition: { x: action.overlayRelativePosition.x, y: action.overlayRelativePosition.y } } : {}),
      };
    }
  }
}

function decodeTransition(transition: Transition): SnapshotTransition {
  const durationMs = seconds(transition.duration);
  const easing = decodeEasing(transition.easing);
  return "direction" in transition
    ? { type: transition.type, direction: transition.direction, matchLayers: transition.matchLayers, durationMs, easing }
    : { type: transition.type, durationMs, easing };
}

// The typings mark a custom curve's numbers optional, but Figma always sets them on the curve type
// that uses them: the custom types are exactly the ones its easing panel edits by number.
function decodeEasing(easing: Easing): SnapshotEasing {
  switch (easing.type) {
    case "CUSTOM_CUBIC_BEZIER": return { type: easing.type, bezier: { ...easing.easingFunctionCubicBezier! } };
    case "CUSTOM_SPRING": return { type: easing.type, spring: { ...easing.easingFunctionSpring! } };
    default: return { type: easing.type };
  }
}
