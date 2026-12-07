# Windowless Canvas display

The default editor is a browser-owned display for actual Emacs. It has **zero
graphical Emacs frames and zero Cocoa windows**. The terminal Emacs process has
an internal terminal frame for its command loop; that frame is not an OS window.
Obsidian draws the editing surface inside the Canvas node with HTML and CSS.

## Display path

1. A Python pseudo-terminal host starts isolated `emacs -nw -Q` and drains its
   terminal output. Bootstrap loads the user's Emacs configuration, records font
   attributes that terminal Emacs cannot display, and blocks native frame creation.
2. Emacs runs the user's commands and Markdown Modern. Its display exporter reads
   text properties, overlay priority, replacement strings, image objects, faces,
   cursor, line numbers, mode/header lines, search, minibuffer, and completion state.
3. The bridge decorates image objects as authenticated local assets and sends
   session-tagged JSON display snapshots through a persistent WebSocket.
4. The node's browser viewer renders the snapshot, measures cursor and table
   geometry, and reports the visible source range back to Emacs. Markdown Modern
   refontifies that range with its normal expansion to complete blocks.

The browser sends keys to Emacs's command loop rather than editing its own copy
of the document. Mouse and selection positions map back to source positions.
Canvas provides measured body and heading heights; the display retains the
user's Markdown Modern font families, faces, and theme.

## Retained resources and switching

Workspace-ready preloading starts one private Emacs process and prepares an
empty detached buffer and the main-window viewer. It does not create a Canvas
session or change a vault file. Closing retains the process and display viewer;
render publication pauses while detached. Popout documents get viewers on first
use, and only one node session is active globally.

The viewer moves with `moveBefore()` so Chromium preserves the iframe browsing
context and its WebSocket. A synchronous node-detach hook parks the viewer
before Canvas virtualizes the node. While parked, input and resize requests are
disabled. An unavailable movement API or destroyed iframe causes a viewer
rebuild, retaining the private Emacs process.

Switching quiesces viewer input, drains accepted Emacs input, saves and
synchronizes the old session, detaches it, loads the destination, then binds and
enables the viewer. One queue serializes input and lifecycle operations. Session
IDs and display generations reject old input and snapshots, including delayed
browser rendering. Active Emacs prompts and outside-edit conflicts block the
switch until resolved. Composition is committed to its original session before
quiescing. Identical-content nodes still receive a new generation and readiness
notification.

Released drafts are archived under their own `sessions/<session-id>/` directory
before shared buffer files are overwritten. The reused buffer clears Markdown
overlay registries, undo, selection, reveal state, and image-resource context.
Unloading removes viewers, hooks, and timers and stops the private process.
The user's separate Emacs server remains running.

## Supported display

| Feature | Browser display |
| --- | --- |
| Markdown Modern headings and faces | Exported fonts, variable heights, colors, and remapping |
| Markdown tables | Replacement strings, borders, source maps, and table key bindings |
| Markdown and Wiki images | Local/remote cached images and SVG display objects |
| Evil, search, Flash, undo | Actual Emacs commands, overlays, and cursor state |
| Minibuffer, Vertico, Consult | Styled text and candidates in the node's UI |
| Mode/header lines and line numbers | Exported Emacs formatting and faces |
| Graphical widgets and native popups | Additional browser renderers required |
| Multiple Emacs windows | One displayed editing surface and minibuffer |

Browser wrapping uses measured proportional fonts. It can differ from the
terminal frame's column layout, so visual-line motion commands can differ from
the browser's displayed rows. Replacement strings without source maps use
approximate pointer positioning. Full-buffer snapshots have no 80,000-character
cutoff; their serialization/repaint cost grows with document size.

## Verification commands

```sh
npm test
npm run test:display
npm run test:browser
npm run test:layout
npm run test:windowless
npm run test:long-document
node tests/obsidian-windowless-live.cjs
```

The OS-level check enumerates Quartz windows belonging to the isolated Emacs
process and checks `display-graphic-p` for every Emacs frame. It also tries
`M-x make-frame`, checks the explanatory error, and repeats enumeration after
session release. Layout checks use real Emacs and headless Chrome. The live
check measures the path through Canvas using a disposable test file.

## Measured verification

A macOS run on 2026-10-11 opened representative Canvas nodes 20 times, including
all six heading levels, bold/italic/code spans, tables, and fenced blocks.
Opening took **80 ms median, 91 ms p95, and 114 ms maximum**. The measurement
ends at the first requestAnimationFrame after the correct DOM display is painted;
it does not measure delivery to the OS compositor. The exported body/heading
heights and rendered H2–H6 heights matched Canvas's computed CSS within 0.1 px,
including an independently sized H4.

The live check retained the same iframe element, browsing context, and actual
Emacs process across switching, node virtualization, and Close/reopen after
5.5 seconds. It checked autosave, immediate typing followed by switching,
resizing, and an outside-edit conflict that blocked switching. Quartz window
enumeration for that Emacs process reported zero windows during editing,
switching, and after Close.

Complete cold preload, including the private Emacs configuration, took
**4,842 ms** in a separate OS-level check. Its 20 warm runtime openings measured
**30 ms median and 104 ms p95**, ending when the bridge received the matching
Emacs display snapshot. That check also verified zero graphical frames and
Quartz windows after an attempted native-frame command, and that unloading
stopped the private process.

The [Canvas measurement artifact](benchmarks/2026-10-11-windowless-obsidian.json)
contains the warm opening samples and phase timings. 
The final build passed 62 JavaScript regressions and 14 Emacs display tests.
Real Emacs and Chromium checks verified fonts, images, cursor geometry, Evil,
search, Flash, Vertico, Consult, and table editing. A long-document regression
verified source and navigation beyond 80,000 characters, distant headings and
fenced blocks, standard images, and Wiki images across expanded JIT blocks.
Large snapshot publication is guarded against recursive writes and schedules
its next tick after completion, so long documents do not starve input.
