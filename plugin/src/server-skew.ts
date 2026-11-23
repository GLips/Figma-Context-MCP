/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Which protocol each linked server said in its HELLO, and so whether this plugin has a server it
// can use. Any server on the port block links, so one on another protocol is only worth the human's
// attention while no server speaks this plugin's: then nothing they ask for can run here. While one
// does, an agent that calls through the other is told why by that server's own refusal.
import { PROTOCOL_VERSION } from "./protocol.js";
import type { ConnKey } from "./panel.js";

export function createServerSkewTracker() {
  const helloProtocols = new Map<ConnKey, number>();
  return {
    hello(key: ConnKey, serverProtocol: number): void {
      helloProtocols.set(key, serverProtocol);
    },
    closed(key: ConnKey): void {
      helloProtocols.delete(key);
    },
    /**
     * The protocol to advise on when no linked server speaks this plugin's, else null. The newest
     * wins: reopening this plugin loads the newest server's files, and that fixes at least one link.
     */
    unusableServerProtocol(): number | null {
      let newest: number | null = null;
      for (const protocol of helloProtocols.values()) {
        if (protocol === PROTOCOL_VERSION) return null;
        if (newest === null || protocol > newest) newest = protocol;
      }
      return newest;
    },
  };
}
