import { describe, expect, it } from "vitest";
import { dispatchByKind, type KindHandlerTable } from "../../src/css-values/index.js";

type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };

describe("KindHandlerTable", () => {
  it("hands each member to its own handler", () => {
    const area: KindHandlerTable<Shape, [scale: number], number> = {
      circle: (shape, scale) => Math.PI * (shape.r * scale) ** 2,
      square: (shape, scale) => (shape.side * scale) ** 2,
    };
    const square: Shape = { kind: "square", side: 2 };
    expect(dispatchByKind(area, square, 3)).toBe(36);
  });

  it("refuses a table missing a member, and a member with more than one kind", () => {
    // @ts-expect-error: no square handler
    const missing: KindHandlerTable<Shape, [], number> = { circle: (shape) => shape.r };
    type Ambiguous = { kind: "radial" | "diamond"; r: number } | { kind: "linear" };
    const handlers = { radial: () => 0, diamond: () => 0, linear: () => 0 };
    // @ts-expect-error: radial and diamond share a member, so its handler would take `never`
    const ambiguous: KindHandlerTable<Ambiguous, [], number> = handlers;
    expect([missing, ambiguous]).toHaveLength(2);
  });
});
