/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The session this run executes in: the agent's `session` binding, and where flcm keeps what must
// outlive the run (session.ts movedIdsOf, workingPageOf). Session initialization is pure; only its
// lifetime, and the page it begins on, need a host.
import { hostSession } from "./host.js";
import { createSession, workingPageOf } from "./session.js";

export const runSession = hostSession(createSession, (session) => {
  // The page showing as the session's first run starts is its working page (working-page.ts), so a
  // person browsing before the agent first renders can't pull the work along. Raw `figma`, not
  // scene access: scene access imports this module and isn't built yet.
  const { id, name } = figma.currentPage;
  workingPageOf(session).page = { id, name };
});
