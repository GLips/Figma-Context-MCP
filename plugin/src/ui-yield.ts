/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A long read's pause (thread-pacer.ts): a message to the relay iframe and its echo back. Measured
// live (fig-197), it costs about 1 ms and Figma paints during it, and it keeps working in a hidden
// window, where a chain of setTimeout(0) slows to a second a pause and then stops firing at all
// (figma-pause.ts). Figma delivers the plugin's messages while it holds back its timers.

/** One plugin run's pauses through the relay iframe. */
export function createUiYield(post: (id: number) => void) {
  const waiting = new Map<number, () => void>();
  let lastId = 0;
  return {
    /** Resolves once the iframe has echoed: Figma has run at least one task of its own meanwhile. */
    yieldThread(): Promise<void> {
      const id = ++lastId;
      return new Promise<void>((resolve) => {
        waiting.set(id, resolve);
        post(id);
      });
    },
    /** The iframe echoed `id`. */
    echoed(id: number): void {
      waiting.get(id)?.();
      waiting.delete(id);
    },
  };
}

export type UiYield = ReturnType<typeof createUiYield>;
