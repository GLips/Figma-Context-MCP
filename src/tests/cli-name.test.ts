import { expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };
import { CLI_NAME } from "~/utils/cli-help.js";

// Every command the CLI tells an agent to run names the binary npm links, so the two can't drift.
it("CLI_NAME is the binary package.json links", () => {
  expect(Object.keys(packageJson.bin)).toEqual([CLI_NAME]);
});
