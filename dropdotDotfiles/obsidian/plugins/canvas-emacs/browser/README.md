# Emacs browser display

This is the default Canvas editor. An isolated Emacs process runs on a private
pseudo-terminal with no graphical frame or Cocoa window. Chromium renders its
exported display properties inside the node. There is no ScreenCaptureKit,
Screen Recording permission, Docker, or native framebuffer in this path.

Double-click, Enter, focused-node creation, and **Edit selected Canvas node in
Emacs (windowless)** use this editor. See [the integration README](../README.md) for controls, setup, saved
text, and recovery, and [WINDOWLESS.md](../WINDOWLESS.md) for the protocol.

## Emacs configuration and typography

The private process starts with `-nw -Q`, loads your actual `early-init.el` and
`init.el` from `~/.config/emacs`, and completes Elpaca's configuration queues.
The bootstrap records explicit font settings because terminal Emacs cannot
provide graphical font metrics. TTY font resets are excluded from those records.
On macOS, face point sizes map to logical pixels using Emacs's NS convention.

The integration applies the measured Canvas body and six heading heights to
Markdown Modern's faces. It keeps the configured font families and theme, and
updates these heights if Obsidian's typography changes. The browser measures
glyph and gutter rectangles for cursor sizing and respects Emacs's line spacing.
Cursor shape follows Evil. Theme changes inside this process update the editor
palette. An unsaved theme change in a separate graphical Emacs session does not
change this process's startup theme.

Emacs controls commands, editing, undo, search, completion, and Markdown Modern's
rendering. The browser displays the formatted mode line, header line, echo area,
Evil/isearch queries and matches, and active minibuffer. Vertico's count,
candidates, faces, and selection are exported. `SPC f g` uses the configured
Consult line search. Cmd-J invokes the configured Flash jump; label input and
Escape reach its character reader. Flash uses the Canvas-visible source range,
updated on browser scrolling.

Cmd-C and the Copy menu copy selected Markdown source to the macOS clipboard.
Emacs `M-w` and Evil `y`/`yy` also update the system clipboard. Copying uses
source positions, so formatting hidden by Markdown Modern is preserved.

The gutter uses the actual line-number setting, including relative numbers and
the absolute current line. Hl-Line paints the whole source row, including blank
lines and empty EOF. Overlay priority, before/after strings, and Flash label
faces are retained. Markdown Modern uses JIT rendering for the visible source
range and expands it to complete tables, fenced blocks, and image regions.

The table minor mode remains active: Tab moves between cells, RET inserts
`<br>`, and `C-c C-c` aligns. Table replacement strings preserve their faces,
borders, multiline layout, and source-to-display cursor maps. The browser
provides a measured table width as the node resizes.

Image display objects are exported to the browser. Relative Markdown images
resolve from the original note or Canvas directory; Obsidian's metadata supplies
attachment paths. Wiki embeds support `![[image|WIDTH]]` and
`![[image|WIDTHxHEIGHT]]`. Images, including generated SVG data, are served as
authenticated loopback assets, limited to 20 MiB each. Supported formats are PNG,
JPEG, GIF, SVG, WebP, AVIF, BMP, and ICO. Remote images retain Markdown Modern's
fetch/cache behavior in the private session directory.

## Lifecycle and display scope

The process is preloaded once and retained between node sessions. One connected
viewer per Obsidian document moves between nodes and a parking container. Its
iframe context and WebSocket remain connected during switching and Close/reopen.
Publication pauses while detached. Accepted input and lifecycle operations share
one queue; every input and render snapshot has a session ID and generation.
Changing nodes clears overlay registries, reveal state, selection, undo history,
resource context, and viewer readiness state before the new binding.

The renderer supports text faces and remapping, string replacements,
before/after strings, image objects, and mapped table displays. Arbitrary
graphical widgets, non-image display objects, native graphical popups, and full
multi-window layouts need additional browser renderers. Commands that request
a native frame produce an explanatory echo-area error. Browser line wrapping
can differ from the terminal window's wrapping, so Emacs commands that move by
visual lines can move differently from the displayed browser rows. Position
mapping inside replacement strings without source maps is approximate.

Complete display snapshots include the entire source buffer; visible-region
fontification does not impose the old 80,000-character cutoff. Larger documents
can therefore cost more to serialize and repaint.

The bridge binds only to loopback, authenticates its HTTP and WebSocket routes,
and accepts WebSocket connections from its own loopback origin. Emacs input uses
a private Unix socket. Temporary node/draft files stay in a private
`canvas-emacs-browser-*` directory, and released sessions have separate recovery
archives. Shutdown terminates only this isolated terminal Emacs process.

## Development and checks

From `emacs-canvas`:

```sh
npm run build
npm test
npm run test:display
npm run test:browser
npm run test:layout
npm run test:windowless
npm run test:long-document
```

Run `npm run build` in the Canvas Emacs plugin directory and reload Canvas Emacs
to load integration changes. `test:browser` launches real terminal Emacs with a DOM and WebSocket
viewer. `test:display` runs Elisp regressions for overlay precedence, empty
overlays, and replacement maps. `test:layout` uses isolated headless Chrome and
real terminal Emacs to check image decoding and cursor/row geometry; it writes
`/private/tmp/canvas-emacs-browser-layout.png`. `test:windowless` checks the
private Emacs process's absence of graphical frames and Quartz windows before
and after a blocked frame command and session release. These checks do not
borrow the user's graphical Emacs server or change the live Obsidian workspace.

`node tests/obsidian-windowless-live.cjs` additionally exercises the default display in a
disposable live Canvas. Keep Obsidian in the foreground while Canvas renders
its nodes.
