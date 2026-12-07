# Canvas Jumplist

Standalone Obsidian plugin extracted from Canvas Filter. Enable **Canvas Jumplist** in Community plugins. The bundled `main.js`, `manifest.json`, and `styles.css` are ready to load; no build or npm installation is needed to use the plugin. Source lives in `src/`. For development, run `npm install` and `npm run build`.

It keeps the last 50 Canvas node visits in memory. History clears when this plugin unloads or Obsidian restarts, matching the original feature. Deleted nodes are skipped. Canvas and folder renames update existing targets. Back/Forward navigation does not record itself or erase forward history.

Commands:

- Canvas Jump Back (Jumplist): `canvas-jumplist:jump-back`
- Canvas Jump Forward (Jumplist): `canvas-jumplist:jump-forward`
- Zoom to selection and record in jumplist: `canvas-jumplist:zoom-and-record`
- Open Canvas Jumplist: `canvas-jumplist:open-panel`

Assign shortcuts in Obsidian's Hotkeys settings. The former Canvas Filter command IDs (`canvas-filter:tagstudio-jump-back`, `canvas-filter:tagstudio-jump-forward`, and `canvas-filter:tagstudio-zoom-and-record`) have moved to the commands above.

Works without Canvas Filter. When both are enabled, Canvas Filter's optional recording hooks call `app.plugins.getPlugin('canvas-jumplist')?.record(canvasPath, nodeId)` for gallery selections and tag actions. The standalone plugin owns all history, recording observation, navigation, commands, and its sidebar. Non-Canvas gallery files are not added. Canvas Filter's ignored-node policy is respected when that plugin is available.

This is independent of **Vim Jumplist**, which also records text cursor positions, Vim motions, and viewport history. No Vim mappings or automatic Ctrl-O/Ctrl-I bindings are installed here.

After installing the extracted plugin, reload Canvas Filter once (or restart Obsidian) so its old in-memory implementation and commands are replaced by the bridge. Installing this folder does not change the enabled-plugin list or other plugin settings.

Run `npm test` to exercise history, Canvas navigation, selection observation, and lifecycle cleanup with mocked Obsidian APIs. Tests do not open a real vault or database.
