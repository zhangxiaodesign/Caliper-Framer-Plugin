# Caliper

Caliper is a [Framer](https://www.framer.com) plugin and agent CLI for managing **design variables** — spacing, radius, size, sticky, grid, and anchor values — and binding them to layers and component instance controls. You define a named variable once (for example `spacing.page` or `radius.card`, as a pixel value, scale step, or formula like `= (header.height - spacing.sm * 2) / 2`) and bind individual slots on any layer to it. A variable can hold a different value per breakpoint, and every binding is stored on the layer itself, so the design stays portable and the variables remain the single source of truth.

<!-- Screenshots / GIF: add product captures here. -->

## Install

Caliper is a Framer plugin, so it runs inside Framer rather than as a standalone app. Open [Caliper on the Framer Marketplace](https://www.framer.com/marketplace/plugins/caliper/) to install it. To run your own build, follow **Development** below.

`npm run pack` produces `Caliper.zip`, the package Framer expects when a plugin is submitted to the Marketplace:

```bash
npm install
npm run pack
```

## Agent CLI

External AI agents can inspect, audit, edit, bind, and sync a Framer project's Caliper library through the CLI in `cli/`:

```bash
git clone https://github.com/zhangxiaodesign/Caliper-Framer-Plugin
cd Caliper-Framer-Plugin
npm ci
node cli/caliper.ts status --project <projectId>
```

- Requires **Node.js 24 or newer** (runs TypeScript directly, no build step).
- Read [`cli/SKILL.md`](cli/SKILL.md) first: it documents all commands, JSON contracts, dry-run/apply safety rules, and how the CLI connects to Framer through the official Framer MCP (`mcp-remote`).
- In the Caliper plugin, **Settings → Agent access** provides a one-click prompt you can paste into your agent so it clones this repository and reads `cli/SKILL.md` automatically.

## Usage

1. Open **Library** and create spacing, radius, layout, size, or anchor variables. Set a shared value, per-breakpoint values, scale steps, or formulas.
2. Select one or more layers, open **Layer**, and bind their slots (or component instance numeric controls) to a variable.
3. Enable auto-sync for the current page, or run **Sync site** to update bound layers across the project.
4. Optionally save a group of bindings as a preset. **Settings** also provides JSON import/export (with one-click rollback) and the Agent setup prompt.

Bindings are stored on the layers, so renaming or moving a layer does not detach them.

## Development

Use Node.js `^20.19.0 || >=22.12.0` for building the plugin (`>=24` to run the TypeScript CLI directly).

```bash
npm ci
npm run dev
```

`npm run dev` starts a Vite dev server. In Framer, open a project, add a **development plugin** and point it at `https://localhost:5173`. Changes to the source are picked up by the dev server.

Other scripts:

```bash
npm run build        # production build
npm test             # deterministic test suite
npm run lint         # ESLint
npx tsc --noEmit     # type check
npm run pack         # bundle a distributable Caliper.zip
```

The `diagnostics` tab, probe panel and **Show diagnostic counts in reports (for bug reports)** toggle in Settings are development-only. They are gated behind `import.meta.env.DEV`, so they exist only while running `npm run dev` and are stripped from a production build.

## Project structure

- `src/App.tsx` — plugin UI shell and main entry point.
- `src/core/` — pure domain logic: variables, expressions, scale, breakpoints, bindings, component controls, presets, coverage, slot/box maths.
- `src/services/` — canvas audit, coverage, and targeted sync services built on top of the core.
- `src/storage/` — persistence: document serialisation, validation, portable import/export, and the write controller.
- `src/adapters/` — the Framer adapter; the only place that talks to the Framer plugin API.
- `src/ui/` — React components, the i18n dictionary (5 languages), agent setup prompt, and hooks.
- `cli/` — Agent CLI (`cli/caliper.ts`), Framer MCP transport, and agent skill (`cli/SKILL.md`).
- `src/*.test.ts` — deterministic structural and behavioural gates.
- `public/icon.svg` — the plugin icon referenced by `framer.json`.
- `assets/brand/` — logo sources (not part of the build).

## Data model

- **Variables** live in the Framer project as a code file (`CaliperVariables.ts`). Each `DesignVariable` has a `values` map from logical breakpoint id to a pixel value, unit value, scale step, variable reference, or formula expression.
- **The reserved key `"*"`** (`ANY_BREAKPOINT`) means “the same value on every breakpoint”. Static and responsive variables therefore share one shape and one lookup path.
- **Lookup order** for a variable on a given breakpoint: exact breakpoint id → walk step by step towards the primary breakpoint → primary breakpoint → `"*"` → `null`.
- **Bindings** are stored on the layer, not in a central table: the node plugin data key `caliper.bindings` (and `caliper.controls` for component instance controls) holds the slot-to-variable bindings, and `caliper.preset` records which preset (if any) the layer uses. `CaliperBindings.ts` is a derived index and pending-merge ledger for agent writes.

## Tests

The suite contains 1,550 deterministic gates covering both the plugin and the CLI, running on Node's built-in test runner:

```bash
npm test
```

## Contributing

Use Node.js `>=24` (or `^20.19.0 || >=22.12.0` for plugin-only work) and install the locked dependencies with `npm ci`. Keep changes focused, include regression tests for behaviour changes, and do not commit `dist/`, `node_modules/` or packed plugins.

Run all four required checks before opening a pull request:

```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```

A change is ready for review only when lint, type checking, all tests and the production build pass.

## License

This repository's source code is released under the [MIT + No Capture License (MITNC-1.1)](LICENSE) (`LicenseRef-MITNC-1.1`) © 2026 Elliot Zhang. All non-excluded parties may freely use, modify, and distribute the source code; see [LICENSE](LICENSE) for full terms. (Note: MITNC-1.1 is a source-available licence, not an OSI-approved open-source licence.)

The version distributed through the Framer Marketplace is subject to Framer's [Community Terms](https://www.framer.com/legal/community-terms/); the source code in this repository is licensed under MITNC-1.1.

**The Caliper name and logo are not covered by the source licence.** If you publish a fork, credit this project as the source with a link back to this repository, and give your fork a different name and icon.

The interface icons are derived from Google's [Material Icons](https://github.com/google/material-design-icons) ([Apache License 2.0](LICENSES/Apache-2.0.txt)); some have been resized or re-coloured. Social logos in the Settings panel belong to their respective owners. See [NOTICE](NOTICE) for details, including the external `@framer/plugin` dependency's licence status.

## Brand assets

`assets/brand/caliper-icon.svg` is the Caliper logo source, identical to the shipped `public/icon.svg`. It is covered by the brand notice above, not by the source licence.
