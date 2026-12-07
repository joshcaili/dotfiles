# Git Graph display for Magit

This extension draws [Git Graph](https://github.com/git-bahn/git-graph) branch
lanes over **native Magit log buffers**. The graph appears before the existing
hash, refs, and subject. Magit still owns the text, sections, selection,
navigation, transient menus, revision display, and Git operations.

No installed Magit files are patched. A small Emacs adapter and a separate Rust
layout executable contain all integration code.

## Build and enable

Requirements: Emacs 29.1+, Magit 4.x and its dependencies, Git, Rust/Cargo 1.88+
(the locked dependencies require 1.88), and a native C toolchain for libgit2.
The Git Graph CLI is optional; it is only used for differential tests.

From this directory:

```sh
cd helper
CARGO_HOME="$PWD/.cargo-home" cargo build --release --locked
```

The initial build downloads dependencies. Subsequent builds can add `--offline`.
The executable is `helper/target/release/magit-git-graph-layout`. Build explicitly;
opening a log never downloads packages or invokes Cargo. Keep `Cargo.lock` with
the source; `.cargo-home`, `target`, and Emacs bytecode are ignored build files.

This Emacs configuration manages Magit explicitly with `:ensure t` and enables
the extension in `init.el`. This registration is necessary after a fresh startup;
the graph extension does not install or activate Magit itself. For another
configuration, add the following after Magit loads, using your installation path:

```elisp
(with-eval-after-load 'magit
  (add-to-list 'load-path "/absolute/path/to/magit-git-graph/")
  (require 'magit-git-graph)
  (global-magit-git-graph-mode 1))
```

Open logs through the normal Magit commands. `M-x magit-git-graph-mode` toggles
the appearance for the current buffer. `M-x global-magit-git-graph-mode` toggles
it across regular logs. Disabling restores the native appearance immediately.
`M-x magit-git-graph-status` explains whether the current log is decorated,
waiting for layout, or using native rendering, and why.

## Appearance and supported views

Use `M-x customize-group RET magit-git-graph RET`, or set these variables and
refresh the log with `g`:

```elisp
(setq magit-git-graph-style "normal" ; also round, bold, double, ascii
      magit-git-graph-model "git-flow" ; also simple, none, or a TOML filename
      magit-git-graph-color t
      magit-git-graph-timeout 15)
```

Custom TOML files use Git Graph's model format. You can pass an existing file
from its models directory; the helper never reads or writes Git Graph's
configuration. Basic graph colors use the active theme's ANSI **foregrounds**;
extended colors use the xterm palette. Refresh after a theme change. Set
`magit-git-graph-executable` if you install the helper elsewhere.

Regular branch, all-branch, and revision-range graph logs are supported, with
Magit's original commit limit and order. The accepted log options are `--graph`,
`--decorate`, `--color`, `-nN`, `--max-count=N`, and Magit's topo/date/author-date
order settings. The graph-color customization governs the overlay palette;
native log arguments and their saved values are never rewritten.

The following retain Magit's normal rendering and interactions:

- File/path logs and history-simplifying filters, first-parent, reverse order,
  patch/stat/header views, and options outside the validated set.
- Non-topological input, unsupported object IDs (the pinned engine uses SHA-1),
  or topology the engine cannot safely lay out.
- Remote/TRAMP repositories, missing/failed/timed-out helpers, and unfamiliar
  Magit rendering structures.

Status summaries, refs buffers, reflogs, and commit-selection buffers are left
alone. Magit's right margin, labels, commit messages, and keybindings stay native.
Fonts should give the chosen graph characters a single monospace cell. If your
font lacks box-drawing glyphs, select `ascii`.

## Integration and protocol

1. A read-only before-advice on `magit-log-wash-log` records Magit's exact graph
   prefixes before the normal washer runs. Errors in this adapter cannot abort
   native rendering.
2. `magit-refresh-buffer-hook` validates the resulting native commit sections.
   Emacs batch-reads metadata for exactly those hashes with `git log --no-walk`
   and obtains branch/tag metadata with `for-each-ref`.
3. The helper assigns branch tracks using supplied topology and the pinned
   [gleisbau](https://github.com/git-bahn/gleisbau) engine. It opens no repository,
   runs no Git commands, and never chooses, adds, removes, or reorders commits.
4. Emacs validates the complete response, adds colored graph prefixes and
   connector rows with overlays, and hides only native graph spans. The original
   buffer text/properties, section objects/bounds, refs, and command maps remain
   intact. Connector rows are anchored to the owning commit's newline, so mouse
   selection resolves to that commit.

The helper accepts one UTF-8 JSON request on stdin, ending at EOF:

```json
{
  "version": 1,
  "commits": [{"id": "<full SHA-1>", "parents": [], "summary": "root"}],
  "refs": [{"id": "<full SHA-1>", "name": "main", "kind": "local"}],
  "model": "git-flow",
  "style": "normal"
}
```

Commits are ordered child-before-parent. Parent IDs may be outside the displayed
range; they do not become additional rows. Ref kinds are `local`, `remote`, and
`tag`; names match Git Graph's track names (`origin/main`, `tags/v1`). Optional
`model_toml` supplies the contents of a custom model and overrides `model`.

Successful stdout is a single object:

```json
{"version":1,"status":"ok","rows":[{"id":"<full SHA-1>","lines":[[{"text":"●","color":12}]]}]}
```

Each row has one node line followed by any connector lines; cells are text spans
with xterm color indices or `null` for uncolored spaces. Errors use
`status: "unsupported"`, an empty `rows` array, and a `message`. No commit row
content, interactive state, or commands are accepted from the helper.

Metadata/layout runs asynchronously. Each result must match the buffer's refresh
generation, text tick, root section, history arguments, and display settings.
Refresh, disablement, mode change, or buffer destruction cancels pending work;
the timeout also cancels a helper after options change. Native output remains
visible until a complete valid layout is available.

Since only the display changes, copying a region copies the original Magit text,
including its native ASCII graph. Magit's copy-revision command still copies the
native commit hash. Overlay connector lines are not extra selectable commits.

## Testing and updating

From the Emacs configuration root:

```sh
python3 -m unittest discover -s lisp/magit-git-graph/tests -p 'test_*.py' -v
emacs -Q --batch -l lisp/magit-git-graph/tests/run-tests.el
```

The Emacs runner discovers this configuration's `elpaca/builds` without loading
`init.el`. Set `MGG_DEPENDENCIES` to a different directory of installed package
directories. To test an independent Magit checkout, also set
`MGG_MAGIT_SOURCE=/absolute/path/to/magit` (containing `lisp/`).

The Python suite compares lane geometry and per-character color roles against
Git Graph across five styles, three models, deleted refs, nested merges, and
truncated history. It also checks malformed requests, empty/detached graphs, and
unsupported topology. The CLI parity test is skipped if Git Graph is absent.

ERT checks native text including properties, every section identity/bound/keymap,
refs and command targets; navigation, regions, copying/revision display, refresh,
and commit limits; invalid/stale/partial responses; helper crashes/timeouts;
and cleanup/toggles/mode exclusions. Git operation tests run only inside
disposable repositories.
The local configuration also has a fresh-process startup regression test that
bootstraps only Elpaca, evaluates the actual Transient and Magit declarations,
and verifies that Magit status opens with the graph extension configured.

After updating Magit, rerun ERT and open a branch/merge log. Verify graph-node and
connector clicks, highlighting, region selection, scrolling, and resizing in
your Emacs build. An unknown row structure falls back to native Magit rather
than guessing boundaries. The only non-public rendering dependencies are
isolated in the capture/section validation adapter, so an upstream adjustment
does not require merging a Magit fork.

For helper updates, change the pinned gleisbau version deliberately, regenerate
and retain `Cargo.lock`, review the metadata-only track adapter against upstream,
rebuild, and run both suites plus:

```sh
cd helper
CARGO_HOME="$PWD/.cargo-home" cargo fmt --check
CARGO_HOME="$PWD/.cargo-home" cargo clippy --locked --offline --all-targets -- -D warnings
```

The layout dependency and adapted first-parent tracing code are MIT licensed;
see `LICENSE.gleisbau` for the required attribution. The Emacs extension is
GPL-3.0-or-later as indicated in its source header.
