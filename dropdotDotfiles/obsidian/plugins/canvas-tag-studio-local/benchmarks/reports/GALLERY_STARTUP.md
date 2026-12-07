# Gallery startup — 2026-10-21

Profiling the live vault found 973 calls to `isCurrentHouseGalleryAvatar` during
one ordinary gallery collection. Each call scanned database Entries again.
Those lookups took roughly 850 ms, while reading the 108 canvases took roughly
14 ms in an initial diagnostic.

The standalone House icon pass now builds a lookup once per render. It uses
the same authoritative folder path, avatar fallback, path normalization and
first matching Entry rules. Each new render rebuilds it, so database edits,
avatar changes and configured-root changes cannot leave an old index behind.
Search, card order, dimensions, packing, viewport rendering and mouse gestures
continue through their existing paths.

## Live-vault collection measurement

Three before and three after samples used the same current-source collector
with either the original per-icon scan or the new index. This avoids comparing
unrelated differences in an older loaded Obsidian bundle. Fixtures read the
live vault in disposable hidden containers, suppress settings saves, fix the
fixture clock and assert identical ordered records, targets, nodes, minimap
children, image geometry and sort data across runs. No tabs or editor state
are changed; Obsidian was not reloaded.

| Median stage | Before | After |
| --- | ---: | ---: |
| Card collection and sorting | 913.8 ms | 48.4 ms |
| Image geometry preparation (warm cache) | 1.6 ms | 1.6 ms |
| Combined | 915.5 ms | 50.0 ms |

All six samples produced the same 2,026 cards. The measured stage improved by
about 18×. This is not command-to-first-paint timing: React mounting, packing,
Markdown rendering and image decoding are excluded. Cold image header reads
still add work, and collections with fewer visible House icons benefit less.

Raw samples: `2026-10-21-gallery-startup-obsidian.json`.
Rerun while a gallery is open:

```sh
node benchmarks/scripts/gallery-startup-obsidian.cjs
node --test tests/gallery-*.test.cjs tests/saved-preview-gallery-commands.test.cjs tests/house-gallery-entry-resolution.test.cjs
npm run build
```

Regression coverage checks original-versus-indexed resolution, duplicate
first-match behavior, normalized paths, legacy and property avatars,
authoritative nested folder paths, rebuilding after changes, one Entry scan
per index and one index per gallery render. Existing geometry preparation
and superseded-render cancellation remain covered.
