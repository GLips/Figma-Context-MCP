/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// LIVE PROBE for flcm.flow (fig-195): the facts its words rest on that no doc states. It wires a
// small prototype in a section with raw setReactionsAsync (a push, a bottom-sheet move-in, a timer, a
// component-carried tab link with one instance override, and a starting point), then asks the person
// at the terminal what Figma's panel and present mode show, and reads the graph back through flcm.flow.
//
// What it settles:
// - units: the plugin stores transition durations, timers and mouse delays in seconds (the panel shows
//   300ms, 1800ms and 100ms), though Figma's Trigger page says timers and delays are stored in ms;
// - direction: Figma's enum is the way the moving screen travels, so PUSH LEFT enters from the right
//   and MOVE_IN TOP rises from the bottom (core/src/prototype-flow.ts flowTransitionShorthand);
// - inheritance: an instance sublayer's `reactions` returns its component's links;
// - defaults: what a connection drawn by hand holds, which FIGMA_NEW_TRANSITION_DEFAULTS and
//   FIGMA_NODE_ACTION_FLAG_DEFAULTS must match.
//
// Runbook: open the Framelink plugin in a SCRATCH file, run `pnpm probe:flow`, click Allow, then
// answer the questions at the terminal. The page's starting points are restored at the end.
//
// Live verdict: not yet run.

import { createInterface } from "node:readline/promises";
import {
  FIGMA_NEW_TRANSITION_DEFAULTS,
  FIGMA_NODE_ACTION_FLAG_DEFAULTS,
  type FlowSourcedLink,
  type PrototypeFlow,
} from "../../core/src/prototype-flow.js";
import {
  defineLiveProbe,
  reportProbeChecks,
  type LiveProbe,
  type ProbeCheck,
} from "./live-probe.js";

interface Wired {
  section: string;
  start: string;
  next: string;
  sheet: string;
  timer: string;
  tabBar: string;
  tabHome: string;
  manual: string;
  inheritedTab: string;
  overriddenTab: string;
  startName: string;
  raw: {
    pushDuration: number;
    timerTimeout: number;
    inheritedReactions: unknown;
    mainReactions: unknown;
  };
}

const wire = (probe: LiveProbe) => `
const names = ${JSON.stringify({ flow: probe.nodeName("flow"), tabBar: probe.nodeName("Tab Bar"), start: probe.nodeName("start") })};
const page = figma.currentPage;
const section = figma.createSection();
section.name = names.flow;
page.appendChild(section);
const screen = (label, x) => {
  const f = figma.createFrame();
  f.name = label; f.resize(390, 844); f.x = x; f.y = 0;
  section.appendChild(f);
  return f;
};
const button = (parent, label, y) => {
  const b = figma.createFrame();
  b.name = label; b.resize(200, 44); b.x = 95; b.y = y;
  b.fills = [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 1 } }];
  parent.appendChild(b);
  return b;
};
const start = screen("Start", 0), next = screen("Next", 500), sheet = screen("Sheet", 1000), timer = screen("Timer", 1500);
sheet.resize(390, 300);

const tabBar = figma.createComponent();
tabBar.name = names.tabBar; tabBar.resize(390, 60); tabBar.x = 0; tabBar.y = 1000;
page.appendChild(tabBar);
const tabHome = button(tabBar, "Tab/Home", 8);
const node = (destinationId, navigation, transition) => ({ type: "NODE", destinationId, navigation, transition });
await tabHome.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [node(start.id, "NAVIGATE", null)] }]);

const continueButton = button(start, "Continue", 700);
await continueButton.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [node(timer.id, "NAVIGATE",
  { type: "PUSH", direction: "LEFT", matchLayers: false, easing: { type: "EASE_OUT" }, duration: 0.3 })] }]);
const openSheet = button(next, "Open sheet", 700);
await openSheet.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [node(sheet.id, "OVERLAY",
  { type: "MOVE_IN", direction: "TOP", matchLayers: false, easing: { type: "EASE_IN_AND_OUT" }, duration: 0.25 })] }]);
await button(sheet, "Close", 200).setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "CLOSE" }] }]);
await timer.setReactionsAsync([{ trigger: { type: "AFTER_TIMEOUT", timeout: 1.8 }, actions: [node(next.id, "NAVIGATE", null)] }]);

const inherited = tabBar.createInstance(); next.appendChild(inherited); inherited.y = 784;
const overridden = tabBar.createInstance(); timer.appendChild(overridden); overridden.y = 784;
const inheritedTab = inherited.children[0], overriddenTab = overridden.children[0];
await overriddenTab.setReactionsAsync([{ trigger: { type: "ON_CLICK" }, actions: [node(next.id, "NAVIGATE", null)] }]);
const manual = button(next, "Manual", 600);
const hover = button(start, "Hover", 600);
await hover.setReactionsAsync([{ trigger: { type: "MOUSE_ENTER", delay: 0.1, deprecatedVersion: false }, actions: [node(next.id, "NAVIGATE", null)] }]);

page.flowStartingPoints = [...page.flowStartingPoints, { nodeId: start.id, name: names.start }];
return {
  section: section.id, start: start.id, next: next.id, sheet: sheet.id, timer: timer.id, tabBar: tabBar.id, tabHome: tabHome.id,
  manual: manual.id, inheritedTab: inheritedTab.id, overriddenTab: overriddenTab.id, startName: names.start,
  raw: {
    pushDuration: continueButton.reactions[0].actions[0].transition.duration,
    timerTimeout: timer.reactions[0].trigger.timeout,
    inheritedReactions: inheritedTab.reactions,
    mainReactions: tabHome.reactions,
  },
};`;

void defineLiveProbe({
  name: "flow",
  banner:
    "Framelink probe: prototype flow (fig-195). Open the plugin in a scratch file, allow this project, then answer the questions here.",
  async run(probe) {
    const wired = await probe.evaluate<Wired>(wire(probe));
    try {
      const checks: ProbeCheck[] = [];
      const check = (name: string, actual: unknown, expected: unknown) =>
        checks.push({
          name,
          actual,
          expected,
          pass: JSON.stringify(actual) === JSON.stringify(expected),
        });

      check(
        "the plugin stores a 300ms duration as written, in seconds",
        wired.raw.pushDuration,
        0.3,
      );
      check(
        "the plugin stores an 1800ms timer as written, in seconds",
        wired.raw.timerTimeout,
        1.8,
      );
      check(
        "an instance sublayer's reactions are its component's",
        wired.raw.inheritedReactions,
        wired.raw.mainReactions,
      );

      const lines = createInterface({ input: process.stdin, output: process.stdout });
      const ask = async (question: string) =>
        (await lines.question(`\n${question}\n> `)).trim().toLowerCase();
      try {
        const where = `in the section "${probe.nodeName("flow")}"`;
        check(
          "the panel shows the timer as 1800ms",
          await ask(
            `Select the "Timer" frame ${where}. In the Prototype panel, how many ms does "After delay" show? (a number)`,
          ),
          "1800",
        );
        check(
          "the panel shows a 0.1 mouse-enter delay as 100ms",
          await ask(
            `Select "Hover" on "Start". How many ms does its "Mouse enter" delay show? (a number)`,
          ),
          "100",
        );
        check(
          "the panel shows the push as 300ms",
          await ask(
            `Select "Continue" on "Start". How many ms does its Push animation show? (a number)`,
          ),
          "300",
        );
        check(
          "PUSH LEFT: the next screen enters from the right",
          await ask(
            `Present from "Start" and click Continue. Which edge does "Timer" enter from? (left/right/top/bottom)`,
          ),
          "right",
        );
        check(
          "MOVE_IN TOP: a sheet rises from the bottom",
          await ask(
            `Wait for "Next", then click "Open sheet". Which edge does the sheet come in from? (left/right/top/bottom)`,
          ),
          "bottom",
        );
        await ask(
          `Leave present mode. Draw a connection by hand from "Manual" on "Next" to "Start", set its animation to Dissolve and change nothing else. Press Enter when done.`,
        );
      } finally {
        lines.close();
      }

      const manual = await probe.evaluate<{
        transition: { duration: number; easing: { type: string } } | null;
        flags: Record<string, unknown>;
      } | null>(`
        const action = (await figma.getNodeByIdAsync(${JSON.stringify(wired.manual)})).reactions[0]?.actions?.[0];
        return action ? { transition: action.transition, flags: { resetScrollPosition: action.resetScrollPosition, resetVideoPosition: action.resetVideoPosition, resetInteractiveComponents: action.resetInteractiveComponents } } : null;`);
      if (!manual?.transition)
        probe.fail(`no hand-drawn Dissolve connection on "Manual": ${JSON.stringify(manual)}`);
      check(
        "a new transition's duration is the default flow omits",
        Math.round(manual!.transition!.duration * 1000),
        FIGMA_NEW_TRANSITION_DEFAULTS.durationMs,
      );
      check(
        "a new transition's easing is the default flow omits",
        manual!.transition!.easing.type,
        FIGMA_NEW_TRANSITION_DEFAULTS.easing,
      );
      check(
        "a new link's reset flags are the defaults flow omits",
        manual!.flags,
        FIGMA_NODE_ACTION_FLAG_DEFAULTS,
      );

      const flow = await probe.evaluate<PrototypeFlow>(
        `return await flcm.flow(${JSON.stringify(wired.section)});`,
      );
      const screen = (id: string) => flow.screens.find((s) => s.id === id);
      const linksOf = (id: string): FlowSourcedLink[] =>
        (screen(id)?.links ?? []).filter((l) => l.from?.id !== wired.manual);
      const withoutFrom = ({ from: _from, ...link }: FlowSourcedLink) => link;
      check("starts keep the section's start", flow.starts, [
        { name: wired.startName, screen: wired.start },
      ]);
      check("the push and the hover read back in words", linksOf(wired.start).map(withoutFrom), [
        { on: "click", go: wired.timer, transition: "push from-right" },
        { on: "mouseenter", delay: 100, go: wired.next },
      ]);
      check(
        "the timer sits on its screen in ms",
        linksOf(wired.timer).filter((l) => !l.from),
        [{ after: 1800, go: wired.next }],
      );
      check(
        "the sheet opens from the bottom",
        linksOf(wired.next).find((l) => "open" in l)?.transition,
        "move-in from-bottom 250ms ease-in-out",
      );
      check("Next inherits the tab bar", screen(wired.next)?.inherits, [wired.tabBar]);
      check(
        "the overridden tab is listed on Timer",
        linksOf(wired.timer)
          .filter((l) => l.from?.id === wired.overriddenTab)
          .map(withoutFrom),
        [{ on: "click", go: wired.next }],
      );
      check("the tab bar's link is listed once", flow.components, [
        {
          id: wired.tabBar,
          name: probe.nodeName("Tab Bar"),
          links: [{ from: { id: wired.tabHome, name: "Tab/Home" }, on: "click", go: wired.start }],
        },
      ]);
      check(
        "nothing in the section is a dead end or unreachable",
        [flow.deadEnds, flow.unreachable],
        [[], []],
      );
      reportProbeChecks(probe, checks, 19);
      return "units, directions, inheritance and defaults hold; flow reads the wired graph back.";
    } finally {
      await probe.evaluate(
        `figma.currentPage.flowStartingPoints = figma.currentPage.flowStartingPoints.filter((s) => s.name !== ${JSON.stringify(wired.startName)}); return null;`,
      );
    }
  },
});
