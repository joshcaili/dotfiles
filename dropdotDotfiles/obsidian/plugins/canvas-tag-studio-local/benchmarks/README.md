# Benchmarks

Run commands from the repository root. Routine correctness checks are documented in [README](../README.md); live-vault measurements are separate from those checks.

## Layout and authoritative reports

- `scripts/`: executable diagnostics and exported live-Obsidian `run(...)` helpers.
- `reports/`: conclusions, environments, caveats, and reproduction notes.
- `results/YYYY-MM-DD/`: historical raw JSON, grouped by experiment date. Filenames and contents are preserved.
- `fixtures/gallery-opening-baseline/`: frozen pre-optimization working-tree sources and compressed bundle. This baseline was not Git HEAD; its manifest records hashes. Do not edit these files.
- `helpers/`: adapters for loading historical source after organizational moves. `legacy-source-paths.json` maps original source paths to current owners, so archived bytes do not need rewriting.

| Topic | Report | Primary results |
| --- | --- | --- |
| Gallery opening | [Opening report](reports/GALLERY_OPENING.md) | [Warm final](results/2026-10-24/2026-10-24-gallery-opening-after.json), [fresh final](results/2026-10-24/2026-10-24-gallery-opening-fresh-after.json), [validation](results/2026-10-24/2026-10-24-gallery-opening-validation.json) |
| Gallery virtualization | [Virtualization report](reports/GALLERY_VIRTUALIZATION.md) | [6,000 cards](results/2026-10-18/2026-10-18-gallery-scroll-6000.json), [10,000 cards](results/2026-10-18/2026-10-18-gallery-scroll-10000.json) |
| Gallery startup | [Startup report](reports/GALLERY_STARTUP.md) | [Startup samples](results/2026-10-21/2026-10-21-gallery-startup-obsidian.json) |
| Graph editing | [Graph edit report](reports/GRAPH_EDIT_PERFORMANCE.md) | [Isolated samples](results/2026-10-14/2026-10-14-graph-edit-resumed.json), [Obsidian samples](results/2026-10-14/2026-10-14-graph-edit-obsidian.json) |
| RAM retention | [RAM report](reports/RAM_OPTIMIZATIONS.md) | [Isolated samples](results/2026-11-08/2026-11-08-ram-optimizations.json) |

The [archived gallery handoff](reports/GALLERY_OPENING_HANDOFF.md) records the completed task's runtime/recovery context. Dated intermediate, failed-visibility, and CPU runs remain available alongside final results; they are not interchangeable baselines.

## Isolated commands

```sh
npm run benchmark:graph -- --output /tmp/graph-edit-current.json
npm run benchmark:gallery -- --output /tmp/gallery-scroll-current.json
node benchmarks/scripts/gallery-scroll.cjs --baseline --output /tmp/gallery-scroll-baseline.json
node benchmarks/scripts/gallery-opening-summary.cjs benchmarks/results/2026-10-24/2026-10-24-gallery-opening-before-samples.json benchmarks/results/2026-10-24/2026-10-24-gallery-opening-after.json /tmp/gallery-opening-summary.json
```

Graph editing uses an isolated in-memory Ladybug database; gallery scrolling uses disposable headless Chrome and synthetic records. Chrome must be installed; `CHROME_BIN` overrides its path. Summary generation only reads result files and writes the specified report.

`saved-command.cjs` compares a supplied historical checkout with the current implementation; its first argument is that checkout's path. It reads current compatibility/settings snapshots and uses isolated databases. It retains its historical output filename, so copy that result before rerunning if preserving the original sample.

## Live diagnostics

Scripts ending in `-obsidian.cjs` invoke the local Obsidian CLI/eval integration and need a running desktop vault with this plugin loaded. They may create temporary entries/files/views and then clean them up; they are not part of `npm test`. Several retain dated output filenames under `results/`, so avoid overwriting historical evidence inadvertently.

The opening harness and `gallery-opening-matrix.cjs` can reload the plugin, park/restore views, and temporarily replace a bundle when requested. Read their options and the report before use. `gallery-opening-reload.cjs` also exports a current database snapshot to `/tmp/gallery-opening-live-data.json`.

`gallery-opening-query-parity.cjs` consumes that snapshot without opening a database. `house-reconciliation-readonly.cjs` blocks writes and requires startup reconciliation to be idle. Catalog/startup/settings helpers require a ready live gallery/plugin; their headers describe which state they observe or temporarily override. Live diagnostics were not run as part of the source organization change.
