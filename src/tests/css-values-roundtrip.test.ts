import { describe, expect, it } from "vitest";
import { parseCssPaint, parseCssPaintLeaf, printCssPaint, UNIT_CSS_BOX } from "@framelink/core";
import { GOLDEN_FIXTURES } from "./goldens/fixtures.js";
import { runFixture } from "./goldens/harness.js";

// The codec's law over everything a read emits: a paint the read prints parses back to a value that
// prints the same bytes. An agent pastes reads back as writes, so a string the codec can't reproduce
// would drift on every round trip. A printed gradient is box-free, so the unit box stands in.

type PrintedPaint = { at: string; value: unknown };

const PAINT_KEYS = new Set(["fill", "stroke", "color"]);

// Every paint-shaped value under a paint word, style references and bound values followed to what
// they name. Image and style-link leaves are not CSS, so they are skipped by shape, not by luck.
function printedPaints(design: {
  nodes: unknown;
  styles: Record<string, unknown>;
}): PrintedPaint[] {
  const found: PrintedPaint[] = [];
  const visitPaint = (value: unknown, at: string): void => {
    if (Array.isArray(value)) return value.forEach((entry, i) => visitPaint(entry, `${at}[${i}]`));
    if (typeof value === "string") {
      if (value in design.styles) return visitPaint(design.styles[value], `${at}→${value}`);
      found.push({ at, value });
      return;
    }
    if (!value || typeof value !== "object") return;
    // A bound colour prints its variable beside the value it resolves to; the value is the paint.
    if ("variable" in value && "value" in value) return visitPaint(value.value, `${at}.value`);
    if ("color" in value && typeof value.color !== "string")
      return visitPaint(value.color, `${at}.color`);
    if ("gradient" in value || "color" in value) found.push({ at, value });
  };
  const walk = (value: unknown, at: string): void => {
    if (Array.isArray(value)) return value.forEach((entry, i) => walk(entry, `${at}[${i}]`));
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (PAINT_KEYS.has(key)) visitPaint(child, `${at}.${key}`);
      else walk(child, `${at}.${key}`);
    }
  };
  walk(design.nodes, "nodes");
  return found;
}

function reprint(value: unknown): unknown {
  if (typeof value === "string") return printCssPaint(parseCssPaint(value), UNIT_CSS_BOX);
  return printCssPaint(parseCssPaintLeaf(value as Record<string, unknown>), UNIT_CSS_BOX);
}

describe("CSS paint round trip over the REST goldens", () => {
  it("prints every read paint back to the same bytes", async () => {
    const all: PrintedPaint[] = [];
    for (const fixture of GOLDEN_FIXTURES) {
      const design = await runFixture(fixture);
      all.push(
        ...printedPaints(design).map((paint) => ({ ...paint, at: `${fixture.name}: ${paint.at}` })),
      );
    }
    // Guards the walk itself: the goldens hold solids and both gradient leaves.
    expect(all.some(({ value }) => typeof value === "string" && value.startsWith("#"))).toBe(true);
    expect(all.filter(({ value }) => typeof value === "object").length).toBeGreaterThanOrEqual(2);
    for (const { at, value } of all) expect(reprint(value), at).toEqual(value);
  });
});
