/**
 * The prototype graph flcm.flow returns: Figma's prototype links (reactions) spelled in web words,
 * grouped by screen, with the checks an agent can't make by looking: dead ends, unreachable screens
 * and broken links.
 *
 * One core, two producers (ADR-0004): a producer decodes its native reactions into `FlowSnapshot`
 * (milliseconds, Figma's shared enum names, no API types), and this module alone turns that into the
 * agent's words. The plugin is the only producer today; REST's `interactions` decode to the same shape.
 *
 * Each link entry, minus `from`, is the spelling a future `interactions: [...]` spec prop would take,
 * and each start what a future `flcm.flow.start` would take (ADR-0007): a read is a spec.
 */
import { componentPath, definitionId } from "./instance-path.js";
import { cssTransitionFromSnapshot, printCssTransition } from "./css-values/index.js";
import { isArtboard } from "./simplify.js";
import type { SnapshotTransition } from "./snapshot.js";
import { stableStringify } from "./utils.js";

// ---------------------------------------------------------------------------
// Snapshot: what a producer hands the core. Every trigger and transition time is in ms, whatever
// the wire used; media actions keep the wire's own numbers.
// ---------------------------------------------------------------------------

export type FlowSnapshotTrigger =
  | { type: "ON_CLICK" | "ON_HOVER" | "ON_PRESS" | "ON_DRAG" | "ON_MEDIA_END" }
  | { type: "AFTER_TIMEOUT"; timeoutMs: number }
  | { type: "MOUSE_ENTER" | "MOUSE_LEAVE" | "MOUSE_UP" | "MOUSE_DOWN"; delayMs: number }
  | { type: "ON_KEY_DOWN"; device: string; keyCodes: number[] }
  | { type: "ON_MEDIA_HIT"; mediaHitTimeMs: number };

export type FlowSnapshotNavigation = "NAVIGATE" | "SWAP" | "OVERLAY" | "SCROLL_TO" | "CHANGE_TO";

export type FlowSnapshotAction =
  | { type: "BACK" | "CLOSE" }
  | { type: "URL"; url: string; openInNewTab?: boolean }
  | {
      type: "NODE";
      destinationId: string | null;
      navigation: FlowSnapshotNavigation;
      transition: SnapshotTransition | null;
      resetScrollPosition?: boolean;
      resetVideoPosition?: boolean;
      resetInteractiveComponents?: boolean;
      overlayRelativePosition?: { x: number; y: number };
    }
  | { type: "CONDITIONAL"; blocks: { condition?: unknown; actions: FlowSnapshotAction[] }[] }
  | { type: "SET_VARIABLE"; variableId: string | null; value?: unknown }
  | { type: "SET_VARIABLE_MODE"; collectionId: string | null; modeId: string | null }
  // Media fields pass through in the wire's own units: no flcm word reads them yet.
  | {
      type: "UPDATE_MEDIA_RUNTIME";
      destinationId: string | null;
      mediaAction: string;
      amountToSkip?: number;
      newTimestamp?: number;
    };

export interface FlowSnapshotReaction {
  trigger: FlowSnapshotTrigger | null;
  actions: FlowSnapshotAction[];
}

/** A node in scope that carries reactions. */
export interface FlowSnapshotSource {
  id: string;
  name: string;
  type: string;
  /** The canvas-level node holding it (its nearest ancestor-or-self whose parent is a page or section). */
  canvasId: string;
  /** The instances it sits in or is, innermost first, up to its canvas-level node; absent when none. */
  instanceIds?: string[];
  reactions: FlowSnapshotReaction[];
}

/** A node directly inside the scope or a section within it, in document order. */
export interface FlowSnapshotCanvasNode {
  id: string;
  name: string;
  type: string;
  /** The page or section holding it: the scope itself, or a section in it. */
  parentId: string;
  parentType: string;
}

/** A readable main component: the reactions on it and its descendants, by id in its own id space. */
export interface FlowSnapshotComponent {
  id: string;
  name: string;
  /** Its component set, when it is a variant. */
  setId?: string;
  /**
   * Each node carrying reactions, with the instances it sits in or is inside the component, innermost
   * first, in the component's id space; absent when none.
   */
  reactions: Record<
    string,
    { name: string; instanceIds?: string[]; reactions: FlowSnapshotReaction[] }
  >;
}

/** An instance's main component and its set, or null when it can't be read (a library's). */
export type FlowSnapshotInstance = { mainId: string; setId?: string } | null;

export interface FlowSnapshotDestination {
  name: string;
  type: string;
  /** Its canvas-level node, as `FlowSnapshotSource.canvasId`. */
  canvasId: string;
  /** A variant's axis values and its component set, for CHANGE_TO. */
  variant?: Record<string, string>;
  setId?: string;
}

export interface FlowSnapshot {
  scope: FlowScope;
  canvas: FlowSnapshotCanvasNode[];
  sources: FlowSnapshotSource[];
  /**
   * The outermost instance of every source, and every instance in the `instanceIds` of a node that
   * changes a variant, in either id space.
   */
  instances: Record<string, FlowSnapshotInstance>;
  /**
   * Each readable main component an instance in scope draws from, and every variant a variant change
   * reaches from those or from a source, transitively.
   */
  components: Record<string, FlowSnapshotComponent>;
  /** Every id a reaction names; null when no live node has it. */
  destinations: Record<string, FlowSnapshotDestination | null>;
  /** The sections holding a section scope, innermost first: a link to one leads back into the scope. */
  enclosingSectionIds: string[];
  /** The page's starting points, unscoped: the core keeps those inside the scope. */
  starts: { nodeId: string; name?: string }[];
}

// ---------------------------------------------------------------------------
// Words: what the agent reads.
// ---------------------------------------------------------------------------

export interface FlowScope {
  id: string;
  name: string;
  type: "PAGE" | "SECTION";
}

export type FlowEvent =
  | "click"
  | "hover"
  | "press"
  | "drag"
  | "mouseenter"
  | "mouseleave"
  | "mousedown"
  | "mouseup"
  | "keydown"
  | "ended"
  | "timeupdate";

/** When a link fires: `on` an event, or `after` ms on the screen. */
export interface FlowTriggerWords {
  /** null when the reaction has no trigger: nothing fires it. */
  on?: FlowEvent | null;
  /** AFTER_TIMEOUT: ms after the screen opens. */
  after?: number;
  /** A mouse event's hold, in ms, when not 0. */
  delay?: number;
  /** keydown on a keyboard: a chord, as KeyboardEvent.key names. */
  keys?: string[];
  /** keydown on a game controller, or a keyboard code with no key name. */
  device?: string;
  keyCodes?: number[];
  /** timeupdate: the media time it fires at, in ms. */
  at?: number;
}

interface FlowTransitionWords {
  transition?: string;
}

/**
 * Each flag only when on. Whether a screen should reset is a design choice an agent can't guess, so
 * an absent flag means exactly "not reset", never "Figma's default".
 */
interface FlowNodeActionFlags {
  resetScroll?: true;
  resetVideo?: true;
  resetState?: true;
}

export type FlowActionWords =
  | ({ go: string | null } & FlowTransitionWords & FlowNodeActionFlags)
  // Replaces what shows: the screen, or the overlay it sits in, with no history entry added.
  | ({ swap: string | null } & FlowTransitionWords & FlowNodeActionFlags)
  | ({ open: string | null; overlayOffset?: { x: number; y: number } } & FlowTransitionWords &
      FlowNodeActionFlags)
  | ({ scrollTo: string | null } & FlowTransitionWords)
  // `of` names the component set changed when it isn't the source's own, as a nested instance
  // changing its parent's variant.
  | ({ variant: Record<string, string>; of?: string } & FlowTransitionWords)
  | { back: true }
  | { close: true }
  | { url: string; target?: "_blank" }
  // Words without a web spelling keep Figma's action type, so no link is dropped.
  | ({ action: "CHANGE_TO"; destinationId: string | null } & FlowTransitionWords)
  | { action: "SET_VARIABLE"; variableId: string | null; value?: unknown }
  | { action: "SET_VARIABLE_MODE"; collectionId: string | null; modeId: string | null }
  | {
      action: "UPDATE_MEDIA_RUNTIME";
      media: string;
      destinationId?: string;
      amountToSkip?: number;
      newTimestamp?: number;
    }
  | { action: "CONDITIONAL"; branches: { if?: unknown; actions: FlowActionWords[] }[] };

/** One reaction: its trigger's words, then its one action's words, or `actions` when it has several. */
export type FlowLink = FlowTriggerWords & (FlowActionWords | { actions: FlowActionWords[] });

export interface FlowLinkSource {
  id: string;
  name: string;
}

/** A link where it was found: `from` names the source, absent when it is the screen or component itself. */
export type FlowSourcedLink = { from?: FlowLinkSource } & FlowLink;

export interface FlowStart {
  name?: string;
  screen: string;
}

export interface FlowScreen {
  id: string;
  name: string;
  links?: FlowSourcedLink[];
  /** Components whose links this screen's instances carry unchanged, listed once under `components`. */
  inherits?: string[];
}

export interface FlowComponent {
  id: string;
  name: string;
  links: FlowSourcedLink[];
}

/**
 * A listed link that names a node no longer there (null: it names none). The link stays listed where
 * it lives; only its missing destinations drop out of the graph checks, never a working sibling.
 */
export type FlowBrokenLink = ({ screen: string } | { component: string }) & {
  from?: FlowLinkSource;
  missing: (string | null)[];
};

export interface PrototypeFlow {
  scope: FlowScope;
  starts: FlowStart[];
  screens: FlowScreen[];
  components?: FlowComponent[];
  /** Screens outside the scope that a link goes to, so every destination resolves within the result. */
  elsewhere?: { id: string; name: string }[];
  /** Sections a link goes to, which open a frame inside them: in the scope, or holding it. */
  sections?: { id: string; name: string }[];
  /** Screens with no link out. Empty means none. */
  deadEnds: string[];
  /** Screens no start reaches. Absent when the scope has no start. */
  unreachable?: string[];
  /** Empty means none. */
  broken: FlowBrokenLink[];
  note?: string;
}

export const NO_FLOW_START_NOTE =
  "No flow starts here, so nothing was checked for reachability. A starting point is set in Figma's prototype panel, or with raw figma.* (page.flowStartingPoints).";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const EVENT_OF: Record<string, FlowEvent> = {
  ON_CLICK: "click",
  ON_HOVER: "hover",
  ON_PRESS: "press",
  ON_DRAG: "drag",
  MOUSE_ENTER: "mouseenter",
  MOUSE_LEAVE: "mouseleave",
  MOUSE_DOWN: "mousedown",
  MOUSE_UP: "mouseup",
  ON_KEY_DOWN: "keydown",
  ON_MEDIA_END: "ended",
  ON_MEDIA_HIT: "timeupdate",
};

// Negative space: MOUSE_ENTER/LEAVE's `deprecatedVersion` is not read. It marks a legacy trigger
// Figma keeps for old files, and no write would create one.
export function flowTriggerWords(trigger: FlowSnapshotTrigger | null): FlowTriggerWords {
  if (!trigger) return { on: null };
  switch (trigger.type) {
    case "AFTER_TIMEOUT":
      return { after: ms(trigger.timeoutMs) };
    case "MOUSE_ENTER":
    case "MOUSE_LEAVE":
    case "MOUSE_UP":
    case "MOUSE_DOWN":
      return {
        on: EVENT_OF[trigger.type],
        ...(ms(trigger.delayMs) ? { delay: ms(trigger.delayMs) } : {}),
      };
    case "ON_KEY_DOWN": {
      const keys = trigger.device === "KEYBOARD" ? keyNames(trigger.keyCodes) : undefined;
      return keys
        ? { on: "keydown", keys }
        : {
            on: "keydown",
            ...(trigger.device === "KEYBOARD" ? {} : { device: trigger.device }),
            keyCodes: [...trigger.keyCodes],
          };
    }
    case "ON_MEDIA_HIT":
      return { on: "timeupdate", at: ms(trigger.mediaHitTimeMs) };
    default:
      return { on: EVENT_OF[trigger.type] };
  }
}

// Figma records keydown triggers as legacy DOM keyCodes. A chord with any code outside this table
// keeps its codes rather than half its names.
const KEY_NAMES: Record<number, string> = {
  8: "Backspace",
  9: "Tab",
  13: "Enter",
  16: "Shift",
  17: "Control",
  18: "Alt",
  27: "Escape",
  32: " ",
  33: "PageUp",
  34: "PageDown",
  35: "End",
  36: "Home",
  37: "ArrowLeft",
  38: "ArrowUp",
  39: "ArrowRight",
  40: "ArrowDown",
  46: "Delete",
  91: "Meta",
  186: ";",
  187: "=",
  188: ",",
  189: "-",
  190: ".",
  191: "/",
  192: "`",
  219: "[",
  220: "\\",
  221: "]",
  222: "'",
};
function keyName(code: number): string | undefined {
  if (code >= 65 && code <= 90) return String.fromCharCode(code + 32);
  if (code >= 48 && code <= 57) return String.fromCharCode(code);
  if (code >= 112 && code <= 123) return "F" + (code - 111);
  return KEY_NAMES[code];
}
function keyNames(codes: readonly number[]): string[] | undefined {
  const names = codes.map(keyName);
  return codes.length && names.every((name) => name !== undefined)
    ? (names as string[])
    : undefined;
}

const ms = (value: number) => Math.round(value);

/** What spelling an action needs beyond itself: the destinations, and the source's own variant set. */
interface FlowSpellingContext {
  destinations: FlowSnapshot["destinations"];
  variantSetId?: string;
}

function flowActionWords(
  action: FlowSnapshotAction,
  context: FlowSpellingContext,
): FlowActionWords {
  switch (action.type) {
    case "BACK":
      return { back: true };
    case "CLOSE":
      return { close: true };
    case "URL":
      return { url: action.url, ...(action.openInNewTab ? { target: "_blank" as const } : {}) };
    case "SET_VARIABLE":
      return {
        action: "SET_VARIABLE",
        variableId: action.variableId,
        ...(action.value !== undefined ? { value: action.value } : {}),
      };
    case "SET_VARIABLE_MODE":
      return {
        action: "SET_VARIABLE_MODE",
        collectionId: action.collectionId,
        modeId: action.modeId,
      };
    case "UPDATE_MEDIA_RUNTIME":
      return {
        action: "UPDATE_MEDIA_RUNTIME",
        media: action.mediaAction,
        ...(action.destinationId ? { destinationId: action.destinationId } : {}),
        ...(action.amountToSkip !== undefined ? { amountToSkip: action.amountToSkip } : {}),
        ...(action.newTimestamp !== undefined ? { newTimestamp: action.newTimestamp } : {}),
      };
    case "CONDITIONAL":
      return {
        action: "CONDITIONAL",
        branches: action.blocks.map((block) => ({
          ...(block.condition !== undefined ? { if: block.condition } : {}),
          actions: block.actions.map((inner) => flowActionWords(inner, context)),
        })),
      };
    case "NODE":
      return nodeActionWords(action, context);
  }
}

function nodeActionWords(
  action: Extract<FlowSnapshotAction, { type: "NODE" }>,
  { destinations, variantSetId }: FlowSpellingContext,
): FlowActionWords {
  const transition: FlowTransitionWords = action.transition
    ? { transition: printCssTransition(cssTransitionFromSnapshot(action.transition)) }
    : {};
  const flags: FlowNodeActionFlags = {
    ...(action.resetScrollPosition ? { resetScroll: true } : {}),
    ...(action.resetVideoPosition ? { resetVideo: true } : {}),
    ...(action.resetInteractiveComponents ? { resetState: true } : {}),
  };
  const to = action.destinationId;
  switch (action.navigation) {
    case "NAVIGATE":
      return { go: to, ...transition, ...flags };
    case "SWAP":
      return { swap: to, ...transition, ...flags };
    case "OVERLAY":
      return {
        open: to,
        ...(action.overlayRelativePosition
          ? { overlayOffset: { ...action.overlayRelativePosition } }
          : {}),
        ...transition,
        ...flags,
      };
    case "SCROLL_TO":
      return { scrollTo: to, ...transition };
    case "CHANGE_TO": {
      const destination = to ? destinations[to] : undefined;
      if (!destination?.variant) return { action: "CHANGE_TO", destinationId: to, ...transition };
      const of =
        destination.setId && destination.setId !== variantSetId ? destination.setId : undefined;
      return { variant: { ...destination.variant }, ...(of ? { of } : {}), ...transition };
    }
  }
}

export function flowLinkWords(
  reaction: FlowSnapshotReaction,
  context: FlowSpellingContext,
): FlowLink {
  const trigger = flowTriggerWords(reaction.trigger);
  const actions = reaction.actions.map((action) => flowActionWords(action, context));
  return actions.length === 1 ? { ...trigger, ...actions[0] } : { ...trigger, actions };
}

// ---------------------------------------------------------------------------
// Model: what each action does to the viewer, read from the snapshot. The checks run on this, never
// on the words, so a spelling choice can't change a verdict.
// ---------------------------------------------------------------------------

type FlowEdge =
  // `to` is the node it names, null when it names none.
  | { kind: "navigate" | "swap" | "overlay" | "scroll"; to: string | null }
  // `state` is the variant it switches to, null when it names none.
  | { kind: "change-state"; state: string | null }
  | { kind: "back" | "close" | "url" | "other" };

/**
 * Every edge a reaction's actions may take. A conditional's branches are alternatives and actions
 * run in sequence, but each check asks only whether some edge can be taken, so all of them join one
 * list, and a broken branch never hides a working one.
 */
function flowEdgesOf(actions: readonly FlowSnapshotAction[]): FlowEdge[] {
  return actions.flatMap((action): FlowEdge[] => {
    switch (action.type) {
      case "BACK":
        return [{ kind: "back" }];
      case "CLOSE":
        return [{ kind: "close" }];
      case "URL":
        return [{ kind: "url" }];
      case "CONDITIONAL":
        return action.blocks.flatMap((block) => flowEdgesOf(block.actions));
      case "NODE":
        return [nodeEdge(action)];
      // Variables, media: nothing a viewer is taken to.
      default:
        return [{ kind: "other" }];
    }
  });
}

function nodeEdge(action: Extract<FlowSnapshotAction, { type: "NODE" }>): FlowEdge {
  const to = action.destinationId;
  switch (action.navigation) {
    case "NAVIGATE":
      return { kind: "navigate", to };
    case "SWAP":
      return { kind: "swap", to };
    case "OVERLAY":
      return { kind: "overlay", to };
    case "SCROLL_TO":
      return { kind: "scroll", to };
    // A variant change is never broken: on a library component's instance its variants may not
    // resolve in this file at all, and a missing one changes nothing anyway.
    case "CHANGE_TO":
      return { kind: "change-state", state: to };
  }
}

/**
 * The variants a reaction's actions may switch to. Each one's own links go live once it shows, so
 * the producer reads every variant this reaches, and the core counts their links.
 */
export function flowVariantChangesOf(actions: readonly FlowSnapshotAction[]): (string | null)[] {
  return flowEdgesOf(actions).flatMap((edge) => (edge.kind === "change-state" ? [edge.state] : []));
}

/** The outermost instance a source sits in or is: the one whose component's links it may inherit. */
const outermostInstanceOf = (source: FlowSnapshotSource) =>
  source.instanceIds?.[source.instanceIds.length - 1];

/**
 * Which instances carry their component's links unchanged: every node of the component that carries
 * links has its counterpart in the instance with exactly the same links, and the instance adds none.
 * An instance that changes, adds or drops any link lists all of its links on its screen, so a screen
 * never claims a component link it doesn't fire.
 *
 * Not describeInstanceChanges (components.ts): that diffs an instance's styling against its
 * component, and never sees reactions. Link inheritance is decided here, by comparing reactions alone.
 */
function unchangedInstances(snapshot: FlowSnapshot): Map<string, FlowSnapshotComponent> {
  const sourcesByInstance = new Map<string, FlowSnapshotSource[]>();
  for (const source of snapshot.sources) {
    const instanceId = outermostInstanceOf(source);
    if (instanceId)
      sourcesByInstance.set(instanceId, [...(sourcesByInstance.get(instanceId) ?? []), source]);
  }
  const unchanged = new Map<string, FlowSnapshotComponent>();
  for (const [instanceId, sources] of sourcesByInstance) {
    const componentId = snapshot.instances[instanceId]?.mainId;
    const component = componentId ? snapshot.components[componentId] : undefined;
    if (!component || sources.length !== Object.keys(component.reactions).length) continue;
    const matches = sources.every((source) => {
      // Ids follow instance-path.ts: never parse them here.
      const nodeId =
        source.id === instanceId
          ? component.id
          : definitionId(componentPath(source.id, instanceId));
      const drawnFrom = component.reactions[nodeId];
      return (
        !!drawnFrom && stableStringify(drawnFrom.reactions) === stableStringify(source.reactions)
      );
    });
    if (matches) unchanged.set(instanceId, component);
  }
  return unchanged;
}

/**
 * What a variant change switches: the instance it acts on, by a key unique on its screen, and the
 * variant that instance shows until changed. A state is read inside its holder's own id space, so a
 * nested instance's key carries its holder's (`holder>nested`).
 */
interface FlowStateHolder {
  key: string;
  shows?: string;
  setId?: string;
}

/**
 * The holder a change to `stateId` acts on: the innermost instance around the firing node whose
 * component is in the target's set, else the holder the node is drawn inside. With neither, the
 * variant stands alone, so its links still count: that can hide a dead end, never invent one.
 */
function flowStateHolderOf(
  snapshot: FlowSnapshot,
  stateId: string,
  instanceIds: readonly string[],
  within?: FlowStateHolder,
): FlowStateHolder {
  const setId = snapshot.destinations[stateId]?.setId;
  if (setId) {
    for (const id of instanceIds) {
      const instance = snapshot.instances[id];
      if (instance?.setId === setId)
        return { key: (within ? within.key + ">" : "") + id, shows: instance.mainId, setId };
    }
    if (within?.setId === setId) return within;
  }
  return { key: "standalone:" + stateId };
}

/**
 * The component states each canvas node can switch an instance into, and the edges they add. Each
 * instance is followed on its own: it starts from its own links, overrides included, and a change
 * back to the variant it shows returns to those links, not its component's. A state it switches into
 * fires that variant's component links, and those may change it, or an instance inside it, again.
 */
function componentStatesOn(
  snapshot: FlowSnapshot,
  firing: (reactions: readonly FlowSnapshotReaction[]) => FlowEdge[],
): Map<string, { stateIds: string[]; edges: FlowEdge[] }> {
  const statesOn = new Map<string, { stateIds: string[]; edges: FlowEdge[] }>();
  const seenOn = new Map<string, Set<string>>();
  for (const source of snapshot.sources) {
    const seen = seenOn.get(source.canvasId) ?? new Set<string>();
    seenOn.set(source.canvasId, seen);
    const on = statesOn.get(source.canvasId) ?? { stateIds: [], edges: [] };
    const enter = (
      stateId: string | null,
      instanceIds: readonly string[],
      within?: FlowStateHolder,
    ) => {
      if (!stateId) return;
      const holder = flowStateHolderOf(snapshot, stateId, instanceIds, within);
      const state = snapshot.components[stateId];
      if (holder.shows === stateId || !state || seen.has(holder.key + "@" + stateId)) return;
      seen.add(holder.key + "@" + stateId);
      if (!on.stateIds.includes(stateId)) on.stateIds.push(stateId);
      // The holder keeps the variant it showed first: a change back to it returns to its own links.
      const showing = { ...holder, setId: state.setId };
      for (const node of Object.values(state.reactions)) {
        const edges = firing(node.reactions);
        on.edges.push(...edges);
        for (const edge of edges)
          if (edge.kind === "change-state") enter(edge.state, node.instanceIds ?? [], showing);
      }
    };
    for (const edge of firing(source.reactions))
      if (edge.kind === "change-state") enter(edge.state, source.instanceIds ?? []);
    if (on.stateIds.length) statesOn.set(source.canvasId, on);
  }
  return statesOn;
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

/**
 * The prototype graph of one scope. The links an unchanged instance carries are its component's, so
 * they are listed once under `components` and counted for each screen holding such an instance.
 */
export function describePrototypeFlow(snapshot: FlowSnapshot): PrototypeFlow {
  const { destinations } = snapshot;
  const inScope = new Map(snapshot.canvas.map((node) => [node.id, node]));
  const unchanged = unchangedInstances(snapshot);
  const resolves = (id: string | null): id is string => id !== null && !!destinations[id];
  const parentOf = new Map(snapshot.canvas.map((node) => [node.id, node.parentId]));
  const within = (nodeId: string, sectionId: string) => {
    for (let at = parentOf.get(nodeId); at !== undefined; at = parentOf.get(at))
      if (at === sectionId) return true;
    return false;
  };
  /**
   * The canvas nodes an edge may show next, when it lands somewhere that exists. A section in scope,
   * or holding it, is a doorway, never a screen: Figma opens the frame of it the viewer last visited
   * (its help page on sections in prototyping); a first visit opens its first frame (scripts/probes/
   * flow.ts, live). Which frame was last visited is runtime state, so every frame inside counts as one
   * the link may show. That can hide an unreachable frame, never invent one.
   */
  const isDoorway = (id: string) =>
    destinations[id]?.type === "SECTION" &&
    (id === snapshot.scope.id || inScope.has(id) || snapshot.enclosingSectionIds.includes(id));
  const showsNext = (edge: FlowEdge): string[] => {
    if (!(edge.kind === "navigate" || edge.kind === "swap" || edge.kind === "overlay")) return [];
    if (!resolves(edge.to)) return [];
    const destination = destinations[edge.to]!;
    if (!isDoorway(edge.to)) return [destination.canvasId];
    // A section holding the scope holds every frame in it.
    const holdsScope =
      edge.to === snapshot.scope.id || snapshot.enclosingSectionIds.includes(edge.to);
    return snapshot.canvas
      .filter(
        (node) =>
          isArtboard(node.type, node.parentType) && (holdsScope || within(node.id, edge.to!)),
      )
      .map((node) => node.id);
  };
  // A go or open back to the screen itself (a tab bar's own tab, a logo linking home from home)
  // leaves nowhere.
  const leaves = (edge: FlowEdge, screenId: string) => {
    if (edge.kind === "back" || edge.kind === "close" || edge.kind === "url") return true;
    return showsNext(edge).some((next) => next !== screenId);
  };

  // The checks count every reaction a screen holds, inherited ones included; one with no trigger
  // can't fire, so it adds no edge.
  const edgesOn = new Map<string, FlowEdge[]>();
  const firing = (reactions: readonly FlowSnapshotReaction[]) =>
    reactions.flatMap((reaction) => (reaction.trigger ? flowEdgesOf(reaction.actions) : []));
  for (const source of snapshot.sources)
    edgesOn.set(source.canvasId, [
      ...(edgesOn.get(source.canvasId) ?? []),
      ...firing(source.reactions),
    ]);
  const statesOn = componentStatesOn(snapshot, firing);
  for (const [canvasId, { edges }] of statesOn) edgesOn.get(canvasId)!.push(...edges);

  const starts: FlowStart[] = snapshot.starts
    .filter((start) => inScope.has(start.nodeId))
    .map((start) => ({ ...(start.name ? { name: start.name } : {}), screen: start.nodeId }));

  // Screens: the artboards and starts, then any canvas-level node in scope a screen's link shows,
  // until none is added. A link on any other canvas-level node (a main component, a loose group)
  // belongs to no screen: it is not listed, and names no screen.
  const screenIds = new Set(
    snapshot.canvas.filter((node) => isArtboard(node.type, node.parentType)).map((node) => node.id),
  );
  for (const start of starts) screenIds.add(start.screen);
  const pending = [...screenIds];
  while (pending.length)
    for (const edge of edgesOn.get(pending.pop()!) ?? [])
      for (const next of showsNext(edge))
        if (inScope.has(next) && !screenIds.has(next)) {
          screenIds.add(next);
          pending.push(next);
        }
  const screens = snapshot.canvas.filter((node) => screenIds.has(node.id));

  const shown = new Map<string, FlowSourcedLink[]>();
  const broken: FlowBrokenLink[] = [];
  const elsewhere = new Map<string, string>();
  const sections = new Map<string, string>();
  const list = (
    owner: { screen: string } | { component: string },
    ownerId: string,
    source: { id: string; name: string; variantSetId?: string },
    reactions: readonly FlowSnapshotReaction[],
  ) => {
    const from = source.id === ownerId ? {} : { from: { id: source.id, name: source.name } };
    const context = { destinations, variantSetId: source.variantSetId };
    for (const reaction of reactions) {
      shown.set(ownerId, [
        ...(shown.get(ownerId) ?? []),
        { ...from, ...flowLinkWords(reaction, context) },
      ]);
      const edges = flowEdgesOf(reaction.actions);
      const missing = edges.flatMap((edge) =>
        "to" in edge && !resolves(edge.to) ? [edge.to] : [],
      );
      if (missing.length) broken.push({ ...owner, ...from, missing });
      for (const edge of edges)
        if (showsNext(edge).some((next) => !inScope.has(next)) && "to" in edge)
          elsewhere.set(edge.to!, destinations[edge.to!]!.name);
        else if ("to" in edge && edge.to && isDoorway(edge.to))
          sections.set(edge.to, destinations[edge.to]!.name);
    }
  };
  // A variant change acts on the set of the nearest instance around its node, or of the component
  // it is drawn in, unless it names another.
  const ownSetOf = (instanceIds: readonly string[] | undefined, componentSetId?: string) =>
    instanceIds?.length ? snapshot.instances[instanceIds[0]]?.setId : componentSetId;

  const inherits = new Map<string, Set<string>>();
  for (const source of snapshot.sources) {
    if (!screenIds.has(source.canvasId)) continue;
    const instanceId = outermostInstanceOf(source);
    const inheritedFrom = instanceId ? unchanged.get(instanceId)?.id : undefined;
    if (inheritedFrom)
      inherits.set(
        source.canvasId,
        (inherits.get(source.canvasId) ?? new Set()).add(inheritedFrom),
      );
    else
      list(
        { screen: source.canvasId },
        source.canvasId,
        { ...source, variantSetId: ownSetOf(source.instanceIds) },
        source.reactions,
      );
  }
  const usedComponents = [
    ...new Set([
      ...[...inherits.values()].flatMap((ids) => [...ids]),
      ...[...statesOn].flatMap(([canvasId, { stateIds }]) =>
        screenIds.has(canvasId) ? stateIds : [],
      ),
    ]),
  ];
  for (const componentId of usedComponents) {
    const component = snapshot.components[componentId];
    for (const [nodeId, node] of Object.entries(component.reactions))
      list(
        { component: componentId },
        componentId,
        { id: nodeId, name: node.name, variantSetId: ownSetOf(node.instanceIds, component.setId) },
        node.reactions,
      );
  }

  const screenEntries: FlowScreen[] = screens.map((screen) => {
    const links = shown.get(screen.id);
    const inherited = inherits.get(screen.id);
    return {
      id: screen.id,
      name: screen.name,
      ...(links ? { links } : {}),
      ...(inherited ? { inherits: [...inherited] } : {}),
    };
  });
  const components: FlowComponent[] = usedComponents.map((id) => ({
    id,
    name: snapshot.components[id].name,
    links: shown.get(id) ?? [],
  }));

  const deadEnds = screens
    .filter((screen) => !(edgesOn.get(screen.id) ?? []).some((edge) => leaves(edge, screen.id)))
    .map((screen) => screen.id);

  const flow: PrototypeFlow = {
    scope: { ...snapshot.scope },
    starts,
    screens: screenEntries,
    ...(components.length ? { components } : {}),
    ...(elsewhere.size ? { elsewhere: [...elsewhere].map(([id, name]) => ({ id, name })) } : {}),
    ...(sections.size ? { sections: [...sections].map(([id, name]) => ({ id, name })) } : {}),
    deadEnds,
    broken,
  };
  if (!starts.length) return { ...flow, note: NO_FLOW_START_NOTE };

  const reached = new Set<string>();
  const queue = starts.map((start) => start.screen);
  while (queue.length) {
    const screenId = queue.shift()!;
    if (reached.has(screenId)) continue;
    reached.add(screenId);
    for (const edge of edgesOn.get(screenId) ?? [])
      for (const next of showsNext(edge)) if (screenIds.has(next)) queue.push(next);
  }
  return {
    ...flow,
    unreachable: screens.filter((screen) => !reached.has(screen.id)).map((screen) => screen.id),
  };
}
