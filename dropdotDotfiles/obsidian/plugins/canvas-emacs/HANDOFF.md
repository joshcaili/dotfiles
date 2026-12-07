# Canvas Emacs maintenance

Canvas Emacs is an independent Obsidian plugin. Its only editor is the windowless
browser display, backed by one isolated terminal Emacs process and a private Unix
socket. Read README.md and WINDOWLESS.md for architecture, controls, and recovery.

Build with `npm run build`; reload plugin ID `canvas-emacs`. The build packages
only the windowless runtime and removes obsolete capture assets from an existing
installation. Preserve unrelated edits and private recovery directories.

Run `npm test`, `npm run test:display`, `npm run test:browser`,
`npm run test:layout`, `npm run test:windowless`, and
`npm run test:long-document`. Live checks use disposable Canvases and must restore
the previous tab: tests/obsidian-windowless-live.cjs and
tests/obsidian-image-paste-live.cjs. Save and close any existing embedded draft
before reloading. Never terminate or reconfigure the user's graphical Emacs.

The WebSocket route is `/editor`; viewers explicitly bind a session ID and display
generation before sending input. Keep session isolation, retained viewer/process
reuse, outside-edit conflict protection, and recovery archives intact.

## Verified removal — 2026-10-25

The native capture implementation, binaries, viewer, command, legacy URL binding,
and native-only documentation/tests are removed. Needed keyboard and protocol
helpers now live in browser/. Both the installed runtime and dist package were
rebuilt, and Canvas Emacs was reloaded. Only the windowless edit command and
opening toggle are registered.

Validation passed: 62 JavaScript tests; 15 Emacs display tests; real browser smoke,
Chrome layout, windowless process/Quartz enumeration, and long-document checks;
and live Obsidian saving/switching/conflict and image-paste checks. Zero graphical
Emacs windows were confirmed. Packaging tests cover fresh installation and cleanup
of stale capture assets during upgrades while retaining recovery files.

The user's open embedded editor was saved and closed before reload. A pre-edit
source backup is at /private/tmp/canvas-emacs-before-native-removal-20261025.tgz.
Existing unrelated changes were preserved.
