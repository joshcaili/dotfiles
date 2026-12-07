# SVG Paste

Copy raw SVG markup, then press **Cmd+V** or **Ctrl+V** in a Markdown note or while editing the text in a Canvas card. The plugin saves the SVG in the vault’s configured attachment location and inserts a wiki image embed such as `![[image.svg]]`.

SVG Paste uses the folder of the note or Canvas for relative attachment locations. Obsidian chooses an available name when `image.svg` already exists.

## Install manually

Copy `main.js` and `manifest.json` into `.obsidian/plugins/svg-paste` in your vault. Open **Settings → Community plugins** and enable **SVG Paste**. This version targets Obsidian desktop 1.14.4 or newer.

## Development

From this directory, run `npm install`, `npm run check`, `npm run test:browser`, and `npm run build`. The browser tests use this repository’s Chrome harness. Set `CHROME_BIN` if Chrome is installed in a different location.
