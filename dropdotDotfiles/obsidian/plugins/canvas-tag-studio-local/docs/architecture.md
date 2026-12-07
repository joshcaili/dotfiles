# Source ownership

## Entry points and dependencies

`src/main.js` defines the plugin, initializes state, registers runtime features, and retains the public plugin methods called by views and services. Thin forwarding methods preserve those interfaces while the workflow implementation lives in a controller. Controllers receive the plugin or renderer; they do not copy its state or patch its prototype.

`esbuild.config.mjs` bundles that entry point into root `main.js`. Its exported `buildOptions()` is shared by the build and the non-writing source check. The Obsidian/Electron and CodeMirror host modules stay external.

Root `tagstudio-ladybugdb.js` is a second authored entry point. Obsidian loads it through the absolute plugin directory, because its runtime `__dirname` can point inside Electron. `src/domain/db/db-loader.js` owns that loading and cache invalidation. The loader's active implementation includes shared-helper invalidation during plugin re-enable. Preserve the explicit cache paths whenever a required module moves.

The wrapper uses `vendor/`, its existing database location, and shared `src/` modules. Bundled and externally loaded history modules share an operation context through `Symbol.for(...)`; keep that identity intact. Database projection replacement, checkpoints, and unload ordering are behavior, not organizational details.

## Find the owner

| Change | Owner |
| --- | --- |
| Plugin startup, registration order, unload | `src/main.js`, `src/plugin/register-*.js` |
| Settings restore / serialization | `src/plugin/settings/load-settings.js`, `SettingsController.js` |
| Settings display and path editors | `src/views/CanvasFilterSettingTab.js`, `src/components/CanvasFilterSettingTabUI.tsx` |
| House file renames and CLI transactions | `src/plugin/house/HousePathController.js` |
| House reconciliation, icon queues and migration orchestration | `src/plugin/house/HouseSyncController.js` |
| House filesystem/domain operations | `src/domain/services/house/` |
| Saved command registration and execution | `src/plugin/commands/SavedCommandController.js`, existing `saved-*-commands.js` definitions |
| Global tag-add picker and application | `src/plugin/commands/GlobalTagAddController.js` |
| Add-Tag command focus eligibility | `src/plugin/commands/tag-add-command-context.js` |
| Preset payloads, persistence and application | `src/plugin/presets/PresetController.js`, `src/domain/services/preset-*.js` |
| Gallery opening destinations and zoom preservation | `src/plugin/gallery/GalleryNavigationController.js` |
| Gallery packing, virtualization, sorting, media and selection | `src/gallery/` |
| Gallery view and React controls | `src/views/CardGalleryView.js`, `src/components/CardGalleryViewUI.tsx` |
| Gallery search/file services | `src/domain/services/gallery/`, `src/ui/search/` |
| Graph drawing, camera, simulation and adapters | `src/graph/render/` |
| Graph pointer/keyboard interactions | `src/graph/interaction/GraphInteractionController.js` |
| Graph creation, selection palettes and edge editing | `src/graph/interaction/GraphEditController.js` |
| Graph pages and sidebar widget hosts | `src/graph/views/` |
| Graph history, clipboard data and mutation workflows | `src/domain/services/graph/` |
| JSON compatibility projection | `src/domain/db/InlineTagStudioCompatDb.js` |
| Autocomplete | `src/ui/autocomplete/TagAutocompleteController.js` |
| Canvas card dates and atomic date edits | `src/plugin/canvas-node-dates.js`, `src/domain/canvas-node-dates.js` |
| Native canvas tagged-node dotted border | `src/plugin/canvas-tag-status.js`, `src/ui/canvas-tag-status.js` |
| Card date rows and Vim editor | `src/ui/canvas-node-dates.js`, `src/ui/CanvasNodeDateEditor.js` |

The Superset Editor opts into a static renderer layout: explicit searches snap unpinned nodes before centering the matching roots; Fit all changes only the camera. Other graph surfaces retain their simulation and default camera behavior.

Gallery native text filters are parsed by `src/domain/services/gallery/gallery-node-search.js`. It separates trailing `node:()` / `nodeExact:()` clauses from the existing query without changing database evaluation. `CardGalleryView` owns the submitted clauses alongside its hit map; the shared result filter applies them to the native nodes already read during rendering. Node-only searches bypass database hits, so unindexed canvas text cards remain searchable. Completion uses the same clause scanner to suppress graph suggestions inside text payloads.

Group previews and group text searches share the pure bounds calculation in `src/gallery/gallery-group-contents.js`. Canvas nodes are stored flat, so full containment includes descendants inside nested groups without recursive group traversal. The view computes contents once per candidate group and reuses them for matching and rendering. All text clauses must match one contained native text node; the group's own identity must satisfy any database query. Group previews keep their complete contents.

The graph renderer owns its canvas, camera, nodes, edges, selected state, and simulation. Interaction/edit controllers access that owner explicitly, and renderer methods forward to them so existing adapters and view callers remain compatible. Controllers are lightweight and do not hold independent lifecycle resources.

Graph renderers own their image caches and release image handlers and sources on invalidation or teardown. Visible graph images are retained; offscreen images have count and estimated decoded-pixel budgets. The gallery virtualizer separately budgets detached media cards and reusable text DOM, including late Markdown/media loads. Metadata queues retain only in-flight work; resolved dimensions belong to gallery records. Canvas date hooks own one cleanup record per live workspace leaf and restore hooks when leaves close.

Canvas tag status builds a shared lookup from native tag links and graph edges using `src/domain/canvas-tag-status.js`. Data refreshes invalidate it; layout and host mounting reuse it, and projection replacement is detected before drawing. The controller only updates decorations whose status changed, ignores content mutations within cards, and observes plane styles separately for zoom without computed-style reads. A tag named `ignore` (case-insensitive, trimmed) replaces the green dashed outline with a top-right tag icon, even alongside other tags. This display rule is independent of configured ignored tags. The status controller owns refresh and cleanup; its UI adapter owns the class and icon.

`views/` adapts Obsidian leaves; `components/` contains React controls and existing graph controls; `ui/` contains DOM/editor adapters. `domain/` contains model policies, calculations, and legacy workflow services. Some older domain workflows still invoke host UI; avoid adding that coupling to pure modules, and move it only with its callers and behavior checks.

Add-Tag command registrations share a focus/selection check before claiming a hotkey. The active surface supplies targets; editors and dialogs retain their keys. Explicit command-palette actions may use the active selection. Picker sessions capture those targets before moving focus into the picker. General-purpose target resolution remains available to other workflows.

## Policies that must stay distinct

- `src/domain/relation-labels.js`: plugin display/configuration labels. Punctuation and display text can be meaningful.
- `src/graph/relation-labels.js`: graph interaction policy, including its existing `null`/`allowEmpty` behavior.
- `src/domain/utils/relation-utils.js`: persisted relationship identifiers and existing database helpers. Identifier sanitization is intentionally not substituted for display normalization.
- `src/domain/sidebar-widget-order.js`: shared widget ordering, including migration from older widget IDs.

JavaScript/CommonJS remains the default for these extractions. Existing ESM and TypeScript/TSX modules remain supported by esbuild. A language/module-system migration is a separate change.

## Tests and historical artifacts

Node checks are `tests/*.test.cjs`; browser checks are `tests/*.browser.cjs`. `tools/run-tests.cjs` selects these explicitly, so browser prerequisites do not affect routine Node discovery. `tests/helpers/load-source.cjs` bundles authored modules with an Obsidian adapter, optional dependency mocks, and isolated DOM/timer globals. Its global proxy preserves shared symbol-backed history state.

Prefer testing exported operations or public plugin methods. Some untouched legacy tests still extract source text; those should be converted when their operations move, rather than forcing a suite-wide rewrite alongside every change.

Benchmarks live under `benchmarks/scripts/`, reports under `benchmarks/reports/`, dated raw results under `benchmarks/results/`, and frozen baseline sources under `benchmarks/fixtures/`. Root `HANDOFF.md` points to archived task context. Maintenance utilities live in `tools/maintenance/`; none run during build or tests.
