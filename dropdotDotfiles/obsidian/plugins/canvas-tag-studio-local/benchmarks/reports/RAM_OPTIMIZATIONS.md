# RAM retention optimizations — 2026-11-08

The balanced RAM pass releases closed-tab hooks, bounds offscreen graph images
and detached gallery media, removes completed metadata jobs, and reduces
temporary graph/database projections. Database scope invalidation also releases
obsolete cut tickets. Same-scope pending cuts and mutable edit snapshots retain
their existing behavior. Resource ownership is documented in
[architecture](../../docs/architecture.md).

## Isolated measurements

Raw samples and environment: [RAM results](../results/2026-11-08/2026-11-08-ram-optimizations.json).

| Synthetic fixture | Before | After |
| --- | ---: | ---: |
| Retained heap after 1,000 closed leaves | 32.58 MiB | 0.69 MiB |
| Global per-leaf cleanup records | 1,000 | 0 |
| Cached media cards after scrolling | 58 | 2 |
| Estimated cached decoded image pixels | 928 MiB | 32 MiB |
| Retained completed metadata jobs | 10,000 | 0 |
| Installed bundle bytes | 10,877,159 | 1,408,254 |

Leaf measurements use three fresh Node processes per version with explicit GC,
1,000 leaf objects, and 100 small synthetic node objects per leaf. The table
reports median retained heap. One workspace hook remains in both versions.
Gallery retention uses 500 alternating text/image cards with synthetic 2048 ×
2048 image dimensions; the first text card remains reusable in both versions.
Image bytes estimate natural width × natural height × 4, rather than measured
browser allocations. The bundle comparison includes removal of the installed
inline source map, production React, and minification.

One 6,000-card text-scroll browser sample per version showed virtual update p95
of 1.9 ms in both versions, frame p95 of 18.5 → 17.5 ms, zero warm rerenders,
and no long tasks. This checks responsiveness; it does not establish a speedup.
The temporary comparison adapter differed from current source only in this
pass's virtualizer changes and its module-loading path. Historical fixtures
were not edited.

No live-vault RSS, GPU-memory, or plugin-reload measurement was performed.
LadybugDB's 256 MiB buffer ceiling and vendor runtime remain unchanged.

## Validation

- `npm run check` passed.
- `npm test`: 695 tests, 684 passing, the same 11 documented baseline failures
  involving graph removal, edge insertion, clipboard shortcuts, and the
  renderer entry-clipboard diagnostic.
- `npm run test:browser`: all five checks passed with disposable Chrome profiles.
- `npm run build:production` passed; the installed bundle matches the current
  source and contains production React.

New regressions cover tab churn, pending opens, image budgets and late callbacks,
late Markdown completion after eviction, media source release, metadata cleanup,
read-only graph projections, recovery startup, and clipboard scope cleanup.
Routine rerun commands and the baseline are listed in [README](../../README.md).
