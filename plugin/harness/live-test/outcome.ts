/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// What crosses between the live test runner (scripts/probes/live-tests.ts) and a test file's run in the
// sandbox: the options the run starts with, and each test's outcome as the run's result.

export interface LiveTestFileOptions {
  /** The page every test runs on. Its name carries the runner's cleanup prefix, so a sweep finds it. */
  scratchPageName: string;
  /** Only tests whose name matches run; the rest report as skipped. */
  namePattern: string | null;
  testTimeoutMs: number;
}

export type LiveTestOutcome =
  | { name: string; outcome: "pass"; ms: number }
  | { name: string; outcome: "skip"; ms: number }
  | { name: string; outcome: "fail"; ms: number; failure: string };
