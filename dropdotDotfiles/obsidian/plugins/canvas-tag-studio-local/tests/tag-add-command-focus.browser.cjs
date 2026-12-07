const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/gallery-browser.cjs');
const { modalBrowserPlugin } = require('./helpers/modal-browser-adapter.cjs');

test('Add-Tag yields editing shortcuts to Vim, date fields, and Canvas redo', async () => {
  const bundle = (await esbuild.build({
    stdin: { contents: `module.exports = {
      ...require('../src/plugin/commands/tag-add-command-context.js'),
      ...require('../src/ui/CanvasNodeDateEditor.js'),
      ...require('@codemirror/commands'), ...require('@codemirror/state'), ...require('@codemirror/view'),
      ...require('@replit/codemirror-vim')
    };`, resolveDir: __dirname }, plugins: [modalBrowserPlugin],
    bundle: true, platform: 'browser', format: 'iife', globalName: 'Test', write: false
  })).outputFiles[0].text;
  await withBrowser(async ({ evaluate, send }) => {
    await evaluate(`${bundle}
      document.body.innerHTML = '<div id="surface" tabindex="0"></div>';
      window.surface = document.querySelector('#surface');
      window.plugin = { app: { workspace: { activeLeaf: { view: {
        containerEl: surface, getViewType: () => 'tagstudio-preview-gallery-view'
      } } } }, getGalleryPresetOverwriteTargets: () => [{ canvasPath: 'a.canvas', nodeId: 'a' }],
        getEntryDetails: () => null, getFocusedTagAddTargets() { return Test.getFocusedTagAddTargets(this); } };
      window.fired = 0; window.yielded = 0;
      document.addEventListener('keydown', event => {
        if (event.ctrlKey && ['a', 'b', 'r'].includes(event.key.toLowerCase())) {
          plugin.app.lastEvent = event;
          if (Test.checkTagAddCommand(plugin, false, () => fired++)) {
            event.preventDefault();
            event.stopPropagation();
          }
          else yielded++;
        }
      }, true);
      window.editor = new Test.EditorView({ state: Test.EditorState.create({
        doc: 'one\\ntwo\\nthree', extensions: [Test.vim()]
      }), parent: surface });
      editor.focus();
    `);
    const key = async (key, modifiers = 0) => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, modifiers, windowsVirtualKeyCode: key === 'Escape' ? 27 : key.toUpperCase().charCodeAt(0) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers });
    };
    assert.equal(await evaluate('Test.getCM(editor).state.vim.insertMode'), false);
    await key('b', 2); await key('a', 2);
    await evaluate("Test.Vim.handleKey(Test.getCM(editor), 'i')");
    assert.equal(await evaluate('Test.getCM(editor).state.vim.insertMode'), true);
    await key('b', 2); await key('a', 2);
    await evaluate(`window.date = new Test.CanvasNodeDateEditor(plugin, { label: 'Date', value: '2026-11-10', save: async () => {} }); date.open();`);
    await key('b', 2); await key('a', 2);
    assert.equal(await evaluate('fired'), 0);
    assert.equal(await evaluate('yielded'), 6);
    await evaluate('(async () => { await date.finish(); surface.focus(); })()');
    await key('b', 2);
    assert.equal(await evaluate('fired'), 1);

    // Use the same Ctrl+R key for the command and for Vim redo inside a Canvas card.
    await evaluate(`
      editor.destroy();
      surface.innerHTML = '<div class="canvas-node is-editing"></div>';
      window.card = surface.firstElementChild;
      const selected = { id: 'card', isEditing: true };
      const canvas = { wrapperEl: surface, selection: new Set([selected]) };
      Object.assign(plugin.app.workspace.activeLeaf.view, { getViewType: () => 'canvas', canvas });
      plugin.getActiveCanvasContext = () => ({ canvas, file: { path: 'test.canvas' }, nodeIndex: new Map() });
      plugin.getSelectedNodeIds = () => ['card'];
      plugin.isIgnoredCanvasNode = () => false;
      window.editor = new Test.EditorView({ state: Test.EditorState.create({
        doc: 'initial', extensions: [Test.history(), Test.vim()]
      }), parent: card });
      editor.focus();
      Test.Vim.handleKey(Test.getCM(editor), 'A');
    `);
    await send('Input.insertText', { text: ' edit' });
    await key('Escape');
    await key('u');
    assert.equal(await evaluate('editor.state.doc.toString()'), 'initial');
    await key('r', 2);
    assert.equal(await evaluate('editor.state.doc.toString()'), 'initial edit');
    assert.equal(await evaluate('fired'), 1);

    await evaluate(`
      editor.destroy();
      plugin.app.workspace.activeLeaf.view.canvas.selection.values().next().value.isEditing = false;
      card.classList.remove('is-editing');
      surface.focus();
    `);
    await key('r', 2);
    assert.equal(await evaluate('fired'), 2);
  });
});
