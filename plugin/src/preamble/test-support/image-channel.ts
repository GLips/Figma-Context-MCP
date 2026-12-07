/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A host whose image channel answers every url with real image bytes, for a verb that fetches an
// image fill. The bytes must be a real image: Figma's createImage refuses anything else.

/** A 1×1 RGBA PNG. */
export const ONE_PIXEL_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/**
 * Install the host and get back its removal. The fetch is a verb's suspension point, and the person
 * has the file open across it: `whileFetching` runs there, so a test can stand in for them.
 */
export function installImageChannelHost(whileFetching: () => unknown = () => {}): () => void {
  const g = globalThis as { __flcmHost?: unknown };
  g.__flcmHost = {
    callStarted: () => 0, callSettled: () => {},
    callServer: async (_capability: string, urls: string[]) => {
      await whileFetching();
      return Object.fromEntries(urls.map((url) => [url, ONE_PIXEL_PNG_BASE64]));
    },
    runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
  return () => {
    delete g.__flcmHost;
  };
}
