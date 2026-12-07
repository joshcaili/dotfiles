# Canvas Tag Studio

An Obsidian desktop plugin for canvas and media galleries, tag graphs, House folder hierarchies, and embedded LadybugDB storage. The package name is `canvas-filter`. The installed folder matches the plugin ID in `manifest.json`.

## Start here

- [Architecture and source owners](docs/architecture.md): where to make a change and which boundaries to preserve.
- [Agent guidance](AGENTS.md): repository-specific editing and validation rules.
- [Benchmark index](benchmarks/README.md): reports, raw results, fixtures, and reproducible commands.
- [Maintenance tools](tools/maintenance/README.md): historical repair and migration scripts.
- [System clipboard protocol](docs/system-clipboard.md).

## Canvas card Entries

A native Canvas card starts with a hollow, dotted diamond in the Hierarchy and House sidebars. The first edit that saves graph data creates its Entry. Removing the last saved detail returns the card to the dotted diamond, and graph undo restores the edit and its Entry together.

Canvas card dates live on the card in the `.canvas` file. **Record edit for inspected entry** records separate edit history on the database Entry and keeps the Entry saved. To remove older empty Entries, run **Database: Review empty Canvas Entries** and confirm the proposed cleanup.

## Gallery text search

Use `node:(red blue)` to find native canvas text cards containing both terms in any order, anywhere within the same node, including on different lines. Use `nodeExact:(red blue)` or `nodeExact:("red blue")` for the contiguous phrase. Matching ignores capitalization and uses literal substrings, so `red` also matches `colored`. Searches read the stored Markdown text.

Append these filters to an existing gallery query: `:Tag{name:Work} node:(red blue)`. Multiple trailing filters, separated by whitespace or `AND`, must all match. Inside `node:()`, quoted phrases stay together: `node:("red blue" green)`. Escape literal quotes with `\"`; exact phrases preserve internal whitespace.

Native text cards and group cards can match these filters, including cards without database entries. A group matches when one text node fully inside its bounds satisfies every node clause, including text inside nested groups. Words and phrases never combine across separate child nodes. Existing tag/graph filters still apply to the group itself, and matching group previews keep all their contents. Group labels, linked notes, and media filenames are excluded from text matching.

Node filters support trailing AND conditions; Boolean operators inside their payloads are literal text. Boolean groups involving node filters, regex, and combining node filters with raw Cypher are not supported.

## Development

Use Node.js 26 and the dependencies in `package.json` (`npm install` for a fresh checkout).

| Command | Purpose |
| --- | --- |
| `npm run check` | Bundle in memory; check external adapter syntax and local source imports. Does not replace the installed bundle. |
| `npm test` | Node tests, including isolated temporary JSON/Ladybug databases and renderer-process regressions. |
| `npm run test:browser` | Isolated headless Chrome tests; requires Chrome and the installed Obsidian desktop CSS. Set `CHROME_BIN` to override Chrome's executable. |
| `npm run build` | Build the installed root `main.js` with an inline source map. |
| `npm run build:production` | Build minified root `main.js` with production React and no source map. |

This checkout is also an installed plugin directory. A build replaces `main.js`; plugin reloads are a separate action. Tests use temporary stores, not the live vault database. Browser checks use a disposable Chrome profile. Live Obsidian benchmark scripts have separate prerequisites and effects described in the benchmark index.

The pre-organization Node baseline on 2026-11-08 was **660 tests: 649 passing, 11 failing**. Existing failures concern graph removal, edge insertion, clipboard shortcuts, and the renderer entry-clipboard diagnostic. Compare names and failure details when reviewing a refactor; do not describe that baseline as green. After this organization change, 662 Node tests ran: 651 passed with the same 11 failures; all four browser checks passed.

## Source versus installed files

Edit `src/`, then build. Root `main.js` is generated. Root `tagstudio-ladybugdb.js` is authored and loaded separately at runtime; it imports shared source modules from `src/` and runtime code from `vendor/`. See the architecture guide before changing packaging or cache invalidation.

Keep `manifest.json`, `main.js`, `styles.css`, `tagstudio-ladybugdb.js`, its required `src/` modules, and `vendor/` at their installed paths. Root `data.json`, database files, compatibility exports, and recovery snapshots are local state, not example fixtures. Folder organization does not migrate those files.
