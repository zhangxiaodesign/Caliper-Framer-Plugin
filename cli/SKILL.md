---
name: caliper
description: Read and edit a Framer project's Caliper design-variable library (spacing, radius, size and anchor values per breakpoint) and the layer bindings that use it, through the Caliper CLI. Use when the user asks you to inspect, audit, bind, rename, re-value or sync Caliper variables in a Framer project.
---

# Caliper CLI

Use this when you need to read or edit a Framer project's Caliper variable library without
opening the Caliper panel: what exists, what each layer is bound to, where the canvas
disagrees, and how to create, rename, re-value or delete variables safely.

It is a thin command layer over the Caliper core. The whole library (and this project's
bindings) can also be moved in and out as one plain JSON file; see **Plain JSON files** below.
Writes touch `CaliperVariables.ts`,
`CaliperBindings.ts` (pending binding entries) and the canvas px of the layers you bind.
Layer plugin data is only written by the Caliper panel. While the panel is open it subscribes
to the ledgers and merges pending entries within seconds (idle-scheduled); if the panel is
closed, it merges them the next time it opens.

## Install and run

Caliper's agent tools live in the open-source repository, not in the Framer Marketplace package:

```bash
git clone https://github.com/zhangxiaodesign/Caliper-Framer-Plugin
cd Caliper-Framer-Plugin
npm ci
node cli/caliper.ts status --project <projectId>
```

The CLI runs TypeScript directly, so it needs **Node.js 24 or newer** and no build step. Every
example below writes `caliper <command>`; run it as `node <repo>/cli/caliper.ts <command>`.
`npm ci` is required: the CLI shares Caliper's core code with the panel.

Update by pulling the repository. The plugin and the CLI share the same storage format; the
`CaliperVariables.ts` file in the project says which Caliper wrote it.

## Framer connection

Framer has retired its own Agent CLI. Caliper's CLI talks to Framer through the official
Framer MCP server. Use only the project ID the user gave you; if you were not given one, ask.
Never enumerate or open other Framer projects. Stop if sign-in is required: the user signs in
first, then you retry. Do not look for stored credentials.

For read-only checks outside the CLI, use `api.files.read(path).then(file => file.source)` for
`CaliperVariables.ts`, `CaliperBindings.ts` and `CaliperControls.ts` when present. Parse the
sources as data with Caliper's existing parsers. Never execute project file contents. For
component instances, match the keys returned by `api.controls.components` to serialized
instance attributes. Control keys carry a `$control__` prefix. Missing overrides do not imply
zero.

The top of `CaliperVariables.ts` carries a short note for agents (what the file is, that layer
bindings live in layer plugin data, and that writes go through this CLI). Keep that note: the
file is rewritten by Caliper and the note is regenerated with it.

## Command reference

The commands below document Caliper's command semantics and JSON contracts.
The transport in `lib/framer.ts` talks to Framer through the official remote MCP
server: it spawns the pinned local `mcp-remote` installed by `npm ci` against
`https://mcp.framer.com/mcp` (stdio JSON-RPC, no `npx` download at runtime)
and reuses the account's existing OAuth cache (`~/.mcp-auth`). The CLI never reads,
stores or attempts interactive sign-in; if the connection requires login it stops
and reports it — the user signs in first, then retries.

On the first write to main or a shared branch, MCP creates a branch automatically; the CLI
prints a `branchChange` warning to stderr, so check which branch a write landed on before
merging anything back.

Note: code-file version history is not available through Framer MCP, so
`library versions` / `library restore` report that they cannot read versions
instead of inventing them. See **Undo versus library restore** below for the alternatives.

All output is JSON on stdout. Failures keep the shape
`{ ok: false, code, message, hint? }` and exit non-zero.

## Read commands

```bash
caliper status --project <projectId>
caliper variables list --project <projectId>
caliper variables usage [--id <id>] --project <projectId>
caliper bindings get <nodeId> --project <projectId>
caliper audit --project <projectId>
caliper check <nodeId> [<nodeId> ...] [--offpage-snapshot <file>] --project <projectId>
caliper scan --page <path> [--out <plan.json>] [--include-near] [--all-layers] --project <projectId>
caliper export [--out <file>] [--no-bindings] --project <projectId>
```

`variables usage` answers "what is this variable for": which layers, properties and
breakpoints use it, and which variables reference it. Use it before renaming or deleting.
`indexComplete: false` means the binding index is partial — ask the human to open Caliper and
run **Sync site** once before trusting usage or audit.

### Spec check

`check` runs the same spec rules as the panel's audit on the layers you name: for padding, gap
and borderRadius it reads every breakpoint copy, maps each copy's breakpoint to the logical
breakpoint, and reports one item per component (or one item for all four components when they
share the same value at every breakpoint). It is **read-only** — it never writes the library or
the canvas.

Each item has `signature` (breakpoint name → px), `status`, `recommendation`, `missedChange`
and `bindCommands`:

- `status: "exact"` / `"near"`: an existing variable matches every breakpoint. `recommendation`
  carries `{ variableId, name, kind, maxDelta }`; `near` means every breakpoint is within 2px
  but not all equal. `bindCommands` are copy-ready `caliper bind …` dry-run commands (no
  `--apply`; add it yourself once you have read the dry run). When all four radius corners share
  the same signature the command uses the whole form `borderRadius`; padding and gap get one
  command per component.
- `status: "none"`: no variable is close enough. Nothing is recommended.
- `status: "bound"`: the component is already bound to a Caliper variable (`boundVariable`
  names it, read exactly like `bindings get`), so it is not recommended again.
- `status: "framer-variable"`: the property is bound to one of Framer's own variables; nothing
  is recommended and `bind` would refuse it too.
- `status: "not-px"`: a component does not read as pixels at some breakpoint (a `%` radius,
  `auto`, an empty value), so no recommendation is made.

`missedChange` is the padding / gap hint from the same rules as the panel: a breakpoint narrower
than the primary one has the same value, so the component may have been left unchanged. Wider
breakpoints that match are not reported. Components that are 0 at every breakpoint are skipped
the same way the audit skips them.

`signature` keys are breakpoint names; `*` means a copy with no breakpoint ancestor (component
variants, read like `bind` does). The top-level `summary` counts items by `exact`, `near`,
`none`, `bound`, `framerVariable`, `notPx` and `missedChange`. Without `CaliperBindings.ts`
the command still recommends, but `indexPresent: false` and a note say that already-bound
components could not be detected.

Layers inside components, page templates and other pages need `--offpage-snapshot` exactly like
`bind`; without it the command fails with the same `NODE_OFF_PAGE` error and hint.

### Page scan

`scan` runs the same spec rules over **every logical layer of one page** and turns the
recommendations into a `plan.json` draft that `caliper apply --plan` can run. It is
**read-only**: one read-only program collects the library, the binding index and every
`FrameNode` under the page's breakpoint roots (the breakpoint roots themselves are not layers),
nothing is written to the library, the ledger or the canvas.

The page is matched by `path` (whitespace around both sides is ignored). When there is no such
page the command fails with `PAGE_NOT_FOUND` and lists the available paths.

Breakpoint copies are grouped into logical layers by `originalId || id`, exactly like the panel
pairs them: the main copy (`!isReplica && originalId == null`) is the layer's `node`, its
replicas are `copies`. Every group then goes through `check`'s machinery, so each layer carries
the same `items` (`status`, `recommendation`, `missedChange`, `bindCommands`) and
`stickySingleColumn` hints as `caliper check`.

Output highlights:

- `scannedNodes` / `scannedLayers`: how many copies the page has and how many logical layers
  they form. `summary` always counts **all** layers of the page.
- `layers`: by default only layers with something to act on (an `exact` / `near` / `none` /
  `framer-variable` item, a `missedChange` or a sticky hint), so a lightweight model can read
  the result without wading through settled layers. `--all-layers` keeps every layer.
- `draftPlan.operations`: one `{ op: "bind", node, target, variable }` per recommended item
  (`exact` only; `--include-near` also takes `near`), deduplicated by `(node, target)`. `target`
  uses the same spelling as `bindCommands`: the whole `borderRadius` when all four corners share
  one signature, otherwise one component each (`padding.top`, `gap.vertical`, `anchor.top`).
  The draft is meant for a lightweight model to review and edit before applying.
- `--out <file>` writes `JSON.stringify(draftPlan, null, 2)` plus a trailing newline and reports
  the path as `planFile`. An empty page still writes `{ "operations": [] }`; an empty plan is
  rejected by `caliper apply` on purpose, and a note says so.

Feed the draft to `caliper apply --plan <file> --project <projectId>` (dry run first, `--apply`
only after reading it) — same all-or-nothing batch, same undo.

## Write commands

**Every write command is a dry run by default.** It prints the exact changes and writes
nothing. Add `--apply` only after reviewing the dry run.

```bash
caliper variables create [--name <name>] --category <spacing|radius|layout|position|sticky|size> \
  --value <value> [--bp <breakpoint>=<value> ...] [--apply] --project <projectId>

caliper variables set <id> --value <value> [--bp <breakpoint>=<value> ...] [--apply] --project <projectId>
caliper variables rename <id> <newName> [--apply] --project <projectId>
caliper variables rename-group <from> <to> [--category <category>] [--apply] --project <projectId>
caliper variables delete <id> [--force] [--apply] --project <projectId>

caliper scale set --base <number> [--apply] --project <projectId>
caliper scale off [--apply] --project <projectId>
caliper scale convert --to refs|numbers [--apply] --project <projectId>
caliper scale suggest --project <projectId>

caliper apply <plan.json> [--apply] --project <projectId>
caliper undo <batchId> [--apply] --project <projectId>

caliper bind <nodeId> <property.slot> <variableId> [--apply] --project <projectId>
caliper unbind <nodeId> <property.slot> [--apply] --project <projectId>
caliper preset apply <nodeId> <presetId> [--apply] --project <projectId>
caliper sync [--var <variableId> ...] [--apply] --project <projectId>
caliper import <file> [--strategy merge|replace] [--sync] [--apply] --project <projectId>
```

`scale suggest` is read-only: when the library has no scale rule yet, it recommends the largest
base (8, 6, 5, 4, 3 or 2) that divides at least 80% of the plain pixel values already stored in
`spacing` / `radius` variables. It never sets the rule or converts values — run `scale set`
yourself if you want it, or keep plain numbers. A library that already has a rule gets the
current base back instead of a suggestion, and `--apply` is rejected.

`variables rename-group` rewrites one whole name prefix — every variable whose name starts with
`<from>.` becomes `<to>.…` — in a single batch, so one `undo` puts every name back. Bindings keep
working (they are stored by variable id), so no `sync` is needed. It refuses the whole batch if
`<to>` is empty / has a space or dot / is too long, if the group has no variables, or if a new name
would collide with a name outside the group; the error lists the colliding names.

`sync` writes every bound layer's canvas value from the library, without changing the library
or the ledger. It is what you want after changing variable values (add `--sync` to
`variables set` / `variables create` / `scale …` to do both in one batch, one batch id, one
`undo`). Layers that are not in `CaliperBindings.ts` are invisible to it — the output says so
in `notes`; that is not an error.

`preset apply` binds every variable component of a preset on every breakpoint copy of the
layer, as one batch. If the preset contains a literal value, an unknown property, or a missing
variable, nothing is written and the error names the component.

A property that is bound to one of **Framer's own variables** is reported as `framer-variable`
(dry runs list it) and is never overwritten.

`property.slot` is one of `padding.top|right|bottom|left`,
`gap.vertical|horizontal`, `borderRadius.topLeft|topRight|bottomRight|bottomLeft`,
`sticky.top`, `grid.columns|columnWidth|columnMinWidth|rowHeight`, or
`size.width|height|maxWidth|minWidth|maxHeight|minHeight`. For radius only, `borderRadius`
(or `radius`) without a component binds all four corners as one value — see **Radius** below.
There is no `all` slot for any other property: bind the components explicitly.

### Component instance controls

On a `ComponentInstanceNode`, `control.<key>` binds one of the instance's public controls
(`key` comes from the node's `typedControls`). The whole logical group is handled like a layer:
the main instance and its breakpoint copies all get a pending binding, and each copy is resolved
at its own breakpoint.

This first batch writes only **number** and **padding** controls — the two kinds verified in the
test project (`B_4UPsru0` = number, `YyuwtPdKq` = padding). Other control types (`gap`,
`borderRadius`, `enum`, …) are refused with `CONTROL_TYPE_UNSUPPORTED`; they are not guessed.
`padding` writes the uniform single value (`"64px"`), `number` writes a plain number. A variable
must be `spacing` for padding controls and one of `spacing` / `layout` / `radius` / `position`
for number controls; a non-pixel value is skipped and named.

```bash
caliper bind <instanceId> control.B_4UPsru0 <variableId> --apply --project <projectId>
caliper unbind <instanceId> control.B_4UPsru0 --apply --project <projectId>
```

Controls live in a separate node plugin-data key (`caliper.controls`), so an older Caliper build
that rewrites `caliper.bindings` does not drop them; the panel merges pending control entries the
next time it opens. `sync`, `undo` and the batch history understand `property: "control"` with the
control key in `slot`. Framer's public API cannot delete an explicit control override on a
breakpoint copy: when a copy would inherit the same value as the main layer it is left alone, and
an undo restores the value but reports that the copy now keeps an explicit override.

### Sticky

`sticky.top` binds the layer’s sticky top offset to a `sticky` variable. Each breakpoint copy
gets its own value: a number turns that copy into `position: sticky` with `top: "<n>px"`;
`off` turns it back into `position: relative` and leaves `top` untouched. A reference
(scale step or another variable) is resolved to a number first, exactly like other properties.

Sticky only works on layers that are in the flow. Binding it to a layer whose position is
`absolute` or `fixed` is refused and named in `skipped`; `relative` and `sticky` are accepted.
It also does nothing if an ancestor clips scrolling (`overflow` is `hidden` or `auto`) — the
panel shows a warning for that; the CLI does not change anyone’s overflow.

`check` also flags a copy whose parent is a vertical stack (or a one-column grid) with two or
more children: in that single-column layout sticky can cover the content below. The hit is
listed under `stickySingleColumn` with a copy-ready `caliper variables set <id> --bp
<breakpoint>=off` command. It only suggests — the switch stays with the variable, so the human
can keep sticky on purpose. When the parent layout cannot be read (off-page snapshots carry no
parent information) the layer is marked `stickyParentUnknown` and nothing is reported.

The variable’s category must be `sticky`; a spacing / radius variable cannot be bound to it,
and a sticky variable cannot be bound to padding, gap or radius. `bindings get` reports the
canvas value as `{"top": <px>}` when the copy is sticky and `{"top": null}` when it is off.
`preset apply`, `sync` and the off-page MCP programs all understand the property: the MCP
program writes `position` and `positionStickyTop`.

### Grid

`grid.columns`, `grid.columnWidth`, `grid.columnMinWidth` and `grid.rowHeight` bind a grid
layer’s column count, column width, minimum column width and row height to a `layout` variable.
Each is an independent native number field (`gridColumnCount`, `gridColumnWidth`,
`gridColumnMinWidth`, `gridRowHeight`); the values are plain numbers, not `px` strings, and
the binding never changes `gridColumnWidthType` or `gridRowHeightType`.

Only layers whose layout is `grid` accept these components; a stack layer is skipped and named.
Column counts must be positive whole numbers: a breakpoint whose value is a fraction, zero or
negative is skipped and named, and the run reports `grid.countInvalid` with that breakpoint list
(`grid.countInvalid` is the panel’s message key). A canvas value of `auto-fill` is read as “not a
number”, so the write is refused and the copy is named rather than overwritten.

The panel shows a component only while it is effective — columns always; column width when
`gridColumnWidthType` is `fixed`; minimum column width when it is `minmax`; row height when
`gridRowHeightType` is `fixed`. The CLI does not restrict what you may bind, but a dry run adds
a `notes` entry when a bound component is currently ineffective.

The variable’s category must be `layout`; a spacing / radius / sticky variable cannot be bound
to grid, and a layout variable cannot be bound to padding or gap. Auto-naming uses the component
prefix: `grid.cols.3-2-1`, `grid.width.320-240`, `grid.min-width.240-200`,
`grid.row-height.48-40` (breakpoints widest first, only explicitly written ones). Grid writes are
ordered main layer first and copies after, and a copy accepts either the dry-run value or the value
this batch just wrote to the main layer (inheritance), exactly like sticky. `unbind`, `sync`,
`bindings get`, `preset apply` and the off-page MCP programs all understand the four components.

`bind` binds **every breakpoint copy of the same logical layer at once** (the same pairing the
panel uses) and writes each copy's canvas value from that copy's own breakpoint. Breakpoint
copies are written before the main layer, so writing the main layer does not change copies that
already got their own value. A copy whose breakpoint resolves to "off", a missing value or an
invalid reference is skipped and listed — its canvas value is left alone. `unbind` removes the
binding on every copy and does not roll back the canvas value (the layer keeps its current look).

**Layers inside a component definition or a page template cannot be addressed by Framer's
Server API from the open canvas.** `getNode` returns nothing for them, so `bind` / `unbind` /
`sync` fail with `NODE_OFF_PAGE` and name the layer. Open that component or page template in
Framer first (it becomes the canvas), and the same commands work. Otherwise use the MCP route
below: it reaches the same layers through Framer's MCP `api.tree`.
Across breakpoints of the open canvas the CLI works exactly like on a page.

The variable's category must match the property (`spacing` for padding / gap, `radius` for
borderRadius, `sticky` for sticky, `layout` for grid, `size` for size), the same filter the
panel's picker uses; otherwise the command fails with `CATEGORY_MISMATCH` before touching
anything.

Bindings written by the CLI are **pending** entries in `CaliperBindings.ts`. They reduce the
canvas immediately and read back correctly in `bindings get` / `variables usage` (marked
`pending: true`), but the layer plugin data is updated by the panel. With the panel open the
merge happens automatically within seconds; if it is closed, ask the human to open it once and
the status bar reports how many were applied. Run **Sync** if you also want the rest of the
site re-resolved.

**Copies made while the panel is closed are invisible to the CLI.** A layer the human
duplicated after the panel last ran is not in `CaliperBindings.ts`, so `bindings get` will not
show it. Ask the human to open the panel (it adds such layers back to the index), or run
**Sync site** before relying on counts.

Value forms: `24` (positive number), `50%` (a `size` value, or a `radius` value written as the
whole four-corner radius), `2fr` / `100vh` (`size` category only), `fit` / `fill`
(`size` category only), `scale:6` (scale reference), `var:<id>`
(reference another variable), `= <expression>` (linear maths over variables and the scale, for
example `"=spacing.md*2"`, `"=header.height + spacing.sm"`, `"=scale:6 + 2"`, `"=gutter / 2"`;
stored as structure, not text, so it re-resolves when a referenced variable or the scale base
changes), `off` (sticky and size categories only; for size it means "no
limit"), `inherit` (remove this breakpoint's value so it inherits again — `--bp` only).

Expressions are linear only: no two references multiplied together, no brackets, no functions.
Terms are numbers, a variable name, `var:<id>`, or `scale:<n>`, optionally followed by `* k`,
`× k` or `/ k`. Names with spaces must be written as `var:<id>`.

`--value` sets the "all breakpoints" value (`*`). `--bp` accepts a breakpoint id, its name,
or `*`. Only the breakpoints you name are changed.

### Radius

`borderRadius.topLeft`, `.topRight`, `.bottomRight` and `.bottomLeft` bind single corners to a
`radius` variable. `borderRadius` (also accepted as `radius`) binds all four corners as one
value — that is the form to use for pill and circle buttons.

Framer's radius type is `"<n>%" | "<n>px" | "<n>px <n>px <n>px <n>px" | null`, so a **percentage
can only be written as the whole radius**: there is no per-corner percentage. A `radius`
variable may therefore store a percentage (for example `variables create --category radius
--value 50%`), but `bind` and `sync` decide per breakpoint from all four corners:

- all four resolve to pixels → the four corner values are written as before;
- all four resolve to the same percentage → the whole radius is written as `"50%"` (reading it
  back gives 50% on every corner);
- a percentage mixed with any other corner (a different percentage, or pixels) → nothing is
  written at that breakpoint and it is named in `notes` and `skipped`
  (`radius.percentNeedsAllCorners` is the panel's message key). Binding a single corner to a
  percentage variable is the usual way to hit this: bind all four corners instead.

A percentage never takes part in scale conversion or drift detection: `scale convert` leaves it
unchanged as `not-px`, and a canvas value that cannot be read as pixels is not reported as
modified. Auto-naming keeps the unit, exactly like size: `radius.50%-12`.

### Size

`size.width`, `size.height`, `size.maxWidth`, `size.minWidth`, `size.maxHeight` and
`size.minHeight` bind the six native size fields of a frame to a `size` variable. Values may
carry a unit: a plain number or `<n>px` is pixels; `50%`, `2fr` (width / height only) and
`100vh` (height, max height and min height only) are written as given. `fit` writes
`fit-content`; `fill` writes `1fr` when the parent is a Stack and `100%` otherwise. `off` is
only meaningful for max / min width and height: it writes “no limit” (null).

A value the property cannot take — `2fr` on `maxWidth`, `off` on `width`, `100vh` on `width` —
is skipped at that breakpoint and named in the dry-run `notes`; the panel says
`size.invalidForProperty`. Such a value is still legal for the `size` category, so it is
accepted when the variable is written; it is `bind` and `sync` that skip and name that
breakpoint instead of failing the write. `off` is written as null only on the main layer.
On a breakpoint copy, patching null deletes the copy’s override and makes it inherit the main
layer, which is
not “no limit”; if the main layer has a value there, that breakpoint is skipped and named
(`size.cannotTurnOffOnCopy`). The off-page MCP programs cannot express “no limit” on a copy at
all and report it as an error instead of writing null.

Size writes are ordered main layer first and copies after (like sticky and grid), and each
copy is written explicitly so it keeps its own value. Auto-naming keeps the unit and uses the
component prefix: `size.width.800-640`, `size.max-width.800-640-100%`,
`size.min-height.200-100vh`. Scale rules never touch unit values: `scale convert` leaves them
unchanged and lists each one as `not-px`.

### Anchor

`anchor.top`, `anchor.right`, `anchor.bottom` and `anchor.left` bind the four pins of an
absolutely or fixed positioned layer to a `position` variable. Each pin is an independent
native field (`top`, `right`, `bottom`, `left`) and takes pixels only: a number, a scale step,
another variable or an expression that resolves to pixels. Percentages, `fit`, `fill` and
`off` are not valid anchor values; such a breakpoint is skipped and named.

Anchors only work on layers whose position is `absolute` or `fixed`. A `relative` or
`sticky` layer is refused and named in `skipped`; the panel greys the section out and says
`anchor.notPositioned`. If a layer is changed to flow position after a binding exists, `sync`
skips it, names it, and leaves both the pin and `position` untouched.

Writes never use null. Unbinding removes the binding only and leaves the pin on the canvas as it
is. Main layer is written first and each copy after, so a copy can see the inherited value and
establish its own override. Auto-naming uses the component prefix:
`anchor.top.24-16-12`, `anchor.left.24`. `bindings get`, `sync`, `preset apply` and the
off-page MCP programs all understand the four components; the MCP program uses the same field
names as the plugin interface (`top`, `right`, `bottom`, `left`), which has not been verified
against a live MCP session on this machine.

### Automatic names

Without `--name` the CLI names the variable `<category>.<values>`, for example
`spacing.24-20-16`, or `space.6` when the values are scale references. While the name still
equals that automatic form it follows later value changes; once a human or agent renames it,
it stays. Name collisions keep the old name and are reported in `notes` — not an error.

Do **not** rely on automatic names for a real design system. Prefer purpose-based names:
`space.section`, `space.card`, `radius.card`, `layout.gutter`. Read `variables usage` first
and name the variable for where it is used.

### Batches

One command is one batch. `apply <plan.json>` runs several operations as one batch:

```json
{
  "operations": [
    { "op": "variables.rename", "id": "v_abc123", "name": "space.section" },
    { "op": "variables.rename", "id": "v_def456", "name": "space.card" },
    { "op": "variables.set", "id": "v_abc123", "values": { "Tablet": "16", "Phone": "inherit" } }
  ]
}
```

Supported ops: `variables.create`, `variables.set`, `variables.rename`, `variables.delete`
(`force: true` allowed), `scale.set`, `scale.off`, `scale.convert`, `bind`
(`{ "op": "bind", "node": "<nodeId>", "target": "gap.vertical", "variable": "<variableId>" }`),
`unbind` (`{ "op": "unbind", "node": "<nodeId>", "target": "gap.vertical" }`) and `sync`
(`{ "op": "sync", "vars": ["<variableId>"] }`, `vars` optional; sync runs after the other ops).
`value`, `breakpoints` and `values` are equivalent ways to give values.

**A batch is all-or-nothing.** Every operation is computed in memory first. If step N fails
(missing id, invalid value, delete protection) nothing is written and the error names step N.

### Safety

- The script reads `CaliperVariables.ts`, compares it with the dry-run content, then writes,
  all in one exec. If anything changed in between it reports `CONFLICT`, lists what the other
  party changed, and writes nothing. Re-run the command; there is no automatic merge.
- After writing it reads back and only reports success when the bytes match. A lost
  connection is never retried blindly: the CLI reads back first. If the content is already
  the expected one it reports success (`recovered: true`); otherwise it reports
  `UNKNOWN_WRITE_STATE` with the batch id.
- Every `--apply` saves the previous values to the project file `CaliperHistory.ts`
  (last 50 batches or 300 KB, oldest dropped) **before** writing.
  `caliper undo <batchId>` (dry run first, then `--apply`) restores only the variables that
  batch changed, and only while they still have that batch's values. Variables changed
  afterwards are listed as skipped. Undo is itself a batch, so it can be undone too.
  Binding changes are restored too: pending entries from that batch are removed (or the
  entry they replaced is put back), and the canvas values are written back only where they
  still equal what the batch produced. This works after the panel has merged the batch as
  well: the entry is already in the layer by then, so the CLI writes the reverse pending
  entry (the binding from before the batch) and the panel merges it back; the canvas is
  restored whether or not the binding had been merged. Only a component that someone else —
  a person or a later batch — changed after this batch is reported as a conflict, and it is
  never overwritten.
- Deleting a variable that is still bound to layers or referenced by other variables is
  refused and lists where it is used. `--force` deletes anyway and names the now-dangling
  uses.
- A corrupt or newer-schema `CaliperVariables.ts` is never overwritten; the command fails
  with `LIBRARY_UNREADABLE`.

### Undo versus library restore

Use `caliper undo <batchId>` for a batch Caliper itself wrote in the recent past. The history
file keeps the last 50 batches (or 300 KB); older batches are dropped, and a batch cannot help
when the library was broken by hand or by another tool in between.

For anything outside that window:

- Run `caliper export --out <file>` **before** any risky or large write. The export is a plain
  JSON file that `caliper import` (and the panel's Import JSON) can put back.
- Framer keeps its own version history of the code file `CaliperVariables.ts`. That history is
  only reachable in the Framer editor (open the file, then its version history); it is not
  available over MCP.
- `caliper library versions` and `caliper library restore <versionId>` exist for transports that
  can read Framer's version history. Over the MCP transport they fail with a clear "cannot read
  versions" report and change nothing. Do not retry them, and do not invent version ids.

### Canvas

`bind` / `unbind` / `preset apply` write the canvas for the layers they name (each copy gets its
own breakpoint's value; conflicts — a value changed after the dry run — are skipped and listed).
`sync` writes the canvas from the library without touching the library or the ledger. Adding
`--sync` to a variable write does both in one batch. Variable changes without `--sync` still
include a `canvasHint`; run `caliper sync` afterwards when an agent, not the panel, should push
the values. Layer bindings keep working across renames because they reference variable ids.

## Plain JSON files

`export` writes the same file the panel's **Import / Export JSON** uses: breakpoints,
variables and presets, plus this project's layer bindings. It is read-only.

```bash
caliper export [--out <file>] [--no-bindings] --project <projectId>
```

Without `--out` the file itself is printed to stdout. `--no-bindings` leaves the binding
section out, so the file carries only the library. The `projectId` in the file is Framer's
project-info id (`getProjectInfo().id`), **not** the id in the project URL; the CLI also
records the URL id as `projectUrlId`, which is only a hint (it is recognised when importing
files written before this change, but never used to write the field).

`import` reads such a file. The library is always restored; **bindings are restored only
into the project the file was exported from.** Into another project (or a file with no
`projectId`) the bindings are skipped and listed with that reason, so only the library comes
across.

```bash
caliper import <file> [--strategy merge|replace] [--sync] [--apply] --project <projectId>
```

`--strategy` defaults to `merge`: the same id overwrites, and variables only this project
has stay. `replace` swaps the whole library and lists what it removes. A dry run lists added,
updated and removed variables, then bindings as added, changed, unchanged or skipped with the
reason. `--apply` writes the library and the pending binding entries as one batch with one
batch id; add `--sync` to write the canvas in the same batch. A malformed binding entry is
skipped and counted; the file is rejected whole only when the library itself cannot be read.
`undo` restores the library and the pending entries together.

## Layers inside components, templates and other pages

Framer's Server API cannot address these layers, but the Framer MCP can: its `exec` program has
`api.tree`, which reads and writes them directly. The CLI cannot open an MCP connection (that
needs OAuth), so it generates a JavaScript program for the MCP and keeps all the Caliper
calculation on its own side. The MCP program only reads and writes.

Run this flow with an agent that has the Framer MCP connected:

1. **Read a snapshot.** The node id is the layer's id, or any one of its copies:

   ```bash
   caliper offpage snapshot <nodeId> [<nodeId> ...] --project <projectId>
   ```

   The output has `mcpProgram` (a string) and one line of instructions. The program finds the
   owning component / template / page, every variant or breakpoint, and the main one, works out
   each copy's compound id, and reads the current `padding`, `gap` and `borderRadius`.

2. **Run it in the Framer MCP.** Paste `mcpProgram` into an MCP `exec` call. It returns
   `{ format: "caliper-offpage-snapshot", version: 1, nodes: [...] }`. Save the whole MCP result
   object, or just its `output.result`, as a JSON file.

3. **Bind, unbind, preset-apply or sync with the snapshot.** Every command that can hit
   `NODE_OFF_PAGE` accepts `--offpage-snapshot <file>`:

   ```bash
   caliper bind <nodeId> <property.slot> <variableId> --offpage-snapshot snapshot.json --project <projectId>
   caliper sync --offpage-snapshot snapshot.json --project <projectId>
   caliper variables set <id> --value 24 --sync --offpage-snapshot snapshot.json --apply --project <projectId>
   ```

   A dry run lists each copy, the value it will get, and the layers it leaves alone
   (`framer-variable`, unchanged). The calculation is the same code the page path uses. With
   `--apply` the CLI writes the pending entries in `CaliperBindings.ts` and the batch history,
   but does **not** touch the canvas: it prints `mcpProgram` instead. Page layers in the same
   batch are written immediately, with the same batch id.

4. **Run the write program.** Paste `mcpProgram` into the MCP. It compares each copy's current
   value with the dry-run value, writes only when they match, writes replica copies before the
   main variant, reads every value back, and never writes `null`. It returns
   `{ format: "caliper-offpage-result", version: 1, batchId, items: [...] }` with one status per
   item: `written`, `unchanged`, `conflict`, `framer-variable`, `missing` or `error`.

5. **Confirm.** Save the returned object and run:

   ```bash
   caliper offpage confirm <result-file> --project <projectId>
   ```

   The statuses are recorded in that batch's history entry and summarised (written, unchanged,
   conflict, and the item ids in each non-written class). Conflicts are **not** retried: take a
   new snapshot and run the command again. If the program aborts part-way, the items it did not
   reach are simply absent from the result.

`caliper undo <batchId>` prints a reverse `mcpProgram` for the off-page items of that batch
(expected value is what the batch wrote, target is the value from the snapshot) and writes the
page part as usual. It works for batches that were never confirmed: a copy that still holds the
written value is restored, one that already holds the original value is `unchanged`, anything
else is a `conflict`.

Component variants have no breakpoint ancestor, so the panel reads their breakpoint as none and
resolves the `*` value; the CLI does the same. Template and page breakpoints keep their physical
name and resolve through the normal breakpoint table. Variant names that do not match a Caliper
breakpoint therefore use `*` — that is the panel's behaviour, not a guess.

## Errors

Common codes: `USAGE`, `SESSION_NOT_FOUND`, `EXEC_FAILED`, `BAD_EXEC_OUTPUT`,
`INDEX_MISSING`, `NODE_NOT_FOUND`, `INVALID_VALUE`, `VARIABLE_NOT_FOUND`,
`BREAKPOINT_NOT_FOUND`, `CATEGORY_NOT_FOUND`, `CATEGORY_MISMATCH`, `LIBRARY_UNREADABLE`,
`DELETE_IN_USE`, `PLAN_INVALID`, `CONFLICT`, `PERMISSION`, `UNKNOWN_WRITE_STATE`,
`HISTORY_NOT_FOUND`, `HISTORY_INVALID`, `SNAPSHOT_INVALID`, `VERSION_NOT_FOUND`,
`RESTORE_NEEDS_FORCE`.

## Scope

This phase writes the variable library, pending binding entries and the canvas values of the
layers you bind or sync, plus preset apply. Background running and the small always-on window
are later phases. Do not script around the CLI to write node plugin data — the panel owns that.

`NODE_OFF_PAGE` is a platform limit, not a bug: Framer's Server API cannot address layers inside
component definitions or page templates from the open canvas. Use the `--offpage-snapshot` route
above; it goes through the Framer MCP instead.
