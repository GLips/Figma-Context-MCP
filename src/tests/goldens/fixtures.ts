import type {
  GetFileResponse,
  GetFileNodesResponse,
  Node as FigmaNode,
} from "@figma/rest-api-spec";

/**
 * Baseline golden fixtures for the simplify core (Invariant 1).
 *
 * These are synthetic `GetFileResponse` / `GetFileNodesResponse` inputs that
 * deliberately exercise each REST-coupling spot the carve relocates into
 * `restNodeToSnapshot` — top-level component/style tables, `node.styles` name
 * lookups, text `characterStyleOverrides`/`styleOverrideTable` decoding, image
 * `imageRef`/`gifRef`, and gradient `gradientHandlePositions` — plus the
 * comparator cases (plain/autolayout frame, component + instance, named styles
 * and bound variables as token references, deep-nested dedup).
 *
 * The golden test runs each through the composed REST read (`readRestDesign`)
 * so it survives the carve gutting the internals: the committed golden output
 * is whatever the current transform produces, and the carve must reproduce it
 * byte-for-byte. Fixtures are synthetic (the walk.test.ts pattern) — they
 * only need to hit the code paths, not be faithful Figma exports.
 */

/**
 * Degrees a designer would type (counterclockwise, as the plugin reads them) → the clockwise
 * RADIANS the REST wire actually carries (verified live; see `degreesFromWireRotation` in the
 * adapter). Fixtures state the authored angle
 * so they stay readable, and convert here so the bytes are the bytes Figma sends — which
 * is what makes the adapter's unit conversion something these goldens can gate.
 */
const wireRotation = (degrees: number): number => (-degrees * Math.PI) / 180;

// Only the fields the transform reads are populated; the Figma node type is a
// deeply discriminated union, so we cast through unknown as the existing tests do.
function node(overrides: Record<string, unknown>): FigmaNode {
  return { visible: true, ...overrides } as unknown as FigmaNode;
}

function fileResponse(
  name: string,
  children: FigmaNode[],
  extra: Partial<GetFileResponse> = {},
): GetFileResponse {
  return {
    name,
    document: {
      id: "0:0",
      name: "Document",
      type: "DOCUMENT",
      children,
      visible: true,
    },
    components: {},
    componentSets: {},
    styles: {},
    schemaVersion: 0,
    version: "1",
    role: "owner",
    lastModified: "2024-01-01",
    thumbnailUrl: "",
    editorType: "figma",
    ...extra,
  } as unknown as GetFileResponse;
}

// ---------------------------------------------------------------------------
// 1. Plain frame — solid-fill flattening, strokes, corner radius, opacity,
//    drop shadow, root fixed sizing, nested text + invisible child.
// ---------------------------------------------------------------------------
const plainFrame = fileResponse("Plain Frame", [
  node({
    id: "1:1",
    name: "Card",
    type: "FRAME",
    clipsContent: true,
    absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 120 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    cornerRadius: 8,
    opacity: 0.9,
    devStatus: { type: "READY_FOR_DEV", description: "New total row" },
    annotations: [
      {
        label: "Totals use the &lt;Money&gt; token",
        properties: [{ type: "fills" }],
        categoryId: "1:0",
      },
    ],
    // REST states every preset whole: 1× and an empty suffix are defaults the read leaves out.
    exportSettings: [
      { format: "PNG", suffix: "", constraint: { type: "SCALE", value: 1 } },
      { format: "PNG", suffix: "@2x", constraint: { type: "SCALE", value: 2 } },
      { format: "SVG", suffix: "", constraint: { type: "SCALE", value: 1 } },
    ],
    fills: [
      { type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true },
      { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 0.1, visible: true },
    ],
    strokes: [{ type: "SOLID", color: { r: 0.8, g: 0.8, b: 0.8, a: 1 }, visible: true }],
    strokeWeight: 1,
    strokeAlign: "OUTSIDE",
    effects: [
      {
        type: "DROP_SHADOW",
        visible: true,
        color: { r: 0, g: 0, b: 0, a: 0.25 },
        offset: { x: 0, y: 2 },
        radius: 4,
        spread: 0,
      },
    ],
    children: [
      node({
        id: "1:2",
        name: "Bg",
        type: "RECTANGLE",
        visible: false,
        absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 120 },
      }),
      node({
        id: "1:3",
        name: "Title",
        type: "TEXT",
        characters: "Hello",
        absoluteBoundingBox: { x: 16, y: 16, width: 120, height: 24 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        // Fixed width, auto height — the commonest text box in a free-form card. Figma still
        // reports FIXED on both axes here, so only textAutoResize says the height follows content.
        style: {
          fontFamily: "Inter",
          fontWeight: 600,
          fontSize: 16,
          lineHeightPx: 24,
          lineHeightUnit: "PIXELS",
          textAlignHorizontal: "LEFT",
          textAlignVertical: "TOP",
          textAutoResize: "HEIGHT",
        },
        fills: [{ type: "SOLID", color: { r: 0.1, g: 0.1, b: 0.1, a: 1 }, visible: true }],
      }),
    ],
  }),
]);

// ---------------------------------------------------------------------------
// 2. Auto-layout frame — layoutMode, padding, gap, primary/counter align,
//    child fixed sizing, and an absolutely-positioned child.
// ---------------------------------------------------------------------------
const autoLayoutFrame = fileResponse("Auto Layout", [
  node({
    id: "2:1",
    name: "Row",
    type: "FRAME",
    clipsContent: true,
    layoutMode: "HORIZONTAL",
    itemSpacing: 8,
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 16,
    paddingRight: 16,
    primaryAxisAlignItems: "CENTER",
    counterAxisAlignItems: "MIN",
    absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 60 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    children: [
      node({
        id: "2:2",
        name: "Primary Button",
        type: "FRAME",
        clipsContent: true,
        absoluteBoundingBox: { x: 16, y: 12, width: 120, height: 36 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        cornerRadius: 6,
        fills: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 1, a: 1 }, visible: true }],
      }),
      node({
        id: "2:3",
        name: "Badge",
        type: "FRAME",
        clipsContent: true,
        layoutPositioning: "ABSOLUTE",
        absoluteBoundingBox: { x: 260, y: 4, width: 24, height: 24 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        cornerRadius: 12,
        fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 }, visible: true }],
      }),
    ],
  }),
]);

// ---------------------------------------------------------------------------
// 3. Mixed-run text — characterStyleOverrides + styleOverrideTable (bold,
//    italic, strike, URL link, color), plus ordered/unordered list lines.
// ---------------------------------------------------------------------------
const baseTextStyle = {
  fontFamily: "Inter",
  fontWeight: 400,
  fontSize: 14,
  lineHeightPx: 20,
  lineHeightUnit: "PIXELS",
  textAlignHorizontal: "LEFT",
  textAlignVertical: "TOP",
};
// "Hi bold link\nOne\nTwo" — overrides mark "bold" (id 1) and "link" (id 2).
const mixedRunText = fileResponse("Mixed Run Text", [
  node({
    id: "3:1",
    name: "Body",
    type: "TEXT",
    absoluteBoundingBox: { x: 0, y: 0, width: 240, height: 80 },
    characters: "Hi bold link\nOne\nTwo",
    // indices:      0123456789...
    characterStyleOverrides: [0, 0, 0, 1, 1, 1, 1, 0, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0],
    styleOverrideTable: {
      "1": { fontWeight: 700 },
      "2": {
        textDecoration: "UNDERLINE",
        hyperlink: { type: "URL", url: "https://example.com" },
        fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 1, a: 1 }, visible: true }],
      },
    },
    lineTypes: ["NONE", "ORDERED", "UNORDERED"],
    lineIndentations: [0, 0, 0],
    // Clamped to two lines: reads back as `textStyle.lineClamp`, the word that writes it.
    style: { ...baseTextStyle, textTruncation: "ENDING", maxLines: 2 },
    fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
  }),
]);

// ---------------------------------------------------------------------------
// 4. Gradient fills — linear (with handles) and radial.
// ---------------------------------------------------------------------------
const gradientFill = fileResponse("Gradient Fill", [
  node({
    id: "4:1",
    name: "Linear",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    fills: [
      {
        type: "GRADIENT_LINEAR",
        visible: true,
        gradientHandlePositions: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
          { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
        ],
      },
    ],
  }),
  node({
    id: "4:2",
    name: "Radial",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 120, width: 100, height: 100 },
    fills: [
      {
        type: "GRADIENT_RADIAL",
        visible: true,
        opacity: 0.8,
        gradientHandlePositions: [
          { x: 0.5, y: 0.5 },
          { x: 1, y: 0.5 },
          { x: 0.5, y: 1 },
        ],
        gradientStops: [
          { position: 0, color: { r: 1, g: 1, b: 1, a: 1 } },
          { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
        ],
      },
    ],
  }),
]);

// ---------------------------------------------------------------------------
// 5. Image fills — <img> path (FILL, no children), background path (TILE,
//    scalingFactor), and a cropped image (STRETCH + imageTransform) + gifRef.
// ---------------------------------------------------------------------------
const imageFill = fileResponse("Image Fill", [
  node({
    id: "5:1",
    name: "Photo",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    fills: [{ type: "IMAGE", imageRef: "abc123def456", scaleMode: "FILL", visible: true }],
  }),
  node({
    id: "5:2",
    name: "Tiled",
    type: "FRAME",
    clipsContent: true,
    absoluteBoundingBox: { x: 0, y: 120, width: 100, height: 100 },
    fills: [
      {
        type: "IMAGE",
        imageRef: "tile999",
        scaleMode: "TILE",
        scalingFactor: 0.5,
        visible: true,
      },
    ],
    children: [
      node({
        id: "5:3",
        name: "Cropped",
        type: "RECTANGLE",
        absoluteBoundingBox: { x: 0, y: 120, width: 50, height: 50 },
        fills: [
          {
            type: "IMAGE",
            imageRef: "crop555",
            gifRef: "gif777",
            scaleMode: "STRETCH",
            imageTransform: [
              [1, 0, 0.1],
              [0, 1, 0.2],
            ],
            visible: true,
          },
        ],
      }),
    ],
  }),
  // Paint adjustments: an adjusted photo under a MULTIPLY tint. REST omits a
  // default-valued filter, so only the set ones appear.
  node({
    id: "5:4",
    name: "Adjusted",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 120, y: 0, width: 100, height: 100 },
    fills: [
      {
        type: "IMAGE",
        imageRef: "adj321",
        scaleMode: "FILL",
        opacity: 0.4,
        blendMode: "OVERLAY",
        rotation: 90,
        filters: { exposure: 0.2, contrast: -0.3, shadows: -0.15 },
        visible: true,
      },
      {
        type: "SOLID",
        color: { r: 1, g: 0, b: 0, a: 1 },
        blendMode: "MULTIPLY",
        visible: true,
      },
    ],
  }),
  // Crop chosen on a frame that already matches the image: an identity
  // transform, so there is nothing for the downloader to cut.
  node({
    id: "5:5",
    name: "Uncropped",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 240, y: 0, width: 100, height: 100 },
    fills: [
      {
        type: "IMAGE",
        imageRef: "full888",
        scaleMode: "STRETCH",
        imageTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        visible: true,
      },
    ],
  }),
]);

// ---------------------------------------------------------------------------
// 6. Component + instance — top-level components table (GetFileNodesResponse
//    branch), COMPONENT propertyDefinitions, INSTANCE componentProperties,
//    componentPropertyReferences, hidden-node rescue via `visible` reference.
// ---------------------------------------------------------------------------
const componentInstance: GetFileNodesResponse = {
  name: "Components",
  role: "owner",
  lastModified: "2024-01-01",
  thumbnailUrl: "",
  version: "1",
  editorType: "figma",
  linkAccess: "view",
  nodes: {
    "6:1": {
      document: node({
        id: "6:1",
        name: "Group",
        type: "FRAME",
        clipsContent: true,
        absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 200 },
        children: [
          node({
            id: "6:2",
            name: "Product Card",
            type: "COMPONENT",
            clipsContent: true,
            absoluteBoundingBox: { x: 0, y: 0, width: 150, height: 200 },
            componentPropertyDefinitions: {
              "On Sale#341:0": { type: "BOOLEAN", defaultValue: true },
              "Title#341:1": { type: "TEXT", defaultValue: "Product Name" },
              "Icon#341:2": { type: "INSTANCE_SWAP", defaultValue: "999:1" },
            },
            children: [
              node({
                id: "6:3",
                name: "Label",
                type: "TEXT",
                characters: "Product Name",
                absoluteBoundingBox: { x: 8, y: 8, width: 134, height: 20 },
                componentPropertyReferences: { characters: "Title#341:1" },
                style: baseTextStyle,
                fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
              }),
              node({
                id: "6:4",
                name: "Sale Ribbon",
                type: "FRAME",
                clipsContent: true,
                visible: false,
                componentPropertyReferences: { visible: "On Sale#341:0" },
                absoluteBoundingBox: { x: 0, y: 0, width: 60, height: 20 },
                fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 }, visible: true }],
              }),
            ],
          }),
          node({
            id: "6:5",
            name: "Card Instance",
            type: "INSTANCE",
            componentId: "6:2",
            clipsContent: true,
            absoluteBoundingBox: { x: 150, y: 0, width: 150, height: 200 },
            componentProperties: {
              "On Sale": { type: "BOOLEAN", value: false },
              Title: { type: "TEXT", value: "My Product" },
            },
            children: [
              node({
                id: "6:6",
                name: "Label",
                type: "TEXT",
                characters: "My Product",
                absoluteBoundingBox: { x: 158, y: 8, width: 134, height: 20 },
                style: baseTextStyle,
                fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
              }),
            ],
          }),
        ],
      }),
      components: {
        "6:2": {
          key: "compkey123",
          name: "Product Card",
          componentSetId: undefined,
          description: "Shows one product with an optional sale ribbon",
        },
      },
      componentSets: {},
      styles: {},
    },
  },
} as unknown as GetFileNodesResponse;

// ---------------------------------------------------------------------------
// 7. Named styles — node.styles referencing the top-level styles table, with a
//    same-name pair that must stay apart by id, plus a named fill style.
// ---------------------------------------------------------------------------
const namedStyles = fileResponse(
  "Named Styles",
  [
    node({
      id: "7:1",
      name: "Heading A",
      type: "TEXT",
      characters: "Alpha",
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 24 },
      style: { fontFamily: "Inter", fontWeight: 400, fontSize: 12 },
      styles: { text: "13:77" },
      fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
    }),
    node({
      id: "7:2",
      name: "Heading B",
      type: "TEXT",
      characters: "Beta",
      absoluteBoundingBox: { x: 0, y: 30, width: 100, height: 24 },
      style: { fontFamily: "Inter", fontWeight: 600, fontSize: 14 },
      styles: { text: "161:300" },
      fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
    }),
    node({
      id: "7:3",
      name: "Swatch",
      type: "RECTANGLE",
      absoluteBoundingBox: { x: 0, y: 60, width: 40, height: 40 },
      fills: [{ type: "SOLID", color: { r: 1, g: 0.5, b: 0, a: 1 }, visible: true }],
      styles: { fill: "20:1" },
    }),
  ],
  {
    styles: {
      "13:77": {
        key: "k1",
        name: "Heading / Large",
        styleType: "TEXT",
        description: "",
        remote: false,
      },
      "161:300": {
        key: "k2",
        name: "Heading / Large",
        styleType: "TEXT",
        description: "",
        remote: false,
      },
      "20:1": {
        key: "k3",
        name: "Brand / Orange",
        styleType: "FILL",
        description: "",
        remote: false,
      },
    },
  },
);

// ---------------------------------------------------------------------------
// 8. Deep-nested + dedup — three structurally identical "Chip" subtrees so the
//    compression pass hoists a shared style and emits element templates.
// ---------------------------------------------------------------------------
function chip(id: string, x: number): FigmaNode {
  return node({
    id,
    name: "Chip",
    type: "FRAME",
    clipsContent: true,
    absoluteBoundingBox: { x, y: 0, width: 60, height: 28 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    cornerRadius: 14,
    fills: [{ type: "SOLID", color: { r: 0.9, g: 0.9, b: 0.9, a: 1 }, visible: true }],
    children: [
      node({
        id: `${id}:t`,
        name: "Tag",
        type: "TEXT",
        characters: "Tag",
        absoluteBoundingBox: { x: x + 8, y: 6, width: 44, height: 16 },
        style: { fontFamily: "Inter", fontWeight: 500, fontSize: 12 },
        fills: [{ type: "SOLID", color: { r: 0.2, g: 0.2, b: 0.2, a: 1 }, visible: true }],
      }),
    ],
  });
}
const deepNested = fileResponse("Deep Nested", [
  node({
    id: "8:1",
    name: "Chip Row",
    type: "FRAME",
    clipsContent: true,
    layoutMode: "HORIZONTAL",
    itemSpacing: 8,
    absoluteBoundingBox: { x: 0, y: 0, width: 220, height: 28 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    children: [chip("8:2", 0), chip("8:3", 68), chip("8:4", 136)],
  }),
]);

// ---------------------------------------------------------------------------
// 9. Rotated nodes — the own-size inversion (fig-8). Every `absoluteBoundingBox`
//    below is the page-space AABB Figma would report for the geometry named in
//    the comment beside it, so the REST producer has to invert its way back to
//    the authored numbers. Covers a plain angle, the degenerate 45° band (where
//    the inversion is unsolvable and the AABB stands in), a node UNDER a
//    degenerate one (size solvable, origin not), and a rotation nested inside a
//    rotation (page rotation 10° + 20°, which is what the AABB is aligned to).
// ---------------------------------------------------------------------------
const rotatedNodes = fileResponse("Rotated Nodes", [
  node({
    id: "9:1",
    name: "Rotation Board",
    type: "FRAME",
    clipsContent: true,
    absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 300 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true }],
    children: [
      node({
        id: "9:2",
        name: "Tilted Card",
        type: "FRAME",
        // 40x24 at (100, 60), rotated 15deg
        absoluteBoundingBox: { x: 100, y: 49.6472, width: 44.8487, height: 33.535 },
        rotation: wireRotation(15),
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        fills: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 0.9, a: 1 }, visible: true }],
      }),
      node({
        id: "9:3",
        name: "Diagonal Chip",
        type: "FRAME",
        // 60x20 at (220, 80), rotated 45deg — the degenerate band, where the
        // inversion has no answer and the AABB stands in.
        absoluteBoundingBox: { x: 220, y: 37.5736, width: 56.5685, height: 56.5685 },
        rotation: wireRotation(45),
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        fills: [{ type: "SOLID", color: { r: 0.9, g: 0.4, b: 0.2, a: 1 }, visible: true }],
        children: [
          node({
            id: "9:6",
            name: "Chip Label",
            type: "FRAME",
            // 20x8 at (6, 6) inside the chip, rotated -45deg — back to square with
            // the page, so its SIZE inverts cleanly even though its origin can't.
            absoluteBoundingBox: { x: 228.4853, y: 80, width: 20, height: 8 },
            rotation: wireRotation(-45),
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true }],
          }),
        ],
      }),
      node({
        id: "9:9",
        name: "Tilted Rule",
        type: "LINE",
        // 80x0 at (60, 250), rotated 15deg — a zero side is a real authored size,
        // not a failed solve. The inversion reaches it by cancellation, so the
        // residual is signed: at THIS angle it lands negative, which is why the
        // solve tolerates a sub-pixel negative instead of testing `>= 0`.
        absoluteBoundingBox: { x: 60, y: 229.2945, width: 77.2741, height: 20.7055 },
        rotation: wireRotation(15),
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        strokes: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
        strokeWeight: 1,
      }),
      node({
        id: "9:7",
        name: "Upside Down",
        type: "FRAME",
        // 50x30 at (300, 200), rotated a half-turn. REST reports 180deg for a
        // HORIZONTALLY FLIPPED node too and can't tell the two apart, so it
        // withholds the origin here and falls back to the AABB corner.
        absoluteBoundingBox: { x: 250, y: 170, width: 50, height: 30 },
        rotation: wireRotation(180),
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        fills: [{ type: "SOLID", color: { r: 0.6, g: 0.3, b: 0.8, a: 1 }, visible: true }],
      }),
      node({
        id: "9:4",
        name: "Tilted Group",
        type: "FRAME",
        // 120x90 at (40, 150), rotated 10deg
        absoluteBoundingBox: { x: 40, y: 129.1622, width: 133.8053, height: 109.4705 },
        rotation: wireRotation(10),
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        fills: [{ type: "SOLID", color: { r: 0.95, g: 0.95, b: 0.95, a: 1 }, visible: true }],
        children: [
          node({
            id: "9:5",
            name: "Inner Tilt",
            type: "FRAME",
            // 30x18 at (12, 9) inside the group, rotated a further 20deg — 30deg
            // against the page, which is the angle the AABB is aligned to.
            absoluteBoundingBox: { x: 53.3805, y: 141.7795, width: 34.9808, height: 30.5885 },
            rotation: wireRotation(20),
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            fills: [{ type: "SOLID", color: { r: 0.1, g: 0.7, b: 0.4, a: 1 }, visible: true }],
          }),
        ],
      }),
    ],
  }),
]);

// ---------------------------------------------------------------------------
// 10. Grouped nodes — Figma's "container parent" exception. A GROUP is not a
//     coordinate space of its own: Figma states its children's position AND
//     rotation against the frame above it, so both producers have to subtract
//     the group's own corner and must not accumulate the group's angle twice.
//     Covers a plain group, a group nested in one, and a rotated group.
// ---------------------------------------------------------------------------
const groupedNodes = fileResponse("Grouped Nodes", [
  node({
    id: "8:1",
    name: "Group Board",
    type: "FRAME",
    clipsContent: false,
    absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 300 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true }],
    children: [
      node({
        id: "8:2",
        // An UNROTATED group. Its children's x/y are stated in the FRAME above it, not
        // in the group, so their left/top is the delta from the group's own corner —
        // (15, 0) and (0, 45), not the (60, 50) / (45, 95) the frame sees.
        name: "Plain Group",
        type: "GROUP",
        clipsContent: false,
        absoluteBoundingBox: { x: 45, y: 50, width: 82, height: 110 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        children: [
          node({
            id: "8:3",
            name: "Chip A",
            type: "FRAME",
            clipsContent: false,
            absoluteBoundingBox: { x: 60, y: 50, width: 60, height: 40 },
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            fills: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 0.9, a: 1 }, visible: true }],
          }),
          node({
            id: "8:4",
            name: "Chip B",
            type: "FRAME",
            clipsContent: false,
            absoluteBoundingBox: { x: 45, y: 95, width: 50, height: 30 },
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            fills: [{ type: "SOLID", color: { r: 0.9, g: 0.4, b: 0.2, a: 1 }, visible: true }],
          }),
          node({
            id: "8:5",
            // A group inside a group: still stated in the FRAME, still measured from the
            // group that EMITS it. Its own left/top is (25, 82).
            name: "Inner Group",
            type: "GROUP",
            clipsContent: false,
            absoluteBoundingBox: { x: 70, y: 132, width: 57, height: 28 },
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            children: [
              node({
                id: "8:6",
                name: "Nested Chip",
                type: "FRAME",
                clipsContent: false,
                absoluteBoundingBox: { x: 70, y: 140, width: 30, height: 20 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                fills: [{ type: "SOLID", color: { r: 0.1, g: 0.7, b: 0.4, a: 1 }, visible: true }],
              }),
              node({
                id: "8:7",
                name: "Nested Pin",
                type: "FRAME",
                clipsContent: false,
                absoluteBoundingBox: { x: 115, y: 132, width: 12, height: 12 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                fills: [{ type: "SOLID", color: { r: 0.9, g: 0.7, b: 0.1, a: 1 }, visible: true }],
              }),
            ],
          }),
        ],
      }),
      node({
        id: "8:8",
        // A ROTATED group, where the two halves of the parent space split. Its children
        // already carry its 25deg (Figma states their rotation against the frame), so the
        // solve must NOT accumulate it again — and their left/top is measured in the
        // group's own tilted frame — the frame its 117.08x58.91 own size is
        // measured in (the 131x102 above is the page-space box that one casts).
        name: "Tilted Group",
        type: "GROUP",
        clipsContent: false,
        absoluteBoundingBox: { x: 198.2699, y: 44.6429, width: 131.0031, height: 102.8656 },
        rotation: wireRotation(25),
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        children: [
          node({
            id: "8:9",
            name: "Tile",
            type: "FRAME",
            clipsContent: false,
            absoluteBoundingBox: { x: 250, y: 44.6429, width: 71.2832, height: 61.6094 },
            rotation: wireRotation(25),
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            fills: [{ type: "SOLID", color: { r: 0.6, g: 0.3, b: 0.8, a: 1 }, visible: true }],
          }),
          node({
            id: "8:10",
            // 40deg against the FRAME = a further 15deg inside the group. Accumulating the
            // group's rotation would invert this AABB at 65deg and report a size the node
            // was never authored at.
            name: "Skew Tile",
            type: "FRAME",
            clipsContent: false,
            absoluteBoundingBox: { x: 215, y: 78.577, width: 74.1393, height: 66.7439 },
            rotation: wireRotation(40),
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            fills: [{ type: "SOLID", color: { r: 0.2, g: 0.7, b: 0.8, a: 1 }, visible: true }],
          }),
        ],
      }),
    ],
  }),
]);

// ---------------------------------------------------------------------------
// 11. Component variants — the four component structures the read shape has to
//     carry for a writer (fig-45): a COMPONENT_SET with two variants (the set owns
//     the VARIANT definition; the variants carry none), an INSTANCE of one variant
//     with a text override, a standalone COMPONENT with an INSTANCE_SWAP prop, a
//     nested `mainComponent`-referenced instance and a SLOT, and an INSTANCE of
//     that component with a filled slot. Every wire shape here is as REST sends it
//     (verified live, file `Framelink`, 2026-09-04): SLOT is a node type and a
//     property type the published spec lacks, the SLOT default/value is a `{ guid }`
//     object, the slot node links to its property through `slotContentId`, and
//     `overrides` lists direct overrides per instance level.
// ---------------------------------------------------------------------------
const componentVariants: GetFileNodesResponse = {
  name: "Component Variants",
  role: "owner",
  lastModified: "2024-01-01",
  thumbnailUrl: "",
  version: "1",
  editorType: "figma",
  linkAccess: "view",
  nodes: {
    "11:1": {
      document: node({
        id: "11:1",
        name: "Components Board",
        type: "FRAME",
        clipsContent: false,
        absoluteBoundingBox: { x: 0, y: 0, width: 600, height: 400 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        children: [
          node({
            id: "11:2",
            name: "Button",
            type: "COMPONENT_SET",
            clipsContent: false,
            absoluteBoundingBox: { x: 0, y: 0, width: 260, height: 60 },
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            componentPropertyDefinitions: {
              Variant: {
                type: "VARIANT",
                defaultValue: "Secondary",
                variantOptions: ["Secondary", "Primary"],
              },
              "Left Icon#920:0": { type: "BOOLEAN", defaultValue: true },
            },
            children: [
              node({
                id: "11:3",
                name: "Variant=Secondary",
                type: "COMPONENT",
                clipsContent: true,
                absoluteBoundingBox: { x: 10, y: 10, width: 120, height: 40 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                cornerRadius: 6,
                fills: [{ type: "SOLID", color: { r: 0.9, g: 0.9, b: 0.9, a: 1 }, visible: true }],
                children: [
                  node({
                    id: "11:14",
                    name: "Icon",
                    type: "RECTANGLE",
                    componentPropertyReferences: { visible: "Left Icon#920:0" },
                    absoluteBoundingBox: { x: 14, y: 22, width: 16, height: 16 },
                    fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
                  }),
                  node({
                    id: "11:4",
                    name: "Label",
                    type: "TEXT",
                    characters: "Button",
                    absoluteBoundingBox: { x: 26, y: 20, width: 88, height: 20 },
                    style: baseTextStyle,
                    fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
                  }),
                ],
              }),
              node({
                id: "11:5",
                name: "Variant=Primary",
                type: "COMPONENT",
                clipsContent: true,
                absoluteBoundingBox: { x: 130, y: 10, width: 120, height: 40 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                cornerRadius: 6,
                fills: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 1, a: 1 }, visible: true }],
                children: [
                  node({
                    id: "11:15",
                    name: "Icon",
                    type: "RECTANGLE",
                    componentPropertyReferences: { visible: "Left Icon#920:0" },
                    absoluteBoundingBox: { x: 134, y: 22, width: 16, height: 16 },
                    fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true }],
                  }),
                  node({
                    id: "11:6",
                    name: "Label",
                    type: "TEXT",
                    characters: "Button",
                    absoluteBoundingBox: { x: 146, y: 20, width: 88, height: 20 },
                    style: baseTextStyle,
                    fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true }],
                  }),
                ],
              }),
            ],
          }),
          node({
            id: "11:7",
            name: "Primary Button",
            type: "INSTANCE",
            componentId: "11:5",
            clipsContent: true,
            absoluteBoundingBox: { x: 300, y: 10, width: 120, height: 40 },
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            cornerRadius: 6,
            componentProperties: {
              Variant: { type: "VARIANT", value: "Primary" },
              "Left Icon#920:0": { type: "BOOLEAN", value: false },
            },
            overrides: [{ id: "I11:7;11:6", overriddenFields: ["characters"] }],
            fills: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 1, a: 1 }, visible: true }],
            children: [
              // `Left Icon` is false on this instance: the bound layer arrives hidden.
              node({
                id: "I11:7;11:15",
                name: "Icon",
                type: "RECTANGLE",
                visible: false,
                componentPropertyReferences: { visible: "Left Icon#920:0" },
                absoluteBoundingBox: { x: 304, y: 22, width: 16, height: 16 },
                fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true }],
              }),
              node({
                id: "I11:7;11:6",
                name: "Label",
                type: "TEXT",
                characters: "Save",
                absoluteBoundingBox: { x: 316, y: 20, width: 88, height: 20 },
                style: baseTextStyle,
                fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true }],
              }),
            ],
          }),
          node({
            id: "11:8",
            name: "Card",
            type: "COMPONENT",
            clipsContent: true,
            layoutMode: "VERTICAL",
            itemSpacing: 8,
            absoluteBoundingBox: { x: 0, y: 100, width: 200, height: 120 },
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            componentPropertyDefinitions: {
              "Icon#920:4": { type: "INSTANCE_SWAP", defaultValue: "11:3" },
              "Content#2949:0": {
                type: "SLOT",
                defaultValue: { guid: { sessionID: -1, localID: -1 } },
                preferredValues: [],
              },
            },
            children: [
              node({
                id: "11:9",
                name: "Icon",
                type: "INSTANCE",
                componentId: "11:3",
                clipsContent: true,
                cornerRadius: 6,
                componentPropertyReferences: { mainComponent: "Icon#920:4" },
                absoluteBoundingBox: { x: 0, y: 100, width: 120, height: 40 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                overrides: [],
                fills: [{ type: "SOLID", color: { r: 0.9, g: 0.9, b: 0.9, a: 1 }, visible: true }],
              }),
              node({
                id: "11:10",
                name: "Content",
                type: "SLOT",
                clipsContent: true,
                layoutMode: "VERTICAL",
                componentPropertyReferences: { slotContentId: "Content#2949:0" },
                absoluteBoundingBox: { x: 0, y: 148, width: 200, height: 20 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                children: [
                  node({
                    id: "11:11",
                    name: "Placeholder",
                    type: "TEXT",
                    characters: "Slot content",
                    absoluteBoundingBox: { x: 0, y: 148, width: 200, height: 20 },
                    style: baseTextStyle,
                    fills: [
                      { type: "SOLID", color: { r: 0.5, g: 0.5, b: 0.5, a: 1 }, visible: true },
                    ],
                  }),
                ],
              }),
            ],
          }),
          node({
            id: "11:12",
            name: "Card Instance",
            type: "INSTANCE",
            componentId: "11:8",
            clipsContent: true,
            layoutMode: "VERTICAL",
            itemSpacing: 8,
            absoluteBoundingBox: { x: 300, y: 100, width: 200, height: 140 },
            layoutSizingHorizontal: "FIXED",
            layoutSizingVertical: "FIXED",
            componentProperties: {
              "Icon#920:4": { type: "INSTANCE_SWAP", value: "11:5" },
              "Content#2949:0": {
                type: "SLOT",
                value: { guid: { sessionID: 11, localID: 20 } },
                preferredValues: [],
              },
            },
            overrides: [{ id: "11:12", overriddenFields: ["height"] }],
            children: [
              node({
                id: "I11:12;11:9",
                name: "Icon",
                type: "INSTANCE",
                componentId: "11:5",
                clipsContent: true,
                cornerRadius: 6,
                componentPropertyReferences: { mainComponent: "Icon#920:4" },
                absoluteBoundingBox: { x: 300, y: 100, width: 120, height: 40 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                overrides: [],
                fills: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 1, a: 1 }, visible: true }],
              }),
              node({
                id: "I11:12;11:10",
                name: "Content",
                type: "SLOT",
                clipsContent: true,
                layoutMode: "VERTICAL",
                componentPropertyReferences: { slotContentId: "Content#2949:0" },
                absoluteBoundingBox: { x: 300, y: 148, width: 200, height: 40 },
                layoutSizingHorizontal: "FIXED",
                layoutSizingVertical: "FIXED",
                children: [
                  node({
                    id: "11:20",
                    name: "Filled Line",
                    type: "TEXT",
                    characters: "Hello world",
                    absoluteBoundingBox: { x: 300, y: 148, width: 200, height: 20 },
                    style: baseTextStyle,
                    fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
                  }),
                  node({
                    id: "11:21",
                    name: "Filled Line 2",
                    type: "TEXT",
                    characters: "Second line",
                    absoluteBoundingBox: { x: 300, y: 168, width: 200, height: 20 },
                    style: baseTextStyle,
                    fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true }],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
      components: {
        "11:3": { key: "k-secondary", name: "Variant=Secondary", componentSetId: "11:2" },
        "11:5": { key: "k-primary", name: "Variant=Primary", componentSetId: "11:2" },
        "11:8": { key: "k-card", name: "Card" },
      },
      componentSets: {
        "11:2": { key: "k-button-set", name: "Button", description: "" },
      },
      styles: {},
    },
  },
} as unknown as GetFileNodesResponse;

// Grid placement and flow fill must survive both producers; legacy flow alignment must stay omitted.
const gridPlacement = fileResponse("Grid Placement", [
  node({
    id: "12:1",
    name: "Grid",
    type: "FRAME",
    visible: true,
    clipsContent: true,
    layoutMode: "GRID",
    absoluteBoundingBox: {
      x: 0,
      y: 0,
      width: 260,
      height: 130,
    },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    gridColumnsSizing: "80px 80px 80px",
    gridRowsSizing: "60px 60px",
    gridRowGap: 10,
    gridColumnGap: 10,
    children: [
      {
        id: "12:2",
        name: "Tall cell",
        type: "RECTANGLE",
        visible: true,
        absoluteBoundingBox: {
          x: 10,
          y: 30,
          width: 60,
          height: 100,
        },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        gridColumnAnchorIndex: 0,
        gridRowAnchorIndex: 0,
        gridColumnSpan: 1,
        gridRowSpan: 2,
        gridChildHorizontalAlign: "CENTER",
        gridChildVerticalAlign: "MAX",
      },
      {
        id: "12:3",
        name: "Wide cell",
        type: "RECTANGLE",
        visible: true,
        absoluteBoundingBox: {
          x: 140,
          y: 15,
          width: 120,
          height: 30,
        },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        gridColumnAnchorIndex: 1,
        gridRowAnchorIndex: 0,
        gridColumnSpan: 2,
        gridRowSpan: 1,
        gridChildHorizontalAlign: "MAX",
        gridChildVerticalAlign: "CENTER",
      },
    ],
  }),
]);

const stretchedLeaf = fileResponse("Stretched Leaf", [
  node({
    id: "13:1",
    name: "Row with stored legacy alignment",
    type: "FRAME",
    visible: true,
    clipsContent: true,
    layoutMode: "HORIZONTAL",
    absoluteBoundingBox: {
      x: 0,
      y: 0,
      width: 200,
      height: 70,
    },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    primaryAxisAlignItems: "MIN",
    counterAxisAlignItems: "MIN",
    children: [
      {
        id: "13:2",
        name: "Stretched leaf",
        type: "RECTANGLE",
        visible: true,
        absoluteBoundingBox: {
          x: 0,
          y: 0,
          width: 40,
          height: 70,
        },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FILL",
        layoutAlign: "STRETCH",
      },
      {
        id: "13:3",
        name: "Stored CENTER leaf",
        type: "RECTANGLE",
        visible: true,
        absoluteBoundingBox: {
          x: 40,
          y: 0,
          width: 40,
          height: 20,
        },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        layoutAlign: "CENTER",
      },
      {
        id: "13:4",
        name: "Stored MAX leaf",
        type: "RECTANGLE",
        visible: true,
        absoluteBoundingBox: {
          x: 80,
          y: 0,
          width: 40,
          height: 20,
        },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        layoutAlign: "MAX",
      },
    ],
  }),
]);

// ---------------------------------------------------------------------------
// 12. Bound tokens — variable bindings on node fields (padding on all sides and
//     on one side, gap, radius, width, opacity, stroke weight), on solid paints
//     (bare, with paint opacity, and stacked over a literal), on a text base
//     style and a run, plus paint/effect/text styles. A paint style wins over
//     the paint variable under it. REST names no variable: refs carry ids only.
// ---------------------------------------------------------------------------
const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
const black = { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true };
const boundTokens = fileResponse(
  "Bound Tokens",
  [
    node({
      id: "12:1",
      name: "Card",
      type: "FRAME",
      // A frame that sets its own mode; its children inherit it and say nothing.
      explicitVariableModes: { "VariableCollectionId:1:0": "1:1" },
      clipsContent: false,
      layoutMode: "VERTICAL",
      itemSpacing: 8,
      paddingTop: 16,
      paddingRight: 16,
      paddingBottom: 16,
      paddingLeft: 16,
      cornerRadius: 12,
      absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 160 },
      layoutSizingHorizontal: "FIXED",
      layoutSizingVertical: "FIXED",
      fills: [
        {
          type: "SOLID",
          color: { r: 1, g: 1, b: 1, a: 1 },
          visible: true,
          boundVariables: { color: alias("VariableID:1:1") },
        },
      ],
      effects: [
        {
          type: "DROP_SHADOW",
          visible: true,
          color: { r: 0, g: 0, b: 0, a: 0.25 },
          offset: { x: 0, y: 2 },
          radius: 4,
        },
      ],
      styles: { effect: "S:shadow" },
      boundVariables: {
        paddingTop: alias("VariableID:2:1"),
        paddingRight: alias("VariableID:2:1"),
        paddingBottom: alias("VariableID:2:1"),
        paddingLeft: alias("VariableID:2:1"),
        itemSpacing: alias("VariableID:2:2"),
        rectangleCornerRadii: {
          RECTANGLE_TOP_LEFT_CORNER_RADIUS: alias("VariableID:3:1"),
          RECTANGLE_TOP_RIGHT_CORNER_RADIUS: alias("VariableID:3:1"),
          RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS: alias("VariableID:3:1"),
          RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS: alias("VariableID:3:1"),
        },
      },
      children: [
        node({
          id: "12:2",
          name: "Chip",
          type: "FRAME",
          clipsContent: false,
          layoutMode: "HORIZONTAL",
          paddingTop: 4,
          paddingRight: 12,
          paddingBottom: 4,
          paddingLeft: 12,
          absoluteBoundingBox: { x: 16, y: 16, width: 80, height: 24 },
          layoutSizingHorizontal: "FIXED",
          layoutSizingVertical: "FIXED",
          fills: [
            {
              type: "SOLID",
              color: { r: 0.2, g: 0.4, b: 1, a: 1 },
              opacity: 0.5,
              visible: true,
              boundVariables: { color: alias("VariableID:1:2") },
            },
          ],
          boundVariables: {
            paddingLeft: alias("VariableID:2:1"),
            size: { x: alias("VariableID:4:1") },
          },
        }),
        node({
          id: "12:3",
          name: "Title",
          type: "TEXT",
          characters: "Hello world",
          absoluteBoundingBox: { x: 16, y: 48, width: 120, height: 28 },
          layoutSizingHorizontal: "HUG",
          layoutSizingVertical: "HUG",
          // Live REST's shape: whole-text bindings sit on the node as the distinct aliases, the base
          // TypeStyle carries none. Override 2 differs from 1 only by a fontStyle binding the
          // snapshot drops, so "world" stays one run.
          style: {
            fontFamily: "Inter",
            fontWeight: 600,
            fontSize: 20,
            textAutoResize: "WIDTH_AND_HEIGHT",
          },
          characterStyleOverrides: [0, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2],
          styleOverrideTable: {
            "1": { fontSize: 24, boundVariables: { fontSize: alias("VariableID:5:2") } },
            "2": {
              fontSize: 24,
              boundVariables: {
                fontSize: alias("VariableID:5:2"),
                fontStyle: alias("VariableID:5:3"),
              },
            },
          },
          boundVariables: { fontSize: [alias("VariableID:5:1"), alias("VariableID:5:2")] },
          fills: [black],
        }),
        node({
          id: "12:4",
          name: "Body",
          type: "TEXT",
          characters: "Centered body",
          absoluteBoundingBox: { x: 16, y: 84, width: 120, height: 20 },
          layoutSizingHorizontal: "HUG",
          layoutSizingVertical: "HUG",
          style: {
            fontFamily: "Inter",
            fontWeight: 400,
            fontSize: 14,
            textAlignHorizontal: "CENTER",
            textAutoResize: "WIDTH_AND_HEIGHT",
          },
          fills: [{ ...black, boundVariables: { color: alias("VariableID:1:3") } }],
          styles: { text: "S:body", fill: "S:ink" },
        }),
        node({
          id: "12:5",
          name: "Divider",
          type: "RECTANGLE",
          absoluteBoundingBox: { x: 16, y: 112, width: 168, height: 32 },
          layoutSizingHorizontal: "FIXED",
          layoutSizingVertical: "FIXED",
          opacity: 0.8,
          strokeWeight: 1,
          strokeAlign: "INSIDE",
          strokes: [black],
          fills: [
            { type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, visible: true },
            {
              type: "SOLID",
              color: { r: 1, g: 0, b: 0, a: 1 },
              visible: true,
              boundVariables: { color: alias("VariableID:1:2") },
            },
          ],
          boundVariables: {
            opacity: alias("VariableID:6:1"),
            individualStrokeWeights: {
              top: alias("VariableID:7:1"),
              right: alias("VariableID:7:1"),
              bottom: alias("VariableID:7:1"),
              left: alias("VariableID:7:1"),
            },
          },
        }),
      ],
    }),
  ],
  {
    styles: {
      "S:shadow": {
        key: "k4",
        name: "Elevation / 1",
        styleType: "EFFECT",
        description: "",
        remote: false,
      },
      "S:body": {
        key: "k5",
        name: "Body / Regular",
        styleType: "TEXT",
        description: "",
        remote: false,
      },
      "S:ink": { key: "k6", name: "Ink", styleType: "FILL", description: "", remote: false },
    },
  },
);

// ---------------------------------------------------------------------------
// Targeted reads — what a single response doesn't hold. Each is served ids-filtered, so every
// ancestor lists only the child on the path, and the composed read has to fetch the rest.
// ---------------------------------------------------------------------------
const solidFill = (r: number, g: number, b: number) => [
  { type: "SOLID", color: { r, g, b, a: 1 }, visible: true },
];
const fixedBox = (x: number, y: number, width: number, height: number) => ({
  absoluteBoundingBox: { x, y, width, height },
  layoutSizingHorizontal: "FIXED",
  layoutSizingVertical: "FIXED",
});

// A grid cell read alone. Its one sibling leaves cells empty, so the grid is unpacked and the cell
// is placed explicitly — which the read only knows after fetching that sibling.
const targetedGrid = fileResponse("Targeted Grid", [
  node({
    id: "20:0",
    name: "Page",
    type: "CANVAS",
    children: [
      node({
        id: "20:1",
        name: "Screen",
        type: "FRAME",
        clipsContent: true,
        ...fixedBox(0, 0, 300, 200),
        children: [
          node({
            id: "20:2",
            name: "Grid",
            type: "FRAME",
            clipsContent: true,
            layoutMode: "GRID",
            ...fixedBox(10, 10, 170, 130),
            gridColumnsSizing: "80px 80px",
            gridRowsSizing: "60px 60px",
            gridRowGap: 10,
            gridColumnGap: 10,
            children: [
              node({
                id: "20:3",
                name: "First cell",
                type: "RECTANGLE",
                ...fixedBox(10, 10, 40, 40),
                fills: solidFill(0, 0, 1),
                gridColumnAnchorIndex: 0,
                gridRowAnchorIndex: 0,
                gridColumnSpan: 1,
                gridRowSpan: 1,
              }),
              node({
                id: "20:4",
                name: "Last cell",
                type: "RECTANGLE",
                ...fixedBox(100, 80, 40, 40),
                fills: solidFill(0, 1, 0),
                gridColumnAnchorIndex: 1,
                gridRowAnchorIndex: 1,
                gridColumnSpan: 1,
                gridRowSpan: 1,
              }),
            ],
          }),
        ],
      }),
    ],
  }),
]);

// A screen whose instance's component sits beside it on the page, outside the targeted read. The
// instance recolors its sublayer, so the real definition and a donated body publish differently.
const offTreeComponent = fileResponse(
  "Off-tree Component",
  [
    node({
      id: "30:0",
      name: "Page",
      type: "CANVAS",
      children: [
        node({
          id: "30:1",
          name: "Screen",
          type: "FRAME",
          clipsContent: true,
          ...fixedBox(0, 0, 200, 100),
          children: [
            node({
              id: "30:2",
              name: "Badge",
              type: "INSTANCE",
              componentId: "30:9",
              clipsContent: true,
              ...fixedBox(10, 10, 60, 30),
              children: [
                node({
                  id: "I30:2;30:10",
                  name: "Dot",
                  type: "FRAME",
                  ...fixedBox(15, 15, 20, 20),
                  fills: solidFill(1, 0, 0),
                }),
              ],
            }),
          ],
        }),
        node({
          id: "30:9",
          name: "Badge",
          type: "COMPONENT",
          clipsContent: true,
          ...fixedBox(400, 0, 60, 30),
          children: [
            node({
              id: "30:10",
              name: "Dot",
              type: "FRAME",
              ...fixedBox(405, 5, 20, 20),
              fills: solidFill(0, 0, 1),
            }),
          ],
        }),
      ],
    }),
  ],
  {
    components: {
      "30:9": {
        key: "badge-key",
        name: "Badge",
        description: "",
        documentationLinks: [],
        remote: false,
      },
    },
  } as unknown as Partial<GetFileResponse>,
);

// An instance of `Pair` with its nested `Dot` swapped to `Star`, one of whose layers it recolours
// (fig-191): the read states the swap against Star, with no trace of Dot's layers.
const nestedSwap = fileResponse(
  "Nested Swap",
  [
    node({
      id: "50:0",
      name: "Page",
      type: "CANVAS",
      children: [
        node({
          id: "50:1",
          name: "Board",
          type: "FRAME",
          clipsContent: false,
          ...fixedBox(0, 0, 300, 100),
          children: [
            node({
              id: "50:2",
              name: "Dot",
              type: "COMPONENT",
              clipsContent: true,
              ...fixedBox(0, 0, 20, 20),
              fills: solidFill(1, 0, 0),
              children: [
                node({
                  id: "50:3",
                  name: "Core",
                  type: "FRAME",
                  ...fixedBox(0, 0, 10, 10),
                  fills: solidFill(0, 0, 0),
                }),
              ],
            }),
            node({
              id: "50:4",
              name: "Star",
              type: "COMPONENT",
              clipsContent: true,
              ...fixedBox(40, 0, 20, 20),
              fills: solidFill(0, 0, 1),
              children: [
                node({
                  id: "50:5",
                  name: "Ray",
                  type: "FRAME",
                  ...fixedBox(40, 0, 10, 10),
                  fills: solidFill(1, 1, 1),
                }),
              ],
            }),
            node({
              id: "50:6",
              name: "Pair",
              type: "COMPONENT",
              clipsContent: true,
              ...fixedBox(0, 40, 40, 20),
              children: [
                node({
                  id: "50:7",
                  name: "Dot",
                  type: "INSTANCE",
                  componentId: "50:2",
                  clipsContent: true,
                  ...fixedBox(0, 40, 20, 20),
                  fills: solidFill(1, 0, 0),
                  children: [
                    node({
                      id: "I50:7;50:3",
                      name: "Core",
                      type: "FRAME",
                      ...fixedBox(0, 40, 10, 10),
                      fills: solidFill(0, 0, 0),
                    }),
                  ],
                }),
              ],
            }),
            node({
              id: "50:10",
              name: "Pair A",
              type: "INSTANCE",
              componentId: "50:6",
              clipsContent: true,
              ...fixedBox(100, 40, 40, 20),
              children: [
                node({
                  id: "I50:10;50:7",
                  name: "Star",
                  type: "INSTANCE",
                  componentId: "50:4",
                  clipsContent: true,
                  ...fixedBox(100, 40, 20, 20),
                  fills: solidFill(0, 0, 1),
                  children: [
                    node({
                      id: "I50:10;50:7;50:5",
                      name: "Ray",
                      type: "FRAME",
                      ...fixedBox(100, 40, 10, 10),
                      fills: solidFill(0, 1, 0),
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  ],
  {
    components: {
      "50:2": {
        key: "dot-key",
        name: "Dot",
        description: "",
        documentationLinks: [],
        remote: false,
      },
      "50:4": {
        key: "star-key",
        name: "Star",
        description: "",
        documentationLinks: [],
        remote: false,
      },
      "50:6": {
        key: "pair-key",
        name: "Pair",
        description: "",
        documentationLinks: [],
        remote: false,
      },
    },
  } as unknown as Partial<GetFileResponse>,
);

// A screen read one level deep. The instance and an icon sit at the cut; under it, a group holds
// another icon the plugin read stops on, so the group's descendant count reaches through that stop.
const ellipse = (id: string, x: number, y: number) =>
  node({ id, name: "Dot", type: "ELLIPSE", ...fixedBox(x, y, 8, 8), fills: solidFill(0, 0, 0) });
const depthCut = fileResponse(
  "Depth Cut",
  [
    node({
      id: "40:0",
      name: "Page",
      type: "CANVAS",
      children: [
        node({
          id: "40:1",
          name: "Screen",
          type: "FRAME",
          clipsContent: true,
          ...fixedBox(0, 0, 200, 100),
          children: [
            node({
              id: "40:2",
              name: "Badge",
              type: "INSTANCE",
              componentId: "40:9",
              clipsContent: true,
              ...fixedBox(10, 10, 60, 30),
              children: [
                node({
                  id: "I40:2;40:10",
                  name: "Dot",
                  type: "FRAME",
                  ...fixedBox(15, 15, 20, 20),
                  fills: solidFill(1, 0, 0),
                  children: [],
                }),
              ],
            }),
            node({
              id: "40:3",
              name: "Icon",
              type: "FRAME",
              ...fixedBox(80, 10, 8, 8),
              children: [ellipse("40:4", 80, 10)],
            }),
            node({
              id: "40:5",
              name: "Group",
              type: "FRAME",
              ...fixedBox(100, 10, 40, 40),
              children: [
                node({
                  id: "40:6",
                  name: "Icon",
                  type: "FRAME",
                  ...fixedBox(100, 10, 8, 8),
                  children: [ellipse("40:7", 100, 10)],
                }),
              ],
            }),
          ],
        }),
        node({
          id: "40:9",
          name: "Badge",
          type: "COMPONENT",
          clipsContent: true,
          ...fixedBox(400, 0, 60, 30),
          children: [
            node({
              id: "40:10",
              name: "Dot",
              type: "FRAME",
              ...fixedBox(405, 5, 20, 20),
              fills: solidFill(0, 0, 1),
              children: [],
            }),
          ],
        }),
      ],
    }),
  ],
  {
    components: {
      "40:9": {
        key: "badge-key",
        name: "Badge",
        description: "",
        documentationLinks: [],
        remote: false,
      },
    },
  } as unknown as Partial<GetFileResponse>,
);

// ---------------------------------------------------------------------------
// 40. Gradient geometry — handles on boxes that aren't square, where CSS's
//     gradient line, radial extents and Figma's handle homes part ways: 45deg on
//     a 4:1 box, Figma's default radial and diamond on 2:1 boxes, a circle glow
//     reaching farthest-corner, and an angular starting at the top.
// ---------------------------------------------------------------------------
const gradientGeometry = fileResponse("Gradient Geometry", [
  node({
    id: "40:1",
    name: "Linear 45deg wide",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 100 },
    fills: [
      {
        type: "GRADIENT_LINEAR",
        visible: true,
        gradientHandlePositions: [
          { x: 0.1875, y: 1.75 },
          { x: 0.8125, y: -0.75 },
          { x: 0.308768, y: 2.235071 },
        ],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0.6, b: 0.2, a: 1 } },
          { position: 1, color: { r: 0.2, g: 0.1, b: 0.6, a: 0 } },
        ],
      },
    ],
  }),
  node({
    id: "40:2",
    name: "Radial Figma default wide",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 120, width: 200, height: 100 },
    fills: [
      {
        type: "GRADIENT_RADIAL",
        visible: true,
        gradientHandlePositions: [
          { x: 0.5, y: 0.5 },
          { x: 1, y: 0.5 },
          { x: 0.5, y: 1 },
        ],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0.6, b: 0.2, a: 1 } },
          { position: 1, color: { r: 0.2, g: 0.1, b: 0.6, a: 0 } },
        ],
      },
    ],
  }),
  node({
    id: "40:3",
    name: "Radial circle glow",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 240, width: 900, height: 900 },
    fills: [
      {
        type: "GRADIENT_RADIAL",
        visible: true,
        gradientHandlePositions: [
          { x: 0.5, y: 0.5 },
          { x: 1.207107, y: 0.5 },
          { x: 0.5, y: 1.207107 },
        ],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0.6, b: 0.2, a: 1 } },
          { position: 1, color: { r: 0.2, g: 0.1, b: 0.6, a: 0 } },
        ],
      },
    ],
  }),
  node({
    id: "40:4",
    name: "Diamond wide",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 1160, width: 400, height: 200 },
    fills: [
      {
        type: "GRADIENT_DIAMOND",
        visible: true,
        gradientHandlePositions: [
          { x: 0.5, y: 0.5 },
          { x: 1, y: 0.5 },
          { x: 0.5, y: 1 },
        ],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0.6, b: 0.2, a: 1 } },
          { position: 1, color: { r: 0.2, g: 0.1, b: 0.6, a: 0 } },
        ],
      },
    ],
  }),
  node({
    id: "40:5",
    name: "Angular rotated",
    type: "RECTANGLE",
    absoluteBoundingBox: { x: 0, y: 1380, width: 200, height: 200 },
    fills: [
      {
        type: "GRADIENT_ANGULAR",
        visible: true,
        gradientHandlePositions: [
          { x: 0.5, y: 0.5 },
          { x: 0.5, y: 0 },
          { x: 1, y: 0.5 },
        ],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0.6, b: 0.2, a: 1 } },
          { position: 1, color: { r: 0.2, g: 0.1, b: 0.6, a: 0 } },
        ],
      },
    ],
  }),
]);

// ---------------------------------------------------------------------------
// Effect stack — every effect the REST spec types, bottom first as Figma stores them: stacked drop
// and inner shadows with spread, a hidden shadow, both blurs, a progressive blur, a duotone grain,
// a texture, and a TEXT's shadows (drop → textShadow, inner → boxShadow). No glass: REST has none.
// ---------------------------------------------------------------------------
const shadowBlack = (a: number) => ({ r: 0, g: 0, b: 0, a });
const effectStack = fileResponse("Effect Stack", [
  node({
    id: "50:1",
    name: "Effects Board",
    type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 400 },
    children: [
      node({
        id: "50:2",
        name: "Shadowed",
        type: "RECTANGLE",
        absoluteBoundingBox: { x: 0, y: 0, width: 160, height: 80 },
        effects: [
          {
            type: "DROP_SHADOW",
            visible: true,
            color: { r: 0.0625, g: 0.09375, b: 0.15625, a: 0.18 },
            offset: { x: 4, y: 12 },
            radius: 32,
            spread: -4,
          },
          {
            type: "INNER_SHADOW",
            visible: true,
            color: { r: 1, g: 1, b: 1, a: 1 },
            offset: { x: 0, y: -2 },
            radius: 0,
            spread: 1,
          },
          {
            type: "DROP_SHADOW",
            visible: false,
            color: shadowBlack(1),
            offset: { x: 0, y: 40 },
            radius: 40,
            spread: 0,
          },
          {
            type: "DROP_SHADOW",
            visible: true,
            color: shadowBlack(0.3),
            offset: { x: 0, y: 1 },
            radius: 2,
            spread: 0,
          },
          { type: "LAYER_BLUR", visible: true, radius: 4 },
        ],
      }),
      node({
        id: "50:3",
        name: "Frosted",
        type: "RECTANGLE",
        absoluteBoundingBox: { x: 200, y: 0, width: 160, height: 80 },
        fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 0.1, visible: true }],
        effects: [
          { type: "BACKGROUND_BLUR", visible: true, radius: 32 },
          {
            type: "NOISE",
            visible: true,
            noiseType: "DUOTONE",
            color: { r: 0.2, g: 0.4, b: 0.6, a: 1 },
            secondaryColor: { r: 1, g: 1, b: 1, a: 0.4 },
            noiseSize: 2,
            density: 0.5,
            blendMode: "NORMAL",
          },
          { type: "TEXTURE", visible: true, noiseSize: 3, radius: 6, clipToShape: true },
        ],
      }),
      node({
        id: "50:4",
        name: "Ramp",
        type: "RECTANGLE",
        absoluteBoundingBox: { x: 0, y: 120, width: 160, height: 80 },
        effects: [
          {
            type: "LAYER_BLUR",
            visible: true,
            blurType: "PROGRESSIVE",
            radius: 24,
            startRadius: 0,
            startOffset: { x: 0.5, y: 0 },
            endOffset: { x: 0.5, y: 1 },
          },
        ],
      }),
      node({
        id: "50:5",
        name: "Glow",
        type: "TEXT",
        characters: "Glow",
        absoluteBoundingBox: { x: 200, y: 120, width: 80, height: 24 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        style: {
          fontFamily: "Inter",
          fontWeight: 400,
          fontSize: 16,
          lineHeightPx: 24,
          lineHeightUnit: "PIXELS",
          textAlignHorizontal: "LEFT",
          textAlignVertical: "TOP",
          textAutoResize: "NONE",
        },
        fills: [{ type: "SOLID", color: { r: 0.1, g: 0.1, b: 0.1, a: 1 }, visible: true }],
        effects: [
          {
            type: "INNER_SHADOW",
            visible: true,
            color: { r: 1, g: 1, b: 1, a: 0.5 },
            offset: { x: 0, y: 1 },
            radius: 1,
            spread: 0,
          },
          {
            type: "DROP_SHADOW",
            visible: true,
            color: { r: 1, g: 0, b: 0, a: 0.5 },
            offset: { x: 0, y: 0 },
            radius: 8,
            spread: 0,
          },
          {
            type: "DROP_SHADOW",
            visible: true,
            color: shadowBlack(1),
            offset: { x: 0, y: 1 },
            radius: 2,
            spread: 0,
          },
        ],
      }),
    ],
  }),
]);

// ---------------------------------------------------------------------------
// Length words — every length the read prints as CSS, in the forms that collapse or carry a unit
// choice: a 3-value padding, corners collapsing to two values, a bottom-only border, a row/column
// grid gap, a line height set as a percent of the font size (printed as a CSS multiplier) and one
// in px, and letter spacing in px (printed as em).
// ---------------------------------------------------------------------------
const lengthWords = fileResponse("Length Words", [
  node({
    id: "60:1",
    name: "Card",
    type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 240, height: 120 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    layoutMode: "VERTICAL",
    paddingTop: 8,
    paddingRight: 16,
    paddingBottom: 4,
    paddingLeft: 16,
    itemSpacing: 6,
    primaryAxisAlignItems: "MIN",
    counterAxisAlignItems: "MIN",
    rectangleCornerRadii: [8, 4, 8, 4],
    strokes: [{ type: "SOLID", color: { r: 0.8, g: 0.8, b: 0.8, a: 1 }, visible: true }],
    individualStrokeWeights: { top: 0, right: 0, bottom: 1, left: 0 },
    children: [
      node({
        id: "60:2",
        name: "Relative",
        type: "TEXT",
        characters: "Relative",
        absoluteBoundingBox: { x: 16, y: 8, width: 208, height: 24 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        style: {
          fontFamily: "Inter",
          fontWeight: 400,
          fontSize: 16,
          lineHeightPercentFontSize: 150,
          lineHeightUnit: "FONT_SIZE_%",
          letterSpacing: -0.32,
          textAlignHorizontal: "LEFT",
          textAlignVertical: "TOP",
          textAutoResize: "HEIGHT",
        },
        fills: [{ type: "SOLID", color: { r: 0.1, g: 0.1, b: 0.1, a: 1 }, visible: true }],
      }),
      node({
        id: "60:3",
        name: "Fixed",
        type: "TEXT",
        characters: "Fixed",
        absoluteBoundingBox: { x: 16, y: 38, width: 208, height: 20 },
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        style: {
          fontFamily: "Inter",
          fontWeight: 400,
          fontSize: 14,
          lineHeightPx: 20,
          lineHeightUnit: "PIXELS",
          letterSpacing: 1,
          textAlignHorizontal: "LEFT",
          textAlignVertical: "TOP",
          textAutoResize: "HEIGHT",
        },
        fills: [{ type: "SOLID", color: { r: 0.1, g: 0.1, b: 0.1, a: 1 }, visible: true }],
      }),
    ],
  }),
  node({
    id: "60:4",
    name: "Grid",
    type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 140, width: 200, height: 100 },
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    layoutMode: "GRID",
    // REST folds equal flexible tracks into repeat()/minmax(); the read prints one per track,
    // as the plugin's parity scene does.
    gridColumnsSizing: "80px minmax(0px, 1fr)",
    gridRowsSizing: "repeat(2, minmax(0px, 1fr))",
    gridRowGap: 8,
    gridColumnGap: 16,
    children: [],
  }),
]);

export type GoldenFixture = {
  name: string;
  response: GetFileResponse | GetFileNodesResponse;
  /** A targeted read of this node, served ids-filtered; a whole-file read without one. */
  nodeId?: string;
  /** Levels of children the read keeps below its roots; all of them without one. */
  depth?: number;
};

export const GOLDEN_FIXTURES: GoldenFixture[] = [
  { name: "plain-frame", response: plainFrame },
  { name: "autolayout-frame", response: autoLayoutFrame },
  { name: "grid-placement", response: gridPlacement },
  { name: "stretched-leaf", response: stretchedLeaf },
  { name: "mixed-run-text", response: mixedRunText },
  { name: "gradient-fill", response: gradientFill },
  { name: "gradient-geometry", response: gradientGeometry },
  { name: "effect-stack", response: effectStack },
  { name: "length-words", response: lengthWords },
  { name: "image-fill", response: imageFill },
  { name: "component-instance", response: componentInstance },
  { name: "named-styles", response: namedStyles },
  { name: "deep-nested", response: deepNested },
  { name: "rotated-nodes", response: rotatedNodes },
  { name: "grouped-nodes", response: groupedNodes },
  { name: "component-variants", response: componentVariants },
  { name: "bound-tokens", response: boundTokens },
  { name: "targeted-grid", response: targetedGrid, nodeId: "20:3" },
  { name: "off-tree-component", response: offTreeComponent, nodeId: "30:1" },
  { name: "depth-cut", response: depthCut, nodeId: "40:1", depth: 1 },
  { name: "nested-swap", response: nestedSwap, nodeId: "50:1" },
];
