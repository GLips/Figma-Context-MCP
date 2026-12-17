/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The one stand-in FlcmHost tests install. Typed whole, so a member added to FlcmHost fails the
// typecheck here rather than throwing "not a function" in every test that builds a host by hand.
import type { FlcmHost } from "../host.js";
import type { PageSummary } from "../ir.js";

/**
 * A host for one run of a fresh session, never cancelled or finished, its channel answering `{}`.
 * The session's working page is the page showing until a page verb points it, as a plugin's is.
 */
export function testFlcmHost(overrides: Partial<FlcmHost> = {}): FlcmHost {
  let page: PageSummary | undefined;
  return {
    getSession: (initialize) => initialize(),
    workingPage: () => page ?? { id: figma.currentPage.id, name: figma.currentPage.name },
    setWorkingPage: (next) => {
      page = next;
    },
    callStarted: () => 0,
    callSettled: () => {},
    callServer: async () => ({}),
    runCancellation: () => null,
    onCancelled: () => () => {},
    isRunFinished: () => false,
    scratchNodeCreated: () => {},
    scratchNodeRemoved: () => {},
    isFigmaShowing: () => true,
    yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
    ...overrides,
  };
}

/** Install `testFlcmHost(overrides)` where the preamble finds it, and get back its removal. */
export function installTestFlcmHost(overrides: Partial<FlcmHost> = {}): () => void {
  const g = globalThis as { __flcmHost?: FlcmHost };
  g.__flcmHost = testFlcmHost(overrides);
  return () => {
    delete g.__flcmHost;
  };
}
