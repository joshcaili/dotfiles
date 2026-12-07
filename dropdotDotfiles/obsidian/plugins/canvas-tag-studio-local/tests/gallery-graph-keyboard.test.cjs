const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { JSDOM } = require('jsdom');
const originalLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class {}, Modal: class {} };
  return originalLoad.call(this, name, ...args);
};
const { handleSubtreeCutPasteKey } = require('../src/domain/services/graph/graph-cut-paste.js');
const { GraphInteractionController } = require('../src/graph/interaction/GraphInteractionController.js');
const filename = path.resolve(__dirname, '../src/views/CardGalleryView.js');
const source = fs.readFileSync(filename, 'utf8');

function fixture(t, { activeGallery = false, mac = true } = {}) {
  const dom = new JSDOM('<div id="gallery" tabindex="0"></div><div id="graph"><canvas tabindex="0"></canvas><button>Graph control</button><input></div>');
  t.after(() => dom.window.close());
  const { window } = dom, { document } = window;
  const plugin = { db: { enabled: true, data: {} }, app: { workspace: {} } };
  const View = vm.runInNewContext(source.slice(source.indexOf('class CardGalleryView'), source.indexOf('module.exports')) + '\nCardGalleryView;', {
    import_obsidian: { ItemView: class {}, Platform: { isMacOS: mac } },
    import_tagstudio_panel_view: { TAGSTUDIO_PANEL_VIEW_TYPE: 'sidebar' },
    TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE: 'universal-sidebar', TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE: 'house-sidebar',
    require: Module.createRequire(filename), document, window, Element: window.Element
  });
  const view = new View(null, plugin); view.app = plugin.app;
  view.selectedGalleryCardKeys = new Set(['one']);
  view.galleryCardDescriptors = new Map([['one', {}], ['two', {}]]);
  view.setGallerySelection = keys => { view.selectedGalleryCardKeys = new Set(keys); };
  plugin.gallerySelectionOwner = view;
  plugin.app.workspace.activeLeaf = { view: activeGallery ? view : { getViewType: () => 'sidebar' } };
  const root = { id: 'root', entityType: 'tag' }, child = { id: 'child', entityType: 'tag' }, other = { id: 'other', entityType: 'tag' };
  const renderer = { canvas: document.querySelector('canvas'), containerEl: document.getElementById('graph'),
    nodes: [root, child, other, { id: 'layout', _layoutOnly: true }], edges: [{ source: root, target: child }], selectedNode: root,
    selectedNodeIds: new Set(['root']), config: {}, render() {} };
  plugin.subtreeCutPasteRenderers = new Set([renderer]);
  // Reproduce gallery registration before the graph's window capture listener.
  window.addEventListener('keydown', event => view.handleGallerySelectionShortcut(event), true);
  window.addEventListener('keydown', event => handleSubtreeCutPasteKey(plugin, event), true);
  const press = (target, init = {}) => {
    target.focus();
    const event = new window.KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true,
      ...(mac ? { metaKey: true } : { ctrlKey: true }), ...init });
    target.dispatchEvent(event); return event;
  };
  return { view, renderer, document, press };
}

for (const activeGallery of [false, true]) {
  test(`Cmd+A on graph nodes leaves gallery selection unchanged (active gallery: ${activeGallery})`, t => {
    const { view, renderer, press } = fixture(t, { activeGallery });
    assert.equal(press(renderer.canvas).defaultPrevented, true);
    assert.deepEqual([...view.selectedGalleryCardKeys], ['one']);
    assert.deepEqual([...renderer.selectedNodeIds], ['root', 'child']);
    assert.equal(renderer.selectedNode.id, 'root');
  });
}

test('Cmd+A selects every visible node immediately after clicking empty graph space', t => {
  const { view, renderer, press } = fixture(t);
  const interaction = new GraphInteractionController(renderer);
  renderer._cancelPendingEmptyCanvasClick = () => interaction._cancelPendingEmptyCanvasClick();
  renderer._finishEmptyCanvasSingleClick = () => interaction._finishEmptyCanvasSingleClick();
  renderer._setSelectedNodeIds = ids => { renderer.selectedNodeIds = ids; };
  renderer.restartSim = () => {};
  t.after(() => renderer._cancelPendingEmptyCanvasClick());
  interaction._handleEmptyCanvasClick(10, 10);

  assert.equal(press(renderer.canvas).defaultPrevented, true);
  assert.deepEqual([...renderer.selectedNodeIds], ['root', 'child', 'other']);
  assert.equal(renderer.selectedNode, null);
  assert.equal(renderer._emptyCanvasClick, null);
  assert.deepEqual([...view.selectedGalleryCardKeys], ['one']);
});

test('Cmd+A selects every visible node when no node is focused and selection IDs remain', t => {
  const { renderer, press } = fixture(t);
  renderer.selectedNode = null;
  renderer.selectedEdge = renderer.edges[0];

  assert.equal(press(renderer.canvas).defaultPrevented, true);
  assert.deepEqual([...renderer.selectedNodeIds], ['root', 'child', 'other']);
  assert.equal(renderer.selectedNode, null);
  assert.equal(renderer.selectedEdge, null);
});

test('graph controls retain graph select-all priority over gallery sidebar context', t => {
  const { view, renderer, document, press } = fixture(t);
  assert.equal(press(document.querySelector('button')).defaultPrevented, true);
  assert.deepEqual([...view.selectedGalleryCardKeys], ['one']);
  assert.deepEqual([...renderer.selectedNodeIds], ['root', 'child']);
});

for (const mac of [true, false]) {
  test(`${mac ? 'Cmd' : 'Ctrl'}+A in the gallery selects cards without changing graph selection`, t => {
    const { view, renderer, document, press } = fixture(t, { activeGallery: true, mac });
    assert.equal(press(document.getElementById('gallery')).defaultPrevented, true);
    assert.deepEqual([...view.selectedGalleryCardKeys], ['one', 'two']);
    assert.deepEqual([...renderer.selectedNodeIds], ['root']);
  });
}

test('editing, composition, modals and handled events do not select either surface', t => {
  const { view, renderer, document, press } = fixture(t, { activeGallery: true });
  assert.equal(press(document.querySelector('input')).defaultPrevented, false);
  assert.equal(press(renderer.canvas, { isComposing: true }).defaultPrevented, false);
  const modal = document.createElement('div'); modal.className = 'modal-container'; document.body.append(modal);
  assert.equal(press(renderer.canvas).defaultPrevented, false); modal.remove();
  const handled = { defaultPrevented: true, key: 'a', metaKey: true, target: document.getElementById('gallery') };
  assert.equal(view.handleGallerySelectionShortcut(handled), false);
  assert.deepEqual([...view.selectedGalleryCardKeys], ['one']);
  assert.deepEqual([...renderer.selectedNodeIds], ['root']);
});
