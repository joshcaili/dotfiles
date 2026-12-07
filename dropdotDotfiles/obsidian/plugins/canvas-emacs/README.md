# Windowless Emacs inside Obsidian Canvas

This is the independent **Canvas Emacs** Obsidian community plugin (ID
`canvas-emacs`). Enable or disable it in Settings → Community plugins.
Canvas Filter / Canvas Tag Studio has no dependency on this plugin and no
longer registers its commands, starts Emacs, or intercepts Canvas editing.

Canvas nodes now use an actual Emacs process with a browser display by default.
Emacs runs on a private pseudo-terminal, and the editor inside Obsidian draws
Markdown Modern's text properties, faces, overlays, tables, and images.
It creates **no Cocoa window or graphical Emacs frame** and needs **no Screen
Recording permission, Docker, VM, XQuartz, or VNC server**.

Your `~/.config/emacs` configuration supplies Markdown Modern, Evil, keymaps,
theme, mode line, search, and completion behavior. The browser uses the fonts
and face properties exported by Emacs. Body and heading heights follow the
current Canvas typography while retaining your configured font families.
See [WINDOWLESS.md](WINDOWLESS.md) for the display architecture and supported UI.

## Use

Create a focused text node, double-click a text or whole Markdown file node,
or press Enter on a selected node to open Emacs inside it. Creating a card from
Canvas's menu or double-clicking blank Canvas space also opens the editor.
Background imports with `focus: false` keep their usual behavior.
The command palette provides **Edit selected Canvas node in Emacs (windowless)**.

* Autosave runs half a second after typing pauses and synchronizes automatically.
* Paste clipboard images with **Command-V** (Ctrl-V on Windows/Linux). Images
  up to 20 MiB are saved using Obsidian's attachment-folder setting and inserted
  as Markdown embeds. Switching or closing waits for accepted image pastes.
* Double-click another supported node to save the current node and move the editor.
* `C-x C-s`: save immediately and synchronize to the node or linked Markdown file.
* `C-g`: save, synchronize, and close the embed, restoring the regular node.
  The editor fills the node without an extra toolbar.
* `C-c C-c` also saves and closes; inside a table it retains your table alignment binding.
* `C-c C-k` leaves without forcing a final save; earlier autosaves remain.
* **Toggle opening Canvas nodes in Emacs** turns automatic opening off/on.

The opening toggle lasts until the plugin reloads. To keep the entire embed
disabled across restarts, disable **Canvas Emacs** in Community plugins.

One node editor is active at a time. Keyboard input, Unicode composition,
paste, mouse positioning, and selection go through Emacs. The editor follows
the node's dimensions and Canvas zoom, and the node border remains available
for resizing. Heading/block-specific file nodes, PDFs, links, and groups keep
their usual Canvas behavior.

## Runtime and setup

After Obsidian's workspace is ready, the plugin starts its private Emacs process
and preloads the main-window viewer without opening a node session or changing
vault files. The Emacs process, buffer, iframe browsing context, and WebSocket
remain available across switching and Close/reopen, until plugin unload or
Obsidian exit. Display publication pauses while no node is attached. Popout
windows receive a viewer on first use.

The plugin moves each viewer between nodes and a hidden parking container with
Chromium's state-preserving `moveBefore()`. It disables input and resize requests
while parked. If movement is unavailable or the iframe is destroyed, the viewer
is rebuilt while its Emacs process remains available. Startup failure leaves
Canvas usable; a deliberate editor opening retries.

This process loads your actual `early-init.el` and `init.el` and completes Elpaca's
configuration queues. It does not borrow or reconfigure your graphical Emacs
server. Desktop restoration and server startup are disabled in this private
process; history and bookmark writes use its recovery directory. Unloading
stops only this integration's Emacs process and bridge.

Runtime prerequisites are Node, Emacs, and Python 3. Defaults are
`/opt/homebrew/bin/node`, `/opt/homebrew/bin/emacs`, and `/usr/bin/python3`.
Set `CANVAS_EMACS_NODE`, `CANVAS_EMACS_BINARY`, `CANVAS_EMACS_PYTHON`, or
`CANVAS_EMACS_CONFIG` in Obsidian's launch environment for other paths.
No network service or CDN is needed during editing.

From this directory:

```sh
npm install --ignore-scripts
npm run setup
```

This directory contains both the source repository and the installed plugin.
`npm run build` updates `main.js` and the generated `emacs-canvas/` runtime
in place. Both generated outputs are ignored by Git; edit `plugin/` and `browser/`
for integration and display changes. All build and test dependencies belong here.

To build a separate package for inspection:

```sh
npm run build:plugin -- /tmp/canvas-emacs-package
```

Restart Obsidian, then enable **Canvas Emacs** in Community plugins if desired.
It ships disabled until you enable it. Disabling it stops its private Emacs
process, bridge, and viewer. Canvas Filter can remain enabled independently.

## Saved text and recovery

Changes save after a half-second pause and synchronize on the next poll,
normally within about 1.2 seconds. Switching or closing flushes accepted input
and the latest text before loading another node. Session IDs and display
generations keep delayed input and display updates attached to their original
session.

Before applying an update, the integration compares the destination with the
last text it wrote. An outside edit stops synchronization and blocks switching;
the outside version is kept. Copy or recover the Emacs draft before closing.
The conflict notice provides its recovery path. Linked file writes use
Obsidian's atomic `vault.process`.

Private `canvas-emacs-browser-*` directories under `/private/tmp` contain
`node.md` (last saved text) and `draft.md` (latest changed text). Before another
node uses these shared files, the released session is archived under
`sessions/<session-id>/`, with its saved text, draft, and completion result when
present. Archives remain available after close/unload. A sudden crash can
interrupt the most recent draft write.

The temporary buffer resolves standard Markdown and Wiki-image paths from the
original note or Canvas and Obsidian's attachment metadata. It is a snapshot;
special file-local behavior from the original Markdown file may not carry over.

## Verification

```sh
npm test
npm run test:display
npm run test:browser
npm run test:layout
npm run test:windowless
npm run test:long-document
node tests/obsidian-windowless-live.cjs
```

The automated checks cover synchronization, outside edits, draft archives,
session generations, persistent viewers, input draining, and composition.
The display checks exercise real terminal Emacs with Markdown Modern, Evil,
Vertico, Consult, Flash, table bindings, images, fonts, and cursor layout.
The macOS windowless check enumerates Quartz windows for the private process,
checks that Emacs reports zero graphical frames, and attempts a blocked native
frame command. The live check uses a disposable Canvas in Obsidian, then removes
the fixture and restores the previous tab.

Canvas's internal node elements, `getData`, `setData`, and `requestSave` are used
for text nodes. Obsidian updates may require adjustments to those hooks.
