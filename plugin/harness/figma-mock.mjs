/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// An in-memory Figma mock faithful to the AXES the std-lib actually touches — so the harness can run
// the REAL preamble fragments (plugin/src/preamble/) in pure Node, no plugin and no WS port.
//
// It models: node creation, auto-parenting, auto-layout sizing (hug/fixed/fill with the cross-axis
// rule, a wrapping row's line breaks, an aspect lock carried through fill and constraint resizes), fills/strokes/opacity, fontName/loadFontAsync/figma.mixed, getNodeByIdAsync, pluginData,
// createComponentFromNode -> createInstance with COMPOSITE-ID sublayers (I<inst>;<mainChild>), and
// findAll/findAllWithCriteria. It deliberately does NOT model real font metrics or rendering — text
// size is a crude char-count estimate — so pixel-exact layout still needs a live check (see README).

let __id = 0;
const nextId = (p) => (p || "") + ++__id + ":" + __id;

const registry = new Map(); // id -> node, for getNodeByIdAsync / composite-id resolution
const MIXED = Symbol("figma.mixed");
const __measuring = new Set(); // (node,dim) keys in-flight, to break the fill<->hug sizing recursion
const __settling = new Set(); // frames mid-reflow, so a reflow reading its own children's boxes doesn't re-enter it

const clonePaints = (p) => (Array.isArray(p) ? JSON.parse(JSON.stringify(p)) : p);

// The visual/layout props carried across clone (instance) and promote (createComponentFromNode).
const COPY_FIELDS = ["gridRowSizes", "gridColumnSizes", "gridRowGap", "gridColumnGap", "gridAutoTracks", "gridItemsPositioning", "_gridRowAnchorIndex", "_gridColumnAnchorIndex", "_gridRowSpan", "_gridColumnSpan", "gridChildHorizontalAlign", "gridChildVerticalAlign", "_gridSizingW", "_gridSizingH", "_gridFillW", "_gridFillH", "isExposedInstance", "_layoutWrap", "counterAxisSpacing", "counterAxisAlignContent", "_minWidth", "_maxWidth", "_minHeight", "_maxHeight", "name", "layoutMode", "itemSpacing", "paddingTop", "paddingRight", "paddingBottom",
  "paddingLeft", "primaryAxisAlignItems", "counterAxisAlignItems", "primaryAxisSizingMode",
  "counterAxisSizingMode", "_layoutGrow", "_layoutAlign", "layoutPositioning", "constraints", "_strokeWeights", "strokeAlign",
  "_corners", "opacity", "visible", "rotation", "characters", "fontSize", "textAutoResize",
  // x/y ride along because a live clone() preserves position: without them the mock can't show
  // that flcm.clone with no parent lands the copy exactly ON TOP of the original in a free-form
  // parent — real behavior that would otherwise be invisible here.
  "x", "y", "_fixedW", "_fixedH", "targetAspectRatio", "textTruncation", "maxLines",
  // A sublayer's binding to a component property (visible/characters/mainComponent → property
  // name) rides into every instance's sublayers — it is what setProperties resolves through.
  "componentPropertyReferences"];

// `annotations` is deliberately NOT in COPY_FIELDS: an instance does not inherit its component's
// notes, at the root or on any sublayer (verified live) — a note is a statement about the layer it
// is pinned to, and the component's notes stay the component's. clone() is the other answer, and
// carries them by hand (cloneSubtree).

// The node types that hold children (Figma's ChildrenMixin). See the constructor: only these get
// appendChild/insertChild, because a leaf node genuinely has neither.
// SLOT is here because an instance's slot is a real hole content is appended INTO — live Figma
// reports the bound frame as `type: "SLOT"` inside every instance and accepts appendChild on it.
const CONTAINER_TYPES = ["PAGE", "FRAME", "GROUP", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SECTION", "SLOT"];

// An instance's child list is closed to plugins, a SLOT's is open: walking up from the node (the
// destination counts itself; a moving or removed child starts at its parent), the first SLOT or
// INSTANCE met decides. Live Figma throws on appendChild/insertChild into an instance's own tree
// and on remove() of one of its sublayers; appendChild INTO a SLOT is verified live. Three
// ASSUMPTIONS on the live checklist ride the same rule here: (1) a fresh instance's placeholder
// sublayers (`I<inst>;<child>` ids, cloned from the definition's slot frame) can be remove()d;
// (2) content appended into a slot gets a plain id of its own, not a composite one; (3) insertChild
// at an index into a SLOT works as it does for a frame.
function assertChildListOpen(node, countSelf, verb) {
  for (let p = countSelf ? node : node.parent; p && p.type !== "PAGE"; p = p.parent) {
    if (p.type === "SLOT") return;
    if (p.type === "INSTANCE") throw new Error(verb + ": cannot change the children of an instance (" + JSON.stringify(p.name) + ")");
  }
}

// Live, a handle to the frame createComponentFromNode replaced answers `id` and `removed`, and its
// `children` read threw "in get_children: The node with id … does not exist" (seen live, fig-128).
// The mock extends that throw to every other read; writes aren't modelled (no setter: a TypeError).
// Plain remove() is NOT modelled this way: whether its node's reads throw is unverified. `_` keys
// are the mock's own bookkeeping. Own accessors rather than a Proxy: a Proxy is a second identity,
// and the mock compares nodes by reference everywhere.
const DESTROYED_NODE_READABLE = new Set(["id", "removed"]);
function destroyNode(node) {
  const keys = new Set();
  for (let o = node; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const key of Object.getOwnPropertyNames(o)) keys.add(key);
  }
  for (const key of keys) {
    if (key === "constructor" || key.startsWith("_") || DESTROYED_NODE_READABLE.has(key)) continue;
    Object.defineProperty(node, key, {
      configurable: true,
      get() { throw new Error("in get_" + key + ": The node with id " + JSON.stringify(node.id) + " does not exist"); },
    });
  }
  registry.delete(node.id);
}

// Every per-range styling bucket the setRange* recorders write — the set a `characters` write clears.
const RANGE_BUCKETS = ["_rangeFonts", "_rangeSizes", "_rangeFills", "_rangeLineHeights",
  "_rangeLetterSpacings", "_rangeDecorations", "_rangeHyperlinks", "_rangeCases",
  "_rangeParagraphSpacings", "_rangeParagraphIndents", "_rangeListSpacings", "_rangeBound"];

// Figma's RectangleCornerMixin — the types whose four corners can differ. Everything else with a
// corner (POLYGON, STAR, VECTOR) has only the uniform `cornerRadius`.
const RECTANGLE_CORNER_TYPES = ["RECTANGLE", "FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SLOT"];
const CORNER_PROPS = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"];

// A live node stores four radii and PROJECTS them onto `cornerRadius`, which reads back as
// figma.mixed the moment they differ — the exact fact node-to-snapshot branches on to emit
// `rectangleCornerRadii`. Modelled with accessors over one `_corners` array so a per-corner write is
// visible through both APIs. Each setter replaces the array rather than mutating it, so the clone /
// override / component-mirror paths can share the reference the way they share every other field.
function installCornerRadii(node, type) {
  node._corners = [0, 0, 0, 0];
  Object.defineProperty(node, "cornerRadius", {
    configurable: true,
    enumerable: true,
    get: () => (node._corners.every((v) => v === node._corners[0]) ? node._corners[0] : MIXED),
    set: (v) => { node._corners = [v, v, v, v]; },
  });
  if (!RECTANGLE_CORNER_TYPES.includes(type)) return;
  CORNER_PROPS.forEach((prop, i) => {
    Object.defineProperty(node, prop, {
      configurable: true,
      enumerable: true,
      get: () => node._corners[i],
      set: (v) => { const next = node._corners.slice(); next[i] = v; node._corners = next; },
    });
  });
}

// Figma's IndividualStrokesMixin — the types whose four stroke sides can differ. LINE, ELLIPSE,
// VECTOR and TEXT have only the uniform `strokeWeight`.
const INDIVIDUAL_STROKE_TYPES = ["RECTANGLE", "FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SLOT"];
const STROKE_SIDE_PROPS = ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"];

// Stroke weights project exactly like corners: four stored sides, `strokeWeight` reading figma.mixed
// once they differ (what node-to-snapshot branches on to emit the per-side shorthand).
function installStrokeWeights(node, type) {
  node._strokeWeights = [1, 1, 1, 1];
  Object.defineProperty(node, "strokeWeight", {
    configurable: true,
    enumerable: true,
    get: () => (node._strokeWeights.every((v) => v === node._strokeWeights[0]) ? node._strokeWeights[0] : MIXED),
    set: (v) => { node._strokeWeights = [v, v, v, v]; },
  });
  if (!INDIVIDUAL_STROKE_TYPES.includes(type)) return;
  STROKE_SIDE_PROPS.forEach((prop, i) => {
    Object.defineProperty(node, prop, {
      configurable: true,
      enumerable: true,
      get: () => node._strokeWeights[i],
      set: (v) => { const next = node._strokeWeights.slice(); next[i] = v; node._strokeWeights = next; },
    });
  });
}

class Node {
  constructor(type) {
    this.id = nextId();
    this.type = type;
    this.name = type === "FRAME" ? "Frame" : type === "TEXT" ? "Text" : type;
    this.removed = false;
    this.parent = null;
    this.targetAspectRatio = null;
    // auto-layout
    this.layoutMode = "NONE";
    this.gridRowSizes = [{ type: "FLEX", value: 1 }];
    this.gridColumnSizes = [{ type: "FLEX", value: 1 }];
    this.gridRowGap = this.gridColumnGap = 0;
    this.gridAutoTracks = "NONE";
    this.gridItemsPositioning = "MANUAL";
    this._gridRowAnchorIndex = this._gridColumnAnchorIndex = 0;
    this._gridRowSpan = this._gridColumnSpan = 1;
    this.gridChildHorizontalAlign = this.gridChildVerticalAlign = "AUTO";
    this.itemSpacing = 0;
    this._layoutWrap = "NO_WRAP";
    this.counterAxisSpacing = 0;
    this.counterAxisAlignContent = "AUTO";
    this.isExposedInstance = false;
    this.paddingTop = this.paddingRight = this.paddingBottom = this.paddingLeft = 0;
    this.primaryAxisAlignItems = "MIN";
    this.counterAxisAlignItems = "MIN";
    // A fresh frame turned row or column hugs its primary axis and keeps its counter size
    // [verified live: scripts/probes/layout-flip.ts freshFree/freeToRow].
    this.primaryAxisSizingMode = "AUTO";
    this.counterAxisSizingMode = "FIXED";
    this.layoutGrow = 0;
    this.layoutAlign = "INHERIT";
    // tokens — see the token block below; both must exist before the paint setters run
    this._bound = {};
    this._styleIds = {};
    // appearance
    this.fills = [];
    this.strokes = [];
    installStrokeWeights(this, type);
    this.strokeAlign = "INSIDE";
    installCornerRadii(this, type);
    this.opacity = 1;
    // Every live SceneNode (bar SLICE) carries a blendMode; the appliers' `"blendMode" in node`
    // guards key off its presence, so the mock must declare it like the live API does.
    this.blendMode = "NORMAL";
    this.visible = true;
    // Every SceneNode and PAGE carries export presets (ExportMixin); plain data, as written.
    this.exportSettings = [];
    this.effects = [];
    this.rotation = 0;
    if (["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SLOT"].includes(type)) { this.clipsContent = false; this.overflowDirection = "NONE"; }
    // position: x/y honored directly; layoutPositioning='ABSOLUTE' lifts a child out of an auto-layout
    // parent's flow (so x/y apply, it can overlap, and it's excluded from the parent's hug measurement).
    this.x = 0;
    this.y = 0;
    this.layoutPositioning = "AUTO";
    // Per-child pinning rules for how this node reflows when a FREE-FORM parent resizes. Figma's default is
    // MIN/MIN (pinned to the top-left); the bridge overwrites it for a free-form parent's child.
    // The types that carry annotations at all — Figma's documented list plus SLOT, which the docs
    // omit but a live document answers for (an instance's slot takes writable notes). GROUP and
    // SECTION are absent because live Figma has no `annotations` on them at all.
    if (["COMPONENT", "COMPONENT_SET", "ELLIPSE", "FRAME", "INSTANCE", "LINE", "POLYGON", "RECTANGLE", "SLOT", "STAR", "TEXT", "VECTOR"].includes(type)) this.annotations = [];
    this.constraints = { horizontal: "MIN", vertical: "MIN" };
    // text
    this.characters = "";
    this.fontName = { family: "Inter", style: "Regular" };
    this.fontSize = 12;
    this.textDecoration = "NONE";
    this.textAutoResize = "WIDTH_AND_HEIGHT";
    this.textTruncation = "DISABLED";
    this.maxLines = null;
    this.textAlignHorizontal = "LEFT";
    this.textAlignVertical = "TOP";
    this.textCase = "ORIGINAL";
    this.paragraphSpacing = 0;
    this.paragraphIndent = 0;
    this.listSpacing = 0;
    // geometry (explicit, from resize). Shapes get an intrinsic default size like the live API.
    this._minWidth = this._maxWidth = this._minHeight = this._maxHeight = null;
    this._fixedW = null;
    this._fixedH = null;
    if (type === "RECTANGLE" || type === "ELLIPSE" || type === "POLYGON" || type === "STAR") { this._fixedW = 100; this._fixedH = 100; }
    if (type === "LINE") { this._fixedW = 100; this._fixedH = 0; }
    if (type === "VECTOR") { this._fixedW = 24; this._fixedH = 24; this.vectorPaths = []; }
    // Only a ChildrenMixin node carries `children` / appendChild / insertChild — a live
    // RectangleNode has none of them, and the structural verbs' container gate keys on exactly
    // that, so a mock that handed them to every node would let "append into a rect" pass here and
    // fail in Figma. `children` matters to the READ side too: `"children" in node` is how
    // node-to-snapshot tells an emptied container from a node that never had a list, so a leaf
    // carrying `[]` would read back as a container someone emptied.
    // Bound per instance (not on the prototype) because that presence IS the modelled fact.
    if (CONTAINER_TYPES.indexOf(type) !== -1) {
      this.children = [];
      this.appendChild = (child) => this._appendChild(child);
      this.insertChild = (index, child) => this._insertChild(index, child);
    }
    // Only a COMPONENT / COMPONENT_SET carries a description live (it's what the assets panel shows),
    // so only those declare one here — a `description` on every node would let a write to the wrong
    // type pass in the mock and throw in Figma.
    if (type === "COMPONENT" || type === "COMPONENT_SET") this.description = "";
    this._plugin = {};
    // prototyping reactions — the mock can't run present mode, but it STORES them so a scenario can
    // assert the right trigger/action/destination were wired (setReactionsAsync replaces, like live).
    this._reactions = [];
    registry.set(this.id, this);
  }

  get reactions() { return this._reactions; }
  async setReactionsAsync(reactions) { this._reactions = JSON.parse(JSON.stringify(reactions || [])); }

  // Clearing a flow mark leaves a fixed-size axis at the size the mark gave it — live Figma doesn't
  // snap back to the size it had before the fill [verified live, fig-125]. So a mark a
  // moved node still wears stretches it under its NEW parent's axes, and that size outlives the mark.
  get layoutGrow() { return this._layoutGrow; }
  set layoutGrow(value) {
    if (this._layoutGrow === 1 && value !== 1) this._pinFlowAxis(true);
    this._layoutGrow = value;
  }
  get layoutAlign() { return this._layoutAlign; }
  set layoutAlign(value) {
    if (this._layoutAlign === "STRETCH" && value !== "STRETCH") this._pinFlowAxis(false);
    this._layoutAlign = value;
  }
  _pinFlowAxis(primary) {
    const p = this.parent;
    if (!p || !p._isAuto || p.layoutMode === "GRID" || this.layoutPositioning === "ABSOLUTE") return;
    const dim = primary === (p.layoutMode === "HORIZONTAL") ? "w" : "h";
    // An axis that hugs its own content goes back to hugging (layout-native: "counter HUG must
    // survive un-fill"). Only the fixed-size case is live-verified; this keeps the mock's prior answer.
    if (this._ownAxisHugs(dim)) return;
    const size = this._sizeOf(dim); // measured while the mark still holds
    if (dim === "w") this._fixedW = size;
    else this._fixedH = size;
  }
  _ownAxisHugs(dim) {
    if (this.layoutMode === "GRID") return this[dim === "w" ? "_gridSizingW" : "_gridSizingH"] === "HUG";
    if (this._isAuto) return ((dim === "w") === (this.layoutMode === "HORIZONTAL") ? this.primaryAxisSizingMode : this.counterAxisSizingMode) === "AUTO";
    if (this.type === "TEXT") return this.textAutoResize === "WIDTH_AND_HEIGHT" || (dim === "h" && this.textAutoResize === "HEIGHT");
    return false;
  }

  get layoutWrap() { return this._layoutWrap; }
  set layoutWrap(value) {
    if (this.layoutMode !== "HORIZONTAL") throw new Error("layoutWrap requires HORIZONTAL layoutMode");
    this._layoutWrap = value;
  }

  // Leaving auto-layout keeps the size a hugging frame and its filled children show: nothing is
  // left to measure a hug or a fill against [verified live: scripts/probes/layout-flip.ts
  // rowGrowToNone, rowHugToNone, gridFillToNone].
  get layoutMode() { return this._layoutMode; }
  set layoutMode(value) {
    if (this._isAuto && value === "NONE") {
      for (const dim of ["w", "h"]) {
        const fixed = dim === "w" ? "_fixedW" : "_fixedH";
        if (this._ownAxisHugs(dim)) this[fixed] = this._sizeOf(dim);
        for (const child of this.children || []) if (child._layoutSizing(dim) === "FILL") child[fixed] = child._sizeOf(dim);
      }
    }
    this._layoutMode = value;
  }
  get _isAuto() { return ["HORIZONTAL", "VERTICAL", "GRID"].includes(this.layoutMode); }
  // Live Figma refuses a size bound on a node that is neither auto-layout nor inside an auto-layout
  // parent, so a fresh child must land in its parent before its bounds are written [verified live,
  // fig-170]. Clearing to null is let through: unverified live, and flcm only clears where it then writes.
  get minWidth() { return this._minWidth; }
  set minWidth(value) { this._writeSizeBound("minWidth", value); }
  get maxWidth() { return this._maxWidth; }
  set maxWidth(value) { this._writeSizeBound("maxWidth", value); }
  get minHeight() { return this._minHeight; }
  set minHeight(value) { this._writeSizeBound("minHeight", value); }
  get maxHeight() { return this._maxHeight; }
  set maxHeight(value) { this._writeSizeBound("maxHeight", value); }
  _writeSizeBound(key, value) {
    if (value != null && !this._boundsApply) throw new Error("in set_" + key + ": Can only set " + key + " on auto layout nodes and their children");
    this["_" + key] = value;
  }

  // Documented grid contracts: anchors are read-only, append uses the first free cell,
  // and explicit placement/spans reject occupied cells or tracks outside the grid.
  get gridRowCount() { return this.gridRowSizes.length; }
  set gridRowCount(value) { this._setGridCount("Row", value); }
  get gridColumnCount() { return this.gridColumnSizes.length; }
  set gridColumnCount(value) { this._setGridCount("Column", value); }
  _setGridCount(axis, value) {
    if (!Number.isInteger(value) || value < 1 || (axis === "Row" && this.gridAutoTracks === "ROWS")) throw new Error("invalid grid count");
    for (const c of this.children || []) if (c.layoutPositioning !== "ABSOLUTE" && c["grid" + axis + "AnchorIndex"] + c["grid" + axis + "Span"] > value) throw new Error("grid track is occupied");
    const tracks = this["grid" + axis + "Sizes"];
    if (value > tracks.length && this[axis === "Column" ? "layoutSizingHorizontal" : "layoutSizingVertical"] === "HUG") throw new Error("new FLEX tracks cannot hug");
    while (tracks.length < value) tracks.push({ type: "FLEX", value: 1 });
    tracks.length = value;
  }
  get gridRowAnchorIndex() { return this._gridRowAnchorIndex; }
  get gridColumnAnchorIndex() { return this._gridColumnAnchorIndex; }
  get gridRowSpan() { return this._gridRowSpan; }
  set gridRowSpan(value) { this._checkGridCell(this.gridRowAnchorIndex, this.gridColumnAnchorIndex, value, this.gridColumnSpan); this._gridRowSpan = value; }
  get gridColumnSpan() { return this._gridColumnSpan; }
  set gridColumnSpan(value) { this._checkGridCell(this.gridRowAnchorIndex, this.gridColumnAnchorIndex, this.gridRowSpan, value); this._gridColumnSpan = value; }
  _checkGridCell(row, col, rows, cols) {
    const p = this.parent;
    if (p?.layoutMode !== "GRID") throw new Error("grid child needs GRID parent");
    if (![row, col, rows, cols].every(Number.isInteger) || row < 0 || col < 0 || rows < 1 || cols < 1 || row + rows > p.gridRowCount || col + cols > p.gridColumnCount) throw new Error("grid placement outside tracks");
    for (const c of p.children) {
      if (c === this || c.layoutPositioning === "ABSOLUTE") continue;
      if (row < c.gridRowAnchorIndex + c.gridRowSpan && row + rows > c.gridRowAnchorIndex && col < c.gridColumnAnchorIndex + c.gridColumnSpan && col + cols > c.gridColumnAnchorIndex) throw new Error("grid cells overlap");
    }
  }
  setGridChildPosition(row, col) {
    if (this.parent?.gridItemsPositioning === "ROW_AUTO_FLOW") throw new Error("automatic grid placement");
    this._checkGridCell(row, col, this.gridRowSpan, this.gridColumnSpan);
    this._gridRowAnchorIndex = row; this._gridColumnAnchorIndex = col;
  }
  _autoPlaceGrid(child) {
    if (this.layoutMode !== "GRID" || child.layoutPositioning === "ABSOLUTE") return;
    // Automatic row growth is unmodeled here. Live Figma grows a full manual grid with FIXED rows;
    // the probe’s one-row, 40px grid became two 40px rows and retained HUG sizing.
    for (let row = 0; row < this.gridRowCount; row++) {
      for (let col = 0; col < this.gridColumnCount; col++) {
        try { child._checkGridCell(row, col, child.gridRowSpan, child.gridColumnSpan); }
        catch { continue; }
        child._gridRowAnchorIndex = row; child._gridColumnAnchorIndex = col; return;
      }
    }
    throw new Error("mock grid capacity exceeded; automatic FIXED row growth is unmodeled");
  }
  _gridTracks(dim) {
    const horizontal = dim === "w";
    const tracks = horizontal ? this.gridColumnSizes : this.gridRowSizes;
    const gap = horizontal ? this.gridColumnGap : this.gridRowGap;
    const pad = horizontal ? this._padW() : this._padH();
    const fixed = tracks.map((t, i) => t.type === "FIXED" ? t.value : t.type === "HUG" ? Math.max(0, ...this.children.filter(c => c.layoutPositioning !== "ABSOLUTE" && c[horizontal ? "gridColumnAnchorIndex" : "gridRowAnchorIndex"] === i).map(c => c._sizeOf(dim) / c[horizontal ? "gridColumnSpan" : "gridRowSpan"])) : 0);
    const flex = tracks.reduce((sum, t) => sum + (t.type === "FLEX" ? t.value ?? 1 : 0), 0);
    const free = flex ? Math.max(0, this._sizeOf(dim) - pad - gap * (tracks.length - 1) - fixed.reduce((a, b) => a + b, 0)) : 0;
    return fixed.map((v, i) => tracks[i].type === "FLEX" ? free * (tracks[i].value ?? 1) / flex : v);
  }
  _gridCellSize(child, dim) {
    const start = dim === "w" ? child.gridColumnAnchorIndex : child.gridRowAnchorIndex;
    const span = dim === "w" ? child.gridColumnSpan : child.gridRowSpan;
    return this._gridTracks(dim).slice(start, start + span).reduce((a, b) => a + b, 0) + (span - 1) * (dim === "w" ? this.gridColumnGap : this.gridRowGap);
  }
  _gridOffset(dim) {
    const p = this.parent;
    if (p?.layoutMode !== "GRID" || this.layoutPositioning === "ABSOLUTE") return dim === "w" ? this._x : this._y;
    const index = dim === "w" ? this.gridColumnAnchorIndex : this.gridRowAnchorIndex;
    const align = dim === "w" ? this.gridChildHorizontalAlign : this.gridChildVerticalAlign;
    const extra = p._gridCellSize(this, dim) - this._sizeOf(dim);
    return (dim === "w" ? p.paddingLeft : p.paddingTop) + p._gridTracks(dim).slice(0, index).reduce((a, b) => a + b, 0) + index * (dim === "w" ? p.gridColumnGap : p.gridRowGap) + (align === "CENTER" ? extra / 2 : align === "MAX" ? extra : 0);
  }
  // Figma's matrix for `rotation` (degrees, counterclockwise-positive), translated to x/y. The
  // rotation setter keeps x/y, as live Figma does: a native turn pivots about the translation.
  get relativeTransform() {
    const r = (this.rotation * Math.PI) / 180;
    return [[Math.cos(r), Math.sin(r), this.x], [-Math.sin(r), Math.cos(r), this.y]];
  }
  get x() { this.parent?._settleConstraintReflow?.(); return this._gridOffset("w"); }
  set x(v) { this._x = v; }
  get y() { this.parent?._settleConstraintReflow?.(); return this._gridOffset("h"); }
  set y(v) { this._y = v; }
  // Live Figma lays a parent out on every write, so a box change made before a constraint is
  // written reflows under the constraint the child held then: settle it before the new one lands.
  get constraints() { return this._constraints; }
  set constraints(v) { this.parent?._settleConstraintReflow?.(); this._constraints = v; }

  // ASSUMPTION on the live checklist (fig-191 probe): an instance's own slot placeholder, moved
  // even within its slot, comes back under a plain id of its own, as content appended there does.
  _remintMovedPlaceholder(child) {
    if (this.type !== "SLOT" || !child.id.includes(";")) return;
    for (const n of [child, ...child.findAll?.() ?? []]) { registry.delete(n.id); n.id = nextId(); registry.set(n.id, n); }
  }
  _appendChild(child) {
    assertChildListOpen(this, true, "appendChild");
    if (child.parent) assertChildListOpen(child, false, "appendChild");
    this._remintMovedPlaceholder(child);
    const tied = tiedLeaving(child, this);
    this._settleConstraintReflow();
    child.parent?._settleConstraintReflow?.();
    if (child.parent) child.parent.children = child.parent.children.filter((c) => c !== child);
    const entering = child.parent !== this;
    child.parent = this;
    if (entering) this._autoPlaceGrid(child);
    this.children.push(child);
    this._recordConstraintBasis();
    if (tied) for (const n of [child, ...child.findAll?.() ?? []]) destroyNode(n);
  }
  _insertChild(index, child) {
    assertChildListOpen(this, true, "insertChild");
    if (child.parent) assertChildListOpen(child, false, "insertChild");
    this._remintMovedPlaceholder(child);
    const tied = tiedLeaving(child, this);
    this._settleConstraintReflow();
    child.parent?._settleConstraintReflow?.();
    // Live Figma interprets same-parent indices against the pre-removal child array.
    // Grid ordering only moves toward earlier indices, where removal cannot change the target.
    const had = child.parent === this ? this.children.indexOf(child) : -1;
    if (child.parent) child.parent.children = child.parent.children.filter((c) => c !== child);
    const entering = child.parent !== this;
    child.parent = this;
    if (entering) this._autoPlaceGrid(child);
    const idx = had !== -1 && had < index ? index - 1 : index;
    this.children.splice(idx, 0, child);
    this._recordConstraintBasis();
    if (tied) for (const n of [child, ...child.findAll?.() ?? []]) destroyNode(n);
  }
  // Duplicate this node and its subtree, parented under the current page — [verified,
  // plugin-typings 1.133: "Duplicates the node. By default, the duplicate will be parented under
  // figma.currentPage"], which is why flcm.clone always places the copy explicitly afterwards.
  // pluginData IS copied here: whether live clone() carries it is [directional] (the typings
  // don't say), and modelling the carrying case is what makes the flcm/key strip testable — if
  // live turns out not to copy, the strip is simply a no-op and the same test holds.
  // A copied definition shows each slot frame whose binding survives as `type: "SLOT"` (live,
  // 2026-10-26); a variant member's clone drops its bindings, so its slot frames stay FRAMEs.
  // Each frame's explicit modes, resolved down the tree as live does: the nearest ancestor wins.
  // The id overloads throw under dynamic-page, as live; only a collection object is taken.
  setExplicitVariableModeForCollection(collection, modeId) {
    if (typeof collection === "string") throw new Error("setExplicitVariableModeForCollection: pass a VariableCollection under dynamic-page");
    if (!collection.modes.some((m) => m.modeId === modeId)) throw new Error("mode " + modeId + " is not in collection " + collection.id);
    this._explicitModes = { ...(this._explicitModes || {}), [collection.id]: modeId };
  }
  clearExplicitVariableModeForCollection(collection) {
    if (typeof collection === "string") throw new Error("clearExplicitVariableModeForCollection: pass a VariableCollection under dynamic-page");
    const { [collection.id]: _cleared, ...rest } = this._explicitModes || {};
    this._explicitModes = rest;
  }
  get explicitVariableModes() { return { ...(this._explicitModes || {}) }; }
  get resolvedVariableModes() {
    const chain = [];
    for (let n = this; n; n = n.parent) chain.unshift(n._explicitModes || {});
    return Object.assign({}, ...chain);
  }
  clone() {
    const copy = cloneSubtree(this);
    for (const n of [copy, ...copy.findAll()]) if (n.type === "FRAME" && (n.componentPropertyReferences || {}).slotContentId) n.type = "SLOT";
    // Every layer in a copied instance's slot comes back with a path id through the copy, even
    // content the source's instance owned outright (live, 2026-10-26).
    for (const slot of [copy, ...copy.findAll()]) {
      if (slot.type !== "SLOT" || !instanceAbove(slot)) continue;
      for (const n of slot.findAll()) {
        if (n.id.startsWith("I")) continue;
        registry.delete(n.id); n.id = "I" + slot.id.replace(/^I/, "") + ";" + n.id; registry.set(n.id, n);
      }
    }
    figma.currentPage.appendChild(copy);
    return copy;
  }
  // Live: the box changes and no child follows its constraints.
  resizeWithoutConstraints(w, h) {
    this._fixedW = this._bounded(w, "Width");
    this._fixedH = this._bounded(h, "Height");
  }
  resize(w, h) {
    if (this.children) this._settleConstraintReflow();
    const before = this.children ? { w: this.width, h: this.height } : null;
    this._fixedW = this._bounded(w, "Width");
    this._fixedH = this._bounded(h, "Height");
    if (before) this._reflowConstrainedChildren(before);
    // Like the live API: resize ignores a lock and re-locks at the new ratio.
    if (this.targetAspectRatio) this.targetAspectRatio = { x: this.width, y: this.height };
  }
  // A parent's reflow resizing a STRETCH or SCALE child: the child's own constrained children follow
  // in turn, so a resize cascades down every level that follows its parent's box.
  // A locked layer keeps its proportions through it: the axis the constraint left alone follows.
  _reflowResize(w, h) {
    const lock = this.targetAspectRatio;
    if (lock && w != null && h == null) h = w * lock.y / lock.x;
    else if (lock && h != null && w == null) w = h * lock.x / lock.y;
    const before = this.children ? { w: this._sizeOf("w"), h: this._sizeOf("h") } : null;
    if (w != null && this._fixedW != null) this._fixedW = Math.max(w, 0.01);
    if (h != null && this._fixedH != null) this._fixedH = Math.max(h, 0.01);
    if (before) this._reflowConstrainedChildren(before);
  }
  // The live lock records the box's current proportions; an auto-resizing text refuses it.
  lockAspectRatio() {
    if (this.type === "TEXT" && this.textAutoResize !== "NONE") throw new Error("targetAspectRatio cannot be used with auto-resizing text");
    this.targetAspectRatio = { x: this.width, y: this.height };
  }
  unlockAspectRatio() { this.targetAspectRatio = null; }

  // Figma reflows a constrained child when the parent's box changes, and a STRETCH child holds BOTH
  // its margins — so it grows by the parent's delta on that axis. That is what makes the order of
  // "set constraints" and "size the parent" load-bearing at create time: a STRETCH mark written
  // while the parent is still at its provisional size inflates the child by the difference. A
  // MAX child keeps its far margin and a CENTER one its offset from the middle, so they move by the
  // delta (or half of it); a SCALE child keeps its proportions, size and offset alike. Only a
  // free-form parent's children and an auto-layout parent's absolute ones reflow: an in-flow child
  // follows fill/hug instead.
  _reflowConstrainedChildren(before) {
    const w = this.width, h = this.height;
    // Before any child moves: a child's own reflow reads its geometry, which settles this frame.
    this._constraintBasis = { w, h };
    const dw = w - before.w, dh = h - before.h;
    const free = !this.layoutMode || this.layoutMode === "NONE";
    const shift = (pin, delta) => (pin === "MAX" ? delta : pin === "CENTER" ? delta / 2 : 0);
    const rw = before.w ? w / before.w : 1, rh = before.h ? h / before.h : 1;
    for (const child of this.children) {
      if (!free && child.layoutPositioning !== "ABSOLUTE") continue;
      const pinned = child.constraints || {};
      const size = (pin, delta, ratio, fixed) => (fixed == null ? null : pin === "STRETCH" ? fixed + delta : pin === "SCALE" ? fixed * ratio : null);
      const nw = dw ? size(pinned.horizontal, dw, rw, child._fixedW) : null;
      const nh = dh ? size(pinned.vertical, dh, rh, child._fixedH) : null;
      if (nw != null || nh != null) child._reflowResize(nw, nh);
      if (dw) child._x = pinned.horizontal === "SCALE" ? (child._x ?? 0) * rw : (child._x ?? 0) + shift(pinned.horizontal, dw);
      if (dh) child._y = pinned.vertical === "SCALE" ? (child._y ?? 0) * rh : (child._y ?? 0) + shift(pinned.vertical, dh);
    }
  }
  // The box this frame's constrained children were last laid out against. Live Figma reflows them
  // whenever the box changes, however it changed: a HUG row a child grew from 100 to 200 moved its
  // MAX-constrained absolute child from x 80 to 180 [verified live, fig-144]. resize() reflows at
  // once; any other change (a child's resize, padding, a fill parent's resize) reflows here, the
  // first time anything reads a child's geometry, against the box as it now measures.
  _recordConstraintBasis() {
    if (this.children) this._constraintBasis = { w: this._sizeOf("w"), h: this._sizeOf("h") };
  }
  _settleConstraintReflow() {
    if (!this.children || this.type === "PAGE" || __settling.has(this)) return;
    __settling.add(this);
    try {
      this.parent?._settleConstraintReflow?.();
      const before = this._constraintBasis;
      const w = this._sizeOf("w"), h = this._sizeOf("h");
      if (!before) this._constraintBasis = { w, h };
      else if (Math.abs(w - before.w) > 1e-9 || Math.abs(h - before.h) > 1e-9) this._reflowConstrainedChildren(before);
    } finally {
      __settling.delete(this);
    }
  }
  get _boundsApply() { return this._isAuto || !!this.parent?._isAuto; }
  _bounded(value, axis) {
    return this._boundsApply ? Math.max(this["min" + axis] ?? 0, Math.min(this["max" + axis] ?? Infinity, value)) : value;
  }
  remove() {
    if (this.parent) assertChildListOpen(this, false, "remove");
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
    this.removed = true;
  }

  setPluginData(k, v) { this._plugin[k] = String(v); }
  getPluginData(k) { return this._plugin[k] || ""; }

  // --- tokens: variable bindings and style slots (see the token block near createFigmaMock) ---

  // A literal paint/effect write detaches the slot's style, as live does when a style's node gets
  // its own paint. Accessors rather than data so that detach can't be skipped by any writer.
  get fills() { return this._fills; }
  set fills(v) { this._fills = v; delete this._styleIds.fill; }
  get strokes() { return this._strokes; }
  set strokes(v) { this._strokes = v; delete this._styleIds.stroke; }
  get effects() { return this._effects; }
  set effects(v) { this._effects = v; delete this._styleIds.effect; }

  // Under `documentAccess: dynamic-page` the sync style-id setters THROW live [verified]; only the
  // *Async setters write. Reading stays sync and answers "" for an unstyled slot.
  get fillStyleId() { return this._styleIds.fill || ""; }
  set fillStyleId(id) { this._stageStyleId("fill", id, "setFillStyleIdAsync"); }
  get strokeStyleId() { return this._styleIds.stroke || ""; }
  set strokeStyleId(id) { this._stageStyleId("stroke", id, "setStrokeStyleIdAsync"); }
  get effectStyleId() { return this._styleIds.effect || ""; }
  set effectStyleId(id) { this._stageStyleId("effect", id, "setEffectStyleIdAsync"); }
  get textStyleId() { return this.type === "TEXT" ? this._styleIds.text || "" : undefined; }
  set textStyleId(id) { this._stageStyleId("text", id, "setTextStyleIdAsync"); }
  // Looks wrong: live throws for EVERY id. The mock throws for any id a seeded style answers to —
  // every write the preamble could make — and lets a fixture point a slot at an id nothing answers
  // to, the only way to stage a deleted or unloaded style.
  _stageStyleId(slot, id, asyncName) {
    if (tokenStore.styles.has(id)) throw new Error(DYNAMIC_PAGE_STYLE_SETTER(asyncName));
    this._styleIds[slot] = id;
  }
  async setFillStyleIdAsync(id) { this._applyStyle("fill", "PAINT", id); }
  async setStrokeStyleIdAsync(id) { this._applyStyle("stroke", "PAINT", id); }
  async setEffectStyleIdAsync(id) { this._applyStyle("effect", "EFFECT", id); }
  async setTextStyleIdAsync(id) {
    if (this.type !== "TEXT") throw new Error("setTextStyleIdAsync: not a TEXT node");
    this._applyStyle("text", "TEXT", id);
  }
  // A style write lands the style's values and links the slot. Text styles replace the whole node's
  // covered properties, ranges included.
  _applyStyle(slot, type, id) {
    if (this.removed) throw new Error("The node with id " + JSON.stringify(this.id) + " has been removed");
    if (id === "") { delete this._styleIds[slot]; return; }
    const style = tokenStore.styles.get(id);
    if (!style) throw new Error("Style with id " + JSON.stringify(id) + " not found");
    if (style.type !== type) throw new Error("Style " + JSON.stringify(id) + " is a " + style.type + " style, not " + type);
    if (slot === "fill") this.fills = clonePaints(style.paints);
    if (slot === "stroke") this.strokes = clonePaints(style.paints);
    if (slot === "effect") this.effects = clonePaints(style.effects);
    if (slot === "text") {
      this.fontName = { ...style.fontName };
      for (const field of TEXT_STYLE_FIELDS) if (style[field] !== undefined) this[field] = clonePaints(style[field]);
      for (const bucket of ["_rangeSizes", "_rangeLineHeights", "_rangeLetterSpacings", "_rangeDecorations", "_rangeCases", "_rangeParagraphSpacings", "_rangeParagraphIndents", "_rangeListSpacings"]) this[bucket] = [];
    }
    this._styleIds[slot] = id;
  }

  // Live shape: a node field maps to one alias, a text field to an alias array (one per segment),
  // and `fills`/`strokes` to the aliases their paints carry.
  get boundVariables() {
    const out = {};
    for (const [field, alias] of Object.entries(this._bound)) out[field] = TEXT_VARIABLE_FIELDS.has(field) ? [alias] : alias;
    for (const { value } of this._rangeBound || []) {
      if (!value.alias) continue;
      const list = (out[value.field] ||= []);
      if (!list.some((a) => a.id === value.alias.id)) list.push(value.alias);
    }
    for (const slot of ["fills", "strokes"]) {
      const aliases = (Array.isArray(this[slot]) ? this[slot] : []).map((p) => p.boundVariables && p.boundVariables.color).filter(Boolean);
      if (aliases.length) out[slot] = aliases;
    }
    return out;
  }
  // Binding writes the variable's value for this node (its default mode — the mock models no
  // explicit modes) the way live does, so geometry reads after a bind see the bound size.
  setBoundVariable(field, variable) {
    if (!NODE_VARIABLE_FIELDS.has(field) && !(this.type === "TEXT" && TEXT_VARIABLE_FIELDS.has(field))) {
      throw new Error("setBoundVariable: " + JSON.stringify(field) + " is not bindable on a " + this.type);
    }
    if (variable == null) { delete this._bound[field]; return; }
    const value = resolveVariableValue(variable);
    const want = field === "fontFamily" ? "STRING" : "FLOAT";
    if (variable.resolvedType !== want) throw new Error("setBoundVariable: " + field + " needs a " + want + " variable, got " + variable.resolvedType);
    this._writeBoundValue(field, value);
    this._bound[field] = { type: "VARIABLE_ALIAS", id: variable.id };
  }
  _writeBoundValue(field, value) {
    if (field === "width") return this.resize(value, this.height);
    if (field === "height") return this.resize(this.width, value);
    if (field === "fontFamily") { this.fontName = { family: value, style: this._fontName.style }; return; }
    if (field === "fontWeight") { this.fontName = { family: this._fontName.family, style: styleOfWeight(value) }; return; }
    if (field === "lineHeight" || field === "letterSpacing") { this[field] = { value, unit: "PIXELS" }; return; }
    this[field] = value;
  }
  setRangeBoundVariable(start, end, field, variable) {
    if (this.type !== "TEXT" || !TEXT_VARIABLE_FIELDS.has(field)) throw new Error("setRangeBoundVariable: " + JSON.stringify(field) + " is not a text field");
    this._range("_rangeBound", start, end, { field, alias: variable ? { type: "VARIABLE_ALIAS", id: variable.id } : null });
    if (!variable) return;
    const value = resolveVariableValue(variable);
    if (field === "fontSize") this.setRangeFontSize(start, end, value);
    if (field === "lineHeight") this.setRangeLineHeight(start, end, { value, unit: "PIXELS" });
    if (field === "letterSpacing") this.setRangeLetterSpacing(start, end, { value, unit: "PIXELS" });
    if (field === "paragraphSpacing") this.setRangeParagraphSpacing(start, end, value);
    if (field === "paragraphIndent") this.setRangeParagraphIndent(start, end, value);
  }

  // Rich-text per-range setters. The live API applies a style to characters [start, end); the mock just
  // records each range so a scenario can assert the runs landed (font/size/fills over the right slice).
  // A range whose font isn't first loaded throws live — the preamble preloads every run font, so we don't
  // model that rejection here; resolveFontStrict is what guards the unloaded case in the std-lib.
  // An instance layer follows its definition's range styling where it still agrees, as it does a
  // mirrored field (trackInstanceNode).
  _range(bucket, start, end, value) {
    const before = JSON.stringify(this[bucket] || []);
    (this[bucket] || (this[bucket] = [])).push({ start, end, value });
    for (const mirror of this._mirrors || []) {
      if (mirror.removed || JSON.stringify(mirror[bucket] || []) !== before) continue;
      (mirror[bucket] || (mirror[bucket] = [])).push({ start, end, value: JSON.parse(JSON.stringify(value)) });
    }
  }

  // A `characters` write collapses the node to its LEADING run's style — VERIFIED live
  // 2026-08-08, twice: a full replacement re-uniforms (one distinct style across every char, not
  // figma.mixed), and the disambiguating bold-FIRST-span repro came back whole-node Bold — the
  // first run's style wins, not the base. Only the FONT collapse is live-verified: the other
  // range buckets are cleared without promoting their char-0 values (unverified — extend the
  // collapse if a scenario ever keys on post-write size/fill). Range styling exists after a
  // write only if the same edit re-applies runs, which is the bridge's order
  // (buildText/applyTextProps: characters, then setRange*).
  // Binding a DEFINITION layer to a property writes the property's default into the field it drives,
  // replacing the layer's content — live-checked 2026-10-10 for text, boolean and instance swap. An
  // instance's sublayers carry the same bag (COPY_FIELDS) but take values through setProperties.
  get componentPropertyReferences() { return this._componentPropertyReferences; }
  set componentPropertyReferences(refs) {
    const before = this._componentPropertyReferences || {};
    this._componentPropertyReferences = refs;
    const owner = definitionOwnerAround(this);
    if (!owner || !refs) return;
    for (const [wire, full] of Object.entries(refs)) {
      const def = (owner._defs || {})[full];
      if (before[wire] !== full && def) writeDefinitionBinder(this, def, def.defaultValue);
    }
  }

  get characters() { return this._characters; }
  set characters(v) {
    if (this.type === "TEXT" && (this._rangeFonts || []).length && (this._characters || "").length) {
      let lead = this._fontName;
      for (const r of this._rangeFonts) if (r.start <= 0 && 0 < r.end) lead = r.value; // last range covering char 0 wins, like getRangeAllFontNames
      this._fontName = lead;
    }
    // The instance layers whose characters follow this write collapse with it.
    const followers = (this._mirrors || []).filter((mirror) => !mirror.removed && mirror._characters === this._characters);
    this._characters = v;
    for (const node of [this, ...followers]) for (const b of RANGE_BUCKETS) node[b] = [];
    // Editing a bound definition layer's text IS editing its property's default (live), and so every
    // other layer bound to it. Text only: visible is a plain field here.
    const owner = definitionOwnerAround(this);
    const full = (this._componentPropertyReferences || {}).characters;
    const def = owner && full ? (owner._defs || {})[full] : undefined;
    if (def && def.defaultValue !== v) {
      def.defaultValue = v;
      for (const n of definitionSubtreeOf(owner)) {
        if (n !== this && (n.componentPropertyReferences || {}).characters === full && definitionOwnerAround(n) === owner) writeDefinitionBinder(n, def, v);
      }
    }
  }
  setRangeFontName(start, end, value) { this._range("_rangeFonts", start, end, value); }
  setRangeFontSize(start, end, value) { this._range("_rangeSizes", start, end, value); }
  setRangeFills(start, end, value) { this._range("_rangeFills", start, end, value); }
  setRangeLineHeight(start, end, value) { this._range("_rangeLineHeights", start, end, value); }
  setRangeLetterSpacing(start, end, value) { this._range("_rangeLetterSpacings", start, end, value); }
  setRangeTextDecoration(start, end, value) { this._range("_rangeDecorations", start, end, value); }
  setRangeHyperlink(start, end, value) { this._range("_rangeHyperlinks", start, end, value); }
  setRangeTextCase(start, end, value) { this._range("_rangeCases", start, end, value); }
  setRangeParagraphSpacing(start, end, value) { this._range("_rangeParagraphSpacings", start, end, value); }
  setRangeParagraphIndent(start, end, value) { this._range("_rangeParagraphIndents", start, end, value); }
  setRangeListSpacing(start, end, value) { this._range("_rangeListSpacings", start, end, value); }

  // Live Figma reports figma.mixed when the characters don't all share one font — recorded
  // setRangeFontName ranges that diverge from the base make this node mixed the same way. Writing
  // fontName is a whole-node font reset live (every range takes the new font), so the setter wipes
  // the per-range variation — and so does a `characters` write (see the characters setter above).
  get fontName() {
    if (this.type === "TEXT" && (this._rangeFonts || []).length && this.characters.length) {
      const fonts = this.getRangeAllFontNames(0, this.characters.length);
      if (fonts.length > 1) return MIXED;
      if (fonts.length === 1) return fonts[0];
    }
    return this._fontName;
  }
  set fontName(v) { this._fontName = v; this._rangeFonts = []; }

  // Every distinct font over [start, end) — resolved from the recorded ranges the same way
  // getStyledTextSegments does (last range covering the char wins, base fontName otherwise).
  // Edit's TEXT preload walks this when fontName is figma.mixed.
  getRangeAllFontNames(start, end) {
    const names = [];
    const seen = new Set();
    for (let i = start; i < end; i++) {
      let f = this._fontName;
      for (const r of this._rangeFonts || []) if (r.start <= i && i < r.end) f = r.value;
      const key = f.family + "|" + f.style;
      if (!seen.has(key)) { seen.add(key); names.push(f); }
    }
    return names;
  }

  // --- read-path surface (what sceneNodeToSnapshot consumes) ---

  // A live PageNode has no absoluteBoundingBox (plugin typings): a page gives its children no box to place against.
  get absoluteBoundingBox() {
    if (this.type === "PAGE") return undefined;
    let x = this.x, y = this.y;
    for (let p = this.parent; p && p.type !== "PAGE"; p = p.parent) { x += p.x; y += p.y; }
    return { x, y, width: this.width, height: this.height };
  }

  // The live API's derived sizing words, reconstructed from the mock's sizing model: FILL when the
  // parent's auto-layout stretches this child on the axis, else the node's own FIXED/HUG.
  get layoutSizingHorizontal() { return this._layoutSizing("w"); }
  get layoutSizingVertical() { return this._layoutSizing("h"); }
  set layoutSizingHorizontal(v) { this._setAxisSizing("w", v); }
  set layoutSizingVertical(v) { this._setAxisSizing("h", v); }
  _setAxisSizing(dim, value) {
    const tracks = dim === "w" ? this.gridColumnSizes : this.gridRowSizes;
    if (this.layoutMode === "GRID" && value === "HUG" && tracks.some(t => t.type === "FLEX")) throw new Error("FLEX tracks cannot hug");
    if (value === "FILL" && !this.parent?._isAuto) throw new Error("fill needs an auto-layout parent");
    // Under a row/column the fill IS the flow mark — live Figma writes the mark here and CLEARS it
    // on any other value, which is what makes a mark-then-own-size pair erase itself [verified
    // live]. Modelling only the grid-parent flag would hide that whole class of bug from the tests.
    const flowParent = this.parent?._isAuto && this.parent.layoutMode !== "GRID" && this.layoutPositioning !== "ABSOLUTE";
    if (flowParent) {
      if ((dim === "w") === (this.parent.layoutMode === "HORIZONTAL")) this.layoutGrow = value === "FILL" ? 1 : 0;
      else this.layoutAlign = value === "FILL" ? "STRETCH" : "INHERIT";
    } else {
      this[dim === "w" ? "_gridFillW" : "_gridFillH"] = value === "FILL";
    }
    if (value !== "FILL") {
      if (this.layoutMode === "GRID") this[dim === "w" ? "_gridSizingW" : "_gridSizingH"] = value;
      else if (this._isAuto) this[(dim === "w") === (this.layoutMode === "HORIZONTAL") ? "primaryAxisSizingMode" : "counterAxisSizingMode"] = value === "HUG" ? "AUTO" : "FIXED";
      else if (this.type === "TEXT") this.textAutoResize = value === "HUG" ? (dim === "w" ? "WIDTH_AND_HEIGHT" : "HEIGHT") : "NONE";
    }
  }
  _layoutSizing(dim) {
    if (this.parent && this.parent._isAuto && this.layoutPositioning !== "ABSOLUTE") {
      if (this.parent.layoutMode === "GRID") {
        if (this[dim === "w" ? "_gridFillW" : "_gridFillH"]) return "FILL";
      } else {
        const primary = (dim === "w") === (this.parent.layoutMode === "HORIZONTAL");
        if (primary ? this.layoutGrow === 1 : this.layoutAlign === "STRETCH") return "FILL";
      }
    }
    if (this.layoutMode === "GRID") return this[dim === "w" ? "_gridSizingW" : "_gridSizingH"] ?? "FIXED";
    if (this._isAuto) {
      const primary = (dim === "w") === (this.layoutMode === "HORIZONTAL");
      const mode = primary ? this.primaryAxisSizingMode : this.counterAxisSizingMode;
      return mode === "FIXED" ? "FIXED" : "HUG";
    }
    if (this.type === "TEXT") {
      if (this.textAutoResize === "WIDTH_AND_HEIGHT") return "HUG";
      if (this.textAutoResize === "HEIGHT") return dim === "w" ? "FIXED" : "HUG";
      return "FIXED";
    }
    return "FIXED";
  }

  async getMainComponentAsync() { return this.mainComponent || null; }

  // Resolved styled segments, live-shaped: per-character effective style (base node value, overridden
  // by the LAST recorded setRange* covering the character — matching apply order), merged into runs of
  // equal style. Only the axes the mock models are emitted; sparse segments are within the adapter's
  // contract (it reads present keys only).
  getStyledTextSegments() {
    const chars = this.characters;
    const at = (bucket, i, base) => {
      let v = base;
      for (const r of this[bucket] || []) if (r.start <= i && i < r.end) v = r.value;
      return v;
    };
    const styleAt = (i) => {
      const fontName = at("_rangeFonts", i, this._fontName);
      const seg = {
        fontName,
        fontWeight: weightOfStyle(fontName.style),
        fontStyle: /\bItalic\b/.test(fontName.style) ? "ITALIC" : "REGULAR",
        fontSize: at("_rangeSizes", i, this.fontSize),
        textDecoration: at("_rangeDecorations", i, this.textDecoration),
        textCase: at("_rangeCases", i, this.textCase),
        paragraphSpacing: at("_rangeParagraphSpacings", i, this.paragraphSpacing),
        paragraphIndent: at("_rangeParagraphIndents", i, this.paragraphIndent),
        listSpacing: at("_rangeListSpacings", i, this.listSpacing),
        fills: at("_rangeFills", i, this.fills),
      };
      // Live answers "auto" for a text whose line height was never set.
      seg.lineHeight = at("_rangeLineHeights", i, this.lineHeight) ?? { unit: "AUTO" };
      const letterSpacing = at("_rangeLetterSpacings", i, this.letterSpacing);
      if (letterSpacing !== undefined) seg.letterSpacing = letterSpacing;
      const hyperlink = at("_rangeHyperlinks", i, null);
      if (hyperlink) seg.hyperlink = hyperlink;
      // A node-level text binding covers every character; a range binding overrides it on its span.
      const bound = {};
      for (const [field, alias] of Object.entries(this._bound)) if (TEXT_VARIABLE_FIELDS.has(field)) bound[field] = alias;
      for (const r of this._rangeBound || []) if (r.start <= i && i < r.end) {
        if (r.value.alias) bound[r.value.field] = r.value.alias;
        else delete bound[r.value.field];
      }
      if (Object.keys(bound).length) seg.boundVariables = bound;
      return seg;
    };
    const runs = [];
    for (let i = 0; i < chars.length; i++) {
      const style = styleAt(i);
      const prev = runs[runs.length - 1];
      if (prev && JSON.stringify(prev.style) === JSON.stringify(style)) prev.characters += chars[i];
      else runs.push({ characters: chars[i], style });
    }
    return runs.map(({ characters, style }) => ({ characters, ...style }));
  }

  findAll(pred) {
    const out = [];
    const walk = (n) => (n.children || []).forEach((c) => { if (!pred || pred(c)) out.push(c); walk(c); });
    walk(this);
    return out;
  }
  findOne(pred) {
    let hit = null;
    const walk = (n) => (n.children || []).forEach((c) => { if (hit) return; if (pred(c)) { hit = c; return; } walk(c); });
    walk(this);
    return hit;
  }
  findAllWithCriteria(opts) {
    const types = (opts && opts.types) || [];
    const keys = opts && opts.pluginData ? opts.pluginData.keys : undefined;
    return this.findAll((n) =>
      (types.length === 0 || types.indexOf(n.type) !== -1) &&
      (!opts || !opts.pluginData || (keys ? keys.some((k) => n.getPluginData(k) !== "") : Object.values(n._plugin).some(Boolean))));
  }

  // Live Figma sizes a vector to the geometry you give it: assigning vectorPaths snaps the node's box to
  // the paths' bounding box. Model that, because the whole "a path is bare geometry, not a canvas" rule
  // rests on it — with a fixed 24x24 here a bridge that resized to the wrong box would still look right.
  // The hull of the control points, not the true curve extents: normalized data is absolute M/L/C/Q/Z,
  // and for the M/L paths a test writes it is exact.
  get vectorPaths() { return this._vectorPaths; }
  set vectorPaths(paths) {
    this._vectorPaths = paths;
    if (!paths || !paths.length) return;
    const xs = [], ys = [];
    for (const path of paths) {
      const numbers = String(path.data).match(/-?\d*\.?\d+/g) || [];
      for (let i = 0; i + 1 < numbers.length; i += 2) { xs.push(Number(numbers[i])); ys.push(Number(numbers[i + 1])); }
    }
    if (!xs.length) return;
    this._fixedW = Math.max(Math.max(...xs) - Math.min(...xs), 0.01);
    this._fixedH = Math.max(Math.max(...ys) - Math.min(...ys), 0.01);
  }

  // --- sizing: width/height as getters so reads during a run reflect current state ---
  get width() { this.parent?._settleConstraintReflow?.(); return this._bounded(this._sizeOf("w"), "Width"); }
  get height() { this.parent?._settleConstraintReflow?.(); return this._bounded(this._sizeOf("h"), "Height"); }

  // The sizing resolver is mutually recursive (child fills against parent, parent hugs from children),
  // and a w:'fill' text inside a w:'fill' row can drive it in a cycle. Guard re-entry per (node,dim):
  // the second time we ask for a value already being computed on the stack, break with 0.01 instead of
  // overflowing. (Live Figma renders these fine; this is purely the mock's measurement model.)
  _sizeOf(dim) {
    const key = this.id + "|" + dim;
    if (__measuring.has(key)) return 0.01;
    __measuring.add(key);
    // Bounded here, not only in the width/height getters, so a parent hugging this node sees the clamp.
    try { return this._bounded(this._measure(dim), dim === "w" ? "Width" : "Height"); } finally { __measuring.delete(key); }
  }

  _measure(dim) {
    // 1. fill against an auto-layout parent (only against a RESOLVED, non-hug parent dimension)
    if (this.parent && this.parent._isAuto) {
      const f = this.parent._fillSizeFor(this, dim);
      if (f != null) return Math.max(f, 0.01);
      // A locked layer filling the other axis keeps its proportions on this one (targetAspectRatio).
      const lock = this.targetAspectRatio;
      const across = lock ? this.parent._fillSizeFor(this, dim === "w" ? "h" : "w") : null;
      if (across != null) return Math.max(dim === "h" ? across * lock.y / lock.x : across * lock.x / lock.y, 0.01);
    }
    if (this.layoutMode === "GRID") {
      if (this._layoutSizing(dim) === "HUG") return this._gridTracks(dim).reduce((a, b) => a + b, 0) + (dim === "w" ? this._padW() + this.gridColumnGap * (this.gridColumnCount - 1) : this._padH() + this.gridRowGap * (this.gridRowCount - 1));
      return (dim === "w" ? this._fixedW : this._fixedH) ?? 100;
    }
    // 2. own auto-layout: fixed axis -> resized value; auto axis -> hug content
    if (this._isAuto) {
      const isRow = this.layoutMode === "HORIZONTAL";
      const isPrimary = (dim === "w") === isRow;
      const mode = isPrimary ? this.primaryAxisSizingMode : this.counterAxisSizingMode;
      if (mode === "FIXED") return (dim === "w" ? this._fixedW : this._fixedH) ?? this._hug(dim);
      return this._hug(dim);
    }
    // 3. leaf
    if (this.type === "TEXT") return dim === "w" ? this._textW() : this._textH();
    return (dim === "w" ? this._fixedW : this._fixedH) ?? 0.01;
  }

  _padW() { return (this.paddingLeft || 0) + (this.paddingRight || 0); }
  _padH() { return (this.paddingTop || 0) + (this.paddingBottom || 0); }

  _hug(dim) {
    const isRow = this.layoutMode === "HORIZONTAL";
    const dimIsPrimary = (dim === "w") === isRow;
    const pad = dim === "w" ? this._padW() : this._padH();
    // Absolutely-positioned children are out of the flow — they don't contribute to the parent's hug.
    const flow = (this.children || []).filter((k) => k.layoutPositioning !== "ABSOLUTE");
    if (dimIsPrimary) {
      let sum = 0;
      for (const k of flow) sum += k._sizeOf(dim);
      sum += Math.max(0, flow.length - 1) * (this.itemSpacing || 0);
      return sum + pad;
    }
    // A wrapping row breaks its children into lines at its own width; it hugs the lines' total height.
    if (isRow && this._layoutWrap === "WRAP") {
      const room = this._sizeOf("w") - this._padW();
      const lines = [];
      let used = 0;
      for (const k of flow) {
        const w = k._sizeOf("w");
        const line = lines[lines.length - 1];
        if (line && used + (this.itemSpacing || 0) + w <= room + 1e-9) {
          used += (this.itemSpacing || 0) + w;
          line.push(k);
        } else {
          lines.push([k]);
          used = w;
        }
      }
      const tallest = lines.map((line) => Math.max(...line.map((k) => k._sizeOf("h"))));
      return tallest.reduce((a, b) => a + b, 0) + Math.max(0, lines.length - 1) * (this.counterAxisSpacing || 0) + pad;
    }
    let mx = 0;
    for (const k of flow) mx = Math.max(mx, k._sizeOf(dim));
    return mx + pad;
  }

  _fillSizeFor(child, dim) {
    if (this.layoutMode === "GRID") return child.layoutPositioning !== "ABSOLUTE" && child._layoutSizing(dim) === "FILL" ? this._gridCellSize(child, dim) : null;
    const isRow = this.layoutMode === "HORIZONTAL";
    const dimIsParentPrimary = (dim === "w") === isRow;
    const parentMode = dimIsParentPrimary ? this.primaryAxisSizingMode : this.counterAxisSizingMode;
    // Only fill against a parent dimension that is itself resolved (FIXED, or filling its own parent);
    // filling against a hugging axis would be circular, so fall through to the child's own size.
    const resolved = parentMode === "FIXED" || (this.parent && this.parent._isAuto && this.parent._fillSizeFor(this, dim) != null);
    if (!resolved) return null;
    const wantsFill = dimIsParentPrimary ? child.layoutGrow === 1 : child.layoutAlign === "STRETCH";
    if (!wantsFill) return null;
    return this._sizeOf(dim) - (dim === "w" ? this._padW() : this._padH());
  }

  _textW() {
    // HEIGHT wraps at a fixed width; NONE/TRUNCATE hold a fixed box on both axes.
    if (this.textAutoResize !== "WIDTH_AND_HEIGHT" && this._fixedW != null) return this._fixedW;
    // The widest paragraph, at a crude per-character estimate (NOT real metrics).
    return Math.max(1, ...this.characters.split("\n").map((p) => p.length)) * this.fontSize * 0.55;
  }
  _textH() {
    if ((this.textAutoResize === "NONE" || this.textAutoResize === "TRUNCATE") && this._fixedH != null) return this._fixedH;
    // Each "\n" starts a line; a line clamp (ENDING with maxLines) caps the count a hugging height shows.
    const paragraphs = this.characters.split("\n");
    let lines = paragraphs.length;
    if (this.textAutoResize === "HEIGHT" && this._fixedW != null) {
      const perLine = Math.max(1, Math.floor(this._fixedW / (this.fontSize * 0.55)));
      lines = paragraphs.reduce((sum, p) => sum + Math.max(1, Math.ceil(p.length / perLine)), 0);
    }
    if (this.textTruncation === "ENDING" && this.maxLines != null) lines = Math.min(lines, this.maxLines);
    return lines * this.fontSize * 1.3;
  }

  // --- component / instance ---
  createInstance() {
    if (this.type !== "COMPONENT") throw new Error("createInstance: not a COMPONENT");
    const instId = nextId();
    const root = cloneInto(this, instId, true);
    root.type = "INSTANCE";
    root.mainComponent = this;
    // The instance starts at every property's default; VARIANT axes read off the main's name.
    root._props = {};
    const defs = definitionOwnerOf(this)._defs || {};
    for (const [name, def] of Object.entries(defs)) if (def.type !== "VARIANT") root._props[name] = def.defaultValue;
    figma.currentPage.appendChild(root);
    return root;
  }
  get overrides() { return this._overrides || []; }

  // Property DEFINITIONS live on a standalone COMPONENT or a COMPONENT_SET. Reading them on a
  // variant throws, as live does — the set owns them.
  get componentPropertyDefinitions() {
    if (this.type === "COMPONENT" && this.parent && this.parent.type === "COMPONENT_SET") {
      throw new Error("Cannot call componentPropertyDefinitions on a variant — use the parent COMPONENT_SET");
    }
    if (this.type !== "COMPONENT" && this.type !== "COMPONENT_SET") return undefined;
    const defs = JSON.parse(JSON.stringify(this._defs || {}));
    if (this.type !== "COMPONENT_SET") return defs;
    // Live derives a set's axes from its variants' names, in the order they first appear.
    for (const [name, def] of Object.entries(defs)) if (def.type === "VARIANT") delete defs[name];
    for (const member of this.children) {
      for (const [axis, value] of Object.entries(member.variantProperties || {})) {
        const def = defs[axis] || (defs[axis] = { type: "VARIANT", defaultValue: value, variantOptions: [] });
        if (!def.variantOptions.includes(value)) def.variantOptions.push(value);
      }
    }
    return defs;
  }
  set componentPropertyDefinitions(v) { this._defs = v; }
  // Returns the suffixed name, like live ("Label#<id>"); a VARIANT axis keeps its bare name.
  addComponentProperty(name, type, defaultValue, options) {
    if (this.type !== "COMPONENT" && this.type !== "COMPONENT_SET") throw new Error("addComponentProperty: not a component");
    const full = type === "VARIANT" ? name : name + "#" + nextId();
    const def = { type, defaultValue };
    if (options && options.variantOptions) def.variantOptions = [...options.variantOptions];
    (this._defs || (this._defs = {}))[full] = def;
    // Every existing instance gains the property at its default, as live does.
    for (const inst of instancesOf(this)) if (type !== "VARIANT") inst._props[full] = defaultValue;
    return full;
  }

  // Rename and/or re-default a property, returning its NEW full name — a rename RE-SUFFIXES
  // ("Label#1:1" → "Caption#9:9"), and Figma re-points every reference to it (the definition's own
  // sublayers, and every instance's). A VARIANT axis refuses: the axes are the member components'
  // names. [typings 1.138 — the re-suffix and the reference re-pointing are on the live checklist.]
  editComponentProperty(name, edits) {
    const def = this._assertEditableProperty(name, "editComponentProperty");
    const wire = PROPERTY_WIRE[def.type].ref;
    let full = name;
    const rename = edits && edits.name;
    if (rename != null && rename !== bareComponentPropertyName(name)) {
      delete this._defs[name];
      full = rename + "#" + nextId();
      this._defs[full] = def;
      for (const n of definitionSubtreeOf(this)) repointPropertyReference(n, wire, name, full);
      for (const inst of instancesOf(this)) {
        for (const sub of [inst, ...inst.findAll()]) repointPropertyReference(sub, wire, name, full);
        if (Object.prototype.hasOwnProperty.call(inst._props, name)) {
          inst._props[full] = inst._props[name];
          delete inst._props[name];
        }
      }
    }
    if (edits && edits.defaultValue !== undefined) {
      const before = def.defaultValue;
      def.defaultValue = edits.defaultValue;
      // The definition's own bound layers show the default, so they are rewritten with it (live).
      for (const n of definitionSubtreeOf(this)) {
        if ((n.componentPropertyReferences || {})[wire] === full && definitionOwnerAround(n) === this) writeDefinitionBinder(n, def, edits.defaultValue);
      }
      // An instance that never set the property follows the new default; one that did keeps its own.
      for (const inst of instancesOf(this)) {
        if (inst._props[full] !== before) continue;
        inst._props[full] = edits.defaultValue;
        writeBoundProperty(inst, full, def, edits.defaultValue);
      }
    }
    return full;
  }

  // Remove a property: the definition's bound sublayers stop referencing it (and keep the value they
  // have), and every instance's sublayer falls back to its definition node's value — the override the
  // property was driving no longer exists.
  deleteComponentProperty(name) {
    const def = this._assertEditableProperty(name, "deleteComponentProperty");
    const { ref: wire, field } = PROPERTY_WIRE[def.type];
    delete this._defs[name];
    for (const n of definitionSubtreeOf(this)) repointPropertyReference(n, wire, name, null);
    for (const inst of instancesOf(this)) {
      delete inst._props[name];
      for (const sub of [inst, ...inst.findAll()]) {
        const refs = sub.componentPropertyReferences || {};
        if (refs[wire] !== name) continue;
        repointPropertyReference(sub, wire, name, null);
        const source = definitionNodeOf(sub, inst);
        if (source && field) sub[field] = clonePaints(source[field]);
        // A slot's frame becomes an ordinary frame the moment the property is gone.
        if (def.type === "SLOT" && sub.type === "SLOT") sub.type = "FRAME";
      }
    }
  }

  _assertEditableProperty(name, verb) {
    if (this.type !== "COMPONENT" && this.type !== "COMPONENT_SET") throw new Error(verb + ": not a component");
    const def = (this._defs || {})[name];
    if (!def) throw new Error(verb + ": no component property named " + JSON.stringify(name));
    if (def.type === "VARIANT") throw new Error(verb + ": " + JSON.stringify(name) + " is a variant property — the axes come from the variants' names");
    return def;
  }
  // "Size=Large, State=Hover" → { Size: "Large", State: "Hover" }; null off a set, like live.
  get variantProperties() {
    const main = this.type === "INSTANCE" ? this.mainComponent : this;
    if (!main || main.type !== "COMPONENT" || !main.parent || main.parent.type !== "COMPONENT_SET") return null;
    const out = {};
    for (const pair of main.name.split(",")) {
      const [k, v] = pair.split("=").map((s) => s.trim());
      if (k) out[k] = v;
    }
    return out;
  }
  get defaultVariant() { return this.type === "COMPONENT_SET" ? this.children[0] : undefined; }
  get componentProperties() {
    if (this.type !== "INSTANCE") return undefined;
    const out = {};
    const defs = definitionOwnerOf(this.mainComponent)._defs || {};
    const variant = this.variantProperties || {};
    for (const [name, def] of Object.entries(defs)) {
      // A SLOT's value live is `{ guid }` naming the slot's content container, never a scalar —
      // what lets both read producers drop it (the SLOT sublayer already IS the content).
      const slot = def.type === "SLOT" ? this.findOne((n) => n.type === "SLOT" && (n.componentPropertyReferences || {}).slotContentId === name) : null;
      out[name] = { type: def.type, value: def.type === "VARIANT" ? variant[name] : def.type === "SLOT" ? { guid: slot ? slot.id : undefined } : this._props[name] };
    }
    return out;
  }
  // The live semantics that matter to the preamble: a name must be a definition's FULL name; a
  // VARIANT write re-points the instance at the sibling variant (re-cloning its sublayers under
  // the same instance id); BOOLEAN/TEXT/INSTANCE_SWAP writes land on every sublayer bound to the
  // property through componentPropertyReferences.
  setProperties(props) {
    if (this.type !== "INSTANCE") throw new Error("setProperties: not an INSTANCE");
    const owner = definitionOwnerOf(this.mainComponent);
    const defs = owner._defs || {};
    const variant = { ...(this.variantProperties || {}) };
    let variantChanged = false;
    for (const [name, value] of Object.entries(props)) {
      const def = defs[name];
      if (!def) throw new Error("setProperties: no component property named " + JSON.stringify(name));
      // Live refuses a slot here: a slot has no value, its content is appended into it.
      if (def.type === "SLOT") throw new Error("setProperties: " + JSON.stringify(name) + " is a slot property and has no value");
      if (def.type === "VARIANT") { variant[name] = value; variantChanged = true; continue; }
      this._props[name] = value;
      for (const sub of this.findAll()) {
        const refs = sub.componentPropertyReferences || {};
        if (def.type === "BOOLEAN" && refs.visible === name) sub.visible = value;
        if (def.type === "TEXT" && refs.characters === name) sub.characters = value;
        if (def.type === "INSTANCE_SWAP" && refs.mainComponent === name) sub.mainComponent = registry.get(value) || sub.mainComponent;
      }
    }
    if (variantChanged) {
      const axes = Object.keys(variant);
      const next = owner.children.find((v) => axes.every((a) => (v.variantProperties || {})[a] === variant[a]));
      if (!next) throw new Error("setProperties: no variant " + JSON.stringify(variant));
      this.mainComponent = next;
      this._repointTo(next);
    }
  }

  // Re-point this instance at `main`: the root takes the component's own visual/layout values and
  // its sublayers are re-cloned under the SAME instance id (so every composite id becomes
  // I<thisId>;<main's child id>). Shared by the VARIANT branch of setProperties and swapComponent —
  // they differ only in what carries across, not in how the tree is rebuilt.
  // Filled SLOT content is dropped here, which is a modelling gap on the live checklist, not the
  // contract: live Figma carries slot content across a variant change or swap where it can match
  // the slot property on the target. Nothing in the preamble depends on either answer.
  // Exposure stays: it is this layer's place in its enclosing definition, not its main's (a live probe checks it).
  _repointTo(main) {
    for (const k of COPY_FIELDS) if (k !== "x" && k !== "y" && k !== "isExposedInstance") this[k] = main[k];
    this.children = [];
    for (const c of main.children) { const cc = cloneInto(c, this.id, false); cc.parent = this; this.children.push(cc); }
  }

  // Point this instance at a different component. Figma preserves the overrides it can MATCH across
  // the swap — layer NAME is the documented matching axis — and drops the rest; property values
  // reset to the new component's defaults. Modelled by diffing each sublayer against its own
  // definition node before the swap (the composite id names it) and replaying those diffs onto the
  // same-named sublayers after.
  swapComponent(component) {
    if (this.type !== "INSTANCE") throw new Error("swapComponent: not an INSTANCE");
    if (!component || component.type !== "COMPONENT") throw new Error("swapComponent: not a COMPONENT");
    const carried = new Map();
    for (const sub of this.findAll()) {
      // The composite id names the definition node, minus this instance's own segment — and one
      // leading `I` iff what remains still crosses an instance boundary (core's definitionId rule).
      const rest = sub.id.slice(sub.id.indexOf(";") + 1);
      const def = registry.get(rest.indexOf(";") !== -1 ? "I" + rest : rest);
      if (!def) continue;
      const diff = {};
      for (const k of OVERRIDDEN_FIELDS) {
        if (JSON.stringify(sub[k]) !== JSON.stringify(def[k])) diff[k] = clonePaints(sub[k]);
      }
      if (Object.keys(diff).length) carried.set(sub.name, diff);
    }
    this.mainComponent = component;
    this._repointTo(component);
    this._props = {};
    const defs = definitionOwnerOf(component)._defs || {};
    for (const [name, def] of Object.entries(defs)) if (def.type !== "VARIANT") this._props[name] = def.defaultValue;
    for (const sub of this.findAll()) {
      const diff = carried.get(sub.name);
      if (diff) for (const k of Object.keys(diff)) sub[k] = diff[k];
    }
  }

  // Break the component link: a NEW FRAME node (new id) holding new-id copies of the subtree, in
  // this instance's slot in its parent. The instance node itself is removed — every old id, the
  // root's and every composite sublayer's, is gone.
  detachInstance() {
    if (this.type !== "INSTANCE") throw new Error("detachInstance: not an INSTANCE");
    const detached = cloneSubtree(this);
    detached.type = "FRAME";
    detached.mainComponent = undefined;
    delete detached._props;
    for (const n of [detached, ...detached.findAll()]) n.componentPropertyReferences = undefined;
    const parent = this.parent;
    if (parent) {
      const at = parent.children.indexOf(this);
      if (at >= 0) parent.children[at] = detached;
      else parent.children.push(detached);
      detached.parent = parent;
    }
    this.parent = null;
    this.children = [];
    this.removed = true;
    return detached;
  }
}

// The sublayer fields the mock treats as OVERRIDABLE — what a swap carries across when the incoming
// component has a same-named layer. `name` is deliberately absent: it is the matching key.
const OVERRIDDEN_FIELDS = ["characters", "visible", "opacity", "rotation", "_corners", "_strokeWeights",
  "fontSize", "fills", "strokes", "effects"];

// Who holds a component's property definitions: the set for a variant, else the component itself.
function definitionOwnerOf(component) {
  return component && component.parent && component.parent.type === "COMPONENT_SET" ? component.parent : component;
}

// Each property type's wire key on a sublayer's componentPropertyReferences, and which field of that
// sublayer the property DRIVES. A slot drives no field — its content is the bound frame itself.
const PROPERTY_WIRE = {
  BOOLEAN: { ref: "visible", field: "visible" },
  TEXT: { ref: "characters", field: "characters" },
  INSTANCE_SWAP: { ref: "mainComponent", field: "mainComponent" },
  SLOT: { ref: "slotContentId", field: null },
  VARIANT: { ref: null, field: null },
};

const bareComponentPropertyName = (full) => (full.lastIndexOf("#") === -1 ? full : full.slice(0, full.lastIndexOf("#")));

// The definition subtree a property's references live in: a SET's is every variant and their
// children, since each variant carries its own copy of a binding.
function definitionSubtreeOf(owner) {
  return [owner, ...owner.findAll()];
}

// Every live instance of `component` (or, for a SET, of any of its variants). The mock keeps no
// back-index, so this is a registry scan — fine at test scale, and it keeps instances honest about
// following their main.
function instancesOf(component) {
  const mains = component.type === "COMPONENT_SET" ? component.children : [component];
  const out = [];
  for (const node of registry.values()) {
    if (node.type === "INSTANCE" && !node.removed && mains.indexOf(node.mainComponent) !== -1) out.push(node);
  }
  return out;
}

function instanceAbove(node) {
  for (let p = node.parent; p; p = p.parent) if (p.type === "INSTANCE") return p;
  return null;
}

// The INSTANCE whose open slot holds `node` (the node itself counts when `countSelf`), or null.
function slotOwner(node, countSelf) {
  let p = countSelf ? node : node.parent;
  while (p && p.type !== "PAGE" && p.type !== "SLOT" && p.type !== "INSTANCE") p = p.parent;
  return p && p.type === "SLOT" ? instanceAbove(p) : null;
}

// Live, slot content with a path id moved anywhere but another slot of its own instance lands as a
// node that renders while every read throws "does not exist" (2026-10-26).
function tiedLeaving(child, dest) {
  if (!child.parent || !child.id.startsWith("I")) return false;
  const owner = slotOwner(child, false);
  return !!owner && (dest.type === "PAGE" || slotOwner(dest, true) !== owner);
}

// The definition owner a layer's binding resolves against, or null for a layer outside any
// component or inside an instance (whose sublayers take values from setProperties instead).
function definitionOwnerAround(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === "INSTANCE") return null;
    if (p.type === "COMPONENT" || p.type === "COMPONENT_SET") return definitionOwnerOf(p);
  }
  return null;
}

// Show `value` in the field a property of `def`'s type drives on a definition layer.
function writeDefinitionBinder(node, def, value) {
  if (def.type === "TEXT" && node.characters !== value) node.characters = value;
  else if (def.type === "BOOLEAN") node.visible = value;
  else if (def.type === "INSTANCE_SWAP" && node.mainComponent && node.mainComponent.id !== value) node.swapComponent(registry.get(value));
}

// Re-point (or, with `to` null, clear) one sublayer's reference to a property.
function repointPropertyReference(node, wire, from, to) {
  const refs = node.componentPropertyReferences;
  if (!wire || !refs || refs[wire] !== from) return;
  const next = { ...refs };
  if (to === null) delete next[wire];
  else next[wire] = to;
  node.componentPropertyReferences = next;
}

// The definition node an instance sublayer is a copy of — the composite id names it (`I<inst>;<def>`),
// and the instance ROOT's is the main component itself.
function definitionNodeOf(node, instance) {
  if (node === instance) return instance.mainComponent;
  const rest = node.id.slice(node.id.indexOf(";") + 1);
  return registry.get(rest.indexOf(";") !== -1 ? "I" + rest : rest) || null;
}

// Push a property value onto every sublayer of `instance` bound to it — the same propagation
// setProperties performs, shared so a definition-level default change lands the identical way.
function writeBoundProperty(instance, full, def, value) {
  const { ref: wire, field } = PROPERTY_WIRE[def.type];
  if (!wire || !field) return;
  for (const sub of instance.findAll()) {
    if ((sub.componentPropertyReferences || {})[wire] !== full) continue;
    sub[field] = def.type === "INSTANCE_SWAP" ? registry.get(value) || sub[field] : value;
  }
}

// ---- an instance TRACKS its main component ----
//
// Editing a main component is how every instance of it changes, so the mock has to show that or the
// whole capability is untestable here. A plain data mock can't observe a write, so the main's own
// nodes get accessors the first time they are instantiated: a write to a mirrored field lands on
// every instance node that still agrees with the value the main had. "Still agrees" is the mock's
// stand-in for Figma's real per-field override bit — enough for the fact under test (a component
// edit reaches its instances) without pretending to model override resolution.
//
// x/y mirror only below the root: an instance's own position is its own, but a sublayer sits where
// its definition layer does (an instance can't move it). `componentPropertyReferences` never
// mirrors; the definition-editing calls above re-point it explicitly.
const MIRRORED_FIELDS = ["name", "layoutMode", "itemSpacing", "paddingTop", "paddingRight", "paddingBottom",
  "paddingLeft", "primaryAxisAlignItems", "counterAxisAlignItems", "primaryAxisSizingMode",
  "counterAxisSizingMode", "_layoutGrow", "_layoutAlign", "layoutPositioning", "_strokeWeights", "strokeAlign",
  "_corners", "opacity", "visible", "rotation", "_characters", "fontSize", "textAutoResize",
  "fills", "strokes", "effects", "clipsContent", "overflowDirection", "_fixedW", "_fixedH"];

const MIRRORED_SUBLAYER_FIELDS = ["_x", "_y"];

function trackInstanceNode(mainNode, instanceNode) {
  if (!mainNode._mirrors) {
    mainNode._mirrors = [];
    for (const field of MIRRORED_FIELDS) installFieldMirror(mainNode, field);
    if (mainNode.type !== "COMPONENT") for (const field of MIRRORED_SUBLAYER_FIELDS) installFieldMirror(mainNode, field);
  }
  mainNode._mirrors.push(instanceNode);
}

function installFieldMirror(node, field) {
  let held = node[field];
  Object.defineProperty(node, field, {
    configurable: true,
    enumerable: true,
    get: () => held,
    set: (next) => {
      const before = held;
      held = next;
      for (const mirror of node._mirrors) {
        if (mirror.removed) continue;
        if (JSON.stringify(mirror[field]) !== JSON.stringify(before)) continue; // this instance overrode it
        mirror[field] = clonePaints(next);
      }
    },
  });
}

// A free-standing duplicate of a subtree (Node.clone): fresh ids, its own copies of the mutable
// bags, and its own pluginData — nothing aliases the original. Distinct from cloneInto below,
// which mints INSTANCE sublayers under the composite-id scheme.
function cloneSubtree(src) {
  const n = new Node(src.type);
  for (const k of COPY_FIELDS) n[k] = k === "gridRowSizes" || k === "gridColumnSizes" ? src[k].map(t => ({ ...t })) : src[k];
  n.fills = clonePaints(src.fills);
  n.strokes = clonePaints(src.strokes);
  n.effects = clonePaints(src.effects);
  copyTokenState(src, n);
  n.constraints = { ...src.constraints };
  n._fontName = JSON.parse(JSON.stringify(src._fontName));
  n._rangeFonts = JSON.parse(JSON.stringify(src._rangeFonts || []));
  n._plugin = { ...src._plugin };
  n._reactions = JSON.parse(JSON.stringify(src._reactions));
  // A duplicate carries the source's notes, pinned properties and all — live clone() does, which is
  // how a pending task ends up on the copy too. Deep-copied so the two nodes' notes don't alias.
  if (src.annotations) n.annotations = JSON.parse(JSON.stringify(src.annotations));
  // A copied INSTANCE keeps pointing at the same main component, as live clone() does.
  n.mainComponent = src.mainComponent;
  if (src._props) n._props = { ...src._props };
  for (const c of src.children || []) { const cc = cloneSubtree(c); cc.parent = n; n.children.push(cc); }
  return n;
}

// Clone a main subtree into instance sublayers. The root gets a fresh id; descendants get the
// deterministic composite id I<instId>;<mainChildId> — exactly the format the live API uses and the
// std-lib's override() builds. Every cloned node is registered so getNodeByIdAsync resolves it.
function cloneInto(mainNode, instId, isRoot) {
  // A FRAME bound to a SLOT property stays a FRAME in the DEFINITION (layout intact) and appears in
  // every INSTANCE as `type: "SLOT"` — verified in a live file. That asymmetry is the whole slot
  // model, so the instance clone is where the type changes.
  const boundSlot = mainNode.type === "FRAME" && !!(mainNode.componentPropertyReferences || {}).slotContentId;
  const n = new Node(boundSlot ? "SLOT" : mainNode.type);
  registry.delete(n.id); // re-key below
  // Figma spells a sublayer with exactly ONE leading `I` however deep the nesting, so a main node
  // that is ITSELF a sublayer of a nested instance (`I<nested>;<child>`) contributes its chain
  // without its own `I`. The read side of the same rule is core's componentPath.
  // A nested instance re-pointed in place is already a sublayer (`I<outer>;<path>`), so its own
  // sublayers extend that chain rather than opening a second `I`.
  n.id = isRoot ? instId : (instId.startsWith("I") ? instId : "I" + instId) + ";" + (mainNode.id.startsWith("I") ? mainNode.id.slice(1) : mainNode.id);
  registry.set(n.id, n);
  for (const k of COPY_FIELDS) n[k] = k === "gridRowSizes" || k === "gridColumnSizes" ? mainNode[k].map(t => ({ ...t })) : mainNode[k];
  n.fills = clonePaints(mainNode.fills);
  n.strokes = clonePaints(mainNode.strokes);
  n.effects = clonePaints(mainNode.effects);
  copyTokenState(mainNode, n);
  n.fontName = JSON.parse(JSON.stringify(mainNode._fontName));
  n._rangeFonts = JSON.parse(JSON.stringify(mainNode._rangeFonts || []));
  // An instance sublayer reads its definition's prototype links until overridden, as live does. Copied
  // at instancing: links set on the main afterwards don't reach existing instances here.
  n._reactions = JSON.parse(JSON.stringify(mainNode._reactions));
  // A nested INSTANCE stays an instance inside the clone: it keeps its own main component and its
  // own property values, which is what makes swapComponent/setProperties on it legal in Figma.
  if (mainNode.type === "INSTANCE") {
    n.mainComponent = mainNode.mainComponent;
    n._props = { ...(mainNode._props || {}) };
  }
  if (mainNode.children) {
    n.children = [];
    for (const c of mainNode.children) { const cc = cloneInto(c, instId, false); cc.parent = n; n.children.push(cc); }
  }
  // From here this node FOLLOWS its definition node — see trackInstanceNode.
  trackInstanceNode(mainNode, n);
  return n;
}

// ---- tokens: variables, collections, and shared styles ----
//
// Self-contained so either write or read code can lean on it: a store reset by createFigmaMock, the
// `figma.variables` / style lookups over it, and the seed helpers tests use to populate it. Modelled:
// collections with modes, valuesByMode with aliases, resolvedType, binding through setBoundVariable /
// setRangeBoundVariable / setBoundVariableForPaint, and the *Async style setters. Explicit modes on
// nodes are stored and read back, but a bound value still resolves in the collection's default mode.
// Not modelled: a literal text write detaching a text style. Libraries are modelled only as far as a listing needs:
// a `library` seed is remote, absent from the local lists, enumerable through `figma.teamLibrary`, and
// importable by key; by id it resolves whether or not it was imported.

// `removed` counts removals, so an id minted after one never repeats a removed token's.
const tokenStore = { collections: new Map(), variables: new Map(), styles: new Map(), libraryCollections: [], removed: 0, modeLimit: undefined };

/** Cap every collection's modes, as a Figma plan does; undefined lifts it. */
export function setVariableModeLimit(limit) { tokenStore.modeLimit = limit; }

const DYNAMIC_PAGE_STYLE_SETTER = (asyncName) =>
  "Cannot set a style id synchronously with documentAccess: dynamic-page. Use " + asyncName + " instead.";

// VariableBindableNodeField and VariableBindableTextField, as the plugin typings name them.
const NODE_VARIABLE_FIELDS = new Set(["height", "width", "characters", "itemSpacing", "paddingLeft", "paddingRight",
  "paddingTop", "paddingBottom", "visible", "cornerRadius", "topLeftRadius", "topRightRadius", "bottomLeftRadius",
  "bottomRightRadius", "minWidth", "maxWidth", "minHeight", "maxHeight", "counterAxisSpacing", "strokeWeight",
  "strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight", "opacity", "gridRowGap", "gridColumnGap"]);
const TEXT_VARIABLE_FIELDS = new Set(["fontFamily", "fontSize", "fontStyle", "fontWeight", "letterSpacing", "lineHeight",
  "paragraphSpacing", "paragraphIndent"]);
// What a TEXT style carries besides its fontName, written whole-node by setTextStyleIdAsync.
const TEXT_STYLE_FIELDS = ["fontSize", "lineHeight", "letterSpacing", "paragraphSpacing", "paragraphIndent",
  "listSpacing", "textCase", "textDecoration"];

function copyTokenState(src, dest) {
  dest._bound = { ...src._bound };
  dest._styleIds = { ...src._styleIds };
}

// The default-mode value, following aliases to a concrete one.
function resolveVariableValue(variable) {
  let current = variable;
  for (let hops = 0; hops < 16; hops++) {
    const collection = tokenStore.collections.get(current.variableCollectionId);
    const value = current.valuesByMode[collection.defaultModeId];
    if (!value || value.type !== "VARIABLE_ALIAS") return value;
    current = tokenStore.variables.get(value.id);
  }
  throw new Error("variable alias chain too deep at " + variable.id);
}

const WEIGHT_STYLES = { 100: "Thin", 200: "Extra Light", 300: "Light", 400: "Regular", 500: "Medium", 600: "Semi Bold", 700: "Bold", 800: "Extra Bold", 900: "Black" };
function styleOfWeight(weight) { return WEIGHT_STYLES[Math.round(weight / 100) * 100] || "Regular"; }

/**
 * Seed one variable collection. `values` per variable is keyed by MODE NAME; a value may be
 * `{ alias: "<other variable name>" }` to point at a variable seeded in the same call or earlier.
 * Returns the created variables by name, so a test can bind by id.
 */
export function seedVariables({ collection: name = "Tokens", modes = ["Default"], variables, library }) {
  const remote = library !== undefined;
  const collection = makeCollection(name, modes, remote);
  if (remote) tokenStore.libraryCollections.push({ key: collection.key, name, libraryName: library, collectionId: collection.id });
  const byName = {};
  for (const spec of variables) {
    const variable = makeVariable(spec.name, collection, spec.type, remote);
    for (const mode of collection.modes) {
      const raw = spec.values[mode.name] ?? spec.values[modes[0]];
      const target = raw && typeof raw === "object" && "alias" in raw ? findVariableByName(raw.alias) : undefined;
      variable.valuesByMode[mode.modeId] = target ? { type: "VARIABLE_ALIAS", id: target.id } : raw;
    }
    if (spec.scopes) variable.scopes = spec.scopes;
    byName[spec.name] = variable;
  }
  return byName;
}

// What Figma gives a new variable in each mode, and every variable in a mode added later (live, 2026-11-23).
const NEW_VARIABLE_VALUE = { COLOR: { r: 1, g: 1, b: 1, a: 1 }, FLOAT: 0, STRING: "String value", BOOLEAN: false };

// The collection and variable objects seeds and the plugin's own create calls share, with the
// methods defineDesignTokens writes through. `modeLimit` mimics a plan's mode cap, as live words it.
function makeCollection(name, modeNames, remote = false) {
  const id = "VariableCollectionId:" + (tokenStore.collections.size + 1 + tokenStore.removed) + ":0";
  let next = 0;
  const mode = (modeName) => ({ modeId: id + "/" + next++, name: modeName });
  const modes = modeNames.map(mode);
  const collection = {
    id, name, key: "k" + id, modes, defaultModeId: modes[0].modeId, variableIds: [], remote,
    addMode(modeName) {
      if (tokenStore.modeLimit !== undefined && collection.modes.length >= tokenStore.modeLimit) throw new Error("in addMode: Limited to " + tokenStore.modeLimit + " modes only");
      const added = mode(modeName);
      collection.modes.push(added);
      for (const variableId of collection.variableIds) {
        const variable = tokenStore.variables.get(variableId);
        variable.valuesByMode[added.modeId] = NEW_VARIABLE_VALUE[variable.resolvedType];
      }
      return added.modeId;
    },
    renameMode(modeId, newName) { collection.modes.find((m) => m.modeId === modeId).name = newName; },
    removeMode(modeId) {
      if (modeId === collection.defaultModeId) throw new Error("in removeMode: cannot remove the default mode");
      collection.modes = collection.modes.filter((m) => m.modeId !== modeId);
      for (const variableId of collection.variableIds) delete tokenStore.variables.get(variableId).valuesByMode[modeId];
    },
    remove() {
      for (const variableId of [...collection.variableIds]) tokenStore.variables.get(variableId).remove();
      tokenStore.collections.delete(id);
      tokenStore.removed++;
    },
  };
  tokenStore.collections.set(id, collection);
  return collection;
}

function makeVariable(name, collection, type, remote = false) {
  const local = "VariableID:" + (tokenStore.variables.size + 1 + tokenStore.removed) + ":" + collection.variableIds.length;
  // A library variable's id is its key plus a file-local suffix, as live.
  const id = remote ? "VariableID:k" + local + "/1:1" : local;
  const valuesByMode = {};
  for (const m of collection.modes) valuesByMode[m.modeId] = NEW_VARIABLE_VALUE[type];
  const variable = {
    id, name, key: "k" + local, resolvedType: type, variableCollectionId: collection.id, valuesByMode, remote,
    scopes: ["ALL_SCOPES"], description: "", codeSyntax: {},
    resolveForConsumer() { return { value: resolveVariableValue(variable), resolvedType: variable.resolvedType }; },
    setValueForMode(modeId, value) {
      if (!(modeId in variable.valuesByMode)) throw new Error("in setValueForMode: no mode " + modeId);
      variable.valuesByMode[modeId] = value;
    },
    setVariableCodeSyntax(platform, value) { variable.codeSyntax = { ...variable.codeSyntax, [platform]: value }; },
    removeVariableCodeSyntax(platform) { const { [platform]: _, ...rest } = variable.codeSyntax; variable.codeSyntax = rest; },
    remove() {
      const owner = tokenStore.collections.get(variable.variableCollectionId);
      owner.variableIds = owner.variableIds.filter((v) => v !== id);
      tokenStore.variables.delete(id);
      tokenStore.removed++;
    },
  };
  tokenStore.variables.set(id, variable);
  collection.variableIds.push(id);
  return variable;
}

function findVariableByName(name) {
  for (const v of tokenStore.variables.values()) if (v.name === name) return v;
  throw new Error("seedVariables: no variable named " + JSON.stringify(name) + " to alias");
}

/**
 * Seed one shared style. `type` is PAINT (with `paints`), EFFECT (with `effects`) or TEXT (with
 * `fontName` plus any TEXT_STYLE_FIELDS). Returns the style, whose `id` is what a node's *StyleId reads.
 */
export function seedStyle(spec) {
  return makeStyle(JSON.parse(JSON.stringify(spec)));
}

// What a style Figma creates holds before anything is written to it.
const NEW_STYLE = {
  PAINT: () => ({ paints: [] }),
  EFFECT: () => ({ effects: [] }),
  TEXT: () => ({ fontName: { family: "Inter", style: "Regular" }, fontSize: 12, lineHeight: { unit: "AUTO" }, letterSpacing: { unit: "PERCENT", value: 0 },
    paragraphSpacing: 0, paragraphIndent: 0, listSpacing: 0, textCase: "ORIGINAL", textDecoration: "NONE" }),
};

function makeStyle(spec) {
  const id = "S:" + (tokenStore.styles.size + 1 + tokenStore.removed).toString(16).padStart(40, "0") + ",";
  const style = {
    id, key: "k" + id, remote: false, name: "", description: "", ...NEW_STYLE[spec.type](), ...spec,
    remove() { tokenStore.styles.delete(id); tokenStore.removed++; },
  };
  if (spec.type === "TEXT") {
    style.boundVariables = {};
    style.setBoundVariable = (field, variable) => {
      if (!TEXT_VARIABLE_FIELDS.has(field)) throw new Error("setBoundVariable: " + field + " isn't bindable on a text style");
      if (variable) style.boundVariables = { ...style.boundVariables, [field]: { type: "VARIABLE_ALIAS", id: variable.id } };
      else { const { [field]: _, ...rest } = style.boundVariables; style.boundVariables = rest; }
    };
  }
  tokenStore.styles.set(id, style);
  return style;
}

const localStyles = (type) => async () => [...tokenStore.styles.values()].filter((s) => s.type === type && !s.remote);

export function createFigmaMock() {
  __id = 0;
  registry.clear();
  tokenStore.collections.clear();
  tokenStore.variables.clear();
  tokenStore.styles.clear();
  tokenStore.libraryCollections.length = 0;
  tokenStore.removed = 0;
  tokenStore.modeLimit = undefined;
  const page = new Node("PAGE");
  page.name = "Page 1";
  registry.delete(page.id); page.id = "0:1"; registry.set(page.id, page);
  // The user's current selection — what flcm.selection() reads. A plain array a scenario sets directly
  // (figma.currentPage.selection = [node, …]); empty by default, like a fresh page.
  page.selection = [];
  // Prototype starting points live on the page; prototypeStartNode is their deprecated single form.
  page.flowStartingPoints = [];
  page.prototypeStartNode = null;
  // Under `documentAccess: dynamic-page` a PageNode must be loadAsync'd before exportAsync reads it.
  // The current page is always loaded in live Figma, so this resolves immediately — it exists so a
  // caller that correctly awaits it isn't punished by the mock for doing the right thing.
  page.loadAsync = async () => {};
  // Change events are registered on, never emitted: the mock doesn't model Figma's asynchronous
  // change delivery. A run through flcm verbs still reads as a change via the verb count
  // (code.ts executeCode); tests about raw writes stub the events themselves.
  page.on = page.off = () => {};

  const categories = [];
  const figma = {
    annotations: {
      async getAnnotationCategoriesAsync() { return categories.slice(); },
      async addAnnotationCategoryAsync({ label, color }) {
        const category = { id: nextId("category"), label, color, isPreset: false,
          remove() { const i = categories.indexOf(category); if (i >= 0) categories.splice(i, 1); },
          setLabel(value) { category.label = value; },
          setColor(value) { category.color = value; },
        };
        categories.push(category);
        return category;
      },
    },
    mixed: MIXED,
    on() {},
    off() {},
    currentPage: page,
    // The DOCUMENT node. `name` is the FILE name — what flcm.page.current() reports for orientation —
    // and `children` is the page list the page verbs read and createPage grows.
    root: { name: "Untitled", children: [page], setPluginData: (k, v) => page.setPluginData(k, v), getPluginData: (k) => page.getPluginData(k) },
    // Undo API: RECORDED, not emulated — real history semantics are the live probe's to ground
    // (scripts/probes/commit-undo.ts). Tests assert the SEQUENCE of calls the verb scaffold makes
    // (entry seal / success commit / failure commit+trigger). The one thing a pop reverts is the
    // lock's undo-step stamp, unless a test sets undoStepMerged: live, once an edit made in Figma
    // joins a plugin's undo step, triggerUndo reverts none of that step (verified 2026-10-24).
    undoLog: [],
    undoStepMerged: false,
    _stampAtCommit: [],
    commitUndo() { this.undoLog.push("commit"); this._stampAtCommit.push(page.getPluginData("flcm/undo-step")); },
    triggerUndo() {
      this.undoLog.push("trigger");
      const before = this._stampAtCommit[this._stampAtCommit.length - 2];
      if (!this.undoStepMerged && before !== undefined) page.setPluginData("flcm/undo-step", before);
    },
    // A new page lands in the document, NOT under the current page — and is not switched to. Under
    // `documentAccess: dynamic-page` the switch is setCurrentPageAsync's job alone, which is the whole
    // trap flcm.page wraps: the two steps are separate, and only the first has happened here.
    createPage() {
      const created = new Node("PAGE");
      created.name = "Page " + (this.root.children.length + 1);
      created.selection = [];
      created.flowStartingPoints = [];
      created.prototypeStartNode = null;
      created.loadAsync = async () => {};
      created.on = created.off = () => {};
      created.parent = this.root;
      this.root.children.push(created);
      return created;
    },
    async setCurrentPageAsync(target) { this.currentPage = target; },
    createFrame() { return new Node("FRAME"); },
    createSection() { return new Node("SECTION"); },
    // Live createText seeds a default black fill — buildText's present-empty fills clear ("none")
    // only means something against it.
    createText() {
      const t = new Node("TEXT");
      t.fontName = { family: "Inter", style: "Regular" };
      t.fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }];
      return t;
    },
    createComponent() { const c = new Node("COMPONENT"); c._defs = {}; c.remote = false; return c; },
    // A COMPONENT_SET over `nodes`, whose variant axes are read off each child's "Axis=Value"
    // name: one VARIANT definition per axis, options in first-seen order, default = the first
    // child's value. The set lands under `parent` at the first node's old position.
    combineAsVariants(nodes, parent, index) {
      const set = new Node("COMPONENT_SET");
      set._defs = {};
      set.remote = false;
      const first = nodes[0];
      // `index` (live: the optional third argument) is where the SET lands in `parent`; without one
      // it takes the first node's own slot, when that node was already a child of `parent`.
      const at = typeof index === "number" ? index : parent === first.parent ? parent.children.indexOf(first) : -1;
      for (const n of nodes) {
        if (n.parent) n.parent.children = n.parent.children.filter((c) => c !== n);
        n.parent = set;
        set.children.push(n);
      }
      for (const n of nodes) {
        for (const [axis, value] of Object.entries(n.variantProperties || {})) {
          const def = set._defs[axis] || (set._defs[axis] = { type: "VARIANT", defaultValue: value, variantOptions: [] });
          if (def.variantOptions.indexOf(value) === -1) def.variantOptions.push(value);
        }
      }
      set.parent = parent;
      // The members have just left `parent.children`, so an index read BEFORE the move can point past
      // the end. Live's insertChild family throws on an out-of-range index; throw too rather than
      // clamp, or a caller that counts the wrong slot passes here and crashes in a real file.
      if (at > parent.children.length) {
        throw new Error("combineAsVariants: index " + at + " is out of range (the parent has " + parent.children.length + " children after the members were removed)");
      }
      if (at >= 0) parent.children.splice(at, 0, set);
      else parent.children.push(set);
      return set;
    },
    createSlice() { return new Node("SLICE"); },
    createRectangle() { return new Node("RECTANGLE"); },
    createEllipse() { return new Node("ELLIPSE"); },
    // Live createLine seeds a default black stroke (like createVector below) — model it so a
    // stroke:"none" line that fails to write the clear shows up stroked here, not falsely bare.
    createLine() { const l = new Node("LINE"); l.strokes = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }]; return l; },
    createPolygon() { const p = new Node("POLYGON"); p.pointCount = 3; return p; },
    createStar() { const s = new Node("STAR"); s.pointCount = 5; s.innerRadius = 0.5; return s; },
    // Live Figma seeds a new vector with a default black 1px stroke (createRectangle/Ellipse get none).
    // Replicate it so the mock can catch a fill-only path that fails to clear it — otherwise mock-green
    // hides a real unauthored-outline defect (the render side must actively strip this default).
    createVector() { const v = new Node("VECTOR"); v.strokes = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }]; return v; },
    // Model createNodeFromSvg faithfully to the axes the bridge touches: it returns a FRAME (so it inherits
    // clipsContent) carrying the parsed vectors as children. We don't parse the markup; we produce a fixed
    // shape — one vector, plus a vector nested in a group frame the way a <g> comes back — so a scenario
    // can assert the frame type, the clip default, that children landed, and that a walk over the art
    // RECURSES and tells the group frame apart from the vectors. Every vector carries a colour, because
    // "the markup's colours are baked in" is the fact theming has to overwrite.
    // Empty/garbage markup that a real parser would reject isn't modeled here — the bridge's try/catch is
    // what surfaces the live parser's throw; the mock just records the source.
    createNodeFromSvg(markup) {
      const f = new Node("FRAME");
      f.name = "svg";
      f._svgSource = String(markup == null ? "" : markup);
      const baked = () => {
        const v = new Node("VECTOR");
        v.fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }];
        v.strokes = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }];
        return v;
      };
      const group = new Node("FRAME");
      group.name = "g";
      const [flat, nested] = [baked(), baked()];
      flat.parent = f;
      nested.parent = group;
      group.children.push(nested);
      group.parent = f;
      f.children.push(flat, group);
      return f;
    },
    createImage(bytes) { return { hash: "img" + (bytes && bytes.length ? bytes.length : 0) + ":" + ++__id }; },
    base64Decode(b64) { return Uint8Array.from(Buffer.from(String(b64), "base64")); },
    createComponentFromNode(node) {
      // Live refuses outright: the node "cannot be a component or component set and cannot be inside
      // a component, component set, or instance" (plugin typings) — it throws this exact message.
      if (node.type === "COMPONENT" || node.type === "COMPONENT_SET") throw new Error("Cannot create component from node");
      for (let p = node.parent; p; p = p.parent) {
        if (p.type === "COMPONENT" || p.type === "COMPONENT_SET" || p.type === "INSTANCE") throw new Error("Cannot create component from node");
      }
      // Live does NOT refuse a leaf — it behaves like the Create component button and WRAPS it in a
      // new component frame. flcm refuses that case in prepare (assertPromotableBuiltRoot /
      // assertPromotable), so a leaf reaching here is a caller bug; throwing keeps the mock from
      // quietly modelling a conversion live would never perform.
      if (!CONTAINER_TYPES.includes(node.type)) {
        throw new Error("createComponentFromNode: live WRAPS a " + node.type + " rather than converting it — the caller must refuse this before the apply");
      }
      // Mirror the live API: produce a NEW COMPONENT node, move the frame's children onto it, replace
      // the frame in its parent, and remove the old frame. (In-place mutation would leave the old
      // frame on the page and falsely trip the no-fill-root warning — live replaces the node.)
      //
      // pluginData is deliberately NOT carried over: whether live keeps it is undocumented, so the
      // mock takes the pessimistic side and both forms of flcm.component re-stamp the root's key.
      const comp = new Node("COMPONENT");
      for (const k of COPY_FIELDS) comp[k] = node[k];
      comp.fills = clonePaints(node.fills);
      comp.strokes = clonePaints(node.strokes);
      comp.effects = clonePaints(node.effects);
      copyTokenState(node, comp);
      comp.children = node.children;
      comp.children.forEach((c) => (c.parent = comp));
      comp.key = "k" + Math.abs(hashStr(node.id)).toString(16).padStart(40, "0").slice(0, 40);
      comp.remote = false;
      comp._defs = {};
      const parent = node.parent;
      if (parent) {
        const i = parent.children.indexOf(node);
        if (i >= 0) parent.children[i] = comp;
        comp.parent = parent;
      }
      node.children = [];
      node.parent = null;
      node.removed = true;
      destroyNode(node);
      return comp;
    },
    // No sync getNodeById, deliberately: the manifest declares `documentAccess: dynamic-page`, under which
    // the live API throws on it. Omitting it from the mock is what keeps that enforced — a call site that
    // regresses to the sync form fails here instead of only in a real Figma file.
    async getNodeByIdAsync(id) { return registry.get(id) || null; },
    teamLibrary: {
      async getAvailableLibraryVariableCollectionsAsync() {
        return tokenStore.libraryCollections.map(({ key, name, libraryName }) => ({ key, name, libraryName }));
      },
      async getVariablesInLibraryCollectionAsync(key) {
        const listed = tokenStore.libraryCollections.find((c) => c.key === key);
        if (!listed) throw new Error("no library collection with key " + key);
        return tokenStore.collections.get(listed.collectionId).variableIds
          .map((id) => tokenStore.variables.get(id))
          .map(({ name, key: variableKey, resolvedType }) => ({ name, key: variableKey, resolvedType }));
      },
    },
    // An id nothing seeded resolves to null, like a deleted or unloaded style live.
    async getStyleByIdAsync(id) { return tokenStore.styles.get(id) || null; },
    async importStyleByKeyAsync(key) { for (const s of tokenStore.styles.values()) if (s.key === key) return s; throw new Error("no published style with key " + key); },
    getLocalPaintStylesAsync: localStyles("PAINT"),
    createPaintStyle() { return makeStyle({ type: "PAINT" }); },
    createEffectStyle() { return makeStyle({ type: "EFFECT" }); },
    createTextStyle() { return makeStyle({ type: "TEXT" }); },
    getLocalEffectStylesAsync: localStyles("EFFECT"),
    getLocalTextStylesAsync: localStyles("TEXT"),
    variables: {
      async getVariableByIdAsync(id) { return tokenStore.variables.get(id) || null; },
      async getLocalVariablesAsync(type) {
        return [...tokenStore.variables.values()].filter((v) => !v.remote && (type === undefined || v.resolvedType === type));
      },
      async getLocalVariableCollectionsAsync() { return [...tokenStore.collections.values()].filter((c) => !c.remote); },
      async importVariableByKeyAsync(key) {
        for (const v of tokenStore.variables.values()) if (v.key === key && v.remote) return v;
        throw new Error("no published variable with key " + key);
      },
      async getVariableCollectionByIdAsync(id) { return tokenStore.collections.get(id) || null; },
      createVariableCollection(name) { return makeCollection(name, ["Mode 1"]); },
      createVariable(name, collection, type) {
        if (typeof collection === "string") throw new Error("createVariable: pass the collection object under dynamic-page, not its id");
        return makeVariable(name, collection, type);
      },
      createVariableAlias(variable) { return { type: "VARIABLE_ALIAS", id: variable.id }; },
      // Returns a NEW paint, as live does: the caller must assign it back into the paint stack.
      setBoundVariableForPaint(paint, field, variable) {
        if (field !== "color" || paint.type !== "SOLID") throw new Error("setBoundVariableForPaint: only a SOLID paint's color is bindable here");
        if (variable.resolvedType !== "COLOR") throw new Error("setBoundVariableForPaint: color needs a COLOR variable, got " + variable.resolvedType);
        const { r, g, b } = resolveVariableValue(variable);
        return { ...clonePaints([paint])[0], color: { r, g, b }, boundVariables: { color: { type: "VARIABLE_ALIAS", id: variable.id } } };
      },
    },
    // RECORDED like undo: tests assert a font was preloaded before a size write, not that Figma
    // would have refused without it (that rejection is live behavior, grounded by probe).
    fontLoads: [],
    loadFontAsync(font) { this.fontLoads.push(font); return Promise.resolve(); },
    // The bundled-Inter weight ladder the real API exposes, so fonts.ts's nearest-style snap has a
    // realistic family to match against (numeric weights resolve to Thin..Black, not just 4 buckets).
    // Both the upright and italic ladders are exposed so italic resolution (author `fontStyle`,
    // markdown `*…*`) has a real italic variant to snap to — Inter's regular italic is named "Italic"
    // (not "Regular Italic"), matching the live family.
    listAvailableFontsAsync() {
      const weights = ["Thin", "Extra Light", "Light", "Regular", "Medium", "Semi Bold", "Bold", "Extra Bold", "Black"];
      const styles = weights.concat(weights.map((w) => (w === "Regular" ? "Italic" : w + " Italic")));
      return Promise.resolve(styles.map((style) => ({ fontName: { family: "Inter", style } })));
    },
    base64Encode() { return ""; },
  };
  globalThis.figma = figma;
  return figma;
}

function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

// Style name -> numeric weight, the inverse of the Inter ladder listAvailableFontsAsync exposes — so a
// resolved segment carries the fontWeight the live API would report for the snapped style.
const STYLE_WEIGHTS = { "Thin": 100, "Extra Light": 200, "Light": 300, "Regular": 400, "Medium": 500,
  "Semi Bold": 600, "Bold": 700, "Extra Bold": 800, "Black": 900 };
function weightOfStyle(style) {
  const upright = style === "Italic" ? "Regular" : style.replace(/ Italic$/, "");
  return STYLE_WEIGHTS[upright] ?? 400;
}
