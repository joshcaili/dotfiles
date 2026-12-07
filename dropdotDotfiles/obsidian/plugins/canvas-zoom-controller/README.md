# Canvas Zoom Controller

Shows the active Canvas zoom percentage and optionally applies a default zoom when opening a canvas. Click the status-bar percentage to reset to the configured zoom.

**Zoom out around cursor** is enabled by default. It keeps the point under the pointer in place when scrolling to zoom out. Turn it off in Canvas Zoom Controller settings to zoom out around the center of the viewport.

## Select group contents

Select one or more groups and press Cmd+A (Ctrl+A on Windows or Linux) to select those groups and all fully enclosed nodes. The command palette also provides **Select contents of selected groups**.

## Scroll during native selection

Start a plain left-drag selection on empty canvas space, keep the mouse button held, and scroll with the mouse wheel or trackpad. Horizontal and vertical scrolling pan the canvas at its current zoom, and the native marquee updates even if the pointer stays still. Existing native edge auto-pan remains available.

Release to finish or press Escape to cancel using native Canvas behavior. Wheel panning during selection is enabled automatically for native mouse marquees.

## Add to a selection

Hold **Shift** and left-drag from empty canvas space. Fully enclosed nodes are highlighted as a preview and added to the existing native selection when you release the mouse. Drag near an edge to pan automatically, or release, pan normally, and repeat to select another region.

Press **Escape** to cancel the current drag. Existing selected nodes and edges remain selected. Ordinary dragging, Cmd/Ctrl+click, and gestures starting on cards or controls retain their native behavior. The marquee is temporary and does not modify the canvas file or create a group.

The gesture is enabled by default and needs no new settings. After installing an updated bundle, reload this plugin in Obsidian to use it.

## Development

Use Node.js 26. Install with `npm install --legacy-peer-deps`; the existing Obsidian type package declares CodeMirror peer versions that differ from this project's installed versions.

- `npm run check`: TypeScript validation of authored entry points, without output.
- `npm test`: source-bundled Node/JSDOM tests; does not replace the installed bundle.
- `npm run test:browser`: headless Chrome tests with real mouse input and a disposable profile. Set `CHROME_BIN` to override the macOS default executable.
- `npm run build`: build the installed `main.js` after checks pass.

Edit `main.ts`, `additive-selection.ts`, `selection-geometry.ts`, `native-marquee-scroll.ts`, and `styles.css`; `main.js` is generated. Tests use isolated Canvas adapters and do not open, save, or reload the live vault. Browser coverage verifies gesture handling against an isolated adapter; actual Obsidian integration still needs a check after a deliberate plugin reload.
