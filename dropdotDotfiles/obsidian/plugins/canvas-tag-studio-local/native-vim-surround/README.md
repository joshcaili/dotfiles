# Native Vim Surround

Native Vim Surround adds four surround commands to Obsidian’s built-in Vim mode in editable Markdown panes and native Canvas text cards. It uses the motion ranges, text objects, counts, and undo history of the focused editor. Its settings page contains a complete usage guide.

| Keys | Result |
| --- | --- |
| `ys{motion}{key}` | Add a pair around a Vim motion or text object. Try `ysiw)` for the current word, `ys2w"` for a counted motion, or `ys3iw]` to wrap two words in square brackets. |
| `ds{key}` | Remove the enclosing or next pair. `2ds)` removes the second enclosing parenthesis pair. |
| `cs{old}{new}` | Change the enclosing or next pair. `2cs)]` changes the second enclosing parenthesis pair to square brackets. |
| Visual `S{key}` | Wrap the exact characterwise selection or put delimiters on separate lines around a linewise selection. |

The opening keys `(`, `[`, `{`, and `<` add one inner space on each side. The corresponding closing keys make a tight surround. For delete and change, opening keys trim adjacent inner spaces and tabs while preserving newlines and indentation on the closing delimiter’s own line. Closing keys preserve the inner whitespace. Other printable single characters, such as `"`, form symmetric pairs. Symmetric pairs are matched left to right on the cursor’s line, skipping backslash-escaped delimiters. Bracket pairs can nest and span lines. Delete and change counts start at the innermost enclosing pair. If none encloses the cursor, these commands search forward from the cursor and count complete pairs in opening order. Bracket search can continue onto later lines. If the requested enclosing depth or forward pair is missing, the command leaves the document unchanged. For `ys`, counts follow the selected native Vim motion or text object.

For linewise surrounds, the delimiter lines use the first selected line’s indentation. Each completed edit is one undo step. Press `Esc` to cancel while entering delimiters. Switching editors, closing the editor, or changing its document also cancels pending input.

Competing mappings for the surround keys are unsupported in v1. Flash’s normal-mode `s` can coexist with the surround commands. Visual block, `yss`, aliases, multi-character surrounds, tag or function prompts, dot-repeat, and macros are outside v1. Surround edits leave Vim registers untouched. Vimrc Support is optional.

## Install or reload

1. Create `<vault>/.obsidian/plugins/native-vim-surround/` in the vault you want to use. Copy this directory’s `manifest.json` and built `main.js` into it.
2. Open or restart desktop Obsidian. Enable **Vim key bindings** under **Settings → Editor**, then enable **Native Vim Surround** under **Settings → Community plugins → Installed plugins**. Select the plugin’s settings gear to open its in-app usage guide.
3. For an update, replace the two installed files and toggle the plugin off and back on. Restart Obsidian if it has yet to discover the plugin directory.

## Develop and test

Use Node.js 26. Run these commands from this project directory.

```sh
npm install
npm run check
npm test
npm run test:browser
npm run build
```

The browser harness uses a disposable headless Chrome profile, the Vim engine and CodeMirror adapter from the desktop Obsidian archive, and separate Markdown-style and Canvas-style editor fixtures. Set `CHROME_BIN` or `OBSIDIAN_ASAR` to override the macOS defaults. Set `FLASH_TEST_ENTRY` to an installed Flash bundle to exercise its actual binding registration. The harness uses the adjacent Flash installation when available.

## Manual smoke test

Use a scratch Markdown note and a native text card in a scratch Canvas.

1. Begin in the Markdown source editor with `alpha beta gamma`. Try `ysiw)`, `cs)[`, and `ds[`. Check that each edit returns to normal mode and that `u` and `Ctrl-r` undo and redo one edit at a time.
2. Add `(outer (word))`. Put the cursor inside `word` and try `2ds)`. Place the cursor before `(word)` and try `cs)]` to check the forward fallback. Test a backward characterwise selection with `v`, `h`, and `S"`. Use `V` over multiple indented lines and try `S{`.
3. Start editing the native Canvas text card, repeat the surround and undo sequences, and finish editing. Reopen the card and check that its text persisted.
4. In the card, type `ysiw` and press `Esc`. Repeat and switch to the Markdown pane before typing a delimiter. Return to the card and confirm its text is unchanged. Try again while leaving or closing the card editor.
5. Disable the plugin, return to Markdown, and press `vS`. Confirm native Visual `S` acts. Re-enable and confirm `ysiw)` works again. With Flash enabled, confirm normal-mode `s` still starts Flash.

