const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { loadSource } = require('./helpers/load-source.cjs');
const { getFocusedTagAddTargets, checkTagAddCommand } = loadSource('src/plugin/commands/tag-add-command-context.js');
const { syncSavedAddTagCommands } = require('../src/plugin/saved-add-tag-commands.js');

function fixture(type = 'canvas') {
  const dom = new JSDOM('<div id="view" tabindex="0"></div>');
  const doc = dom.window.document, containerEl = doc.querySelector('#view');
  const canvas = {}, view = { containerEl, canvas, getViewType: () => type };
  const plugin = { app: { workspace: { activeLeaf: { view } } },
    getActiveCanvasContext: () => ({ canvas, file: { path: 'a.canvas' }, nodeIndex: new Map([['a', {}]]) }),
    getSelectedNodeIds: () => ['a', 'b'], isIgnoredCanvasNode: (_, node) => !node,
    getGlobalTagAddTargets() { throw new Error('Must not fall back to retained targets'); },
    getFocusedTagAddTargets() { return getFocusedTagAddTargets(this); } };
  containerEl.focus();
  return { dom, doc, containerEl, view, plugin };
}

test('canvas selection is filtered and check-only calls have no effects', () => {
  const f = fixture();
  assert.deepEqual(f.plugin.getFocusedTagAddTargets(), [{ canvasPath: 'a.canvas', nodeId: 'a' }]);
  let calls = 0;
  assert.equal(checkTagAddCommand(f.plugin, true, () => calls++), true);
  assert.equal(calls, 0);
  checkTagAddCommand(f.plugin, false, targets => { calls++; assert.equal(targets.length, 1); });
  assert.equal(calls, 1);
  f.plugin.getSelectedNodeIds = () => [];
  assert.equal(checkTagAddCommand(f.plugin, false, () => calls++), false);
  assert.equal(calls, 1);
});

test('text, Vim normal-mode surfaces, search, dates, and unrelated focus suppress the command', () => {
  const f = fixture();
  for (const html of ['<input>', '<textarea>', '<select><option>a</option></select>',
    '<div contenteditable="true" tabindex="0"></div>', '<div class="cm-editor"><div contenteditable="false" tabindex="0"></div></div>']) {
    f.containerEl.innerHTML = html;
    (f.containerEl.querySelector('[tabindex]') || f.containerEl.firstElementChild).focus();
    assert.deepEqual(f.plugin.getFocusedTagAddTargets(), [], html);
  }
  f.containerEl.innerHTML = '';
  const other = f.doc.createElement('button'); f.doc.body.append(other); other.focus();
  assert.deepEqual(f.plugin.getFocusedTagAddTargets(), []);
  other.remove(); f.containerEl.focus();
  const modal = f.doc.createElement('div'); modal.className = 'modal-container'; f.doc.body.append(modal);
  assert.deepEqual(f.plugin.getFocusedTagAddTargets(), []);
});

test('saved Add-Tag yields to an embedded native Canvas editor and resumes on card selection', t => {
  const { dom, doc, containerEl, view, plugin } = fixture();
  t.after(() => dom.window.close());
  containerEl.innerHTML = '<div class="canvas-wrapper"><div class="canvas-node"><div class="canvas-node-content"><iframe></iframe></div></div></div>';
  const card = containerEl.querySelector('.canvas-node');
  const frame = card.querySelector('iframe');
  const selected = { id: 'a' };
  view.canvas.wrapperEl = containerEl.firstElementChild;
  view.canvas.selection = new Set([selected]);
  let command;
  const applied = [];
  plugin.savedAddTagCommands = [{ id: 'test', tagName: 'Test' }];
  plugin.addCommand = registered => { command = registered; };
  plugin.runSavedAddTagCommand = (id, targets) => applied.push({ id, targets });
  syncSavedAddTagCommands(plugin);

  const assertEditorOwnsShortcut = () => {
    assert.equal(command.checkCallback(true), false);
    assert.equal(command.checkCallback(false), false);
    assert.deepEqual(applied, []);
  };
  frame.contentDocument.body.innerHTML = '<div class="cm-editor"><div contenteditable="false" tabindex="0"></div></div>';
  frame.contentDocument.querySelector('[tabindex]').focus();
  assert.equal(doc.activeElement, frame);
  assertEditorOwnsShortcut();

  containerEl.focus();
  card.classList.add('is-editing');
  assertEditorOwnsShortcut();
  card.classList.remove('is-editing');
  selected.isEditing = true;
  assertEditorOwnsShortcut();
  selected.isEditing = false;
  selected.child = { editing: true };
  assertEditorOwnsShortcut();

  selected.child.editing = false;
  assert.equal(command.checkCallback(true), true);
  assert.deepEqual(applied, []);
  assert.equal(command.checkCallback(false), true);
  assert.deepEqual(applied, [{ id: 'test', targets: [{ canvasPath: 'a.canvas', nodeId: 'a' }] }]);
});

test('a saved Ctrl+R does not run if its native key event started in a Canvas editor', t => {
  const { dom, doc, containerEl, plugin } = fixture();
  t.after(() => dom.window.close());
  containerEl.innerHTML = '<div class="canvas-node"><div class="cm-editor"><div tabindex="0"></div></div></div>';
  const editor = containerEl.querySelector('[tabindex]');
  let command, applied = 0, available, handled;
  plugin.savedAddTagCommands = [{ id: 'redo-key', tagName: 'Test' }];
  plugin.addCommand = registered => { command = registered; };
  plugin.runSavedAddTagCommand = () => applied++;
  syncSavedAddTagCommands(plugin);
  editor.focus();

  // Model a focus change between the original event target and dispatch by Obsidian.
  doc.addEventListener('keydown', event => {
    containerEl.focus();
    plugin.app.lastEvent = event;
    available = command.checkCallback(true);
    handled = command.checkCallback(false);
  }, { capture: true, once: true });
  editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key: 'r', ctrlKey: true, bubbles: true, cancelable: true
  }));
  assert.equal(doc.activeElement, containerEl);
  assert.equal(available, false);
  assert.equal(handled, false);
  assert.equal(applied, 0);

  // Obsidian retains lastEvent. A completed event must not affect a later command.
  assert.equal(command.checkCallback(false), true);
  assert.equal(applied, 1);
});

test('explicit command palette action uses the active selection; other dialogs stay blocked', () => {
  const f = fixture();
  const palette = f.doc.createElement('div'); palette.className = 'modal-container';
  palette.innerHTML = '<input>'; f.doc.body.append(palette);
  f.plugin.app.internalPlugins = { getPluginById: () => ({ instance: { modal: { containerEl: palette } } }) };
  palette.firstElementChild.focus();
  assert.equal(f.plugin.getFocusedTagAddTargets().length, 1);
  f.view.getViewType = () => 'markdown';
  assert.deepEqual(f.plugin.getFocusedTagAddTargets(), []);
});

test('gallery targets preserve Entry identity and focused embedded graphs own their selection', () => {
  const f = fixture('tagstudio-preview-gallery-view');
  f.plugin.getGalleryPresetOverwriteTargets = () => [{ canvasPath: 'a.canvas', nodeId: 'a' }];
  f.plugin.getEntryDetails = () => ({ entry: { id: 123 } });
  const graph = f.doc.createElement('canvas'); graph.tabIndex = 0; f.containerEl.append(graph);
  f.view.renderer = { canvas: graph, nodes: [{ id: 'tag:one' }], selectedNodeIds: new Set(['tag:one']) };
  assert.equal(f.plugin.getFocusedTagAddTargets()[0].rawId, '123');
  graph.focus();
  assert.equal(f.plugin.getFocusedTagAddTargets()[0].rawId, 'one');
  f.view.renderer.selectedNodeIds.clear();
  assert.deepEqual(f.plugin.getFocusedTagAddTargets(), []);
  f.view.getViewType = () => 'markdown'; f.view.renderer = null; f.containerEl.focus();
  assert.deepEqual(f.plugin.getFocusedTagAddTargets(), []);
});
