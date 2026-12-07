# Flash local visual-jump fix

Visual jumps use a Vim motion on the active editor adapter. Vim owns the inclusive
selection endpoint, anchor, visual line/block modes, and subsequent operations.
Both Flash and Jump to Anywhere use the same jump method. Ordinary cursor jumps
retain the existing Live Preview positioning behavior.

`src/main.js` preserves the installed plugin code with the jump integration;
`src/visual-jump.cjs` owns the added motion. Root `main.js` is bundled and has no
new runtime dependencies. Edit source, then rebuild.

Development commands (from this folder):

```sh
node tools/build.cjs
node --test tests/lifecycle.test.cjs
node --test tests/visual-jump.browser.cjs
```

Build/browser checks use esbuild and CodeMirror packages from the adjacent
`canvas-filter` development package. Set `FLASH_TEST_DEPENDENCIES` to the absolute
path of another package.json with those development dependencies if needed.
Browser checks require Chrome (`CHROME_BIN` overrides its executable) and the
installed Obsidian archive (`OBSIDIAN_ASAR` overrides its path). They run in a
disposable browser profile and never open or change vault contents. The Obsidian
Vim tests run its shipped Vim code with a CodeMirror adapter and a minimal host.

The pre-fix package, restored before these changes, is archived under `backups/`.
