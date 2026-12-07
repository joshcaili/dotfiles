# Gallery opening optimization — completed 2026-10-24

Implementation, final build, live measurements, correctness checks, report and cleanup verification are complete. No benchmark process remains active. Read [benchmarks/reports/GALLERY_OPENING.md](GALLERY_OPENING.md) for the full report and raw-data links.

## Delivered changes

- Lazy graph context construction; shared synchronous/cooperative query logic, budget-triggered yields, cancellation and database-replacement guards.
- One effective initial query/render after both gallery hosts mount.
- Batched text measurements, shared minimap frame budget, reduced layout reads, equivalent dense-packer arithmetic.
- Frozen-projection folder-path and per-segment flat-icon indexes during House startup reconciliation; mutable JSON fallback remains live.
- Successful no-op Ladybug reconciliation no longer rebuilds an opening gallery; genuine/partial/mutable outcomes retain refreshes.
- Inline stylesheet stale-copy cleanup and Component-owned disposal prevent accumulation on plugin reload.

## Final results

80 final warm measured opens, plus8 separately recorded warm-ups; 24 final fresh-plugin-session opens, plus24 baseline fresh samples and80 original warm baseline samples. Settings writes suppressed within measurements; user-defined saved searches preserved via disposable-view fixture queries.

Warm median / p95 (ms), ordinary before → final:
- Regular remembered search/new tab: 1122/1281 →110/162; replace tab:1205/1373 →95/152.
- Regular empty/new tab:165/317 →115/117; replace tab:139/184 →108/115. Final initial viewport bodies~108–115ms; previews settle~1.65sec.
- House test query `foodpr` has zero matches: empty readiness1431ms →104ms (new tab),1301ms →98ms (replace tab).
- School|Files empty fixture:68/85 →47/52 (new tab),55/65 →44/47 (replace tab).
- No browser long-task entries across80 final warm measured opens. Frame gaps can still exceed50ms; no frame-rate guarantee.
- Read-only, same-vault House reconciliation:3159ms →31ms median across973 folders, identical output, zero creates/deletes.
- All24 final plugin reloads kept exactly one owned stylesheet.

## Validation and current runtime

- 571 Node tests:560 pass,11 fail. The exact same11 unrelated graph/clipboard failures reproduce with pre-optimization gallery/query/packing sources. Do not claim a fully green broad suite.
- Three browser checks pass: native gestures,3000 CSS rectangle comparisons, full-height/late-image/lifecycle/selection cleanup.
- Original/final ordered records, descriptors, geometry and dense placements identical for all6338 current cards.14 Entry queries (including both currently saved queries) and4 node queries preserve ordered results against the original evaluator.
- Production build, syntax checks and git diff --check pass.
- Final bundle loaded and verified: `a84d042c882ebd45d0b703825c794882643b5ba399a895c33a5aecc23a32b7e9`.
- Runtime ready; one owned stylesheet; debugger detached; active user tab `todo`; only the user's House gallery leaf remains deferred, no diagnostic gallery tabs.
- Saved gallery definitions match the pre-recovery snapshot. Overall data.json hash changed across live user activity/recovery; an earlier full settings object was not captured, so no rollback was attempted. All timed-run byte-preservation assertions passed. See final-state JSON/report.

## Caveats / recovery record

The live vault gained one card and one Entry during profiling (6337→6338;2425→2426). Exact same-current-vault source comparison proves content/order/layout parity; raw before/after count differences are not an optimization hiding a card. Historical native pane height was not recorded; final pane761px, fixed container1000px/grid956px. Treat exact unfiltered timing ratios as indicative.

One optional extra original-bundle rebaseline exited the renderer before saving usable samples. Cause unknown. Final bundle was restored. Automatic review rejected Force Reload; user explicitly approved it, but it did not recover the renderer. User chose to restart Obsidian manually and did so. Final measurements and verification were repeated after recovery; failed/hidden-window runs were excluded. No original-bundle rerun is pending or needed.

Remaining delay is full minimap/Markdown population and dense repacking/style work, not a one-second synchronous search. Complex graph queries retain some cooperative scheduling overhead. Cold empty-gallery first-card median can exceed250ms (286ms new-tab case); warm target passed. Settings serialization~1ms into a no-write sink; storage I/O/history wrapper unmeasured. Physical scanout/all image decode/third-party Markdown completion are not measured.

## Files / reproducibility

Primary report: `benchmarks/reports/GALLERY_OPENING.md`.
Final raw runs: `2026-10-24-gallery-opening-after.json` and `...fresh-after.json` (80/24 samples, final hash above). Earlier-stage/failed-visibility artifacts are labeled separately.
Verification: `...validation.json`, `...current-catalog-parity.json`, `...query-parity.json`, `...house-reconciliation-final.json`, `...final-cpu.json`, `...final-state.json` and `...gallery-settings-serialization.json`.

Benchmark scripts and preserved baseline modules/compressed original bundle are under `benchmarks/` and `benchmarks/fixtures/gallery-opening-baseline/`. Baselines came from the pre-task working tree, not Git HEAD. Archived source hashes are in manifest.json. Legacy failure reproduction preload is included there; use only with the four legacy failing test files, not the new async-query suite. Current query parity requires a read-only live DB snapshot (reload helper writes `/tmp/gallery-opening-live-data.json`).

Do not reset unrelated user edits/deletions. No commit/push or settings migration was requested/performed. Previous handoffs/backups remain in /tmp for context only.
