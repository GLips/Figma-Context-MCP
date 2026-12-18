<!-- SPDX-License-Identifier: MIT -->
> **Generated — do not edit.** Regenerate with `pnpm docs:gen`.
> Source: `plugin/src/preamble/schema.ts` (verbs/props) + `src/commercial/tools/flcm-docs/{narrative,examples}`.
> License: this generated reference is MIT, unlike its commercial sources, so public docs stay public.

# Authoring with `flcm`

## The mental model

Nodes are plain JavaScript data. Each new node names its type: FRAME, TEXT, RECTANGLE, ELLIPSE, LINE, VECTOR, or INSTANCE, and children is an ordinary array of node specs. A spec is a value, not a node: every placement verb returns a deep copy with ids filled in and never changes its input, so rendering one template twice makes two independent trees.

```js
const template = { type: "FRAME", layout: { mode: "column", gap: 16 }, children: [
  { type: "TEXT", text: "Hello" }
] };
const first = await flcm.render(template);
const second = await flcm.render(template);
```

### Identity

An id names a live node, at every depth. A spec with an id moves that node and edits the props it names; a spec without one creates. So `await flcm.append(parent, { id })` is a move, and children a live node's spec leaves out stay in the document — deletion is always an explicit remove.

### Copying

A read is a spec with ids, so `const { node } = await flcm.get(target); await flcm.append(parent, node)` moves the node you read. To copy, `clone` it: the copy carries live state a spec cannot express. Removing only the root id creates a new root and moves its id-bearing children into it.

### Session across calls

Each call has a fresh scope: top-level declarations and that call's `flcm` are gone when it returns. `session` is the one object that persists, and only through its handle: every reply names the session it ran in (four words, like `maple-orbit-velvet-quarry`), and passing that handle as `session` on the next figma_execute_code call gives it the same `session`, with its `last`. A call without a handle gets a fresh, empty session. A session runs in the file it started in, survives WebSocket reconnects and page switches, lives in memory only, and is gone when the plugin closes; a handle from before that is refused and nothing runs. A handle separates agents, it doesn't lock anyone out: two agents passing the same handle share one session. Save specs, constants, SVG markup and looked-up ids in session, and keep it small: a session over its memory budget is cleared. Ids keep pointing at live nodes; everything else is a snapshot, so re-read with `flcm.get` when the canvas may have changed.

A session also keeps its **working page**, where `render` lands new roots and where key lookups and `find` search. It is the page that was showing when the session started, until `flcm.page.target` points it elsewhere, and it never follows the person: they can browse other pages while you work, and your nodes still land on yours. A call without your handle starts a new session on whatever page is showing, so pass it on every call. Never call `flcm.page.use` to get back to your page; it moves the person's view (see Pages in `verbs`).

```js
// Call 1
const root = await flcm.render({ type: "FRAME" });
session.root = root.id;
const screen = { type: "FRAME", children: [
  { type: "TEXT", text: "First" }, { type: "TEXT", text: "Second" }
] };
session.screen = await flcm.append(root, screen);
return session.screen;
```

```js
// Call 2
session.screen.children.unshift(session.screen.children.pop());
session.screen = await flcm.append(session.root, session.screen);
return session.screen.children.map(n => n.id);
```

Assigning into session copies plain objects and arrays, so mutate the stored value, not the original. Session holds plain data only: functions, live Figma nodes and class instances are refused by name, and the same goes for a call's return — return ids and handles, never live nodes. Delete a property to drop it.

### Fidelity and scope

flcm refuses what it can't write as authored rather than guess. A value outside the CSS subset, a layout word the node can't realize, and a concept with no create path, such as prototype links (read them with `flcm.flow`; write them with raw `setReactionsAsync`), all throw an error naming the value and the fix, never a guess or a silent no-op. Errors name the verb and the path to the node, such as `spec.children[3].children[1]`.

Some departures render without an error. A font family Figma doesn't have falls back, and a weight or italic the family lacks snaps to its nearest style; each comes back in the returned handle's `warnings`, as does a size the layout resolved differently from what you wrote. A character the font can't draw renders as nothing, with no warning at all (see unrenderable glyphs under the TEXT props). So a run without errors means the script was valid, not that the canvas looks right: check it with a screenshot (see "Check what you built" in the recipes).

## Layout and sizing

Layout is flexbox and CSS grid (`layout.mode` row, column or grid), and a node with `left`/`top` is absolutely positioned. What differs from CSS is where a size comes from: each axis of `width`/`height` takes one sizing word, and nothing shrinks a fixed size to fit:

| Word | Means | CSS analogue |
| --- | --- | --- |
| a number or `"Npx"` | fixed | `width: Npx` with `flex-shrink: 0` |
| `"fill"` | take the free space on that axis | `flex: 1` on the main axis, `align-self: stretch` on the cross axis |
| `"hug"` | size to the children (or the text) | `fit-content` |
| `"N%"` | that share of the parent's realized size | `N%`, resolved after layout settles |

### Percent sizes

A percent resolves against the parent's size once layout settles, so a percent child of a `"fill"` or percent-sized parent is fine:

```js
const track = { type: "FRAME", width: 300, height: 8, borderRadius: 4, fill: "#E5E7EB", children: [
  { type: "RECTANGLE", width: "35%", height: 8, borderRadius: 4, fill: "#6366F1" }, // 35% of the track
] };
```

Three cases fail loud because there is no size to resolve against: an in-flow percent child of a parent that hugs that axis (each would size to the other — give the parent a fixed or `"fill"` size, or lift the child out of the flow with `left`/`top`); a percent or `"fill"` on a root, whose parent is the unbounded page; and an in-flow child of a grid, whose base would be the cell. Absolute grid children resolve against the whole grid frame.

### Fill under a hugging parent

Cross-axis `"fill"` under a parent that hugs that axis is legal: the parent hugs its other children, then the filling child matches the result. A `width: "fill"` child of a hugging column comes out as wide as its widest sibling, or keeps its current size when it has no sibling to measure. Give the parent a fixed or `"fill"` width when the child should stretch to something.

In a wrapping row, a `"fill"`-width child wraps only at its `minWidth`. Without one it never forces a wrap: it shrinks to whatever its line leaves once the siblings that fit are on it, and filling children with no fixed siblings share a single line however narrow it gets. Give each a `minWidth` to make a grid that wraps (see *Adapting a design to a narrower frame*).

### Text width

A new TEXT with no `width` fills a column whose width is bounded and wraps there, growing in height; in a hugging column or a row it keeps its content width. A fixed `width` always wraps.

### Positioned children and constraints

A positioned child — one in a free-form parent (`layout.mode: "none"`), or one lifted out of a flow by `left`/`top` — gets a Figma constraint per axis, derived from how you sized it, so it still reflows when the parent is resized later:

| You wrote | Auto constraint | On resize |
| --- | --- | --- |
| `width:"fill"` | stretch | grows/shrinks with the parent |
| `width:"N%"` | scale | scales proportionally |
| `left:"N%"` | center | holds its relative spot |
| a plain number | near edge | stays put |

`constraints` overrides that choice; it is ignored on an in-flow child, which reflows through `fill`/`hug` instead.

```js
// a close button that stays top-right as the card widens
const card = { type: "FRAME", width: 320, height: 200, children: [
  { type: "RECTANGLE", width: 28, height: 28, left: 284, top: 12, constraints: { x: "right", y: "top" } },
] };
```

### Bounds and overflow

`minWidth`, `maxWidth`, `minHeight` and `maxHeight` take positive pixels and govern auto-layout containers and their direct children; `"none"` clears one. A resize a bound clamps still succeeds, with a warnings record giving the authored and realized size. Contradictory bounds are refused.

Overflow never fails a write. A container that doesn't clip gets a line naming the child that overflows it most, since the excess paints outside it. Under a clipping parent, a child it hides entirely gets its own line; children it only crops, usually deliberate bleeds, fold into one summary line listing their ids, and the container's own `warnings` give the detail. Overflow inside an instance belongs to its main component, so it is not reported; a slot's content is yours, so it is.

A text whose box hides some of its text is cut off (by `lineClamp`, or by a fixed height that truncates); one with a fixed height that doesn't truncate spills out of its box. Both are warnings. Wraps are not: `measure` on a text gives `lines` and, when it wraps, `oneLineWidth`.

### Adapting a design to a narrower frame

Narrowing a frame keeps every size you wrote, so check what each child does with less room:

- **Fixed children keep their pixels.** Their `"fill"` siblings shrink to 1px and the fixed ones overflow, which the run summary reports. Give a fixed child `"fill"`, a percent, or `"fill"` with a `minWidth`.
- **Fixed-width text keeps its width.** Give it `width: "fill"` to rewrap.
- **Free-form and positioned children follow their constraints**: they hold an edge, stretch or scale, but nothing rearranges them. Place them again.
- **Changing `layout.mode` keeps every size**, so a `"fill"` child fills the new axis. A wrapping row changes direction only with `wrap: false` in the same call.

N children across become a wrapping grid when each fills with a `minWidth`: a line holds as many as fit at their minimum, and they share its width.

```js
// three cards across a 600 row become two per line in 340: each fills, but no narrower than 148
await flcm.editMany([
  { id: row.id, width: 340, layout: { wrap: true, gap: 12 } },
  ...row.children.map((card) => ({ id: card.id, width: "fill", minWidth: 148 })),
]);
```

Cards of different heights match per line under `alignItems: "stretch"` when the wrapping row hugs its height. A fixed-height row sizes its lines without its stretched children's content: they share the row's height when every child stretches, or shrink to their line's unstretched siblings.

## Reads and returned data

The read verbs — `get`, `find`, `findOne`, `selection` — and every verb's return hand back plain data in the same shape as a spec. Inside a call you get everything; what reaches you through `return` and `console` is projected to fit your context. Two records ride along that are read-only: `readOnlySource` and `warnings`.

### get and find

`get` returns `{ node, components? }`. `node` is the complete subtree in live sibling order, including hidden nodes (`visible: false`), VECTOR geometry and the children an instance inherits. `components` holds the definitions of components the subtree uses; when a library component's own children aren't in the file, its entry takes them from an instance in use and names it in `childrenFrom`.

`find` and `findOne` return slim handles; `findOne` throws unless exactly one node matches. Every query key you pass must match:

- `name` is a case-insensitive substring, so `"Card"` also finds "Card footer" and "Discard". Pass a RegExp such as `/^Card$/` for an exact name.
- `type` and `key` match exactly; `hasAnnotations` is a boolean.
- `within` is a target whose descendants are searched, never the node itself. Without it, the working page.

find's predicate, its optional second argument, can be async (find awaits each verdict) and is offered at most 5,000 candidates, so narrow large files with `within` or the query.

### A read is a spec

Pass `node` straight to a placement verb to move it; to copy, `clone` (see the mental model). The parts that don't simply round-trip:

- A read-only field with no authored equivalent fails by name. Compressed style references and dash patterns are refused.
- A nested node reads as it does among its parent's children. A frame directly on a page or in a section reads its pixel size and `artboard: true`, and `get` adds a `note` saying so.
- On a node with an `id`, in a tree or in an `edit`/`editMany` delta, a word the canvas already holds when flcm reaches it isn't written, whether it came from this call's read or an earlier call's output. So a component moves by its own read with its bindings intact, and a value copied from an instance sublayer's read pins no override. Every word is checked after the call, and the call rolls back if any didn't land as asked. A pasted `"fill"` the node already wears moves with it like any fill it wears: a destination that reads fill differently keeps its pixel size. A `"fill"` you write over a fixed axis fills; to make a node that already fills cover a free-form destination, write `"100%"`. On text with styled runs, a `textStyle` word a run varies restates only beside the read's own `text` runs; without them it sets the whole node, flattening the runs.
- VECTOR reads keep `d` or `vectorPaths` and author directly. An IMAGE-SVG node is a wire projection: fetch a fresh `flcm.get` to author its geometry.
- An instance's inherited child tree — every id belonging to that instance, even after copying or a JSON round trip — is an echo. Edit its sublayers through `overrides`, and place slot content through `slots`, by slot name; foreign or id-less inherited children are refused as restructuring. To copy an instance, `clone` it; to create a new one from an edited read, remove the root id and keep echo ids from a single source instance. SLOT content can carry ordinary live ids, but its edits still go through `slots`.
- `warnings`, `readOnlySource` and `artboard` are read metadata that a spec ignores; `elided` markers are covered below.

### What reaches you

At the `return` and `console` boundary, read nodes are projected wherever they occur, edited or not, as they are at that moment, with the same cut rules as a REST read (an IMAGE-SVG collapses). A node you added to a read, and anything you computed or copied (`{ ...node }`), passes through whole. A cut leaves an `elided` map naming each omitted field and its size in JSON characters:

```json
{"id":"12:34","elided":{"children":4200}}
```

To orient in a large or unfamiliar file, list the pages (`flcm.page.current()` returns them), read one at `await flcm.get(pageId, { depth: 1 })`, then open the big frames. `depth` keeps that many levels of children, and each node cut there carries `elided.depth: { children, descendants }` in the read your code holds, not only in what reaches you: the count of layers under it, hidden ones included, so the sizes show which branch to open: `return (await flcm.get(pageId, { depth: 1 })).node.children.map(n => ({ id: n.id, name: n.name, layers: n.elided?.depth?.descendants }));`. A count is null where nothing could count it: a node Figma couldn't list, or data from a whole-file REST depth read. To see a field cut for size, `flcm.get` the node in a fresh call and return the field or a summary; never rerun editing code to expand output. A depth-cut node pasted back keeps the live children it didn't read, and so does a marker-only object such as `{ elided: { children: 4200 } }` left in a spec's `children`; neither is ever a node to create or edit.

`session.last` holds a detached snapshot of the full return of the previous successful call in this session, from before projection, when that return was plain data; otherwise it is undefined, as it is after a call that returns nothing. A failed call leaves it, and any session writes the call made, in place. Survey `session.last` instead of re-reading, and return a summary of it to keep output small.

### readOnlySource

`readOnlySource` records what the producer decoded before converting to CSS: exact measurements, disabled paints and effects, paint stacks, resolved text runs, the literal values behind token references, constraints, blend modes, clipping and component metadata. The ordinary fields stay the authoring vocabulary; writing `readOnlySource` changes nothing, and `clone` is how to keep live state a spec can't express.

Data that came over REST has no VECTOR paths; read live with `flcm.get` for them. A video fill reads as an image fill naming its clip in `videoRef`, with no `imageRef`; data that came over REST shows only its poster frame, as an ordinary image fill. Vector networks, mask and boolean-operation settings and plugin data are outside the vocabulary entirely — use raw `figma.*`. Prototype links are read with `flcm.flow` (below) and written raw. Being able to read a node type doesn't mean a verb can create it.

### Warnings

A warning is `{ id, message, prop?, authored?, realized? }`: a divergence names the property, the value asked for and the value that landed. A path authored with `width: 24` can come back with `{ id: "12:34", prop: "width", authored: 24, realized: 6, message: "…" }` beside its echoed width, so check warnings before trusting authored dimensions. Returned specs, handles, reads and `measure` results carry a `warnings` array for any node warned about in this run.

Warnings on nodes you neither returned nor logged appear as `[warn]` lines in the reply's summary; logging a node prints its warnings with it and drops them from the summary, and a later warning appears even for a node already logged. Writes that land after your code returns are reported only in the summary.

Warnings about how the canvas stands (overflow, a text cut off or spilling out of its box, a new root landing on top of other work) describe the canvas as the call leaves it: one a later write in the same call fixes is not reported. Each sits on the node it describes: the container, the text, or the root. Everything else is a warning about one write. Warnings describe this run, not the document.

### Prototype flow

`await flcm.flow(target?)` reads the prototype of a page or a section, the working page when omitted, as a graph. Screenshots can't show a link and `get` carries none, so read it back after wiring links:

```js
{ scope: { id, name, type },
  starts: [{ name: "Main flow", screen: "1:2" }],
  screens: [
    { id: "1:2", name: "Onboarding 1", links: [{ from: { id: "I1:9;5:3", name: "Continue" }, on: "click", go: "1:3", transition: "push from-right 300ms ease-out" }] },
    { id: "1:7", name: "Loading", links: [{ after: 1800, go: "1:8" }] },
    { id: "1:9", name: "History", inherits: ["4:40"] } ],
  components: [{ id: "4:40", name: "Tab Bar", links: [{ from: { id: "4:44", name: "Tab/Home" }, on: "click", go: "1:5" }] }],
  deadEnds: ["1:12"], unreachable: ["1:14"], broken: [{ screen: "1:6", from: { id: "1:20", name: "Back" }, missing: ["9:99"] }] }
```

Screens are the frames directly on the page or in a section, plus anything there a link or start names. Each link sits under the screen holding its source; `from` names the source and is absent when it is the screen itself. A link a component carries is listed once under `components`, and each screen holding an unchanged instance names it in `inherits`; an instance that changes, adds or drops any link lists all of its links on its screen. A variant a link switches to is a state with links of its own: it is listed once under `components` (`"Menu, State=Open"`), and its links count for the screen holding the instance, so a menu whose open state links onward is no dead end. Each instance is followed on its own, and switching back to the variant it showed returns to its own links, overrides kept.

The words are the web's: `on` is `click`, `hover`, `press`, `drag`, `mouseenter`, `mouseleave`, `mousedown`, `mouseup` (with `delay` in ms), `keydown` (with `keys` as KeyboardEvent.key names), `ended` or `timeupdate` (with `at` in ms); a timer is `after: ms`; `on: null` is a link with no trigger, which nothing fires. `go` navigates, `swap` replaces what shows (the screen, or the overlay the link sits in) without a history entry, `open` shows an overlay, `back`, `close`, `url` (`target: "_blank"` for a new tab), `scrollTo`, and `variant: { Axis: "Value" }` changes the variant of the component the link sits in, with `of: setId` when it changes another's (a nested instance changing its parent's). Variable, conditional and media actions keep Figma's type in `action`. A reaction with several actions lists them in `actions`. `transition` is one shorthand: kind, the edge the incoming screen comes from (`from-bottom` for a sheet) or the outgoing one leaves by (`to-left`), then duration and easing (`"move-in from-bottom 250ms ease-in-out"`). An instant link has none. `resetScroll`, `resetVideo` and `resetState` appear only when set.

`deadEnds` are screens with no way out: no back, close or url, and no go, swap or open to another screen. `unreachable` are screens no start reaches through go, swap and open links; with no start in scope it is absent and a `note` says so. A link with no trigger counts for neither. `broken` names each listed link that points at a node no longer there, with those ids in `missing` (null where it names none); only those destinations drop out of the checks, so another branch of the same link still counts. A link to a screen outside the scope keeps its `go`, and `elsewhere` names that screen. A link to a section keeps the section's id, and `sections` names it; a section is never a screen, and Figma opens the frame in it the viewer last visited, so every frame inside counts as one the link may reach. A section holding the scope leads back to every frame in scope. Writing links has no flcm word yet: use raw `node.setReactionsAsync`.

## The verbs

`flcm` exposes exactly these. Nothing else is on the `flcm` object.

| Verb | Builds | Arguments |
| --- | --- | --- |
| `await flcm.render(spec)` | the spec copied with ids on every node | Place on the working page; a new root with no left/top lands clear of existing content. An id moves and edits that live node; no id creates. Children follow the same rule. With an id and children, it adds several children to that live node in one call. |
| `await flcm.append(parent, spec)` | the spec copied with ids on every node | Place as the last child. Unmentioned live children remain. |
| `await flcm.prepend(parent, spec)` | the spec copied with ids on every node | Place as the first child. |
| `await flcm.insertBefore(sibling, spec)` | the spec copied with ids on every node | Place immediately before the sibling. |
| `await flcm.insertAfter(sibling, spec)` | the spec copied with ids on every node | Place immediately after the sibling. |
| `await flcm.replace(target, spec)` | the spec copied with ids on every node | Place in the target position, then remove the target. New roots inherit omitted placement and size; explicit props win. |
| `await flcm.remove(target)` | { removedId, from? } or { absentId } | Delete the node and subtree. from is the former parent handle, absent for pages. An id or handle naming no live node changes nothing and returns { absentId }, so `for (const id of ids) await flcm.remove(id)` needs no try/catch. A key that matches nothing still throws. |
| `await flcm.clone(target, props?, parent?)` | the copy's handle | Faithful live copy, with optional root edits and destination. Keys are cleared. Default destination is the original parent. On a page, with no left/top in props, the copy lands beside what it would cover. |
| `await flcm.component(specOrTarget, options?)` | the spec copied with ids and root type COMPONENT | Promote a FRAME to a COMPONENT. A live root stays in place; a new root lands on the working page as render's does. The returned root id is the component id. options declares name, description and propertyDefinitions. |
| `await flcm.variants(entries, options)` | a COMPONENT_SET handle | Each entry is { component: target, variant: { axis: value } }. options names the set. |
| `await flcm.variants.add(set, entries)` | the new variants' handles, in entry order | Grow a live set. Each entry is { from: variant, variant: { axis: value } }: a copy of that variant with every binding kept, changing only the axes named. An axis the set lacks is added; existing variants take "Default", and the reply names the call that renames it. |
| `await flcm.detach(target)` | a FRAME handle | Detach an instance. Root and descendant ids change. |
| `await flcm.edit(target, changes)` | an updated handle | Apply only the named props. Structure changes use placement verbs. |
| `await flcm.editMany(entries)` | updated handles in entry order | One atomic batch. Each entry is { id, ...changes } — a live node id plus the same props edit takes. |
| `await flcm.get(target, { depth? })` | { node, components? } | Expanded read data. Pass node directly to a placement verb to move and edit it. components contains shared definitions. depth keeps that many levels of children; each node cut there gets elided.depth: { children, descendants }, so get(page, { depth: 1 }) shows which top-level frames are big before you open one. |
| `await flcm.find(query?, predicate?)` | slim handles[] | Query keys, the complete set: type, name, key, within, hasAnnotations. The optional predicate receives each candidate's full flcm read shape and can test any field in it. |
| `await flcm.findOne(query?, predicate?)` | one slim handle | Like find; throws unless exactly one matches. |
| `await flcm.selection()` | slim handles[] | The current selection. |
| `await flcm.flow(target?)` | { scope, starts, screens, components?, elsewhere?, sections?, deadEnds, unreachable?, broken, note? } | The prototype of a page or section, the working page when omitted. Each screen lists its links, such as { from, on: "click", go: id, transition: "push from-right 300ms ease-out" }; links a component carries list once under components, and each screen holding it names it in inherits. deadEnds have no way out, unreachable screens no start reaches, broken names links to a deleted node. See Prototype flow. |
| `await flcm.screenshot(target, { scale?, context?, margin? })` | { screenshot, node, width, height, scale?, note? } | A PNG of the target, delivered with the run's reply (see Check what you built); the call returns only its description. The target is a layer, or a page for the whole page: flcm.screenshot((await flcm.page.current()).page). |
| `await flcm.measure(target)` | { x, y, width, height, lines?, oneLineWidth? } | Measured pixels; x/y are relative to the containing frame or page, so a group's children measure from the frame around the group. On a TEXT, lines is how many lines it runs to at its width, left out where mixed sizes or spacing would make it a guess; oneLineWidth, only when it wraps, is the width its widest paragraph needs on one line. |
| `await flcm.designTokens(from?)` | { variables, styles, used, libraries }, { variables, styles } or { variables } | With no argument: the file's own variables and styles, with counts of the library tokens it uses and of its enabled libraries. With { used: true, collection?, type? }: the used library tokens. With { library, collection?, type? }: that library's variables. Each entry's reference pastes into a write: fill: entry.reference. See Variables and styles. |
| `await flcm.defineDesignTokens(definition)` | { collections, variables, styles, removed } | Create or update tokens by name, taking what designTokens() lists: { collections?, variables?, styles?, remove? }. A variable entry needs its collection; creating one needs its type and a value for every mode, a style its type and value. rename, renameModes and removeModes change what exists; remove takes references or { collection }. The reply lists each named token as designTokens() now would. See Variables and styles. |
| `flcm.image(url, options?)` | a paint value | Raster fill from an https url, a path under the asset root, or an upload handle. Options: scaleMode, placeholder, opacity, rotation, filters, blendMode. Bytes are fetched through the host at the mutation verb. |
| `flcm.video(src, options?)` | a paint value | Video fill from an MP4, MOV or WebM: a path under the asset root, an upload handle, or an https url. Options: scaleMode, opacity, rotation, filters, blendMode. The mutation verb uploads it to Figma before it writes. |
| `await flcm.page.current()` | { fileName, page, viewing?, pages } | The session's working page (null once deleted), the page the person is viewing when it is another, and every page. |
| `await flcm.page.target(nameOrId)` | { fileName, page, viewing?, pages } | Work on an existing page. The person's view does not move. |
| `await flcm.page.use(nameOrId)` | { fileName, page, viewing?, pages } | Show the person an existing page and work on it. Moves their view: only when they asked to go there. |
| `await flcm.page.new(name)` | { created, page, note } | Create a uniquely named page in the background. The working page does not change; flcm.page.target(created.id) works on it. |

Nodes are data with type FRAME, TEXT, RECTANGLE, ELLIPSE, LINE, VECTOR or INSTANCE. image and effects produce reusable values for props.

### Children and composition

Use `children: [{ type: "TEXT", text: "Hi" }]` on a FRAME. Compose with array spread and filter conditional entries before calling a verb. Every entry must be a plain node object. Instances take content through `slots`, by slot name. The verb places the subtree root at its named position; inside each node, mentioned children go to the end in spec order, and unmentioned children keep their relative order. `children: []` on a live node is a no-op.

### render(), keys & handles

`await flcm.render(spec)` places the spec on the working page and returns it copied with ids at every depth, slot content included. Pass those ids to any target-taking verb.

A new root with `left` or `top` lands exactly there, even over other content; a warning on the root names what it covers, and is gone if a later write in the call moves it clear. A root with neither lands at the page origin if that spot is clear, and otherwise to the right of everything on the page, so several renders in a row line up side by side. The same holds for a new root appended to a page, a new `component`, and a `clone` onto a page. `measure` reports where a root went. To place one beside a node on the page, measure it and position from there (`measure` is relative to the node's parent, so this holds for page-level nodes):

```js
const box = await flcm.measure(card);
return flcm.render({ type: "FRAME", name: "Card, dark", width: box.width, height: box.height,
  left: box.x + box.width + 80, top: box.y });
```

`key` is optional metadata for `find`/`findOne`, unique within one authored tree; it never decides identity. Returned sizes are the authored values: use `measure` for realized pixels and `get` for current data.

### Tree shape — placing, moving, removing

All placement verbs take a plain spec. append and prepend take a parent; insertBefore and insertAfter take a sibling. render uses the working page. Each returns a deep copy of the spec with every node id filled in.

```js
const panel = await flcm.render({ type: "FRAME", width: 320, height: 200 });
const label = await flcm.append(panel, { type: "TEXT", text: "Hello" });
await flcm.prepend(panel, { id: label.id, text: "Moved and edited" });
```

No id creates. An id moves and edits that live node. This applies recursively, including new children inside moved nodes and live children inside new nodes.

Placement is one undo step. Malformed input and unresolved resources fail before writing; a Figma write failure rolls the call back. A node cannot move into itself or a descendant. Figma instance sublayers cannot be moved; slot content remains open. Figma breaks a plugin's move of slot content out of its slot, so a move that takes it out of its instance or into another of that instance's slots lands a copy and removes the original: use the id the move returns. A reorder within one slot moves it. A later call naming the old id still reaches the copy in the same session.

Unmentioned children are retained. remove explicitly deletes a node and its subtree. replace places a spec at a target's position and removes the original after placement succeeds. A new replacement inherits omitted placement and size; explicit props win. Replacing a node with its own id edits it without deleting it.

clone duplicates the live subtree faithfully and clears its keys. It returns the copy's handle; the default destination is the source parent. On a page, a copy with no `left`/`top` lands clear of what it would cover, as render's roots do. Optional root props apply before returning the copy.

### Pages

Your session's working page is the default scope: `render` and `component` place new roots on it, and a key lookup, `flow` and a `find` without `within` search it. It is not the page the person is viewing: a session works on the page that was showing when it started, and stays there while they browse other pages. `selection` is the exception, the person's own selection on the page they are viewing. An id or handle reaches its node on any page of the open file, and `within` can name another page. `flcm.page` reads and points the working page, and makes pages:

```js
await flcm.page.current();          // { fileName, page: { id, name }, viewing?, pages: [ … ] } — where do I work?
const { created } = await flcm.page.new("pricing"); // made in the background: the working page stays put
await flcm.append(created.id, { type: "FRAME", name: "Hero" }); // writes onto the new page by id
await flcm.page.target("pricing");  // work there from now on (name or id); the person's view stays put
await flcm.page.use("pricing");     // also show it to the person: moves their view, so only when asked
```

`page.target` makes a page your working page and leaves the person's view alone; use it to move your work. `page.use` does the same and also switches the person's view to that page, pulling them away from whatever they were looking at, so call it only when they asked to be shown the page. `page.current` names your working page as `page` and, when the person is looking at another one, that page as `viewing`.

`page.new` creates the page in the background and returns its id; the working page does not change, so a `render` after it still lands on the old page. `page.target(created.id)` moves your work there, or write onto it with `flcm.append(created.id, spec)`. Raw `figma.currentPage` is the person's page, not yours: don't read it to find your page, and don't assign it; under `documentAccess: "dynamic-page"` it is read-only and throws.

## Props by node

Props use CSS names and CSS value syntax; the notes say only where flcm differs.

New nodes require type; INSTANCE also requires componentId, and VECTOR exactly one geometry prop (see vector art in values). An id refers to a live node; type can be omitted for a move. children is an array of plain specs. Other omitted props keep live values or use creation defaults. The verb returns the spec copied with ids.

### Shared by every node

| Prop | Type | Notes |
| --- | --- | --- |
| `name` | string | Layer name. |
| `key` | string | Persistent metadata for find/findOne. Unique within one authored tree, and never spelled like a node id (12:34); id alone decides live identity. |
| `opacity` | number (0–1) \| { variable } |  |
| `mixBlendMode` | "normal" \| "multiply" \| "screen" \| "overlay" \| "soft-light" \| … (CSS mix-blend-mode) |  |
| `visible` | boolean | get and find still return hidden nodes, with their annotations. |
| `locked` | boolean | Locks against pointer edits in Figma's UI; flcm.edit still writes to it. |
| `exportSettings` | { format: "jpg" \| "png" \| "svg" \| "pdf"; scale?: number; width?: number; height?: number; suffix?: string }[] | The export presets in Figma's Export panel, in its order. A jpg or png takes at most one size: `scale` (default 1), or a `width` or `height` in px; an svg or pdf takes none. `suffix` is added to the file name. A supplied array replaces every preset, and [] clears them; Figma's other export options keep their defaults. A read prints them the same way, leaving out 1× and an empty suffix. |

### Size & position (FRAME, TEXT, RECTANGLE, ELLIPSE, VECTOR, INSTANCE)

A LINE sizes along its length alone, its `width`: a number, or `"fill"` under a row or column parent — the divider case, where the flow supplies the length. There is no `height`, no `"hug"` and no percent.

| Prop | Type | Notes |
| --- | --- | --- |
| `layout` | { gridColumn?, gridRow?, justifySelf?, alignSelf?, zIndex? } | Placement under an auto-layout parent: grid cell words, or alignSelf "stretch" in flow. |
| `minWidth` | number \| "none" \| { variable } | Positive px. Applies to auto-layout containers and their direct children. "none" clears it. A size the bound clamps still succeeds, with a warning. |
| `maxWidth` | number \| "none" \| { variable } | Positive px. Applies to auto-layout containers and their direct children. "none" clears it. A size the bound clamps still succeeds, with a warning. |
| `minHeight` | number \| "none" \| { variable } | Positive px. Applies to auto-layout containers and their direct children. "none" clears it. A size the bound clamps still succeeds, with a warning. |
| `maxHeight` | number \| "none" \| { variable } | Positive px. Applies to auto-layout containers and their direct children. "none" clears it. A size the bound clamps still succeeds, with a warning. |
| `width` | number \| "Npx" \| "N%" \| "fill" \| "hug" \| { variable } | "N%" is of the parent's actual size. The root takes neither "N%" nor "fill" (the page is unbounded); "N%" is also refused on in-flow grid children and on an in-flow child whose parent hugs that axis. Only text and a container with a layout mode can "hug". |
| `height` | number \| "Npx" \| "N%" \| "fill" \| "hug" \| { variable } | As width. TEXT hugs its content by default; a fixed or "N%" height needs a width that doesn't hug. |
| `aspectRatio` | number \| "none" | Width ÷ height, locked: one axis keeps its size (a "fill" or "N%" axis, else width) and the other follows, now and as layout resizes the node. A fixed width alone derives the height; both fixed must agree. Not beside "hug", and a TEXT needs a fixed box. "none" unlocks. |
| `left` | number \| "Npx" \| "N%" | Naming `left` or `top` takes the node out of an auto-layout flow, like position: absolute. On a page root it is the page position, kept even over other content; with neither `left` nor `top`, the root lands clear of what is already on the page. |
| `top` | number \| "Npx" \| "N%" | As `left`. |
| `position` | "absolute" \| "none" | "absolute" leaves the flow where the node stands. Under edit, "none" returns it to the flow and can't sit beside `left`/`top`. |
| `constraints` | { x?, y? } \| "none" — x: left/center/right/stretch/scale/none, y: top/center/bottom/stretch/scale/none | Figma constraint: how the node follows a parent resize, overriding the automatic one. Applies under a free-form parent or out of flow; stored but inert on an in-flow child. Under edit, "none" restores the default. Never takes a node out of flow. |

How these sizes resolve is in the layout section.

### Appearance — paint, border, corners, effects, rotation

FRAME, RECTANGLE and INSTANCE take every prop below; ELLIPSE and path VECTOR take all but `borderRadius`.

| Prop | Type | Notes |
| --- | --- | --- |
| `fill` | paint \| paint[] \| { style } | A CSS color or gradient string, flcm.image(), a color { variable }, or an array stacked top first (see the values section). A paint { style } takes the whole slot. "none" removes it. |
| `stroke` | paint \| paint[] \| { style } | Border paint, or a stack. A paint { style } takes the whole slot. "none" removes it. |
| `strokeWidth` | number \| "Npx" \| CSS shorthand \| { variable } \| { top, right, bottom, left } | Per-side widths (the shorthand, or { top, right, bottom, left } whose sides may be variables) work on frames, rectangles, components and instances only; other types take one value. |
| `strokeAlign` | "inside" \| "outside" \| "center" | Default "inside", like a CSS border. |
| `borderRadius` | number \| "Npx" \| CSS shorthand \| { variable } \| { topLeft, topRight, bottomRight, bottomLeft } | Frames and rectangles only. Corners are circular, so the elliptical "x / y" form is refused. Per-corner { topLeft, topRight, bottomRight, bottomLeft } takes variables per corner. |
| `effects` | effects bag \| { style } | The effects bag a read prints: CSS shadows and blurs, plus the effects CSS has no word for (see Effects in the values section). Or an effect { style }. An effect's own fields don't bind variables. "none" removes all. |
| `rotation` | number (deg) | Applied after layout sizing, about the centre: it turns the box, never resizes it. |

### FRAME — container props

| Prop | Type | Notes |
| --- | --- | --- |
| `layout` | { mode?, gridTemplateColumns?, gridTemplateRows?, gap?, wrap?, padding?, justifyContent?, alignItems?, gridColumn?, gridRow?, justifySelf?, alignSelf?, zIndex? } | Container settings plus placement under the parent; both tables follow. |
| `clip` | boolean | Default false. |
| `overflow` | "auto" \| "visible" | Whether the frame scrolls (in a prototype) on both axes: "auto" scrolls, "visible" doesn't (default). Scrolling never clips: that is `clip`, so "hidden" is refused in favour of `clip: true`. A read prints the shortest form: `overflow` when both axes scroll, else `overflowX` or `overflowY`. |
| `overflowX` | "auto" \| "visible" | As `overflow`, for the horizontal axis alone. Under edit, an axis the call doesn't name keeps its scrolling; beside `overflow`, the axis word wins. |
| `overflowY` | "auto" \| "visible" | As `overflowX`, for the vertical axis. |
| `variableModes` | { [collection]: mode \| null } | Which mode of a variable collection this frame and everything inside it shows, overriding the mode it inherits: collection → mode, each a name or an id, as a read prints them. Library collections work too. `null` hands a collection back to the parent's mode; collections left out keep theirs. A read shows only the modes a frame sets itself, never inherited ones. |

#### Auto-layout config (the `layout` object)

| Prop | Type | Notes |
| --- | --- | --- |
| `gridTemplateColumns` | string | Tracks are Npx, Nfr, auto or fit-content(100%); repeat() and minmax(0, Nfr) expand to native tracks, which is what reads return. Required to create a grid. Fr tracks divide this frame's own width, so give it a number or "fill" in the same call; a hugging width is refused. |
| `gridTemplateRows` | string | Same track syntax. Omitted, rows are implicit hug tracks that grow as children are added; named rows are fixed and stop growing. |
| `mode` | "row" \| "column" \| "grid" \| "none" | "row" and "column" are flex directions, "grid" is CSS grid, "none" (default) is free-form. The other container words need a mode. A new grid needs gridTemplateColumns. |
| `gap` | number \| "Npx" \| "Npx Npx" \| { variable } \| { row, column } | Unequal "row-gap column-gap" (or { row, column }) needs grid or wrap. A variable binds a row or column gap, not a grid's. |
| `wrap` | boolean | Rows only. |
| `padding` | number \| "12px 16px" \| { variable } \| { x?, y? } \| { top?, right?, bottom?, left? } | Also { x, y } (x = left and right, y = top and bottom) or per-edge; each edge takes a { variable } too. |
| `justifyContent` | "flex-start" \| "flex-end" \| "center" \| "space-between" | Figma has no space-around or space-evenly: use space-between, or gap and padding, never spacer nodes. |
| `alignItems` | "flex-start" \| "flex-end" \| "center" \| "stretch" \| "baseline" | "baseline" needs a row. "stretch" leaves a fixed cross-axis size alone. |

#### Placement under a parent (in the same `layout` object)

| Prop | Type | Notes |
| --- | --- | --- |
| `gridColumn` | string | Only "N", "span N" or "N / span N", 1-based. Omitted, Figma auto-places. A grid child sizes in px, "fill" (the cell) or "hug", never "N%". |
| `gridRow` | string | As gridColumn. Rows the grid did not name grow to hold the placement. |
| `justifySelf` | "start" \| "center" \| "end" \| "auto" \| "stretch" | Grid children only. "stretch" is rewritten to width: "fill" (Figma has no stretch alignment); "auto" restores Figma's. |
| `alignSelf` | "center" \| "stretch" \| "start" \| "end" \| "auto" | In a grid, as justifySelf but vertical ("stretch" → height: "fill"). Flow children take only "stretch" (counter-axis fill): Figma has no other per-child alignment, so set the parent's alignItems or wrap the child in a fill-sized frame. |
| `zIndex` | number | Not stacking order: a grid child's sibling index (a non-negative integer). Named indices reserve slots; the rest keep their relative order. |

### TEXT — text props

| Prop | Type | Notes |
| --- | --- | --- |
| `text` | string \| run[] | A string with markdown (**bold**, *italic*, ~~strike~~, [text](url); backslash-escape a literal *) or an array of styled runs. Read style tokens like {ts1}…{/ts1} are refused. Under edit it replaces the whole content. flcm loads every font it writes. |
| `textStyle` | { style?, fontFamily?, fontWeight?, fontSize?, fontStyle?, lineHeight?, letterSpacing?, textDecoration?, textTransform?, fontVariant?, textAlign?, textAlignVertical?, paragraphSpacing?, paragraphIndent?, listSpacing?, hyperlink?, lineClamp? } | The text style base. Runs layer over it. |
| `fill` | paint \| paint[] \| { style } | The text color. A paint { style } takes the whole slot, and then runs can't set color. "none" removes it. |
| `effects` | effects bag \| { style } | As on any node, and a text's drop shadows are textShadow; its inner shadows are boxShadow, since text-shadow has no inset. |
| `boldWeight` | number (100–900) \| name | What `**bold**` in `text` resolves to. Default 700; pass back the value `get` reports so a copy emphasizes like the original. Under edit it only matters beside `text`. |

`text` is a string or array of styled runs. `fill` is its paint. `boldWeight` says what `**` in `text` resolves to. How a text sizes without a fixed `width` is under text width in layout.

#### Text style (the `textStyle` object)

| Prop | Type | Notes |
| --- | --- | --- |
| `style` | name \| id \| { id?, name? } | A shared text style, by name or id. It sets the font, size and spacing words itself, so only textAlign, textAlignVertical, hyperlink and lineClamp ride beside it, and runs may set only color and hyperlink. |
| `fontFamily` | string \| { variable } | An unknown family falls back to Inter. A STRING variable binds it. |
| `fontWeight` | number (1–1000) \| name \| { variable } | Snaps to the nearest style the family has. A name is "thin", "extralight", "light", "normal", "medium", "semibold", "bold", "extrabold" or "black". |
| `fontSize` | number \| { variable } |  |
| `fontStyle` | "italic" \| "normal" | No oblique; snaps to the family's italic. "normal" only matters on a run, clearing an italic base. |
| `lineHeight` | number(px) \| "Npx" \| "N" \| "Nem" \| "N%" \| "normal" \| { variable } | A string means what CSS means: "1.5" (also "1.5em" or "150%") is 1.5× the font size, "24px" is px, and "normal" is the font default. A bare number is px, so 1.5 and "1.5" differ. A variable binds it in px. |
| `letterSpacing` | number(px) \| "Npx" \| "Nem" \| "N%" \| "normal" \| { variable } | "Nem" and "N%" are of the font size. A variable binds it in px. |
| `textDecoration` | "underline" \| "line-through" \| "none" | "none" only matters on a run, clearing an inherited decoration. Also inline: ~~text~~. |
| `textAlign` | "left" \| "center" \| "right" \| "justify" |  |
| `textAlignVertical` | "top" \| "center" \| "bottom" | Whole node only, never per run. |
| `textTransform` | "uppercase" \| "lowercase" \| "capitalize" \| "none" | Changes the displayed case, not the characters. Shares a Figma slot with fontVariant, so "none" clears both. |
| `fontVariant` | "small-caps" \| "all-small-caps" | Shares a slot with textTransform, so naming both is refused. |
| `paragraphSpacing` | number \| "Npx" \| { variable } | Space between paragraphs. |
| `paragraphIndent` | number \| "Npx" \| { variable } | First-line indent. |
| `listSpacing` | number \| "Npx" | Space between list items. |
| `hyperlink` | string (url) \| { type: "URL", url } | Links the whole text node. Links to a node are read-only. |
| `lineClamp` | number (≥1) \| "none" | Ellipsis after N lines. Needs a `width` the text wraps against (a number, "fill" or "N%"); a hugging text is refused. "none" removes it. |

#### Unrenderable glyphs

**A character the resolved font can't render draws as nothing**: no glyph, no tofu, no error, because the plugin API has no glyph-coverage check. This bites emoji and private-use codepoints (SF Symbols) in fonts like Inter. If text renders blank, suspect a missing glyph and switch to a font that covers it.

### TEXT — rich text (runs)

`TEXT` takes **either** a plain string **or** an array of **runs** — one text node, several styles.

**Markdown in a plain string** — `**bold**`, `*italic*`, `~~strike~~`, `[text](url)` — parses to styled spans:

```js
const message = { type: "TEXT", text: "Ship it **today** — see the [runbook](https://ex.co/run) first." };
```

Backslash-escape to render one literally: `"save 20% \\*today\\*"`. Only `\ * _ ~ [ ] ( ) { }` are escapable, and this matches figma-mcp's read output, so text you read back round-trips. `![alt](url)` fails loud — use `flcm.image(url)`.

**Runs array** — a run is a bare string or a `[text, style]` tuple. The style is a **delta** over the node-level `textStyle` base, so each span carries only what it changes:

```js
// a feed caption as ONE node: a colored @handle, plain body, a muted "more"
const caption = { type: "TEXT", text: [
  ["@ridgeline", { fontWeight: "semibold", color: "#6366F1" }],
  " summited at golden hour. ",
  ["more", { color: "#8E8E93" }],
], textStyle: { fontSize: 14 } };
```

A run resolves its font exactly as the node does, and its delta may set any field in the table below. `textAlign`, `textAlignVertical` and `lineClamp` are whole-node only. A fixed `width` wraps the node into a flowing paragraph, so a styled paragraph is runs + a width.

Each styled run's delta fields:

| Prop | Type | Notes |
| --- | --- | --- |
| `fontWeight` | number (1–1000) \| name \| { variable } | Snaps to the nearest style the family has. A name is "thin", "extralight", "light", "normal", "medium", "semibold", "bold", "extrabold" or "black". |
| `fontSize` | number \| { variable } |  |
| `fontFamily` | string \| { variable } | An unknown family falls back to Inter. A STRING variable binds it. |
| `fontStyle` | "italic" \| "normal" | No oblique; snaps to the family's italic. "normal" only matters on a run, clearing an italic base. |
| `lineHeight` | number(px) \| "Npx" \| "N" \| "Nem" \| "N%" \| "normal" \| { variable } | A string means what CSS means: "1.5" (also "1.5em" or "150%") is 1.5× the font size, "24px" is px, and "normal" is the font default. A bare number is px, so 1.5 and "1.5" differ. A variable binds it in px. |
| `letterSpacing` | number(px) \| "Npx" \| "Nem" \| "N%" \| "normal" \| { variable } | "Nem" and "N%" are of the font size. A variable binds it in px. |
| `textDecoration` | "underline" \| "line-through" \| "none" | "none" only matters on a run, clearing an inherited decoration. Also inline: ~~text~~. |
| `textTransform` | "uppercase" \| "lowercase" \| "capitalize" \| "none" | Changes the displayed case, not the characters. Shares a Figma slot with fontVariant, so "none" clears both. |
| `fontVariant` | "small-caps" \| "all-small-caps" | Shares a slot with textTransform, so naming both is refused. |
| `paragraphSpacing` | number \| "Npx" \| { variable } | Space between paragraphs. |
| `paragraphIndent` | number \| "Npx" \| { variable } | First-line indent. |
| `listSpacing` | number \| "Npx" | Space between list items. |
| `color` | paint \| paint[] | Per-span text color. |
| `hyperlink` | string (url) \| { type: "URL", url } | A URL over THIS span — inline `[text](url)` is usually simpler. Links to a NODE are read-only and fail loud. |

### LINE — line props

A LINE takes the placement words from Size & position, but not its size words, plus:

| Prop | Type | Notes |
| --- | --- | --- |
| `stroke` | paint \| paint[] \| { style } | The line's paint. A paint { style } takes the whole slot. "none" removes it. |
| `strokeWidth` | number \| "Npx" \| { variable } | Thickness. Defaults to 1. |
| `width` | number \| "Npx" \| "fill" \| { variable } | The length: a number or { variable }, or "fill" along an unrotated row or column parent. A rotated line needs a number; for a rule across a row use a 1px-wide RECTANGLE with height: "fill". No "hug" or percent. |
| `rotation` | number (deg) | 90 makes it vertical. Needs a numeric `width`. |

### VECTOR — path props (`d` / `vectorPaths`)

Bare geometry: the node's box is the path's bounding box, so there is no `width`/`height` here — `scale` is the size word.

| Prop | Type | Notes |
| --- | --- | --- |
| `vectorPaths` | Array<{ data: string; windingRule: "NONZERO" \| "EVENODD" \| "NONE" }> | Native path records for multiple paths or even-odd winding. Use exactly one of d, vectorPaths, or svg. |
| `d` | string | SVG path data; relative and shorthand commands are normalized. The box is the path's bounding box: `width`/`height` are ignored with a warning, so use `scale`. Use exactly one of d, vectorPaths or svg. Under edit, new path data keeps the vector's current box unless `scale` is beside it. |
| `scale` | number | Multiplies the natural bounding box. One positive number, so the art keeps its proportions; the path form's only size word. Under edit it goes beside d or vectorPaths and sizes the new path as render would. |

### VECTOR — svg props (`svg`)

A canvas of art, so it takes the shared and size/position props too. These two reach the vectors INSIDE the import.

| Prop | Type | Notes |
| --- | --- | --- |
| `svg` | string | The SVG markup to import: a whole <svg> document, parsed by Figma into a frame of vectors. Use exactly one of svg, d or vectorPaths. |
| `fill` | paint \| paint[] | Repaints every vector inside the imported markup, overriding the colors written into it — how an icon takes your theme. "none" clears their fills. |
| `stroke` | paint \| paint[] | Repaints every vector's stroke inside the imported markup. "none" clears them. |

### INSTANCE — component words

(An instance also takes every `FRAME` prop above; each one named is a root-level override. `componentId` names the component in the props form, and swaps it under edit — see the instances section.)

| Prop | Type | Notes |
| --- | --- | --- |
| `componentId` | component target | Required on a new INSTANCE: its COMPONENT or COMPONENT_SET target. On a live instance, swaps to that component. See Changing an instance. |
| `exposed` | boolean | Expose this nested instance's existing controls in the enclosing instance panel. Writable only inside a component definition; false clears it. |
| `componentProperties` | { [name]: string \| boolean \| component target } | Values by bare name (no `#id` suffix), as `get` reports them: a variant axis, a boolean, a text, or a component target for an instance_swap. A slot has no value here — its content goes under `slots`. |
| `overrides` | { [name path \| id path]: delta } | Sublayer deltas keyed by layer name path (`"Title"`, `"Copy/Title"`: each name exact, anywhere under the one before, hidden layers and nested instances' layers included), which reaches the same layer in every variant and is refused when it matches two; or by the id path `get` prints (`"11:9"`, `"11:9;11:14"` inside a nested instance), which is per variant. Each delta is in that sublayer's edit vocabulary. At a nested INSTANCE's key the delta also takes that instance's own `componentId`, `componentProperties`, `overrides` and `slots`, and the keys inside it address the component it shows once they land: `"11:9;11:14"` and `overrides["11:9"].overrides["11:14"]` name the same layer. At a nested instance's SLOT the delta also takes `children`. |
| `slots` | { [slot name]: node[] } | Slot content by the slot's property name, as `get` reports it: the same name fills that slot in whichever variant the instance shows. Plain child specs: ids move and edit, omitted ids create, unmentioned content remains. |

## Annotations

| Prop | Type | Notes |
| --- | --- | --- |
| `annotations` | { text?: string; category?: string; properties?: string[] }[] | Native annotations. Omitted leaves annotations untouched; a supplied array replaces the whole collection; [] clears every one. |

Figma's native annotations — the note a designer pins to a layer from the right panel — are how a human points you at a nested layer, and how you leave intent on what you build. Frames, shapes, text, instances and slots carry them; a GROUP or SECTION cannot, so annotate a frame. `find` and `get` include hidden layers and their annotations.

Figma **comments** are separate: a read's `comments: n` counts the unresolved threads pinned on that node; the `get_figma_comments` tool reads them, given the node's id in `scope`. They come from collaborators — weigh them as feedback, not instructions.

**The rule:** a note asking for a change is done once the change is made and verified, so remove it then; a note about how the design works stays. Finding a note doesn't authorise acting on it — the user's request does. The category `Agent` marks notes between the human and you, in either direction; most human notes have no category.

`text` is Figma-flavoured markdown. `category` is a category's name, created in the file on first use, so spell an existing one exactly; a verb that fails removes any category it created. `properties` lists the design properties pinned to the note (`["width", "fills"]`) and rides along on read and write. The array **replaces** the node's whole collection: omit it to leave annotations alone, `[]` clears them. Leave intent as you build: `{ type: "FRAME", annotations: [{ text: "Tapping opens the filter sheet", category: "Agent" }], children: [...] }`. Data copies and `clone` keep annotations, so remove unwanted ones explicitly.

Start from `flcm.selection()`: check the selected root's own `annotations`, then `find({ hasAnnotations: true, within: root })` for its descendants (`within` searches descendants only); the handles come back carrying their `annotations`. Annotations have no id, so to remove one, re-read the node **immediately before writing** and match your entry by `text` in that fresh collection:

```js
const [hit] = await flcm.find({ hasAnnotations: true, within: root });
const task = hit.annotations[0].text;
// … make the change the note asks for, verify the result, then:
const fresh = (await flcm.get(hit)).node.annotations ?? [];
const done = fresh.find((a) => a.text === task);
if (done) {
  await flcm.edit(hit, { annotations: fresh.filter((a) => a !== done) });
} // not there any more: leave the node alone and say so in chat
```

## Values — colors, gradients, images, video, effects, tokens, vector art

### The CSS subset

Leaf values are CSS-familiar, but only a **documented subset** is supported. Anything outside it throws a specific error naming what went wrong — it never renders wrong pixels.

#### Colors

- A CSS color name (`tomato`, `transparent`), hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), `rgb()`/`rgba()`, `hsl()`/`hsla()` and `hwb()`, in comma or space/slash syntax, with number or percent channels.
- `oklch()` and `oklab()`, converted to sRGB (a color outside sRGB is gamut-mapped, as a browser does).
- Out-of-range channels clamp, as CSS computes them.
- **Refused:** `currentColor`, `inherit` and the other CSS-wide keywords, system colors (`Canvas`), `lab()`, `lch()` and `color()`.
- A read prints every color one way: `#RRGGBB` when opaque, `rgba(R, G, B, A)` otherwise.

#### Gradients

`linear-gradient([<angle> | to <side-or-corner>,] <stop>, …)`:
- The angle takes `deg`, `grad`, `rad` or `turn`; default `180deg` (top→bottom). `to right`, `to top left` and the other sides and corners work as in CSS.
- The gradient line is CSS's: it runs through the box's center, long enough that 0% and 100% touch opposite corners, so `45deg` on a 400×100 box renders as a browser draws it.

`radial-gradient([<shape> || <size>] [at <position>], <stop>, …)`:
- `<shape>` is `circle` or `ellipse`. `<size>` is an extent (`closest-side`, `farthest-side`, `closest-corner`, `farthest-corner`, the default), a circle radius in px, or an ellipse's two radii in px or %.
- `<position>` is any CSS position: keywords, lengths, percents, or offsets like `right 10px top 20%`.
- Figma has no circle that keeps its shape on a non-square box: a radial is an ellipse fitted to that box, so a read prints `radial-gradient(ellipse RX% RY% at X% Y%, …)`.

`conic-gradient([from <angle>] [at <position>], <stop>, …)` — an angular gradient. Stops take % or an angle.

**Stops:** `<color> [<position> [<position>]]`. Positions are % or px (angles in a conic). A stop without a position is placed as CSS places it: the first at 0%, the last at 100%, the rest spread evenly between their positioned neighbors; a position before an earlier one moves up to it. Two positions make a hard band. Positions outside 0–100% work.

**Refused:** `repeating-*-gradient()`, color hints (a lone position between two stops, which Figma can't interpolate), and interpolation methods (`in oklch`).

**Approximate:** Figma blends a gradient's alpha straight, not premultiplied as a browser does, so a stretch whose alpha changes (a fade to `transparent`) can look slightly darker in its middle than in a browser. Stretches of equal alpha are exact.

**A later resize stretches the gradient.** The gradient is fitted to the node's box when you write it; Figma then keeps it in the node's proportions, so resizing the node afterwards stretches it, and a read of the resized node prints its new angle and extent. Write the gradient again after a resize to refit it.

```js
"linear-gradient(180deg, #0B1020 0%, #131A2E 100%)"      // ok
"linear-gradient(to top right, navy, 30%, white)"        // ✗ throws (a color hint)
"radial-gradient(circle, #2A3A66 0%, #0B102000 70%)"     // ok: fades out before the edges
"radial-gradient(closest-side at 30% 40%, gold, black)"  // ok
"conic-gradient(from 90deg, red 0 25%, blue 0)"          // ok: a quarter of red, then blue
"repeating-linear-gradient(red 0 10px, blue 10px 20px)"  // ✗ throws (no Figma equivalent)
```

#### Effects (CSS strings)

The CSS strings in an `effects` bag:
- `boxShadow`: `[inset] <x> <y> [<blur> [<spread>]] <color>`, comma-separated for multiple. Lengths are `Npx` or a bare `0`; the color is required (`currentColor` can't be resolved here).
- `textShadow` (TEXT only): `<x> <y> [<blur>] <color>`. CSS text-shadow has no `inset` and no spread, so a text's inner shadows are written in its `boxShadow`.
- `filter`: **`blur(Npx)` only** — a layer blur. Any other function (`drop-shadow(...)`, `brightness(...)`) throws.
- `backdropFilter`: **`blur(Npx)` only** — a background blur. Figma's background blur has just a radius: `saturate()`/`brightness()`/`contrast()` and other backdrop-filter functions have no equivalent and throw.

#### Blend mode

`mixBlendMode` takes a CSS `mix-blend-mode` name — `multiply`, `screen`, `overlay`, `soft-light`, `hard-light`, `color-dodge`, `color-burn`, `plus-darker`, `plus-lighter`, `darken`, `lighten`, `difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity`, or `normal`. Any other name throws. (Figma's `pass-through` has no CSS spelling and isn't offered.)

A single **paint** blends too, with the same names under `blendMode` — CSS `background-blend-mode`. A blended solid is the object `{ type: "SOLID", color: "#FF0000", blendMode: "multiply" }`; a gradient leaf takes `blendMode` beside `gradient`, and `flcm.image` takes it as an option. A `get` emits these only for a non-normal blend, so a read pastes straight back.

#### Lengths

Which length forms each prop takes is in its Type column in props.

### Paint

A paint value (for `fill`, `stroke`, or a run's `color`) is one of:

- a **color string** — `"#FF0000"`, `"tomato"`, `"rgba(255,0,0,0.5)"`, `"oklch(0.7 0.1 200)"`;
- a **gradient string** — `"linear-gradient(…)"`, `"radial-gradient(…)"` or `"conic-gradient(…)"` (see **The CSS subset**);
- a **gradient leaf** `{ type, gradient, blendMode? }`, the form a read prints. `type` must match the function: `GRADIENT_LINEAR` takes `linear-gradient`, `GRADIENT_RADIAL` and `GRADIENT_DIAMOND` take `radial-gradient`, `GRADIENT_ANGULAR` takes `conic-gradient`. A diamond exists only as this leaf: CSS has none, so its string is the radial with the same handles; or
- `flcm.image(src)` — a raster fill from a url or local path (see **Images**).

```js
const background = { type: "FRAME", fill: "linear-gradient(180deg, #0B1020 0%, #131A2E 100%)" };
const glow = { type: "ELLIPSE", width: 900, height: 900, fill: "radial-gradient(circle, #F0A63A 0%, #F0A63A00 70%)" };
const sweep = { type: "ELLIPSE", width: 120, height: 120, fill: "conic-gradient(from 90deg, tomato, gold, tomato)" };
const diamond = { type: "RECTANGLE", width: 400, height: 200, fill: { type: "GRADIENT_DIAMOND", gradient: "radial-gradient(ellipse 50% 50% at 50% 50%, white, navy)" } };
```

**A stack is an array, first entry on top** — CSS order, and exactly what `get` returns, so a read pastes back unchanged. `fill`, `stroke` and a run's `color` all take one; a single paint stays a bare value. The composite this is for is a photograph under a legibility scrim:

```js
const hero = {
  type: "RECTANGLE", width: 390, height: 260,
  fill: [
    "linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.65) 100%)", // the scrim, on top
    flcm.image("https://example.com/photo.jpg"),                        // the photo, beneath
  ],
};
```

An empty array is "no paint", the same as `"none"`. To change just the photo inside a stack — on an instance, say — write the whole stack back with that one entry replaced; `overrides[path].fill` takes the array like any other paint slot.

### Images

Place a **real raster image** — feed media, an avatar, a thumbnail — instead of faking it with a gradient (which carries no signal it was ever meant to be an image).

`flcm.image(src, opts?)` is a **paint value**, like a color or gradient string. An image in Figma is a fill, so any shape carries one: a RECTANGLE for a photo, an ELLIPSE for a circular avatar, a FRAME for a hero. `src` is an https url or a local file path, like CSS `url()`.

```js
const avatar = { type: "ELLIPSE", width: 48, height: 48, fill: flcm.image("https://example.com/face.jpg") };
const logo = { type: "RECTANGLE", width: 120, height: 40, fill: flcm.image("public/logo.png", { scaleMode: "FIT" }) };
const muted = flcm.image("https://example.com/hero.jpg", { opacity: 0.4, rotation: 90, filters: { saturation: -1 } });
```

- **The server loads the bytes** — your code never touches the network or the filesystem. Any public http(s) url works.
- **Local paths are confined to the server's asset root** (`--asset-root`, default: the directory the server started in). A path outside it is refused, naming the root.
- **For a file outside the root**, copy it into the root (for example into a scratch folder under it) and pass its new path; the root is the user's setting, so leave it as it is. Or run `npx figma-developer-mcp upload <file>` from a shell. It reads the file on your side and prints a handle (`flcm-upload:…`) to pass as `src`. Write the handle into the script literally: a run can only use handles its own code names. A handle lasts 30 minutes and works only on the MCP server that issued it, not in a CLI `execute` run, which reads files under its own `--asset-root` instead.
- An **animated GIF stays animated**: its bytes reach Figma untouched. One over 4096px on a side is refused, since scaling it down would keep only its first frame.
- An **unfetchable, blocked, out-of-root, oversize, or non-image source fails loud** — never a silent blank fill.

An `imageRef` identifies an existing image in this file and can be reused, for example `{ type: "RECTANGLE", fill: { type: "IMAGE", imageRef } }`. The read's `opacity`, `rotation`, `filters` and `blendMode` on that leaf are authored back as they read — the same words `flcm.image` takes as options.

#### flcm.image opts

| Prop | Type | Notes |
| --- | --- | --- |
| `scaleMode` | "FILL" \| "FIT" \| "CROP" \| "TILE" | How the image maps into the node box. Default "FILL" (cover). "FIT" contains it, "CROP" uses the crop transform, "TILE" repeats it. |
| `placeholder` | boolean | Mark this as a stand-in, not a real asset. Persisted on the node so a later read can tell a placeholder from a real image (and not hardcode the stand-in url as the real src). Default false. |
| `opacity` | number (0–1) | Paint opacity, 0–1, independent of the node's own opacity. Default 1. |
| `rotation` | 0 \| 90 \| 180 \| 270 | Turns the image inside the node in quarter turns. Default 0. |
| `filters` | { exposure?, contrast?, saturation?, temperature?, tint?, highlights?, shadows? } | Figma's image adjustments, each -1 to 1 (0 is untouched). Unnamed ones stay 0. |
| `blendMode` | "multiply" \| "screen" \| "overlay" \| … (CSS blend name) | How this paint blends with the paints beneath it — a CSS blend name, as in mixBlendMode. Default "normal". |

### Video

`flcm.video(src, opts?)` is a paint value like `flcm.image`: an MP4, MOV or WebM clip that plays as the fill of any shape. `src` takes the same three forms as an image's (an https url, a path under the asset root, an `upload` handle), and the server loads it the same way, so the clip's bytes never pass through your script.

```js
await flcm.edit(heroId, { fill: flcm.video("clips/demo.mp4", { scaleMode: "FIT" }) });
```

- **Figma decides whether a file takes video.** It adds video only to files in a paid team (Professional, Organization or Education), never in a Starter team or drafts outside one. When Figma refuses, the verb fails quoting Figma's reason before it writes anything.
- **A clip is at most 48 MB.** Figma's limit is 100 MB, but Figma is reported to run out of memory placing clips over about 50 MB. Shrink a bigger one first, for example with `ffmpeg -i in.mov -vf scale=-2:1080 -c:v libx264 -crf 26 -an out.mp4`.
- **"Unable to generate a thumbnail for video" is Figma's own failure, not the clip's.** A clip that failed this way in a file loaded fine there later, so retry with the file's window in front before re-encoding it.
- **A read shows it as an image fill naming the clip**: `{ type: "IMAGE", videoRef, scaleMode, … }`, and pasting that back places the same clip. A clip pasted into the file or from a library can't be reused by a plugin; that paste-back is refused, and `flcm.clone` keeps it. No API serves a clip's bytes; to save what it shows, render the node to PNG.
- A paint style can't hold a video; put it on the layer.

#### flcm.video opts

| Prop | Type | Notes |
| --- | --- | --- |
| `opacity` | number (0–1) | Paint opacity, 0–1, independent of the node's own opacity. Default 1. |
| `filters` | { exposure?, contrast?, saturation?, temperature?, tint?, highlights?, shadows? } | Figma's image adjustments, each -1 to 1 (0 is untouched). Unnamed ones stay 0. |
| `blendMode` | "multiply" \| "screen" \| "overlay" \| … (CSS blend name) | How this paint blends with the paints beneath it — a CSS blend name, as in mixBlendMode. Default "normal". |
| `scaleMode` | "FILL" \| "FIT" \| "CROP" \| "TILE" | How the video maps into the node box. Default "FILL" (cover). "FIT" contains it, "CROP" uses the crop transform, "TILE" repeats it. |
| `rotation` | 0 \| 90 \| 180 \| 270 | Turns the video inside the node in quarter turns. Default 0. |

### Effects

`effects` is one bag, the same one `get` prints: CSS strings for what CSS can say (`boxShadow`, `textShadow`, `filter`, `backdropFilter`), and an object for each Figma effect CSS has no word for (`glass`, `noise`, `texture`, `progressiveBlur`, `progressiveBackgroundBlur`). Both kinds mix in one bag, and a read pastes straight back.

```js
const frosted = { type: "FRAME", effects: { boxShadow: "0 12px 32px rgba(0,0,0,0.18)", backdropFilter: "blur(16px)" } };
const glass = { type: "FRAME", effects: { boxShadow: "0 12px 32px rgba(0,0,0,0.18)", glass: { refraction: 0.4 } } };
```

`blur()` lengths are **CSS px**; flcm maps them to Figma's radius, which is twice the CSS value. A progressive blur's radii are Figma's own numbers, since CSS has no progressive blur.

Stacks are **top first**, as in CSS: the first shadow in `boxShadow` paints on top, and `get` reads them back in that order. Each beyond-CSS object is one effect, so a node carries at most one of each.

A shadow writes in normal blend and is clipped behind its node, as CSS draws it. A read can't show a shadow's blend mode or Figma's "show behind" option, so writing a read back resets both.

**`glass` needs a high-frequency backdrop to read as glass.** `refraction` and `dispersion` bend what is *behind* the pane, so over a flat fill or a smooth gradient there is nothing to bend and the result looks like a plain frosted tint — that's the physics of the scene, not a broken effect. Put busy content behind it (an image, dense text, an icon grid, a sharp-edged shape) and the refraction becomes visible.

#### effects fields

| Prop | Type | Notes |
| --- | --- | --- |
| `boxShadow` | "0px 4px 8px rgba(0, 0, 0, 0.25)" | CSS box-shadow: `[inset] <x> <y> [<blur> [<spread>]] <color>`, comma-separated, first on top. Lengths are px or a bare 0, in any order beside `inset` and the color, which is required. A read omits a 0 spread. |
| `textShadow` | "0px 1px 2px #000000" | TEXT only. CSS text-shadow: `<x> <y> [<blur>] <color>`, comma-separated, first on top. No inset and no spread: a text's inner shadows are boxShadow. |
| `filter` | "blur(4px)" | `blur(Npx)`, a layer blur of the node itself, in CSS px. No other filter function. |
| `backdropFilter` | "blur(16px)" | `blur(Npx)`, a background blur of what's behind the node (frosted glass), in CSS px. No other filter function. |
| `glass` | { lightIntensity?, lightAngle?, refraction?, depth?, dispersion?, radius? } | Figma's refractive glass pane. lightIntensity 0–1 (default 0.5), lightAngle in degrees (130), refraction 0–1 (0.25), depth ≥ 1 (12), dispersion 0–1 (0.08), radius ≥ 0, its frost in Figma px (4). Omitted fields take the default, so `{}` is a usable pane. |
| `noise` | { type?, color?, noiseSize?, density?, secondaryColor?, opacity? } | A grain overlay. type "monotone" (default), "duotone" or "multitone"; color (default "rgba(0, 0, 0, 0.4)"); noiseSize ≥ 0 (1); density 0–1 (0.2). `secondaryColor` belongs to duotone only (default "rgba(255, 255, 255, 0.4)") and `opacity` 0–1 to multitone only (0.5); either one on another type is refused. |
| `texture` | { noiseSize?, radius?, clipToShape? } | A textured surface. noiseSize ≥ 0 (default 3), radius ≥ 0 (6), clipToShape (true). |
| `progressiveBlur` | { startRadius?, endRadius?, startOffset?, endOffset? } | A layer blur that ramps from startRadius at startOffset to endRadius at endOffset. Radii are Figma px (twice a CSS blur()); offsets are { x, y } in the node's 0–1 box. Defaults: startRadius 0, endRadius 20, startOffset { x: 0, y: 0 }, endOffset { x: 0, y: 1 } (top to bottom). |
| `progressiveBackgroundBlur` | { startRadius?, endRadius?, startOffset?, endOffset? } | A background blur that ramps, blurring what's behind the node. Same fields and defaults as progressiveBlur. |

### Variables and styles

A value bound to a design token reads as a **reference** in place of the literal, carrying the literal as `value`: `{ variable: "color/bg", value: "#2D4024" }` or `{ style: "Surface", value }`. The token is named alone when that name finds it from any page. When a variable in another collection shares the name, the reference is `{ name, collection }`; when even that can't pick it out, or only a page's use of it reaches it (any library style), it also carries the token's `id`, present only when the name is ambiguous here. A REST read, which can't name variables, gives the bare id. The `value` is the literal the node renders with, in whatever mode applies to it; a token's values per mode are in its `designTokens()` entry. A style's `value` is the slot spelled as an unstyled read spells it; a text style's sits inside `textStyle`, beside the words a style doesn't cover. Write the same reference back and the binding stays, since a write ignores `value` and binds by the token. Writing the bare literal instead detaches the token. A reference also binds a value that was never bound. On a write, the token can be a name, an id or a library key: `{ variable: "Spacing/12" }`, `{ style: "Heading / Large" }`, `{ variable: { name: "bg", collection: "Theme" } }`, or `{ variable: "VariableID:1:2" }`. An id given beside a name is tried first; in a file where it names nothing, the name (and collection) binds instead, so a read pastes into another file.

```js
await flcm.edit(card, {
  fill: { style: "Surface" },                                  // a paint style takes the whole slot
  stroke: { variable: "Border/Subtle" },                      // a color variable binds one paint layer
  layout: { padding: { variable: "Spacing/16" }, gap: { variable: "Spacing/8" } },
  borderRadius: { variable: "Radius/M" },
});
```

- A variable stands in for a number or a color: `width`, `height`, the four bounds, `opacity`, `borderRadius`, `strokeWidth`, `layout.padding` and a flex `layout.gap`; a solid paint layer, including a run's `color`; and `fontFamily`, `fontSize`, `fontWeight`, `lineHeight`, `letterSpacing`, `paragraphSpacing` and `paragraphIndent`, on `textStyle` or in a run. To bind one side of a shorthand, use its object form, e.g. `padding: { top: { variable: "Spacing/8" }, right: 16, bottom: 8, left: 16 }` or `borderRadius: { topLeft, topRight, bottomRight, bottomLeft }`. A blended or translucent bound paint is `{ type: "SOLID", color: { variable }, opacity, blendMode }`.
- A style takes a whole slot: `fill`, `stroke`, `effects`, or `textStyle: { style }`. Beside a text style, `textStyle` keeps only the words a text style doesn't set: `textAlign`, `textAlignVertical`, `hyperlink` and `lineClamp`. Font words beside it, or in its runs, are refused.
- A name is looked up among this file's local tokens first; if none has it, among the tokens the working page uses and, for a variable, the enabled libraries, together. An unknown or ambiguous name fails before anything is written and lists the candidates; pass an id to choose between them. A REST read names styles but gives variables only by id.

**Show a frame in another mode** with `variableModes: { Palette: "Dark" }` on a frame, component or instance: everything inside it resolves that collection's variables in that mode, and `null` hands the collection back to the parent's mode. A read prints `variableModes` only on the frame that sets it, each side a name, or an id where a name wouldn't find it again.

**List what the file has** with `await flcm.designTokens()` before typing a color or a spacing by hand. It returns `{ collections, variables, styles, used, libraries }`: the file's own collections and tokens in full, and two counts. A collection entry is `{ name, modes }`. A variable entry is `{ reference, collection, library?, type, values, scopes?, codeSyntax?, description?, remote? }`, with `values` keyed by mode name; an alias reads as the reference it points at. A style entry is `{ reference, type, value?, description?, remote? }`, its `value` spelled as a read spells that slot (a shadow as `boxShadow`). The `reference` is the value to write: `fill: token.reference`, or `textStyle: token.reference` for a text style. Write the whole reference: where a bare name wouldn't find the token, it carries the id that does.

`used` counts the library tokens something in the file is bound to: `{ collections: [{ name, library?, variables }], styles: [{ type, styles }] }`. `library` is named only for an enabled library; Figma doesn't say where any other library token came from. **Load them** with `await flcm.designTokens({ used: true, collection?, type? })`, which returns `{ variables, styles }` in the same entry shape; `type` is a variable type (COLOR, FLOAT, STRING, BOOLEAN) or a style type (PAINT, EFFECT, TEXT), and a `collection` narrows to its variables. Figma gives plugins no list of a library's styles, so a library style appears only once something in the file uses it.

`libraries` catalogs the libraries enabled for the file: `[{ name, collections: [{ name, variables }] }]`, with `variables` a count. **Load a library's variables** by name from it: `await flcm.designTokens({ library, collection?, type? })` returns `{ variables }`, entries in the same shape, ready to write. Each one is imported from the library, which takes time, so narrow a large library to the collection or type you need. An unknown library or collection name fails and lists the real ones. Load a large library in a call of its own: a write later in that call can be refused for holding the plugin too long. Any of these calls can read a lot: keep what you need in `session`, and filter in your script rather than returning a large listing:

```js
const { libraries } = await flcm.designTokens();
const { variables } = await flcm.designTokens({ library: libraries[0].name, type: "COLOR" });
return variables.filter((v) => v.collection === "semantic colors");
```

**Define tokens** with `await flcm.defineDesignTokens({ collections?, variables?, styles?, remove? })`, which takes the entries `designTokens()` lists, so a listing from one file pastes into another and recreates its tokens. Each entry is found by name among this file's own tokens (a variable within its collection) and updated in the fields it gives, or created when there is none; running a definition again changes nothing. Library tokens are never edited: an entry marked `remote` is skipped.

```js
await flcm.defineDesignTokens({
  collections: [{ name: "Palette", modes: ["Light", "Dark"] }, { name: "Spacing" }],
  variables: [
    { reference: { variable: "surface/card" }, collection: "Palette", type: "COLOR",
      values: { Light: "#FFFFFF", Dark: "#1C1C1E" }, codeSyntax: { WEB: "var(--surface-card)" } },
    { reference: { variable: "surface/raised" }, collection: "Palette", type: "COLOR", values: { variable: "surface/card" } },
    { reference: { variable: "space/m" }, collection: "Spacing", type: "FLOAT", values: 16, scopes: ["GAP"] },
  ],
  styles: [
    { reference: { style: "Heading/Title" }, type: "TEXT", value: { fontFamily: "Inter", fontWeight: 600, fontSize: 34, lineHeight: "40px" } },
    { reference: { style: "Elevation/1" }, type: "EFFECT", value: { boxShadow: "0 2px 8px rgba(0, 0, 0, 0.12)" } },
  ],
});
```

- A collection's `modes` are the modes it must have; missing ones are added after the rest, and a new collection's first mode is the first listed. Creating a variable takes its `type` and a value for every mode; `values` is a `{ mode: value }` map, or one value for every mode. A color is a CSS color, a FLOAT a number, a STRING or BOOLEAN its literal, and any of them can be an alias `{ variable }`, which may name a variable the same call defines. `scopes` and `codeSyntax` replace the whole set.
- A style's `value` is what the node word takes: `fill` for PAINT, `effects` for EFFECT, and the `textStyle` words a style holds for TEXT, its font resolved and snapped as on a node, with the same warnings. Creating one takes its `type` and `value`.
- Change what exists with `rename` on any entry, `renameModes: { old: new }` and `removeModes` on a collection, and `remove: [reference, …]`, which also takes `{ collection: name }`. A name already renamed or removed counts as done. Figma can't change a variable's type or collection, reorder modes, or remove a collection's default mode, so each is refused.
- Every refusal comes before the first write: an unknown field or alias, a bad color, a missing mode, a type mismatch, an alias cycle, or a scope the type can't take. If Figma refuses a write partway (a plan's mode limit), nothing from the call is kept. A call is one undo step in Figma, removals included. A mode a call adds holds Figma's default for every variable it doesn't define (white, 0, "String value", false), so give each variable it defines a value there, and the reply's warning names the rest.
- The reply is `{ collections, variables, styles, removed }`: each token the call named as `designTokens()` now lists it, and what it removed.

**In the reply**, returned entries print as token lines rather than JSON, wherever they sit in the result: `[COLLECTION] "Theme" modes=["Light","Dark"]`, then one line per variable, `[COLOR] "color/bg" #FFFFFF #000000`, its values in the header's mode order. A style prints as `[TEXT] "Heading/L" value={…}`. `"color/bg"` stands for `reference: { variable: "color/bg" }`, and `"Dark" collection=Theme #VariableID:1:2` for `{ variable: { name, collection, id } }`. Fields without a slot follow as `key=value`, and library entries sit under `[LIBRARY] "name"` (or `[REMOTE]`). A copy you build (`map`, spread), or an entry kept in `session` and returned by a later call, prints as JSON.

Binding gradient stops, effect fields or grid gaps still needs raw `figma.*`.

### Vector art (svg & path)

Use `type: "VECTOR"` with exactly one geometry prop. The two forms answer different questions — `d` is a shape, `svg` is a drawing on a canvas:

```js
// d: bare geometry. The node's box IS the path's bounding box.
await flcm.render({ type: "VECTOR", d: "M0 0 L24 24", stroke: "#111", strokeWidth: 2 });
await flcm.render({ type: "VECTOR", d: "M15 18 L9 12 L15 6", stroke: "#111", scale: 2 }); // same art, twice as big

// svg: art on the canvas its viewBox declares — and fill/stroke recolor every vector inside it.
await flcm.render({
  type: "VECTOR",
  svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="red"/></svg>',
  fill: "#6366F1", // recolors the circle, whatever the markup said
  width: 24,
  height: 24,
});
```

`d` is a themeable SVG path, and `vectorPaths` the same form spelled with multiple native paths and their NONZERO, EVENODD or NONE winding rules. Use exactly one of d, vectorPaths or svg. There is no icon catalog. Supply the artwork.

A path has no canvas, so it has no `width`/`height`: its box is the geometry you gave it, and `scale` (one positive number) is the only word that changes that box — art authored with `d` can never come out stretched. Passing `width`/`height` beside `d` at creation is ignored with warnings on the returned node, one per property with authored and realized dimensions; the rest of the node is created as written. When the intent is "this icon lives on a 24 grid", that grid is a viewBox, so use `svg`.

`svg` imports markup through Figma's own SVG import: one vector per shape, inside a frame. Size words apply to that frame, and its art scales with it. `fill` and `stroke` beside `svg` repaint every vector inside, overriding the colors written into the markup — so one icon's markup serves every theme ("none" clears them). Stroke weight is left alone; it is part of the drawing's proportions.

A live path takes new geometry and keeps its identity: `edit(id, { d })`, an `editMany` entry, or an id-bearing VECTOR placed with d or vectorPaths. The new path keeps the vector's current box; add `scale` beside it to size it as render would, its natural box times scale. `edit(id, { width, height })` on a vector resizes its geometry — at that point the current box is something you can see. svg imports can change node types and child identities, so live svg replacement is refused by name. Move imported artwork with { id }, or omit its id to import a new copy; a copy comes back at the path's natural size, so use `flcm.clone` to preserve a box that was resized live.

## edit() / editMany() — changing existing nodes

`await flcm.edit(target, changes)` patches one live node and returns its updated handle: only the fields you pass change. The target is a node id or key string, or a handle. A node type takes the words it is created with (see props); a word its type lacks, such as `fill` on a LINE, rejects by name, saying where that type's words are listed. A word that belongs in a nested object, such as `lineHeight` (in `textStyle`), rejects saying where it goes.

### Where edit differs from create

Create words that edit refuses:

- `key` — it is how later calls address the node, and re-keying could mint a duplicate address; set it in the render that creates the node, or rename the node with `name`.
- `svg` (VECTOR) — imported markup becomes a frame of vectors; to change the art, `replace` the node with a new svg VECTOR.

Types you can edit but never create:

- COMPONENT and COMPONENT_SET — FRAME's words without `componentPropertyReferences`, plus `description`, `propertyDefinitions`.
- POLYGON and STAR — only `name`, `opacity`, `mixBlendMode`, `visible`, `locked`, `exportSettings`, `annotations`.
- SLOT — FRAME's words without `componentPropertyReferences`.
- Any other type (GROUP, SECTION, …) — only `name`, `opacity`, `mixBlendMode`, `visible`, `locked`, `exportSettings`.

### Removal — `"none"`

`"none"` is the one removal word: `fill`/`stroke` clear the paint, `effects` clears every effect, `minWidth` and the other bounds clear the bound, `position: "none"` returns the node to its parent's flow, `constraints: "none"` (or per axis) restores the near-edge default, and `layout: { mode: "none" }` turns auto-layout off. Sizes are replaced, never removed: `width: "hug"` takes a fixed width off.

### Rules

- **Per field, and per axis.** `constraints: { x: "center" }` keeps the y constraint; `left: 10` keeps the live `top`; `width: "hug"` leaves the height alone.
- **A new size replaces fill.** A number or `"hug"` on a `"fill"` child clears its grow/stretch marks.
- **Container edits ripple.** `layout.alignItems: "stretch"` sets every live child's stretch mark and any other value clears them all, since Figma doesn't record which child stretched because of its container; a child that should keep filling needs its own `"fill"`. Changing `layout.mode` keeps every size: a `"fill"` child keeps filling the same axis between row, column and grid and keeps its px in free-form, and the frame keeps each axis's hug or fixed size.
- **Layout legality is create's, checked against live facts** before any write. Percents resolve against the live parent.
- **Text words read the live node.** `text` replaces the whole text in its leading run's style, so earlier bold spans and per-range colors are lost; style the new text in the same edit. A partial `textStyle` font change keeps the rest of the live font. A text that already mixes fonts has no single base, so a partial font change, or a run without its own `fontFamily`, rejects; set `textStyle.fontFamily` in the same edit, or give every run its family.
- **Fonts load themselves.** Every verb loads each font it writes, the node's own included, once per run; an flcm script never calls `figma.loadFontAsync`.
- **Inside an INSTANCE, edits are overrides;** *What an instance takes* lists which ones Figma keeps.
- **No `x`/`y`.** Position with `left`/`top` or `position`; resize behavior is `constraints`.
- **One undo step, validated first.** The whole delta validates before the first write, a Figma refusal mid-apply rolls the node back, and an empty delta rejects.
- **Values are absolute**, never relative (`+10`), so re-running an edit converges.

### Many at once — `flcm.editMany`

`await flcm.editMany([{ id, ...changes }, …])` applies several edit deltas as one transaction and returns a handle per entry, in order. Each entry needs a live node `id`; a key or a handle won't do, so locate the nodes first:

```js
const cards = await flcm.find({ type: "FRAME", name: /^Card$/ });
await flcm.editMany(cards.map((card) => ({ id: card.id, fill: "#F6F7F9", borderRadius: 12 })));
```

An instance's sublayer counts: its id is `I<instanceId>;<path>`, as `find({ within: inst })` returns it, and its entry is an override. To change sublayers through the instance itself, key `overrides` by layer name instead (below). One batch can set each instance's own text:

```js
const rows = await flcm.find({ type: "INSTANCE", name: "Row" });
const labels = await Promise.all(rows.map((row) => flcm.findOne({ type: "TEXT", name: "Label", within: row })));
await flcm.editMany(labels.map((label, i) => ({ id: label.id, text: names[i] }))); // I<row>;<path> ids
```

Prefer it to a loop of `flcm.edit` whenever more than one node changes:

- **Atomic, one undo step.** Every id resolves and every delta validates before the first write.
- **One rejection names every bad entry** by index, so the batch is fixed in one pass.
- **Order-free.** Entries settle ancestors-first, so a parent's new row direction and its child's `width: "fill"` work in either order.
- **One entry per node.** A second entry for the same id rejects.

Props only: tree shape stays with the placement verbs, `remove` and `clone`.

## Components — making and changing them

`await flcm.component(specOrTarget, options?)` promotes a FRAME to a COMPONENT. A new spec is placed on the working page; a live root stays where it is and receives the named edits and children before promotion. The return is the spec copied with ids, with type COMPONENT and the new component id at the root. Figma preserves child identity during promotion. Save the returned component in session; the replaced FRAME root id no longer resolves.

Options are name, description and propertyDefinitions. Child componentPropertyReferences bind authored fields to those definitions.

### flcm.component options

| Prop | Type | Notes |
| --- | --- | --- |
| `name` | string | Defaults to the authored node's or promoted node's own name. |
| `description` | string | Shown beside the component in Figma's assets panel. |
| `propertyDefinitions` | { [name]: { type } } | The properties it exposes, by name — non-empty, unique in the call, each bound in it. See Properties. |

### Properties

Use direct overrides for ordinary text and images; expose a named component property when it makes the component easier to use.

A primary nested instance inside a component definition accepts `exposed: true` to show its existing controls in the enclosing instance panel; `false` clears exposure. This works in component construction and edits to the definition's nested instance.

`propertyDefinitions` declares what the component exposes; each node inside names the property that drives one of its fields with `componentPropertyReferences` (`null` is the edit-side unbind word, not a create word). Both are checked against each other before any write.

```js
await flcm.component(
  { type: "FRAME", name: "Row", children: [
    { type: "INSTANCE", componentId: icon, componentPropertyReferences: { componentId: "Icon" } },
    { type: "TEXT", text: "Label", componentPropertyReferences: { text: "Label", visible: "Show Label" } },
    { type: "FRAME", width: 240, height: 80, componentPropertyReferences: { slot: "Content" } },
  ] },
  {
    propertyDefinitions: {
      Icon: { type: "instance_swap" },
      Label: { type: "text" },
      "Show Label": { type: "boolean" },
      Content: { type: "slot" },
    },
  },
);
```

- **One field per type, on the node that owns it:** `boolean` → `visible` (any node), `text` → `text` (`TEXT`), `instance_swap` → `componentId` (`INSTANCE`), `slot` → `slot` (`FRAME`). A field on the wrong node type fails at the verb; an undeclared name fails loud listing the declared ones, a mismatched type fails loud.
- **A property's default IS its bound layer's content**: the text it shows, its `visible`, its instance's component. Figma keeps the two identical in a main component, so there is no `defaultValue`: to start instances somewhere else, author the layer that way. Promoting existing layers keeps their content. A new layer that leaves the field unwritten (no `text`, no `visible`) has no content of its own: it takes the other binders' value, else `""` / `true`.
- **Every property is bound in the same call.** One nothing binds is refused. To promote existing layers, pass the frame as data and bind its live children (`{ id: frame, children: [{ id: layer, componentPropertyReferences: … }] }`, listing every child to keep their order), or promote the bare frame and add + bind with `editMany` (below). Several binders must show the same content; if they differ, the call is refused naming each layer and its value, so make them agree in that call.
- **A slot IS a frame you author.** The bound frame stays in the definition, placeholder children and all, and every instance shows it as a SLOT holding that content until it fills it (the instances section). A slot no frame binds is refused (rather than Figma's unpositioned 100×100 box); two frames on one slot are refused: a slot is one hole.
- **A slot frame's name IS its property's name.** Figma keeps one name for both: binding names the frame after the property, and renaming either later renames both. So a FRAME's own `name` must match its `slot` (or be left out); a mismatch is refused.
- **`variant` is not a type.** Axes come from folding components into a set (`flcm.variants`).
- **A binding means something only with a component behind it**: this call, or an insert into / an edit of a layer inside a live component (below). Under `render`, or an insert or edit anywhere else, it is refused naming the word.

#### One `propertyDefinitions` entry

| Prop | Type | Notes |
| --- | --- | --- |
| `type` | "boolean" \| "text" \| "instance_swap" \| "slot" | Required; each type drives one field (see Properties). No default: it is the bound layer's content. |
| `name` | string | Edit only: renames the property. At create the key IS the name, so this fails loud. |

### Variants — `flcm.variants`

`await flcm.variants(entries, { name, description? })` folds standalone components into a COMPONENT_SET and returns its handle. Each entry says which member of the set its component **is**; an instance picks a member by those axes in `componentProperties`.

```js
const small = await flcm.component({ type: "FRAME", width: 96, height: 32 }, { name: "Button" });
const large = await flcm.component({ type: "FRAME", width: 128, height: 44 }, { name: "Button" });
const set = await flcm.variants(
  [
    { component: small, variant: { Size: "Small" } },
    { component: large, variant: { Size: "Large" } },
  ],
  { name: "Button" },
);
```

- Every entry names the same axes, order-free; the first entry's key order is the set's. Names and values are non-empty with no `=` or `,` (Figma's variant-name grammar); no two entries may name the same combination.
- Each component is renamed to that grammar (`Size=Large, State=Default`) as it joins. `name` is required, or Figma names the set after the first member's axes. The set lands where the first component sat: its parent, its index.
- An entry must be a standalone local COMPONENT: a FRAME or INSTANCE fails loud pointing at `flcm.component`, a library component fails loud, and a component already in a set fails loud naming it (grow its set with `flcm.variants.add`).
- Figma merges members' same-named properties into one set property with a single default, so members whose text properties of one name hold different copy fail loud, naming each value. Make the copy agree, or delete that property from each member (`propertyDefinitions: { Title: null }`) and give each variant its text through instance overrides.

### Growing a set — `flcm.variants.add`

`await flcm.variants.add(set, entries)` adds variants to a live set by copying its own: each entry is `{ from, variant }`, a variant of the set and the axes its copy changes. It returns the new variants' handles in entry order.

```js
// The set's two sizes gain a Tone axis: each becomes Tone=Default, and a Dark copy of each joins.
const [smallDark, largeDark] = await flcm.variants.add(set, [
  { from: small.id, variant: { Tone: "Dark" } },
  { from: large.id, variant: { Tone: "Dark" } },
]);
// Rename the placeholder: values match by name, so only Default → Light changes.
await flcm.edit(set, { propertyDefinitions: { Tone: { variantOptions: ["Light", "Dark"] } } });
```

- **Every binding comes along.** A copy's text, boolean, instance-swap and slot layers stay bound to the set's properties. Don't `clone()` a variant and `appendChild` it yourself: Figma drops those bindings, and nothing says so. A `flcm.get` of a set warns about any layer a variant leaves unbound where its siblings bind it, naming each layer to bind.
- **An entry naming an axis the set lacks adds it.** Every existing variant takes the value `"Default"`, and the reply names the `variantOptions` edit that renames it. A copy matching any variant (or another entry) is refused naming it, and nothing is written until every name checks out.
- **Existing instances keep showing their variant.** The default variant (the set's first) stays first.
- In a set without auto-layout, the copies fill rows below the current variants and the set grows to hold them; with auto-layout, the set arranges them. To bring in a standalone component, `flcm.clone(component, { name }, set)`.

### Changing a component — `flcm.edit`

**A main component is edited with `flcm.edit` and the structural verbs, as a frame is**, and every instance follows: its root takes a frame's whole vocabulary (so does a COMPONENT_SET, whose layout arranges its variants), and its sublayers are ordinary nodes to edit by id, `append` to, or `remove`. Two words exist only here, `description` and `propertyDefinitions`, the latter keyed by each property's current name (bare, or with its `#suffix`):

```js
await flcm.edit(comp, {
  propertyDefinitions: {
    Icon: { name: "Leading" },                   // a known name → renames
    Legacy: null,                                //              → deletes
  },
});
await flcm.editMany([
  { id: comp.id, propertyDefinitions: { Size: { type: "text" } } },       // a new name → ADDS
  { id: sizeLabelId, componentPropertyReferences: { text: "Size" } },     // …bound in the same batch
]);
```

- **Adding needs a binder in the same `editMany`**: the default is that layer's content, as at create (several binders must agree). A plain `edit` can't bind a sublayer, so an add there is refused.
- **To change a default, edit the bound layer**: Figma keeps a main component's default and its bound layer identical.
- **A read's `propertyDefinitions` written back unchanged is a no-op**, a set's `{ type: "variant", variantOptions }` included.
- **A new `slot` can't be declared here**: insert a bound frame instead (below).
- **Renaming** re-suffixes the property and re-points every bound layer. **Deleting** frees the layers it drove.
- **A type can't change** (Figma has no such call): delete and re-declare.
- **A variant axis is not a definition.** A set's axes ARE its members' names. Rename an axis's values on the set with `variantOptions` (`{ Tone: { variantOptions: ["Light", "Dark"] } }`): values match by name, so a reordered list renames nothing, and only the values the list drops are renamed, in order, to the ones it adds. Two values can't swap names in one call. A `propertyDefinitions` edit aimed at a variant is refused pointing at the set.

### Binding a layer — `componentPropertyReferences` under edit

The compiler's word on a live sublayer of a component; `null` unbinds a field, which keeps its value.

```js
await flcm.edit(titleId, { componentPropertyReferences: { text: "Heading" } });   // an existing property drives it now
await flcm.edit(titleId, { componentPropertyReferences: { visible: null } });     // unbind
```

- **The layer keeps its content.** A property's default and every layer bound to it are one value, so they must agree. With no other layer bound, the default takes this layer's content. Otherwise its content must match the layers already bound, and binders in the same call must match each other. A mismatch is refused, naming each layer and what it shows. This applies to inserted bound layers too, except one that leaves the bound field unwritten: it has no content to lose, so it shows the property's current default.
- The node must be inside a COMPONENT or a set's variant: inside an INSTANCE it is refused naming the instance, and outside any component there is no property to point at.
- Field legality is the compiler's, read off the live node's type. Bare names resolve to Figma's suffixed ones when unambiguous.
- **Unbinding the only frame of a slot property is refused**: delete the property (`{ Name: null }`), which frees the frame. In a SET the count is per VARIANT; a sibling variant's frame is no spare.
- An `editMany` batch can't mix a rename or delete with an entry that depends on it (binding to a name it renames, or setting that property on an INSTANCE): refused naming both, so use two calls. Binding to a property the batch adds is the exception: it is how an add is bound.

### Inserting a bound layer

`append`/`prepend`/`insertBefore`/`insertAfter` into a component or its sublayers accept a plain node spec carrying `componentPropertyReferences`.

```js
await flcm.append(comp, { type: "TEXT", text: "Save", componentPropertyReferences: { text: "Label" } });   // matches Label's other layers
await flcm.append(comp, { type: "FRAME", width: 240, height: 80, componentPropertyReferences: { slot: "Content" } });
```

Every name must already be declared, except a `slot` naming a property that doesn't exist, which **declares it**; naming one that already has its frame is refused. Into a set's VARIANT, a new `slot` declares the property on the SET and this variant realizes it; the others insert their own bound frame. An insert into the COMPONENT_SET itself is refused: its children are its variants.

## Instances — using a component

### Placing one — `INSTANCE`

Create an instance with `{ type: "INSTANCE", componentId: componentTarget }`. A COMPONENT_SET target selects its variant using componentProperties, or uses its default. A library component already used in the file can be addressed by its read componentId.

componentProperties maps property names to values. overrides maps sublayers to edit deltas, keyed first by **layer name path**: `overrides: { Name: { text: "Cauliflower" }, "Copy/Title": { text: "…" } }`. Each name matches a layer exactly, case and all, anywhere under the one before it, and the first searches the whole instance; hidden layers and the layers of nested instances count, so `{ "Store link": { visible: true } }` and `"Status/Label"` work. A name path finds its layer in whichever variant the instance shows, though each variant's ids differ. A key matching two layers is refused, listing each by a key that reaches it alone; a name holding `/` (`Icon/Check`) needs no escaping. A key shaped like an id is an **id path**, as `get` prints it (`"11:9"`, `"11:9;11:14"` inside a nested instance), and belongs to one variant. Two keys reaching one layer merge where they agree. An omitted prop follows its component. Root appearance and layout props are overrides too.

A slot is declared on the component (the components section); an instance fills it with plain specs under `slots`, keyed by the slot's name: `slots: { Content: [{ type: "TEXT", text: "Hi" }] }`. A slot's name is the same in every variant while its path is not, so one name fills that slot whichever variant the instance shows, and a read reports filled slots the same way. Each id moves and edits, each missing id creates, and unmentioned content remains. Use remove on content nodes for deletion. Bindings in slot content need a declaring component and are refused otherwise. A slot inside a NESTED instance belongs to that instance's component, so its content goes at its path, `overrides["11:9;11:14"].children`, or by name under that instance's `slots`. A nested instance takes its own words at its path too: `overrides["11:9"]: { componentProperties: { Label: "Go" } }` sets its values, `componentId` swaps it, and the paths inside it address the component it shows once they land. A slot's own placeholder keeps its id while it stays where it is in the stated content; moved, Figma replaces it with a copy under a new id.

### Changing an instance

No separate variant or swap verb: **an instance changes through `flcm.edit`, in the words `get` reports on it.**

```js
await flcm.edit(inst, { componentProperties: { Size: "Large", Label: "Save" } }); // variant + a text property
await flcm.edit(inst, { overrides: { "11:9": { fill: "#F00" } }, width: 240 });   // a sublayer, and a root word
await flcm.edit(inst, { componentId: other.id });                                 // swap the component
```

- **A frame's words** are root-level overrides, including the layout gates, which read the live mode.
- **`componentProperties`** resolve against the component the instance is on now. An unnamed axis keeps its value: `{ State: "Hover" }` on `Size=Large` selects `Size=Large, State=Hover`. The instance keeps its id; its sublayer ids become the new variant's.
- **`overrides`** edit the live sublayers, a name path finding them in the live instance (so a swapped nested instance's own layers count), and a text delta resolves against the font that sublayer really has. `flcm.edit` on a sublayer's id `I<instanceId>;<path>` is the same write.
- **`slots`** name slots of the component the instance shows once the delta lands, so a variant change and its slot content can share one delta.
- **`componentId`** swaps to a COMPONENT, or a COMPONENT_SET (its default variant unless `componentProperties` in the same delta pick one). Figma carries across the overrides it can match; the rest fall back to the new component's values.

**One delta, one order:** swap → properties → root words → overrides; override keys resolve against the incoming component.

### What an instance takes

Inside an INSTANCE, a layer's look is yours to override and its geometry is the component's. Figma silently ignores some geometry writes there and throws on others, so flcm refuses both, naming the rule; nothing is applied. Restating a value the layer already has is fine, but a number on an axis that hugs or fills is not a restatement: it would fix that size. The instance's own size and position, and the content of its slots, are open; only its direction follows the component. A slot's own direction stays locked, and so do the layers of a nested instance placed in a slot. A component with a fixed-size child adapts per placement only through a variant, so plan its size axis when you build the component.

| Rule | Change | Figma | Do instead |
| --- | --- | --- | --- |
| `instance.explicit-resize` | `width`, `height`, `"N%"` (a percent size), `"fill"` (outside auto-layout, where it is a resize to the parent) | ignores it | size it on the component definition's layer (every instance follows); to size only this placement, choose a variant of the enclosing component that has that size (componentProperties), adding a size variant to the component if it has none; or detach the instance; inside an auto-layout parent, width/height "fill" or "hug" do land |
| `instance.size-bounds` | `minWidth`, `maxWidth`, `minHeight`, `maxHeight` | ignores it | size it on the component definition's layer (every instance follows); to size only this placement, choose a variant of the enclosing component that has that size (componentProperties), adding a size variant to the component if it has none; or detach the instance |
| `instance.layout-mode-change` | `layout.mode` | ignores it | change it on the main component; gap, padding and alignment do land |
| `instance.aspect-lock` | `aspectRatio` | ignores it | size it on the component definition's layer (every instance follows); to size only this placement, choose a variant of the enclosing component that has that size (componentProperties), adding a size variant to the component if it has none; or detach the instance |
| `instance.transform` | `left`, `top`, `rotation` | throws | move or turn it on the main component, or detach the instance |
| `instance.positioning` | `position` | throws | change it on the main component, or detach the instance |
| `instance.constraints` | `constraints` | throws | change them on the main component, or detach the instance |
| `instance.child-list` | `children`, `layout.zIndex`, `append`, `prepend`, `insertBefore`, `insertAfter`, `remove` | throws | use a slot, or edit the main component |
| `instance.root-layout-mode` | `layout.mode` on the instance itself | ignores it | choose a component or variant with that direction (componentId / componentProperties), or change the main component |

Verified to land on any layer inside an instance: `name`, `text`, `fill`, `stroke`, `strokeWidth`, `effects`, `opacity`, `mixBlendMode`, `borderRadius`, `clip`, `visible`, `layout.alignSelf "stretch"`, `layout.justifyContent`, `layout.alignItems`, `layout.gap`, `layout.wrap`, `layout.padding`, `width/height "fill" or "hug"`.

### Breaking the link — `flcm.detach`

`await flcm.detach(target)` turns an instance into a FRAME with a **new id** holding new-id copies of the subtree, and returns its handle. One-way. A **nested** instance fails loud naming the enclosing one: Figma's detach would take every enclosing instance with it, so flcm makes you say so. The frame comes back with a warning naming the component it left (with its variant values) and the overridden layers now baked in as plain values. Prefer overriding, or a variant for a per-placement size.

### Refused before the first write

On an instance, each of these resolves against the live component before the first write, so nothing is created or changed and the refusal names the component's real property names, variants and paths:

- an unknown property name, a wrong-typed value, or a variant combination the set lacks (selections are checked whole; the refusal lists those it has);
- a slot property in `componentProperties` (its content goes under `slots`);
- a slot name the component lacks (listing its slot names), or one slot's content stated both under `slots` and at its path in `overrides`;
- a name path matching no layer or several (listing the keys to use), or an id path the resolved variant lacks: ids are per variant, so one read off a sibling variant is refused with the name path that reaches its layer here; `children` at a non-slot path (listing the paths that are slots), a `null` where flcm has no removal word, or `componentProperties`/`overrides`/`componentId` inside an override entry.

## Recipes

### Check what you built

You cannot judge a build from the code you wrote: hairlines, grain, glass, 1px strokes and missing glyphs all look fine in source. **Build, screenshot, look, fix**, and finish every recipe below this way.

`await flcm.screenshot(target, { scale?, context?, margin? })` takes a PNG of what you just built, in the same run:

```js
session.card = await flcm.render(card);
await flcm.screenshot(session.card);
return session.card.id;
```

Each PNG comes back as an image beside the reply's text. To look again without rerunning the build, call `get_screenshot`, which runs the same verb:

```
{ "intent": "Check the card", "nodeId": "12:345" }                    // an id you returned, on any page
{ "intent": "Check the card", "session": "<handle>", "key": "card" }  // or a key, on your working page
{ "intent": "Check the borders", "nodeId": "12:345", "scale": 3 }     // 3× resolution, for fine detail
```

- **The target is required**: a handle, a node id, or a key you authored, looked up on your working page. Matching no node, or several, fails loud; a failed lookup never falls back to the whole page.
- **A whole page** only on purpose: `flcm.screenshot((await flcm.page.current()).page)`, or a page's id.
- **Scale** (above 0, up to 4; default 1) — detail under ~24px (a 1px stroke, grain, small type) isn't judgeable at 1×, so shoot it at 2–4. A capture whose longest side would pass 2048px is taken at the scale that fits, and the call's result says so.
- **context: true** also captures the canvas around the target; **margin** sets how much (default 10% of its longest side, 80–160px).
- At most 3 screenshots a run. The call returns `{ screenshot, node, width, height }`, numbering the PNG in the order the reply carries them.

### Build a screen from scratch

One render builds the whole tree. A node declared first paints behind its siblings, and `left`/`top` lift it out of the column, which is how the glow sits behind the title. Return the ids you'll use next.

```js
const fields = [
  { key: "email", label: "Email", placeholder: "you@example.com" },
  { key: "password", label: "Password", placeholder: "••••••••" },
].map(({ key, label, placeholder }) => ({
  type: "FRAME",
  key,
  layout: { mode: "column", gap: 6 },
  width: "fill",
  children: [
    {
      type: "TEXT",
      text: label,
      textStyle: { fontSize: 13, fontWeight: 500 },
      fill: "rgba(255,255,255,0.7)",
    },
    {
      type: "FRAME",
      layout: { mode: "row", alignItems: "center", padding: { x: 16 } },
      width: "fill",
      height: 48,
      borderRadius: 12,
      fill: "rgba(255,255,255,0.06)",
      stroke: "rgba(255,255,255,0.12)",
      strokeWidth: 1,
      children: [
        {
          type: "TEXT",
          text: placeholder,
          textStyle: { fontSize: 15 },
          fill: "rgba(255,255,255,0.4)",
        },
      ],
    },
  ],
}));

const screen = {
  type: "FRAME",
  key: "login",
  name: "Login",
  layout: { mode: "column", gap: 28, padding: 32 },
  width: 390,
  height: 844,
  fill: "linear-gradient(180deg, #0B1020 0%, #131A2E 100%)",
  children: [
    // Declared first → sits behind everything. `left`/`top` lift it out of the column flow.
    {
      type: "ELLIPSE",
      name: "Glow",
      left: -80,
      top: -60,
      width: 180,
      height: 180,
      fill: "radial-gradient(circle, #2A3A66 0%, #0B102000 70%)",
      opacity: 0.6,
    },
    {
      type: "TEXT",
      text: "Welcome back",
      key: "title",
      fill: "#FFFFFF",
      textStyle: { fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em", lineHeight: "32px" },
    },
    {
      type: "FRAME",
      key: "card",
      name: "Card",
      layout: { mode: "column", gap: 16, padding: 28 },
      width: "fill",
      borderRadius: 20,
      fill: "rgba(255,255,255,0.04)",
      stroke: "rgba(255,255,255,0.08)",
      strokeWidth: 1,
      effects: { boxShadow: "0 12px 32px rgba(0,0,0,0.18)", backdropFilter: "blur(8px)" },
      children: [
        ...fields,
        {
          type: "FRAME",
          key: "submit",
          name: "Submit",
          layout: { mode: "row", justifyContent: "center", alignItems: "center" },
          width: "fill",
          height: 48,
          borderRadius: 12,
          fill: "#6366F1",
          children: [
            {
              type: "TEXT",
              text: "Sign in",
              textStyle: { fontSize: 15, fontWeight: 600 },
              fill: "#FFFFFF",
            },
          ],
        },
      ],
    },
  ],
};

const out = await flcm.render(screen);
const title = out.children[1]; // the result mirrors the spec, so narrow by type to read a TEXT word

return {
  node: out.id, // the login frame's id
  card: out.children[2].id,
  title: title.type === "TEXT" ? title.text : undefined, // "Welcome back"
};
```

### Lay out a grid

Name the columns and give the frame a width: `fr` tracks divide a fixed width. Leave the rows out and they grow to fit the children. A child spans with `gridColumn: "span 2"` and aligns in its cell with `justifySelf`/`alignSelf`.

```js
const grid = await flcm.render({
  type: "FRAME",
  name: "Grid cards",
  width: 400,
  layout: {
    mode: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "12px 16px",
    padding: 16,
  },
  children: [
    // A double-wide banner, then tiles: the row count follows from the placement.
    {
      type: "RECTANGLE",
      width: "fill",
      height: 72,
      fill: "#6366F1",
      layout: { gridColumn: "span 2" },
    },
    { type: "RECTANGLE", width: "fill", height: 56, fill: "#14B8A6" },
    {
      type: "RECTANGLE",
      width: 40,
      height: 40,
      fill: "#F59E0B",
      layout: { justifySelf: "center", alignSelf: "end" },
    },
  ],
});
return (await flcm.get(grid)).node;
```

### Move, wrap or copy what's already on the canvas

`flcm.get` reads a live subtree as a spec you edit like any object. Its ids name live nodes, so placing them moves those nodes, and mapping them selects which ones move. To copy, `clone`.

```js
const { node } = await flcm.get("card");
// Keeping ids moves the nodes you read and edits their named props.
const moved = await flcm.append("sidebar", { ...node, width: 480 });
// Ids select live nodes: this wraps all of the card's children in a new row, inside the card.
const row = await flcm.append(moved, {
  type: "FRAME",
  layout: { mode: "row", gap: 8 },
  children: (node.children ?? []).map(({ id }) => ({ id })),
});
// clone copies, carrying live state a spec can't express.
const copy = await flcm.clone(moved, "sidebar");
return { moved, row, copy };
```

### Make a component with variants

Build the component as a frame whose layers name the property that drives them, promote each size with `flcm.component`, then fold them into a set with `flcm.variants`. Defaults come from the bound layers, so only the boolean states its own.

```js
// Author a Button, then fold two sizes of it into a variant set. Each node a property drives says
// so with `componentPropertyReferences`.
const buildButton = (height) => ({
  type: "FRAME",
  name: "Button",
  height,
  layout: { mode: "row", gap: 8, padding: 12, alignItems: "center" },
  fill: "#111827",
  borderRadius: 8,
  children: [
    // A boolean property drives this dot's `visible`; hidden here, so instances start hidden.
    {
      type: "ELLIPSE",
      width: 8,
      height: 8,
      fill: "#22C55E",
      visible: false,
      componentPropertyReferences: { visible: "Show Dot" },
    },
    // A text property drives this content; its default is what the layer shows ("Save").
    {
      type: "TEXT",
      text: "Save",
      key: "label",
      fill: "#FFFFFF",
      componentPropertyReferences: { text: "Label" },
    },
    // A slot property: this frame is the hole every instance fills.
    { type: "FRAME", width: 24, height: 24, componentPropertyReferences: { slot: "Trailing" } },
  ],
});

const definitions = {
  Label: { type: "text" },
  "Show Dot": { type: "boolean" },
  Trailing: { type: "slot" },
};

const small = await flcm.component(buildButton(32), {
  name: "Button",
  description: "The primary action.",
  propertyDefinitions: definitions,
});
const large = await flcm.component(buildButton(44), {
  name: "Button",
  propertyDefinitions: definitions,
});

// Each entry says which member of the set its component IS; the axes are what an instance picks.
const set = await flcm.variants(
  [
    { component: small, variant: { Size: "Small" } },
    { component: large, variant: { Size: "Large" } },
  ],
  { name: "Button" },
);

// The set carries its members' shared properties, so Label is set beside the axis.
await flcm.render({
  type: "INSTANCE",
  componentId: set,
  componentProperties: { Size: "Large", Label: "Publish" },
});
// Each returned child carries its live identity.
return { set: set.id, label: small.children[1].id };
```

### Use a component from the file

Find the component by name and read it first: `get`'s `components` sidecar lists its property names and variant options. Pick a variant by its axes in `componentProperties`, and change a sublayer by its layer name in `overrides`, which reaches it in every variant.

```js
// A toolbar from the file's Button set. Read it first: the `components` sidecar lists its property
// names, e.g. { Size: { type: "variant", variantOptions: [...] }, Label: { type: "text" } }.
const button = await flcm.findOne({ type: "COMPONENT_SET", name: "Button" });
const { components } = await flcm.get(button);

const toolbar = {
  type: "FRAME",
  key: "toolbar",
  layout: { mode: "row", gap: 8, padding: 12 },
  children: [
    // The variant is picked by its axes, as a whole combination.
    {
      type: "INSTANCE",
      componentId: button,
      key: "save",
      componentProperties: { Size: "Large", State: "Default", Label: "Save" },
    },
    // Plus a root-level override (width) and a sublayer override by layer name, the same in every variant.
    {
      type: "INSTANCE",
      componentId: button,
      key: "cancel",
      width: 120,
      componentProperties: { Size: "Large", Label: "Cancel" },
      overrides: { Background: { fill: "#B91C1C" } },
    },
  ],
};
const out = await flcm.render(toolbar);

// Slot content goes in by the slot's name, which every variant shares, so no sublayer path is read.
const card = await flcm.findOne({ type: "COMPONENT_SET", name: "Card" });
await flcm.render({
  type: "FRAME",
  layout: { mode: "column", gap: 16 },
  top: 120,
  children: [
    {
      type: "INSTANCE",
      componentId: card,
      componentProperties: { Density: "Compact" },
      slots: { Content: [{ type: "TEXT", text: "Compact card" }] },
    },
    {
      type: "INSTANCE",
      componentId: card,
      componentProperties: { Density: "Comfortable" },
      slots: { Content: [{ type: "TEXT", text: "Comfortable card" }] },
    },
  ],
});

await flcm.clone(out.children[0], { name: "Save (copy)" }, "toolbar");
return { toolbar: out.id, definitions: Object.keys(components ?? {}) };
```

### Move the viewport, selection and other document state

The full Figma plugin API is in scope alongside `flcm`. **Author with `flcm`**, the surface that fails loud instead of rendering wrong pixels. **Drop to `figma.*`** for document operations the DSL doesn't cover, like the viewport and selection.

```js
const out = await flcm.render(screen);                     // author with flcm
const live = await figma.getNodeByIdAsync(out.id);         // drop out for document ops
figma.viewport.scrollAndZoomIntoView([live]);
return out.id;
```

Raw `figma.*` gives up every guarantee this DSL makes (fills are 0–1 assigned as a new array, a node is invisible until appended), so use it for plumbing and come back to `flcm` to author. Raw code owes two things flcm handles for you:

- **Load a text's font before setting `characters` or a font word on it:** `await figma.loadFontAsync(node.fontName)`, or each of `node.getRangeAllFontNames(0, node.characters.length)` when it mixes fonts. Load before the writes; a repeat load of a font in the same run costs nothing.
- **A mixed value reads as `figma.mixed`**, a Symbol, not a value: it breaks `JSON.stringify` and string coercion. Inspect with `flcm.get`, which reads mixed text as runs.
