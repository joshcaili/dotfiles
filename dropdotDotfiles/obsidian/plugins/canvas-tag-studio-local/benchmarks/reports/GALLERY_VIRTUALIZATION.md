# Dense gallery virtualization — 2026-10-18

The gallery keeps its dense, mixed-width/mixed-height packing. A maximal-free-
rectangle allocator reproduces the former 1px CSS grid's row-major dense
placement. Browser comparisons checked 3,000 rectangles at five pane widths,
including fractional pane widths, tall cards, clamping, and backfilling: every
rectangle matched pixel for pixel. Smaller holes are pruned only when no card
in the current layout can fit them; appending a smaller card rebuilds that state.

All eligible displayed cards have persistent records, independently of DOM.
An augmented interval tree finds the viewport and one viewport of overscan in
each direction. Off-screen shells are detached and retained in an LRU bounded
by both 120 cards and 10,000 elements. Late asynchronous Markdown DOM growth
also counts against that budget. Selection and marquee hit testing use the
catalog and rectangle model, including cards that have no attached shell.

Packing and cold mounting yield after approximately 4 ms of work. An individual
rendering operation cannot be interrupted mid-call. Layout commits anchor the
current viewport, including navigation made while a repack was running.
Text height survives eviction; late images still expand the full text preview.
Metadata probes are deduplicated by file path/mtime/size, limited to four active
requests, and prioritize visible cards over overscan. Components, observers,
minimap continuation tasks, media, and pending metadata have explicit cleanup.

## Browser measurements

The JSON files alongside this report contain the raw before/after results.
The baseline models the old gallery after all shells have been visited; it is
not its initial 60-card startup time. The fixture uses real Chromium layout,
DOM, scrolling and IntersectionObserver behavior with deterministic 12-paragraph
card bodies. Content construction counts are not measurements of Obsidian's
Markdown parser or image decoding. These single-machine samples are not frame-
rate guarantees for every vault or card.

| Fixture | Attached shells before → after | Warm content constructions before → after | Viewport update p95 after | Packing after |
| --- | ---: | ---: | ---: | ---: |
| 6,000 cards | 6,000 → 51 | 230 → 0 | 1.6 ms | 9.6 ms |
| 10,000 cards | 10,000 → 51 | 230 → 0 | 1.9 ms | 16.4 ms |

Packing is spread across tasks; the largest recorded packing slices were
4.0 and 4.1 ms. No tasks longer than 50 ms were observed during the scrolling
sequences. The separate post-animation-frame measurements include rendering
and scheduling latency (p95 18.0 and 18.4 ms); those are not the script's viewport
update times and do not measure physical display scanout.

## Validation

55 Node regression tests pass across gallery sizing, selection commands,
search, packing, cache limits, metadata scheduling/cancellation, scroll anchors,
source invalidation helpers, and House entry routing. Two browser tests pass:
CSS packing parity and the actual gallery renderer methods under installed
Obsidian CSS, using a controlled Markdown renderer. The latter covers delayed
and cached images, selected cached DOM, minimap children and labels, failed
metadata, component ownership, and teardown.

The installed plugin bundle builds successfully. Obsidian's accessibility tree
was readable and a downward scroll succeeded. Desktop screenshot, diagnostic
shortcut, and scroll-reversal operations repeatedly timed out, so a completed
reload and live-app reversal check could not be verified. Reload the plugin or
Obsidian to ensure the rebuilt bundle is active. CSS remains compatible with
older open gallery instances until the virtualizer initializes.

## Rerun

From the plugin directory (Chrome may be supplied with `CHROME_BIN`):

```sh
node --test tests/gallery-*.test.cjs tests/house-gallery-entry-resolution.test.cjs
node --test tests/gallery-virtualization.browser.cjs
node benchmarks/scripts/gallery-scroll.cjs --baseline
node benchmarks/scripts/gallery-scroll.cjs
GALLERY_BENCH_COUNT=10000 node benchmarks/scripts/gallery-scroll.cjs
npm run build
```

The native-style browser test reads `app.css` from the installed macOS Obsidian
application. Browser fixtures use isolated disposable Chrome profiles and do
not read or modify the user vault or plugin settings. Existing unrelated
working-tree changes were preserved; baseline source/CSS snapshots were taken
from the working tree before this implementation, rather than from Git HEAD.
