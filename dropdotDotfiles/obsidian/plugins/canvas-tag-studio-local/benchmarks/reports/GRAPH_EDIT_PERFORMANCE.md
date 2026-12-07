# Graph edit optimization — 2026-10-14

Compound gestures now stage one patch, commit once, record one history action,
and rebuild the graph once. Ladybug reuses the frozen committed baseline and
loads one transaction-local projection for instance-link reconciliation and
unused-relation cleanup. JSON writes use one atomic replacement. Mounted
Ladybug checkpoints are coalesced after a frame, with a 250 ms fallback and
explicit lifecycle draining. Failed persistence remains retryable.

## Storage and patch benchmarks

Results: `2026-10-14-graph-edit-resumed.json`. Each row is a single sample of
real synchronous Ladybug WASM, in memory, with 1,000 initial tags:

| Gesture | Before | After | Projection reads | Commits |
| --- | ---: | ---: | ---: | ---: |
| Create and connect | 371.701 ms | 63.853 ms | 12 → 1 | 3 → 1 |
| Remove one | 137.310 ms | 51.233 ms | 4 → 1 | 1 → 1 |
| Remove 20 | 2,696.670 ms | 55.038 ms | 80 → 1 | 20 → 1 |

The fixture also measures 250-tag databases. Patch fixtures grow from 500 to
2,500 to 10,000 records. At 10,000 records, generating a patch that removes 100
records went from 1,348.259 ms to 31.535 ms; a small edit went from 115.083 ms to
30.396 ms.

Baselines were captured before this implementation, rather than taken from
Git HEAD (which does not include all pre-existing working-tree changes).
Both database implementations use the current history/patch helpers, so their
comparison isolates the mutation pipeline. The separate patch comparison uses
the earlier patch implementation. Refresh counts in this storage benchmark
are modeled requests; they are not browser measurements. In-memory databases
need no disk checkpoint. Mounted databases defer one instead.

To rerun while the captured baselines remain available:

```sh
node benchmarks/scripts/graph-edit.cjs \
  --baseline-patch /tmp/canvas-graph-patch-before.cjs \
  --baseline-ladybug /tmp/canvas-ladybug-before.js \
  --output benchmarks/results/2026-10-14/2026-10-14-graph-edit-resumed.json
```

## Installed Obsidian validation

Results: `2026-10-14-graph-edit-obsidian.json`. The harness uses the installed
GraphPage and an isolated 500-tag Ladybug database. It verifies actual graph
rebuild counts, committed projection reads, and history action counts. It
restores the previous tab and checks that the user database and plugin settings
were not changed.

| Action | Gesture | Post-frame task | Commits / reads / rebuilds / history actions |
| --- | ---: | ---: | --- |
| Single create | 50.2 ms | 60.2 ms | 1 / 1 / 1 / 1 |
| Create and connect | 48.4 ms | 55.2 ms | 1 / 1 / 1 / 1 |
| Midpoint insertion | 47.1 ms | 59.6 ms | 1 / 1 / 1 / 1 |
| Remove 20 | 55.6 ms | 64.3 ms | 1 / 1 / 1 / 1 |
| Subtree removal | 57.5 ms | 64.0 ms | 1 / 1 / 1 / 1 |
| Clipboard paste | 46.9 ms | 64.8 ms | 1 / 1 / 1 / 1 |
| Bulk add to 20 targets | 55.4 ms | 63.0 ms | 1 / 1 / 1 / 1 |
| Unchanged gesture | 1.4 ms | 8.2 ms | 0 / 0 / 0 / 0 |

The post-frame measurement is an animation-frame callback followed by a
one-shot task; it does not measure physical display scanout. These are single
samples, not percentiles or frame-rate guarantees. Earlier fixture runs reached
their post-frame tasks in 56–82 ms. Synchronous graph scans, layout, and drawing
still contribute visible latency and can grow with the graph size.

A separate temporary IDBFS mount verifies real disk persistence: 11 committed
edits in one burst schedule no checkpoint during the gestures, then perform
one checkpoint and one IndexedDB save. Closing, remounting, populating only
that fixture mount, and reopening preserve all 10 tag IDs and the latest
property edit. The fixture mount and its IndexedDB database are removed afterward.
Its create/flush/reopen validation took 420 ms; that is lifecycle work, not a
gesture timing. No user filesystem mount is repopulated by the test.

With Obsidian running in the foreground and no embedded editor open:

```sh
node benchmarks/scripts/graph-edit-obsidian.cjs
```

## Regression coverage and persistence limits

The regressions cover JSON atomic replacement, real Ladybug transactions,
compound edits, midpoint splitting, shared descendants and families, duplicate
relationships, properties, clipboard and native Canvas history, presets,
detached-node finalization, cancellation, rollback, conflicts, and profiles.
Additional tests cover House folder/image/PDF identity, asynchronous asset
compensation and undo exclusions, last-use relation cleanup, checkpoint
coalescing, hidden-frame fallback, serialized synchronization, failed saves,
and explicit retry. Failed close/profile-switch flushes retain the original
connection and dirty state.

Database commits remain immediate. Deferred checkpoints add a short persistence
delay: forced process termination can interrupt pending disk persistence.
There is no schema, persisted setting, dependency, or worker-runtime change.
