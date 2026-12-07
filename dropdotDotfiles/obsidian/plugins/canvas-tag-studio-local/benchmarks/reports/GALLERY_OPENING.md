# Gallery opening — 2026-10-24

Regular searched galleries now show cards in roughly 0.1 seconds instead of 1.1–1.2 seconds. The final 80 warm opens recorded no JavaScript long-task entries. The large unfiltered gallery shows card bodies quickly and continues filling full minimaps in the background; it is not instantaneous.

## End-to-end results

All times are milliseconds. A zero in the long-task column means no browser long-task entry was recorded, not zero JavaScript work. Each warm row has 10 measured opens, with one separately recorded warm-up per case in the final run. Medians below average the two middle observations; p95 uses nearest rank (with 10 or 3 samples, p95 is the maximum). Raw harness `*MedianMs` fields use nearest-rank p50 and can therefore differ slightly.

“First” means a viewport-intersecting card body observed after an animation-frame/posted-task paint opportunity. “Viewport” means all currently visible card bodies are mounted. Those measurements do not promise that every minimap descendant or image has finished. “Settled” requires stable known geometry, completed packing, and drained queued minimap/text-measurement work for a confirmed 150 ms interval; the confirmation wait is excluded. It does not await arbitrary third-party Markdown promises or every image decode. House's fixture `foodpr` has zero matches, so its point measurement is empty-result readiness.

| Warm scenario | Before first/empty median / p95 | Final first/empty median / p95 | Final viewport median | Final settled median | Longest observed task before → final |
| --- | ---: | ---: | ---: | ---: | ---: |
| Regular, remembered search / new tab | 1122 / 1281 | 110 / 162 | 110 | 110 | 1176 → 0 |
| Regular, remembered search / replace tab | 1205 / 1373 | 95 / 152 | 95 | 95 | 1227 → 0 |
| Regular, empty search / new tab | 165 / 317 | 115 / 117 | 115 | 1655 | 120 → 0 |
| Regular, empty search / replace tab | 139 / 184 | 108 / 115 | 108 | 1646 | 119 → 0 |
| House, empty result / new tab | 1431 / 1547 | 104 / 113 | — | 104 | 1512 → 0 |
| House, empty result / replace tab | 1301 / 1470 | 98 / 102 | — | 98 | 1450 → 0 |
| School\|Files, empty search / new tab | 68 / 85 | 47 / 52 | 47 | 49 | 0 → 0 |
| School\|Files, empty search / replace tab | 55 / 65 | 44 / 47 | 44 | 46 | 0 → 0 |

The earlier unfiltered viewport-body medians were about 1,020–1,030 ms. Card bodies are now available much sooner while their complete previews fill progressively. All final warm first-card/empty-result medians and p95s are below the 250 ms target. No ≥50 ms long task was recorded during those 80 measured warm opens. This is not a frame-rate guarantee: the largest final warm animation-frame gap was 92 ms, including cooperative query scheduling.

The live vault changed during this long session: the unfiltered catalog grew from 6,337 to 6,338 cards, and the database from 2,425 to 2,426 Entries. Timing tables retain that fact rather than discarding the added card. An isolated same-current-vault comparison of the original and final source verified identical ordered records, descriptors, nodes/children, sort data, image geometry, size vectors and dense placements for all **6,338** cards. Fresh samples with a common catalog size also have identical order/target hashes. Thus the catalog count difference is not an optimization that hides content; exact timing ratios for the unfiltered catalog should still be treated as indicative.

### Fresh plugin sessions

Each row has three opens, each after a separate plugin reload. The benchmark waits for embedded storage and gallery command registration, temporarily parks existing plugin views, measures the target, then restores the user views. The one unmounted constructor probe does not run search or image reads. OS file caches and the app process/JIT remain warm. Database/command-readiness time is recorded separately in `runs[].pluginReadyMs` and excluded from command-to-card time. These are not full cold-app or cold-disk boot measurements.

| Fresh scenario | Before first/empty median / p95 | Final first/empty median / p95 | Final settled median |
| --- | ---: | ---: | ---: |
| Regular, remembered search / new tab | 4410 / 4965 | 132 / 185 | 132 |
| Regular, remembered search / replace tab | 4395 / 4862 | 116 / 117 | 116 |
| Regular, empty search / new tab | 3621 / 3846 | 286 / 293 | 1773 |
| Regular, empty search / replace tab | 3381 / 4008 | 182 / 204 | 1741 |
| House, empty result / new tab | 1158 / 1355 | 147 / 147 | 147 |
| House, empty result / replace tab | 1112 / 1303 | 141 / 148 | 141 |
| School\|Files, empty search / new tab | 79 / 86 | 54 / 58 | 54 |
| School\|Files, empty search / replace tab | 53 / 99 | 55 / 72 | 55 |

The original fresh searched/large-gallery runs overlapped startup House reconciliation and redundant refreshes. School's small empty-query gallery was usually fast already; one earlier diagnostic reproduced about 1.2 seconds to first cards while startup reconciliation was active. The final fresh matrix had no long tasks except one 61 ms task in a searched new-tab sample; it began **31.5 ms before command invocation**, with 29.5 ms overlapping the measurement. All 24 final reloads retained exactly **one** owned inline stylesheet.

## Changes and causal measurements

- **Lazy search preparation:** build graph components and Entry lineages only for expressions that need them. Projected tag queries no longer eagerly construct unrelated Entry contexts. The isolated lazy stage cut the roughly one-second synchronous search to tens of milliseconds; House's flat query still needed cooperative execution.
- **Shared cooperative query engine:** preserve synchronous `evaluateEntryQuery` / `evaluateNodeQuery` APIs and add `evaluateEntryQueryAsync`. The gallery yields around every 4 ms, with checkpoints inside large traversals. It returns `null` on cancellation and retries when the committed database projection changes. Superseded, closed or replaced gallery state cannot publish stale results. Yielding now occurs only when the budget expires, avoiding per-node iterator results in synchronous callers. Complex lineage/path searches still have some generator/scheduling overhead; the same-snapshot timing artifact reports it rather than claiming every query is faster.
- **Startup coordination:** wait for both the editor and grid, then submit one initial search or empty-query render. Searched opening traces went from two initial render calls to one. The two shell-level `onOpen` calls remain because effects already mount once and changing that lifecycle was unnecessary.
- **Rendering/layout:** batch text-height reads before writes; reuse the pre-write viewport when anchoring a repack; avoid hover geometry reads without a pointer. All minimaps share one roughly 4 ms frame budget instead of scheduling independent work bursts. Full preview content, late-image heights, dense placement and selection behavior remain.
- **Dense packing:** cache free-rectangle bounds and use explicit containment loops. Captured live-card CPU samples retained exact rectangles and improved warm packing by about 20–25%. The trial sorted-free-list algorithm was discarded and is not part of this change.
- **Startup House reconciliation:** index frozen committed folder paths and flat icon candidates while preserving first-match/order rules; rebuild on projection replacement and invalidate icon candidates before asynchronous structural promotion. Mutable JSON projections retain live scans. A read-only live-vault diagnostic with all writes blocked measured **3,159 ms → 31 ms median** across 973 folders, with identical output and zero created/deleted Entries. A successful unchanged Ladybug reconciliation now leaves an already-open gallery intact; mutable, changed, partial and unknown outcomes still refresh.
- **Stylesheet ownership:** remove stale copies of this plugin's inline sheet and register removal of the current node on unload. Older code accumulated a sheet on every reload. This made prolonged reload-based profiling progressively more expensive. The new lifecycle regression covers stale cleanup, repeated load/unload, and old cleanup not removing a newer instance; 24 real reloads confirmed one sheet each.

Intermediate lazy/cooperative/shared-budget/packing and pre-stylesheet-cleanup measurements are retained alongside the final results. Do not use the discarded sorted-packer experiment or visibility-interrupted samples as final performance numbers.

## Remaining delay and limits

The final large-gallery warm opens performed [2] packing passes, using about 403 ms median total packing CPU. Completing its real initial-window Markdown/minimap DOM and recalculating style still takes about 1.6–1.7 seconds overall. Accurate image dimensions are retained before packing; there is no switch to square placeholders or a different layout to obtain the first-card figures.

A separate instrumented final-renderer sample attributed about 682 ms to script, 604 ms to style recalculation, and 55 ms to layout, with 134 layouts and 346 style recalculations. CPU samples show dense placement/containment and geometry reads as remaining work. Profiler overhead and scheduling change timings, so the profiled 2.4-second sample is excluded from the normal tables. Individual browser layout, native Markdown/plugin work and garbage collection cannot be interrupted mid-call.

Settings writes are suppressed during timing to preserve user settings. A separate real settings-body/JSON-serialization probe into an in-memory sink measured 1.0 ms median (213072 bytes), with unchanged settings bytes and saved definitions. Disk I/O and the runtime history wrapper are not measured by that probe.

The container width was fixed at 1,000 CSS pixels (956-pixel grid). Final pane height was 761 pixels; viewport metadata is stored in the final artifacts. Historical raw samples did not record pane height, so their complete-viewport/settling comparison is not a rigorously matched-height experiment. First-card/search and same-data CPU/correctness measurements are stronger evidence than attributing all of the settling difference to one edit.

One optional additional original-bundle warm rebaseline failed before saving usable samples and the renderer exited; its cause was not established. The final bundle was restored, the user restarted Obsidian, and final measurements/verification were repeated afterward. Failed/hidden-window runs are excluded. A restart can reset transient UI selections; controlled plugin reloads before that recovery verified settings, selected keys, scroll and active-leaf preservation. Selection behavior itself remains covered by regression/browser tests.

## Correctness and delivery

- Same current-vault source comparison: all 6,338 records and dense rectangles identical.
- Same live-data snapshot: 14 Entry queries (including both current saved searches) and four node queries retain ordered results against the original evaluator; alias subtraction, tag boundaries, Entry-anchored paths and cycles retain regression coverage.
- Cancellation/database-replacement, both mount orders, zero zoom, visibility controls, sorting, file-version geometry invalidation, resize, selection/marquee, repeated opening and teardown checks pass.
- **571 Node tests: 560 pass, 11 fail.** The identical failures reproduce with the pre-optimization gallery/query/packing sources. They are existing graph/clipboard failures in entry-clipboard, graph-edge-insertion, graph-edit-performance and the renderer diagnostic wrapper, not newly failing gallery cases. The broad suite is therefore not wholly green.
- **Three browser checks pass**, including 3,000 native CSS rectangle comparisons, real gallery-renderer lifecycle/late-image checks and native card-opening gestures. Production build and `git diff --check` pass.
- Saved gallery definitions and settings bytes are asserted unchanged during every timing run. The current School/House saved queries were not overwritten to reproduce the original fixtures.
- Final live verification: runtime ready, final stylesheet cleanup and startup guard loaded, exactly one owned sheet, no debugger attached, active user tab restored, and saved gallery definitions match the pre-recovery snapshot. The overall `data.json` hash changed across live user activity/recovery; only its hash (not full earlier contents) had been captured, so that broader difference cannot be fully attributed. Timed-run byte-preservation assertions all passed; no rollback of user settings was attempted. See [final state](../results/2026-10-24/2026-10-24-gallery-opening-final-state.json).
- Final production bundle SHA256: `a84d042c882ebd45d0b703825c794882643b5ba399a895c33a5aecc23a32b7e9`.

## Evidence and rerunning

Primary data: [warm before](../results/2026-10-24/2026-10-24-gallery-opening-before-samples.json), [warm final](../results/2026-10-24/2026-10-24-gallery-opening-after.json), [fresh before](../results/2026-10-24/2026-10-24-gallery-opening-fresh-before.json), [fresh final](../results/2026-10-24/2026-10-24-gallery-opening-fresh-after.json), [validation](../results/2026-10-24/2026-10-24-gallery-opening-validation.json), [same-current-vault catalog/geometry](../results/2026-10-24/2026-10-24-gallery-opening-current-catalog-parity.json), [query parity](../results/2026-10-24/2026-10-24-gallery-opening-query-parity.json), [read-only reconciliation](../results/2026-10-24/2026-10-24-house-reconciliation-final.json), [final CPU/native metrics](../results/2026-10-24/2026-10-24-gallery-opening-final-cpu.json), [settings CPU](../results/2026-10-24/2026-10-24-gallery-settings-serialization.json).

The `gallery-opening-obsidian.cjs` CLI accepts options through `GALLERY_OPEN_OPTIONS` and an output JSON path. Use `{"count":10,"warmups":1,"queries":{"regular-search":":Tag{name:garden}","House":"foodpr","School|Files":""}}` for the warm matrix. `gallery-opening-matrix.cjs` accepts `sessions:3`, `assertSingleStyle:true`, the same query fixtures and an absolute `output` path for fresh sessions. Keep Obsidian visible; hidden-window runs are rejected. The CLI needs host access to the running app. No network service is required.

`gallery-opening-summary.cjs` regenerates tables' source statistics from raw files. Module/source diagnostics use preserved working-tree snapshots in [fixtures/gallery-opening-baseline](../fixtures/gallery-opening-baseline/manifest.json), including the compressed original bundle and its hash; these are not Git HEAD and are not a plugin installation. Query parity requires a current read-only exported DB snapshot (the reload helper writes `/tmp/gallery-opening-live-data.json`). All benchmark tabs, temporary overrides and debugger attachments have cleanup paths. No commit, push or settings migration was performed.
