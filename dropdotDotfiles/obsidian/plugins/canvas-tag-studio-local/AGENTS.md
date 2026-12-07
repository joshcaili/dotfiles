# Working in this repository

Read [README.md](README.md) for commands and [docs/architecture.md](docs/architecture.md) for ownership. Keep architecture explanations there rather than duplicating them here.

- Work from the current tree. It can include unrelated edits, untracked features, and intentional deletions; do not reset or restore them.
- Edit authored source, never the generated root `main.js` directly. Rebuild it when source changes are ready.
- Root `tagstudio-ladybugdb.js` is authored, externally loaded code. Shared modules can execute both bundled and through Node require. Preserve their public exports and cross-module history context.
- Keep database/settings formats and installed runtime paths unchanged during organizational work. Do not modify live `data.json`, database files, recovery snapshots, or `vendor/` as incidental cleanup.
- Each feature has one active implementation. Complete or reconcile an existing extraction before adding another copy. Preserve active behavior when old copies disagree.
- Controllers own workflows and receive the plugin or renderer explicitly. Keep shared state on its existing owner and preserve public forwarding methods. Do not install methods onto prototypes or introduce dependency barrels for convenience.
- Put graph/gallery/House services in their feature subfolders. Use explicit imports. Keep pure calculations free of new Obsidian, DOM, and filesystem dependencies; host interactions belong in plugin/UI adapters.
- Display relation labels and storage identifiers have different normalization policies. Do not merge them merely because function names resemble one another.
- Use direct module APIs and the shared `tests/helpers/load-source.cjs` adapter for tests of extracted operations. Convert affected source-slicing tests with each extraction; avoid adding new tests tied to method order or indentation.
- Run `npm run check`, relevant Node tests, and `npm test` for cross-cutting refactors. Run `npm run test:browser` for gallery/DOM/lifecycle changes. Compare broad failures with the baseline described in README.
- Build only after checks are understood. Do not run live-vault benchmarks, repairs, or reload sequences as ordinary unit validation; their commands and effects are documented separately.
- Preserve historical benchmark fixture contents byte-for-byte. Update their loading adapters and report links when paths change.
