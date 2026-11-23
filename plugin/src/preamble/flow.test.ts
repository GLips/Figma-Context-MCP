/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// flcm.flow — what's worth pinning is what an agent checks its wiring against: a component's links
// listed once with an override kept apart, the dead-end and reachability verdicts, the plugin's
// seconds read as ms, broken and untriggered links that never hide a working one, which variant set a
// change names, and how a section scopes the graph.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFigmaMock } from "../../harness/figma-mock.mjs";
import * as flcm from "./runtime.js";
import { installIdleFlcmHost } from "./test-support/paste-back.js";

function setup() {
  const figma = createFigmaMock();
  installIdleFlcmHost();
  return figma;
}

function screen(figma: any, name: string, parent = figma.currentPage) {
  const frame = figma.createFrame();
  frame.name = name;
  parent.appendChild(frame);
  return frame;
}

function child(figma: any, parent: any, name: string) {
  const frame = figma.createFrame();
  frame.name = name;
  parent.appendChild(frame);
  return frame;
}

function variantSet(figma: any, name: string, values: string[]) {
  const members = values.map((value) => {
    const component = figma.createComponent();
    component.name = value;
    figma.currentPage.appendChild(component);
    return component;
  });
  const set = figma.combineAsVariants(members, figma.currentPage);
  set.name = name;
  return { set, members };
}

// The plugin API's own shapes: durations and timers in seconds.
const EASE_OUT = { type: "EASE_OUT" };
const click = (destinationId: string, transition: object | null = null) => ({
  trigger: { type: "ON_CLICK" },
  actions: [{ type: "NODE", destinationId, navigation: "NAVIGATE", transition }],
});

test("a component's links list once for every unchanged instance, and an instance that changes one lists all of its links on its screen", async () => {
  const figma = setup();
  const home = screen(figma, "Home");
  const settings = screen(figma, "Settings");
  const history = screen(figma, "History");
  const firstRun = screen(figma, "Home / First run");

  const tabBar = figma.createComponent();
  tabBar.name = "Tab Bar";
  figma.currentPage.appendChild(tabBar);
  const tabHome = child(figma, tabBar, "Tab/Home");
  const tabSettings = child(figma, tabBar, "Tab/Settings");
  await tabHome.setReactionsAsync([click(home.id)]);
  await tabSettings.setReactionsAsync([click(settings.id)]);

  for (const holder of [home, settings, history, firstRun]) holder.appendChild(tabBar.createInstance());
  const [overridden, kept] = firstRun.children[0].children;
  await overridden.setReactionsAsync([click(history.id)]);
  figma.currentPage.flowStartingPoints = [{ nodeId: home.id, name: "App" }];

  const result = await flcm.flow();

  assert.deepEqual(result.components, [{
    id: tabBar.id, name: "Tab Bar", links: [
      { from: { id: tabHome.id, name: "Tab/Home" }, on: "click", go: home.id },
      { from: { id: tabSettings.id, name: "Tab/Settings" }, on: "click", go: settings.id },
    ],
  }]);
  assert.deepEqual(result.screens, [
    { id: home.id, name: "Home", inherits: [tabBar.id] },
    { id: settings.id, name: "Settings", inherits: [tabBar.id] },
    { id: history.id, name: "History", inherits: [tabBar.id] },
    { id: firstRun.id, name: "Home / First run", links: [
      { from: { id: overridden.id, name: "Tab/Home" }, on: "click", go: history.id },
      { from: { id: kept.id, name: "Tab/Settings" }, on: "click", go: settings.id },
    ] },
  ]);
  // The inherited tabs count as ways out on every screen holding them; the tab bar component is no screen.
  assert.deepEqual(result.deadEnds, []);
  // Only First run's own override reaches History, and nothing links to First run.
  assert.deepEqual(result.unreachable, [history.id, firstRun.id]);
});

test("dead ends and unreachable screens are named together, with links on the screen itself carrying no from", async () => {
  const figma = setup();
  const start = screen(figma, "Start");
  const loading = screen(figma, "Loading");
  const result = screen(figma, "Result");
  const orphan = screen(figma, "Orphan");
  const loop = screen(figma, "Loop");
  await child(figma, start, "Continue").setReactionsAsync([click(loading.id)]);
  await loading.setReactionsAsync([{ trigger: { type: "AFTER_TIMEOUT", timeout: 1.8 }, actions: [{ type: "NODE", destinationId: result.id, navigation: "NAVIGATE", transition: null }] }]);
  await orphan.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }] }]);
  // A link back to the screen it sits on leads nowhere.
  await child(figma, loop, "Logo").setReactionsAsync([click(loop.id)]);
  figma.currentPage.flowStartingPoints = [{ nodeId: start.id, name: "Main" }];

  const flow = await flcm.flow(figma.currentPage.id);

  assert.deepEqual(flow.starts, [{ name: "Main", screen: start.id }]);
  assert.deepEqual(flow.screens[1], { id: loading.id, name: "Loading", links: [{ after: 1800, go: result.id }] });
  assert.deepEqual(flow.deadEnds, [result.id, loop.id]);
  assert.deepEqual(flow.unreachable, [orphan.id, loop.id]);
});

test("transitions read as one shorthand with duration in ms and easing always named, and a reset flag only when on", async () => {
  const figma = setup();
  const a = screen(figma, "A");
  const b = screen(figma, "B");
  const directional = (type: string, direction: string, duration: number, easing: object) => ({ type, direction, matchLayers: false, duration, easing });
  await child(figma, a, "Dissolve").setReactionsAsync([click(b.id, { type: "DISSOLVE", duration: 0.30000001192092896, easing: EASE_OUT })]);
  await child(figma, a, "Push").setReactionsAsync([{ ...click(b.id), actions: [{ ...click(b.id).actions[0], transition: directional("PUSH", "LEFT", 0.3, EASE_OUT), resetScrollPosition: true, resetVideoPosition: false }] }]);
  await child(figma, a, "Sheet").setReactionsAsync([{
    trigger: { type: "ON_CLICK" },
    actions: [{ type: "NODE", destinationId: b.id, navigation: "OVERLAY", transition: directional("MOVE_IN", "TOP", 0.25, { type: "EASE_IN_AND_OUT" }) }],
  }]);
  await child(figma, a, "Smart").setReactionsAsync([{
    trigger: { type: "MOUSE_ENTER", delay: 0.1, deprecatedVersion: false },
    actions: [{ type: "NODE", destinationId: b.id, navigation: "SWAP", transition: { type: "SMART_ANIMATE", duration: 0.5, easing: { type: "GENTLE" } } }],
  }]);

  const links = (await flcm.flow()).screens[0].links!.map(({ from: _from, ...link }) => link);

  assert.deepEqual(links, [
    { on: "click", go: b.id, transition: "dissolve 300ms ease-out" },
    { on: "click", go: b.id, transition: "push from-right 300ms ease-out", resetScroll: true },
    { on: "click", open: b.id, transition: "move-in from-bottom 250ms ease-in-out" },
    { on: "mouseenter", delay: 100, swap: b.id, transition: "smart-animate 500ms gentle" },
  ]);
});

test("a link to a deleted node stays listed, is named broken, and is no way out", async () => {
  const figma = setup();
  const a = screen(figma, "A");
  const back = child(figma, a, "Back");
  await back.setReactionsAsync([click("9:99")]);

  const flow = await flcm.flow();

  assert.deepEqual(flow.screens, [{ id: a.id, name: "A", links: [{ from: { id: back.id, name: "Back" }, on: "click", go: "9:99" }] }]);
  assert.deepEqual(flow.broken, [{ screen: a.id, from: { id: back.id, name: "Back" }, missing: ["9:99"] }]);
  assert.deepEqual(flow.deadEnds, [a.id]);
  // No start on the page: reachability isn't judged, and the result says why.
  assert.equal(flow.unreachable, undefined);
  assert.match(flow.note!, /No flow starts here/);
});

test("a broken branch never hides its working sibling, and a link with no trigger is listed but leads nowhere", async () => {
  const figma = setup();
  const start = screen(figma, "Start");
  const next = screen(figma, "Next");
  const after = screen(figma, "After");
  const condition = { type: "BOOLEAN", resolvedType: "BOOLEAN", value: true };
  await child(figma, start, "Go").setReactionsAsync([{
    trigger: { type: "ON_CLICK" },
    actions: [{ type: "CONDITIONAL", conditionalBlocks: [
      { condition, actions: [{ type: "NODE", destinationId: next.id, navigation: "NAVIGATE", transition: null }] },
      { actions: [{ type: "NODE", destinationId: "9:99", navigation: "NAVIGATE", transition: null }] },
    ] }],
  }]);
  await next.setReactionsAsync([{ trigger: null, actions: [{ type: "NODE", destinationId: after.id, navigation: "NAVIGATE", transition: null }] }]);
  figma.currentPage.flowStartingPoints = [{ nodeId: start.id, name: "Main" }];

  const flow = await flcm.flow();

  assert.deepEqual(flow.broken, [{ screen: start.id, from: { id: flow.screens[0].links![0].from!.id, name: "Go" }, missing: ["9:99"] }]);
  assert.deepEqual(flow.screens[1].links, [{ on: null, go: after.id }]);
  assert.deepEqual(flow.deadEnds, [next.id, after.id]);
  assert.deepEqual(flow.unreachable, [after.id]);
});

test("a variant change names its set only when it changes another component's than its own", async () => {
  const figma = setup();
  const home = screen(figma, "Home");
  const toggle = variantSet(figma, "Toggle", ["State=Off", "State=On"]);
  const card = variantSet(figma, "Card", ["Size=Small", "Size=Large"]);
  const nested = toggle.members[0].createInstance();
  card.members[0].appendChild(nested);
  const change = (destinationId: string) => ({ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId, navigation: "CHANGE_TO", transition: null }] });
  await nested.setReactionsAsync([change(toggle.members[1].id), change(card.members[1].id)]);
  home.appendChild(card.members[0].createInstance());

  const flow = await flcm.flow();

  assert.deepEqual(flow.components![0].links.map(({ from: _from, ...link }) => link), [
    { on: "click", variant: { State: "On" } },
    { on: "click", variant: { Size: "Large" }, of: card.set.id },
  ]);
});

test("a state a variant change shows lists its links once, and they count for the screen holding the instance", async () => {
  const figma = setup();
  const home = screen(figma, "Home");
  const settings = screen(figma, "Settings");
  const menu = variantSet(figma, "Menu", ["State=Closed", "State=Open"]);
  const [closed, open] = menu.members;
  const toggle = child(figma, closed, "Toggle");
  const item = child(figma, open, "Settings item");
  await toggle.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: open.id, navigation: "CHANGE_TO", transition: null }] }]);
  await item.setReactionsAsync([click(settings.id)]);
  await settings.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }] }]);
  home.appendChild(closed.createInstance());
  figma.currentPage.flowStartingPoints = [{ nodeId: home.id, name: "App" }];

  const flow = await flcm.flow();

  assert.deepEqual(flow.screens[0], { id: home.id, name: "Home", inherits: [closed.id] });
  assert.deepEqual(flow.components, [
    { id: closed.id, name: "Menu, State=Closed", links: [{ from: { id: toggle.id, name: "Toggle" }, on: "click", variant: { State: "Open" } }] },
    { id: open.id, name: "Menu, State=Open", links: [{ from: { id: item.id, name: "Settings item" }, on: "click", go: settings.id }] },
  ]);
  // Only the open menu's item reaches Settings, and Home holds the menu.
  assert.deepEqual(flow.deadEnds, []);
  assert.deepEqual(flow.unreachable, []);
});

// A Menu set: Closed's Toggle opens it; Open's Close closes it and its item goes to Settings.
async function menuSet(figma: any, settingsId: string) {
  const menu = variantSet(figma, "Menu", ["State=Closed", "State=Open"]);
  const [closed, open] = menu.members;
  const change = (destinationId: string) => ({ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId, navigation: "CHANGE_TO", transition: null }] });
  await child(figma, closed, "Toggle").setReactionsAsync([change(open.id)]);
  await child(figma, open, "Close").setReactionsAsync([change(closed.id)]);
  await child(figma, open, "Settings item").setReactionsAsync([click(settingsId)]);
  return { closed, open };
}

test("each instance follows its own states: an open menu already on the screen hides nothing opening the closed one shows", async () => {
  const figma = setup();
  const home = screen(figma, "Home");
  const settings = screen(figma, "Settings");
  await settings.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }] }]);
  const { closed, open } = await menuSet(figma, settings.id);
  home.appendChild(closed.createInstance());
  const shownOpen = open.createInstance();
  home.appendChild(shownOpen);
  await shownOpen.children[1].setReactionsAsync([click(home.id)]);
  figma.currentPage.flowStartingPoints = [{ nodeId: home.id, name: "App" }];

  const flow = await flcm.flow();

  assert.deepEqual(flow.unreachable, []);
});

test("a nested instance switched away and back keeps its override, as it does unnested", async () => {
  const figma = setup();
  const settings = screen(figma, "Settings");
  const detail = screen(figma, "Detail");
  const { closed } = await menuSet(figma, settings.id);
  await child(figma, closed, "Nav").setReactionsAsync([click(detail.id)]);
  const wrapper = figma.createComponent();
  wrapper.name = "Wrapper";
  figma.currentPage.appendChild(wrapper);
  wrapper.appendChild(closed.createInstance());
  const home = screen(figma, "Home");
  const wrapped = wrapper.createInstance();
  home.appendChild(wrapped);
  const nav = wrapped.children[0].children[1];
  assert.equal(nav.name, "Nav");
  await nav.setReactionsAsync([]);
  figma.currentPage.flowStartingPoints = [{ nodeId: home.id, name: "App" }];

  const flow = await flcm.flow();

  // Opening reaches Settings; closing again returns to this menu's own links, where Nav was removed.
  assert.deepEqual(flow.unreachable, [detail.id]);
});

test("a link to a section holding the scope leads back into the scope's frames, and each section a link names is listed by name", async () => {
  const figma = setup();
  const parent = figma.createSection();
  parent.name = "Parent";
  figma.currentPage.appendChild(parent);
  const inner = figma.createSection();
  inner.name = "Inner";
  parent.appendChild(inner);
  const a = screen(figma, "A", inner);
  const b = screen(figma, "B", inner);
  await child(figma, a, "Up").setReactionsAsync([click(parent.id)]);
  await b.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }] }]);
  figma.currentPage.flowStartingPoints = [{ nodeId: a.id, name: "App" }];

  const flow = await flcm.flow(inner.id);

  assert.deepEqual(flow.unreachable, []);
  assert.deepEqual(flow.deadEnds, []);
  assert.deepEqual(flow.sections, [{ id: parent.id, name: "Parent" }]);
  assert.equal(flow.elsewhere, undefined);
});

test("a section scopes screens and starts, names a screen outside it, and anything else is refused with the fix", async () => {
  const figma = setup();
  const signup = figma.createSection();
  signup.name = "Signup";
  const app = figma.createSection();
  app.name = "App";
  figma.currentPage.appendChild(signup);
  figma.currentPage.appendChild(app);
  const welcome = screen(figma, "Welcome", signup);
  const home = screen(figma, "Home", app);
  await child(figma, welcome, "Done").setReactionsAsync([click(home.id)]);
  figma.currentPage.flowStartingPoints = [{ nodeId: home.id, name: "App" }];

  const flow = await flcm.flow(signup.id);

  assert.deepEqual(flow.scope, { id: signup.id, name: "Signup", type: "SECTION" });
  assert.deepEqual(flow.screens.map((s) => s.id), [welcome.id]);
  assert.deepEqual(flow.elsewhere, [{ id: home.id, name: "Home" }]);
  assert.deepEqual(flow.starts, []);

  await assert.rejects(flcm.flow(welcome.id), /not a FRAME .*Pass its section or page/);
});

test("a link to a section is a doorway into its frames, never a screen or a dead end", async () => {
  const figma = setup();
  const home = screen(figma, "Home");
  const steps = figma.createSection();
  steps.name = "Steps";
  figma.currentPage.appendChild(steps);
  const stepA = screen(figma, "Step A", steps);
  const stepB = screen(figma, "Step B", steps);
  const begin = child(figma, home, "Begin");
  await begin.setReactionsAsync([click(steps.id)]);
  for (const step of [stepA, stepB]) await step.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }] }]);
  figma.currentPage.flowStartingPoints = [{ nodeId: home.id, name: "App" }];

  const flow = await flcm.flow();

  // The link keeps the section an author wrote; the section itself is no screen.
  assert.deepEqual(flow.screens[0].links, [{ from: { id: begin.id, name: "Begin" }, on: "click", go: steps.id }]);
  assert.deepEqual(flow.screens.map((s) => s.id), [home.id, stepA.id, stepB.id]);
  // Figma reopens the frame last visited, so any frame inside may open: none is unreachable.
  assert.deepEqual(flow.deadEnds, []);
  assert.deepEqual(flow.unreachable, []);
  assert.equal(flow.elsewhere, undefined);
});

test("a spec carrying prototype links is refused, pointing at flcm.flow to read them", async () => {
  setup();
  await assert.rejects(flcm.render({ type: "FRAME", interactions: [{ on: "click", go: "1:2" }] } as never), /flcm\.flow/);
  const frame = await flcm.render({ type: "FRAME" });
  await assert.rejects(flcm.edit(frame.id!, { reactions: [] } as never), /flcm\.flow/);
});
