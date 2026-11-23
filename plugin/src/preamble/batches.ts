/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import type { ThreadPacer } from "../thread-pacer.js";

// The preamble's one bound on fan-out. A verb that runs async work per item (a library import, an async
// find predicate that itself calls flcm) can face thousands of items; awaiting them in fixed batches
// overlaps Figma's async reads without opening every request at once.
const BATCH_SIZE = 16;

/**
 * Runs `run` over `items` at most BATCH_SIZE at a time; results keep `items`' order, and a rejection
 * rejects. A `pace` is asked between batches.
 */
export async function mapInBatches<T, R>(items: readonly T[], run: (item: T) => R | Promise<R>, pace?: ThreadPacer): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    for (let pause = pace?.due(); pause; pause = pace?.due()) await pause;
    // `async` turns a synchronous throw into a rejection, so the batch's earlier calls stay under Promise.all
    // instead of being dropped with no handler.
    out.push(...(await Promise.all(items.slice(i, i + BATCH_SIZE).map(async (item) => run(item)))));
  }
  return out;
}
