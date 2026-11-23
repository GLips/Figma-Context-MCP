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
import { componentPath, definitionId, isSublayerId, outermostInstanceId } from "./instance-path.js";
import { isArtboard } from "./simplify.js";
import { stableStringify } from "./utils.js";

// ---------------------------------------------------------------------------
// Snapshot: what a producer hands the core. Every duration is in ms, whatever the wire used.
// ---------------------------------------------------------------------------

export type FlowSnapshotTrigger =
  | { type: "ON_CLICK" | "ON_HOVER" | "ON_PRESS" | "ON_DRAG" | "ON_MEDIA_END" }
  | { type: "AFTER_TIMEOUT"; timeoutMs: number }
  | { type: "MOUSE_ENTER" | "MOUSE_LEAVE" | "MOUSE_UP" | "MOUSE_DOWN"; delayMs: number }
  | { type: "ON_KEY_DOWN"; device: string; keyCodes: number[] }
  | { type: "ON_MEDIA_HIT"; mediaHitTimeMs: number };

export type FlowSnapshotDirection = "LEFT" | "RIGHT" | "TOP" | "BOTTOM";

export interface FlowSnapshotEasing {
  type: string;
  bezier?: { x1: number; y1: number; x2: number; y2: number };
  spring?: { mass: number; stiffness: number; damping: number; initialVelocity: number };
}

export interface FlowSnapshotTransition {
  type: string;
  /** Only on MOVE_IN, MOVE_OUT, PUSH, SLIDE_IN and SLIDE_OUT. */
  direction?: FlowSnapshotDirection;
  matchLayers?: boolean;
  durationMs: number;
  easing: FlowSnapshotEasing;
}

export type FlowSnapshotNavigation = "NAVIGATE" | "SWAP" | "OVERLAY" | "SCROLL_TO" | "CHANGE_TO";

export type FlowSnapshotAction =
  | { type: "BACK" | "CLOSE" }
  | { type: "URL"; url: string; openInNewTab?: boolean }
  | {
      type: "NODE";
      destinationId: string | null;
      navigation: FlowSnapshotNavigation;
      transition: FlowSnapshotTransition | null;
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
  reactions: FlowSnapshotReaction[];
}

/** A node directly inside the scope or a section within it, in document order. */
export interface FlowSnapshotCanvasNode {
  id: string;
  name: string;
  type: string;
  parentType: string;
}

/** A readable main component: the reactions on it and its descendants, by id in its own id space. */
export interface FlowSnapshotComponent {
  id: string;
  name: string;
  reactions: Record<string, { name: string; reactions: FlowSnapshotReaction[] }>;
}

export interface FlowSnapshotDestination {
  name: string;
  type: string;
  /** Its canvas-level node, as `FlowSnapshotSource.canvasId`. */
  canvasId: string;
  /** A variant's axis values, for CHANGE_TO. */
  variant?: Record<string, string>;
}

export interface FlowSnapshot {
  scope: FlowScope;
  canvas: FlowSnapshotCanvasNode[];
  sources: FlowSnapshotSource[];
  /** The main component of each outermost instance a source sits in, or null when it can't be read (a library's). */
  instanceComponents: Record<string, string | null>;
  components: Record<string, FlowSnapshotComponent>;
  /** Every id a reaction names; null when no live node has it. */
  destinations: Record<string, FlowSnapshotDestination | null>;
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
  on?: FlowEvent;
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

interface FlowNodeActionFlags {
  resetScroll?: boolean;
  resetVideo?: boolean;
  resetState?: boolean;
}

export type FlowActionWords =
  | ({ go: string | null; replace?: true } & FlowTransitionWords & FlowNodeActionFlags)
  | ({ open: string | null; overlayOffset?: { x: number; y: number } } & FlowTransitionWords &
      FlowNodeActionFlags)
  | ({ scrollTo: string | null } & FlowTransitionWords)
  | ({ variant: Record<string, string> } & FlowTransitionWords)
  | { back: true }
  | { close: true }
  | { url: string; target?: "_blank" }
  // Words without a web spelling keep Figma's action type, so no link is dropped.
  | { action: "CHANGE_TO"; destinationId: string | null }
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

/** A link whose destination no longer exists, kept out of `links` and of the graph checks. */
export type FlowBrokenLink = ({ screen: string } | { component: string }) & FlowSourcedLink;

export interface PrototypeFlow {
  scope: FlowScope;
  starts: FlowStart[];
  screens: FlowScreen[];
  components?: FlowComponent[];
  /** Screens outside the scope that a link goes to, so every destination resolves within the result. */
  elsewhere?: { id: string; name: string }[];
  /** Screens with no link out. Empty means none. */
  deadEnds: string[];
  /** Screens no start reaches. Absent when the scope has no start. */
  unreachable?: string[];
  /** Empty means none. */
  broken: FlowBrokenLink[];
  note?: string;
}

/**
 * Figma's settings for a transition it creates, so a transition left at them spells only its kind.
 * [unverified: from memory, pending scripts/probes/flow.ts]
 */
export const FIGMA_NEW_TRANSITION_DEFAULTS = { durationMs: 300, easing: "EASE_OUT" } as const;

/** The NODE action flags a new link carries. [unverified: pending scripts/probes/flow.ts] */
export const FIGMA_NODE_ACTION_FLAG_DEFAULTS = {
  resetScrollPosition: false,
  resetVideoPosition: false,
  resetInteractiveComponents: false,
} as const;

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
  if (!trigger) return {};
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

/**
 * A transition as one CSS-like shorthand: kind, direction, then duration and easing where they
 * differ from a new transition's. Figma's direction is the way the moving screen travels (LEFT: it
 * moves leftward), so an incoming screen is named by the edge it comes from (`from-right`), and an
 * outgoing one by the edge it leaves through (`to-left`). [unverified: pending scripts/probes/flow.ts]
 */
export function flowTransitionShorthand(transition: FlowSnapshotTransition): string {
  const words = [kebab(transition.type)];
  if (transition.direction) {
    const outgoing = transition.type === "MOVE_OUT" || transition.type === "SLIDE_OUT";
    words.push(
      outgoing
        ? "to-" + EDGE[transition.direction]
        : "from-" + EDGE[OPPOSITE[transition.direction]],
    );
  }
  if (transition.matchLayers && transition.type !== "SMART_ANIMATE") words.push("match-layers");
  if (ms(transition.durationMs) !== FIGMA_NEW_TRANSITION_DEFAULTS.durationMs)
    words.push(ms(transition.durationMs) + "ms");
  if (transition.easing.type !== FIGMA_NEW_TRANSITION_DEFAULTS.easing)
    words.push(easingWord(transition.easing));
  return words.join(" ");
}

const EDGE: Record<FlowSnapshotDirection, string> = {
  LEFT: "left",
  RIGHT: "right",
  TOP: "top",
  BOTTOM: "bottom",
};
const OPPOSITE: Record<FlowSnapshotDirection, FlowSnapshotDirection> = {
  LEFT: "RIGHT",
  RIGHT: "LEFT",
  TOP: "BOTTOM",
  BOTTOM: "TOP",
};

const CSS_EASING: Record<string, string> = {
  EASE_IN: "ease-in",
  EASE_OUT: "ease-out",
  EASE_IN_AND_OUT: "ease-in-out",
  LINEAR: "linear",
};

// CSS has keywords for the four plain curves and cubic-bezier() for a custom one. Figma's back
// curves and springs have no CSS spelling, so they keep their own name, lowercased.
function easingWord(easing: FlowSnapshotEasing): string {
  if (CSS_EASING[easing.type]) return CSS_EASING[easing.type];
  if (easing.type === "CUSTOM_CUBIC_BEZIER" && easing.bezier) {
    const { x1, y1, x2, y2 } = easing.bezier;
    return `cubic-bezier(${[x1, y1, x2, y2].map(curveNumber).join(", ")})`;
  }
  if (easing.type === "CUSTOM_SPRING" && easing.spring) {
    const { mass, stiffness, damping, initialVelocity } = easing.spring;
    return `spring(${[mass, stiffness, damping, initialVelocity].map(curveNumber).join(", ")})`;
  }
  return kebab(easing.type);
}
const curveNumber = (value: number) => String(Math.round(value * 1000) / 1000);
const kebab = (word: string) => word.toLowerCase().replace(/_/g, "-");

function flowActionWords(
  action: FlowSnapshotAction,
  destinations: FlowSnapshot["destinations"],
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
          actions: block.actions.map((inner) => flowActionWords(inner, destinations)),
        })),
      };
    case "NODE":
      return nodeActionWords(action, destinations);
  }
}

function nodeActionWords(
  action: Extract<FlowSnapshotAction, { type: "NODE" }>,
  destinations: FlowSnapshot["destinations"],
): FlowActionWords {
  const transition: FlowTransitionWords = action.transition
    ? { transition: flowTransitionShorthand(action.transition) }
    : {};
  const flags: FlowNodeActionFlags = {};
  if (deviates(action.resetScrollPosition, "resetScrollPosition"))
    flags.resetScroll = action.resetScrollPosition;
  if (deviates(action.resetVideoPosition, "resetVideoPosition"))
    flags.resetVideo = action.resetVideoPosition;
  if (deviates(action.resetInteractiveComponents, "resetInteractiveComponents"))
    flags.resetState = action.resetInteractiveComponents;
  const to = action.destinationId;
  switch (action.navigation) {
    case "NAVIGATE":
      return { go: to, ...transition, ...flags };
    // Like location.replace: the screen changes and no history entry is added.
    case "SWAP":
      return { go: to, replace: true, ...transition, ...flags };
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
      const variant = to ? destinations[to]?.variant : undefined;
      return variant
        ? { variant: { ...variant }, ...transition }
        : { action: "CHANGE_TO", destinationId: to };
    }
  }
}

function deviates(
  value: boolean | undefined,
  flag: keyof typeof FIGMA_NODE_ACTION_FLAG_DEFAULTS,
): value is boolean {
  return value !== undefined && value !== FIGMA_NODE_ACTION_FLAG_DEFAULTS[flag];
}

export function flowLinkWords(
  reaction: FlowSnapshotReaction,
  destinations: FlowSnapshot["destinations"],
): FlowLink {
  const trigger = flowTriggerWords(reaction.trigger);
  const actions = reaction.actions.map((action) => flowActionWords(action, destinations));
  return actions.length === 1 ? { ...trigger, ...actions[0] } : { ...trigger, actions };
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

function* actionsOf(link: FlowLink): Generator<FlowActionWords> {
  const own = "actions" in link ? link.actions : [link as FlowActionWords];
  for (const action of own) {
    yield action;
    if ("action" in action && action.action === "CONDITIONAL") {
      for (const branch of action.branches) yield* actionsOf({ actions: branch.actions });
    }
  }
}

/** The screens a link can show next: its go/open destinations, in any conditional branch too. */
function nextIds(link: FlowLink): (string | null)[] {
  const ids: (string | null)[] = [];
  for (const action of actionsOf(link)) {
    if ("go" in action) ids.push(action.go);
    else if ("open" in action) ids.push(action.open);
  }
  return ids;
}

function leavesScreen(link: FlowLink): boolean {
  for (const action of actionsOf(link)) {
    if (
      "go" in action ||
      "open" in action ||
      "back" in action ||
      "close" in action ||
      "url" in action
    )
      return true;
  }
  return false;
}

/** Every node id a link names, for the broken-link check. */
function namedIds(link: FlowLink): (string | null)[] {
  const ids: (string | null)[] = [];
  for (const action of actionsOf(link)) {
    if ("go" in action) ids.push(action.go);
    else if ("open" in action) ids.push(action.open);
    else if ("scrollTo" in action) ids.push(action.scrollTo);
    else if ("action" in action && action.action === "CHANGE_TO") ids.push(action.destinationId);
  }
  return ids;
}

/**
 * The component a source is drawn from and its node there, when the source sits in an instance whose
 * main component is readable. Ids follow instance-path.ts: never parse them here.
 */
function definitionSourceOf(
  source: FlowSnapshotSource,
  snapshot: FlowSnapshot,
): { component: FlowSnapshotComponent; nodeId: string } | undefined {
  const instanceId = isSublayerId(source.id)
    ? outermostInstanceId(source.id)
    : source.type === "INSTANCE"
      ? source.id
      : undefined;
  const componentId = instanceId && snapshot.instanceComponents[instanceId];
  const component = componentId ? snapshot.components[componentId] : undefined;
  if (!instanceId || !component) return undefined;
  return {
    component,
    nodeId:
      source.id === instanceId ? component.id : definitionId(componentPath(source.id, instanceId)),
  };
}

/**
 * The prototype graph of one scope. A link a component carries reaches every screen holding an
 * instance of it, so it is listed once under `components` and counted for each such screen.
 *
 * Not describeInstanceChanges (components.ts): that diffs an instance's styling against its
 * component, and never sees reactions. An inherited link is decided here, by comparing reactions alone.
 */
export function describePrototypeFlow(snapshot: FlowSnapshot): PrototypeFlow {
  const { destinations } = snapshot;
  const inScope = new Set(snapshot.canvas.map((node) => node.id));
  const canvasOf = (id: string | null) => (id ? destinations[id]?.canvasId : undefined);

  const held = snapshot.sources.map((source) => {
    const definition = definitionSourceOf(source, snapshot);
    const drawnFrom = definition && definition.component.reactions[definition.nodeId];
    const inherited =
      !!drawnFrom && stableStringify(drawnFrom.reactions) === stableStringify(source.reactions);
    return {
      source,
      inheritedFrom: inherited ? definition!.component.id : undefined,
      links: source.reactions.map((reaction) => flowLinkWords(reaction, destinations)),
    };
  });
  const linksOn = new Map<string, FlowLink[]>();
  for (const { source, links } of held)
    linksOn.set(source.canvasId, [...(linksOn.get(source.canvasId) ?? []), ...links]);

  const starts: FlowStart[] = snapshot.starts
    .filter((start) => inScope.has(start.nodeId))
    .map((start) => ({ ...(start.name ? { name: start.name } : {}), screen: start.nodeId }));

  // Screens: the artboards, plus any canvas-level node in scope a link or a start names. A link on
  // any other canvas-level node (a main component, a loose group) belongs to no screen and is not listed.
  const named = new Set<string>(starts.map((start) => start.screen));
  for (const links of linksOn.values())
    for (const link of links)
      for (const id of nextIds(link)) {
        const canvasId = canvasOf(id);
        if (canvasId) named.add(canvasId);
      }
  const screens = snapshot.canvas.filter(
    (node) => isArtboard(node.type, node.parentType) || named.has(node.id),
  );
  const screenIds = new Set(screens.map((screen) => screen.id));

  const shown = new Map<string, FlowSourcedLink[]>();
  const inherits = new Map<string, Set<string>>();
  const show = (ownerId: string, link: FlowSourcedLink) =>
    shown.set(ownerId, [...(shown.get(ownerId) ?? []), link]);
  for (const { source, inheritedFrom, links } of held) {
    if (!screenIds.has(source.canvasId)) continue;
    if (inheritedFrom)
      inherits.set(
        source.canvasId,
        (inherits.get(source.canvasId) ?? new Set()).add(inheritedFrom),
      );
    else
      for (const link of links)
        show(source.canvasId, withSource(link, source.id, source.name, source.canvasId));
  }
  const usedComponents = new Set([...inherits.values()].flatMap((ids) => [...ids]));
  for (const componentId of usedComponents) {
    for (const [nodeId, node] of Object.entries(snapshot.components[componentId].reactions)) {
      for (const reaction of node.reactions)
        show(
          componentId,
          withSource(flowLinkWords(reaction, destinations), nodeId, node.name, componentId),
        );
    }
  }

  const broken: FlowBrokenLink[] = [];
  const isBroken = (link: FlowLink) =>
    namedIds(link).some((id) => id === null || !destinations[id]);
  const working = (owner: { screen: string } | { component: string }, links: FlowSourcedLink[]) => {
    for (const link of links) if (isBroken(link)) broken.push({ ...owner, ...link });
    return links.filter((link) => !isBroken(link));
  };
  const screenEntries: FlowScreen[] = screens.map((screen) => {
    const links = working({ screen: screen.id }, shown.get(screen.id) ?? []);
    const inherited = inherits.get(screen.id);
    return {
      id: screen.id,
      name: screen.name,
      ...(links.length ? { links } : {}),
      ...(inherited ? { inherits: [...inherited] } : {}),
    };
  });
  const components: FlowComponent[] = [...usedComponents].map((id) => ({
    id,
    name: snapshot.components[id].name,
    links: working({ component: id }, shown.get(id) ?? []),
  }));

  // The checks count every link a screen holds, inherited ones included.
  const linksOut = (screenId: string) =>
    (linksOn.get(screenId) ?? []).filter((link) => !isBroken(link));
  const deadEnds = screens
    .filter((screen) => !linksOut(screen.id).some(leavesScreen))
    .map((screen) => screen.id);

  const elsewhere = new Map<string, string>();
  for (const links of shown.values())
    for (const link of links)
      for (const id of nextIds(link)) {
        const destination = id ? destinations[id] : undefined;
        if (id && destination && !inScope.has(destination.canvasId))
          elsewhere.set(id, destination.name);
      }

  const flow: PrototypeFlow = {
    scope: { ...snapshot.scope },
    starts,
    screens: screenEntries,
    ...(components.length ? { components } : {}),
    ...(elsewhere.size ? { elsewhere: [...elsewhere].map(([id, name]) => ({ id, name })) } : {}),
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
    for (const link of linksOut(screenId))
      for (const id of nextIds(link)) {
        const canvasId = canvasOf(id);
        if (canvasId && screenIds.has(canvasId)) queue.push(canvasId);
      }
  }
  return {
    ...flow,
    unreachable: screens.filter((screen) => !reached.has(screen.id)).map((screen) => screen.id),
  };
}

function withSource(
  link: FlowLink,
  sourceId: string,
  sourceName: string,
  ownerId: string,
): FlowSourcedLink {
  return sourceId === ownerId ? link : { from: { id: sourceId, name: sourceName }, ...link };
}
