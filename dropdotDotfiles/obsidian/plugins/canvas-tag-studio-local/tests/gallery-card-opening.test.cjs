const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const selection = require('../src/gallery/gallery-selection.js');
const source = fs.readFileSync(require.resolve('../src/views/CardGalleryView.js'), 'utf8');
const main = fs.readFileSync(require.resolve('../src/main.js'), 'utf8');
const galleryType = 'tagstudio-preview-gallery-view';

function fixture(t) {
  const dom = new JSDOM('<div id="grid"></div>');
  t.after(() => dom.window.close());
  const { window } = dom;
  window.HTMLElement.prototype.createDiv = function({ cls = '' } = {}) {
    const el = window.document.createElement('div'); el.className = cls; this.append(el); return el;
  };
  const notices = [], reveals = [], external = [], leaves = [], calls = [];
  const names = ['getReusableGalleryLeaf', 'getGalleryTargetLeaf', 'revealGalleryFile', 'openGalleryFileWithDefaultApp', 'focusCanvasNodePreservingZoom', 'openGalleryCanvasTarget', 'openGalleryFileTarget'];
  const obsidian = { Notice: class { constructor(message) { notices.push(message); } }, ItemView: class { constructor(leaf) { this.leaf = leaf; } } };
  const plugin = pluginMethods(names, { obsidian });
  function makeCanvas(zoom = -2) {
    const canvas = { zoom, tZoom: zoom, selection: new Set(), nodes: new Map(),
      deselectAll() { this.selection.clear(); },
      panTo(x, y) { this.tx = x; this.ty = y; calls.push(['pan', x, y]); },
      setViewport(x, y, zoom) { this.tx = x; this.ty = y; this.zoom = this.tZoom = zoom; calls.push(['viewport', x, y, zoom]); }
    };
    for (const id of ['node', 'group']) {
      const node = { id, x: 120, y: -80, width: 200, height: 100,
        setSelected(selected) { if (selected) canvas.selection.add(this); }
      };
      canvas.nodes.set(id, node);
    }
    return canvas;
  }
  function makeLeaf(type = 'markdown') {
    const leaf = { view: { getViewType: () => type }, opened: [], async openFile(file) {
      this.opened.push(file);
      this.view = { getViewType: () => file.extension === 'canvas' ? 'canvas' : 'markdown',
        ...(file.extension === 'canvas' ? { canvas: makeCanvas() } : {}) };
    } };
    leaves.push(leaf); return leaf;
  }
  const galleryLeaf = makeLeaf(galleryType), otherLeaf = makeLeaf();
  const file = { path: 'image.png', name: 'image.png', extension: 'png' };
  const canvas = { path: 'drawing.canvas', extension: 'canvas' };
  const workspace = { getLeavesOfType: type => leaves.filter(leaf => leaf.view.getViewType() === type),
    getLeaf(destination) { calls.push(destination); return destination === false ? otherLeaf : makeLeaf(); },
    createLeafBySplit(leaf, direction) { calls.push(['split', leaf, direction]); return makeLeaf(); },
    revealLeaf(leaf) { this.revealed = leaf; } };
  Object.assign(plugin, { app: { workspace, vault: { getAbstractFileByPath: path => path === canvas.path ? canvas : null },
    metadataCache: { getFirstLinkpathDest: () => file }, showInFolder: path => reveals.push(path),
    openWithDefaultApp: async path => external.push(path) },
    // Old persisted preferences must not override any of the new gestures.
    galleryFileRightClickAction: 'reveal',
    waitForCanvasNode: async (value, id) => { calls.push(['wait', id]); },
    tryFocusCanvasNodeWithRetry: async (value, id) => { calls.push(['focus', id]); },
    forceZoomToSelection: async () => { calls.push('zoom'); }
  });
  const { CardGalleryView: View } = loadSource('src/views/CardGalleryView.js', {
    obsidian, globals: { Element: window.Element }
  });
  const view = new View(galleryLeaf, plugin); view.app = plugin.app;
  const grid = window.document.getElementById('grid');
  Object.assign(view, { _galleryGridEl: grid, cardRenderers: new Map(), lazyObserver: { observe() {} },
    registerGalleryCardLayout() {}, getMediaRatio: async () => ({ ratio: 1 }),
    activateGalleryCardNormally: async () => calls.push('left') });
  const descriptor = { key: 'card', kind: 'file', target: { canvasPath: canvas.path, nodeId: 'node' } };
  const event = (card, type, init = {}) => {
    const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    card.dispatchEvent(e); return e;
  };
  return { view, grid, plugin, galleryLeaf, otherLeaf, file, canvas, leaves, calls, notices, reveals, external, workspace, descriptor, event, makeCanvas };
}

const renderers = {
  virtual: f => f.view.renderVirtualMediaCard(f.grid, { file: f.file, descriptor: f.descriptor }),
  file: f => f.view.renderFileCard(f.grid, { file: f.file.path }, f.canvas.path, f.file, f.descriptor),
  standalone: f => f.view.renderStandaloneFileCard(f.grid, f.file, f.descriptor),
  node: f => f.view.renderTextCard(f.grid, { id: 'node' }, f.canvas.path, f.descriptor),
  group: f => f.view.renderMinimapCard(f.grid, { id: 'group' }, [], f.canvas.path, f.descriptor)
};

for (const [kind, render] of Object.entries(renderers)) {
  test(`${kind} cards route all opening gestures and keep left-click behavior`, async t => {
    const f = fixture(t), card = await render(f);
    const expected = kind === 'node' || kind === 'group' ? f.canvas : f.file;
    // A nested media control must not consume the gesture.
    const control = f.grid.ownerDocument.createElement('video'); card.append(control);
    let bubbled = 0; control.addEventListener('auxclick', () => bubbled++);
    for (const shiftKey of [false, true]) {
      assert.equal(f.event(control, 'contextmenu', { button: 2, metaKey: true, shiftKey }).defaultPrevented, true);
      await new Promise(setImmediate);
    }
    assert.deepEqual(f.external, [expected.path, expected.path]);
    assert.equal(f.calls.length, 0);
    assert.equal(f.galleryLeaf.opened.length, 0);
    assert.equal(f.event(control, 'pointerdown', { button: 1 }).defaultPrevented, true);
    assert.equal(f.event(control, 'mousedown', { button: 1 }).defaultPrevented, true);
    assert.equal(f.event(control, 'auxclick', { button: 1, metaKey: true, shiftKey: true }).defaultPrevented, true);
    assert.deepEqual(f.reveals, [expected.path]); assert.equal(f.calls.length, 0);
    assert.equal(f.galleryLeaf.opened.length, 0); assert.equal(bubbled, 0);
    f.event(card, 'auxclick', { button: 1 });
    await new Promise(setImmediate);
    const firstTab = f.workspace.revealed;
    assert.notEqual(firstTab, f.galleryLeaf); assert.deepEqual(firstTab.opened, [expected]);
    f.event(card, 'auxclick', { button: 1 });
    await new Promise(setImmediate);
    assert.notEqual(f.workspace.revealed, firstTab);
    f.event(card, 'contextmenu', { button: 2, shiftKey: true });
    await new Promise(setImmediate);
    const split = f.workspace.revealed;
    assert.notEqual(split, f.galleryLeaf); assert.deepEqual(split.opened, [expected]);
    f.event(card, 'contextmenu', { button: 2, shiftKey: true });
    await new Promise(setImmediate);
    assert.equal(f.workspace.revealed, split); assert.equal(split.opened.length, 2);
    assert.equal(f.calls.filter(value => Array.isArray(value) && value[0] === 'split').length, 1);
    const beforeRightClick = f.calls.length;
    assert.equal(f.event(card, 'contextmenu', { button: 2 }).defaultPrevented, true);
    await new Promise(setImmediate);
    assert.deepEqual(f.galleryLeaf.opened, [expected]);
    assert.equal(f.workspace.revealed, f.galleryLeaf); assert.equal(f.otherLeaf.opened.length, 0);
    assert.equal(f.view.selectedGalleryCardKeys.size, 0);
    if (expected === f.canvas) {
      const id = kind === 'group' ? 'group' : 'node';
      assert.ok(f.calls.some(value => Array.isArray(value) && value[0] === 'focus' && value[1] === id));
      assert.equal(f.calls.filter(value => value === 'zoom').length, 4);
      assert.deepEqual(f.calls.slice(beforeRightClick), [['wait', id], ['pan', 220, -30]]);
      const openedCanvas = f.galleryLeaf.view.canvas;
      assert.deepEqual([...openedCanvas.selection].map(node => node.id), [id]);
      assert.equal(openedCanvas.zoom, -2);
      assert.equal(openedCanvas.tZoom, -2);
    }
    // Ordinary left click still uses the original activation callback.
    f.view.setGallerySelection = () => {};
    f.event(card, 'click', { button: 0 });
    await new Promise(setImmediate);
    assert.ok(f.calls.includes('left'));
  });
}

test('opening an existing canvas preserves its zoom and replaces its selection', async t => {
  const f = fixture(t);
  const canvas = f.makeCanvas(-3);
  canvas.selection.add(canvas.nodes.get('group'));
  f.otherLeaf.view = { getViewType: () => 'canvas', canvas };
  f.otherLeaf.openFile = async file => f.otherLeaf.opened.push(file);

  await f.plugin.openGalleryCanvasTarget(f.canvas.path, 'node', {
    leaf: f.otherLeaf, action: 'current', preserveZoom: true
  });

  assert.equal(canvas.zoom, -3);
  assert.equal(canvas.tZoom, -3);
  assert.equal(canvas.tx, 220);
  assert.equal(canvas.ty, -30);
  assert.deepEqual([...canvas.selection].map(node => node.id), ['node']);
  assert.deepEqual(f.calls, [['wait', 'node'], ['pan', 220, -30]]);
});

test('newly opened canvas waits for its node and keeps normal opening zoom settings', async t => {
  const f = fixture(t);
  f.plugin.waitForCanvasNode = async canvas => {
    const node = canvas.nodes.get('node');
    canvas.nodes.delete('node');
    await new Promise(setImmediate);
    canvas.nodes.set('node', node);
    canvas.zoom = canvas.tZoom = -1.5;
  };
  await f.plugin.openGalleryCanvasTarget(f.canvas.path, 'node', {
    leaf: f.galleryLeaf, action: 'current', preserveZoom: true
  });
  const canvas = f.galleryLeaf.view.canvas;
  assert.equal(canvas.zoom, -1.5);
  assert.deepEqual([...canvas.selection].map(node => node.id), ['node']);
  // A normal opening-zoom update after centering must remain in control.
  canvas.setViewport(canvas.tx, canvas.ty, -1.75);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(canvas.zoom, -1.75);
  assert.equal(canvas.tZoom, -1.75);
  assert.deepEqual(f.calls, [['pan', 220, -30], ['viewport', 220, -30, -1.75]]);
});

test('viewport fallback preserves zero and negative target zoom, with live zoom as a fallback', t => {
  const f = fixture(t);
  for (const [targetZoom, currentZoom, expectedZoom] of [[0, -1, 0], [-2, -1, -2], [undefined, -3, -3]]) {
    const canvas = f.makeCanvas(currentZoom);
    delete canvas.panTo;
    canvas.tZoom = targetZoom;
    // Some Canvas versions expose serialized bounds and selection.add only.
    canvas.nodes.set('node', { id: 'node', data: { x: 120, y: -80, width: 200, height: 100 } });
    assert.equal(f.plugin.focusCanvasNodePreservingZoom(canvas, 'node'), true);
    assert.equal(canvas.zoom, expectedZoom);
    assert.equal(canvas.tx, 220);
    assert.equal(canvas.ty, -30);
    assert.deepEqual([...canvas.selection].map(node => node.id), ['node']);
  }
});

test('a missing canvas node leaves the selection and viewport unchanged', async t => {
  const f = fixture(t);
  const canvas = f.makeCanvas();
  canvas.selection.add(canvas.nodes.get('group'));
  f.otherLeaf.view = { getViewType: () => 'canvas', canvas };
  f.otherLeaf.openFile = async () => {};
  await f.plugin.openGalleryCanvasTarget(f.canvas.path, 'missing', {
    leaf: f.otherLeaf, action: 'current', preserveZoom: true
  });
  assert.deepEqual(f.calls, [['wait', 'missing']]);
  assert.deepEqual([...canvas.selection].map(node => node.id), ['group']);
  assert.equal(canvas.zoom, -2);
  assert.equal(canvas.tx, undefined);
  assert.equal(canvas.ty, undefined);
});

test('closed, source, and gallery leaves cannot be reused as the split destination', t => {
  const f = fixture(t);
  const split = f.plugin.getReusableGalleryLeaf(f.galleryLeaf);
  f.leaves.splice(f.leaves.indexOf(split), 1);
  const replacement = f.plugin.getReusableGalleryLeaf(f.galleryLeaf);
  assert.notEqual(replacement, split);
  assert.notEqual(f.plugin.getReusableGalleryLeaf(replacement), replacement);
  f.plugin.galleryOpenLeaf = f.galleryLeaf;
  assert.notEqual(f.plugin.getReusableGalleryLeaf(f.otherLeaf), f.galleryLeaf);
});

test('missing targets and unavailable Finder produce notices without opening leaves', async t => {
  const f = fixture(t);
  await f.plugin.openGalleryCanvasTarget('missing.canvas', 'node', { action: 'reveal' });
  await f.plugin.openGalleryFileTarget(null, { action: 'tab' });
  delete f.plugin.app.showInFolder;
  await f.plugin.openGalleryFileTarget(f.file, { action: 'reveal' });
  assert.deepEqual(f.notices, ['Canvas not found in the vault.', 'Linked file not found in the vault.',
    'Reveal in Finder is not available in this Obsidian build.']);
  assert.equal(f.calls.length, 0);
});

test('default-app failures and unavailable API show notices without opening Obsidian tabs', async t => {
  const f = fixture(t);
  f.plugin.app.openWithDefaultApp = async () => { throw new Error('No associated application'); };
  await f.plugin.openGalleryFileTarget(f.file, { action: 'external' });
  delete f.plugin.app.openWithDefaultApp;
  await f.plugin.openGalleryCanvasTarget(f.canvas.path, 'node', { action: 'external' });
  assert.deepEqual(f.notices, ['Could not open file in its default app: No associated application',
    'Opening files in the default app is not available in this Obsidian build.']);
  assert.equal(f.calls.length, 0);
  assert.equal(f.galleryLeaf.opened.length, 0);
});

test('card opens record the originating node while reveals and failed opens leave its date alone', async t => {
  const f = fixture(t), opened = [];
  f.plugin.canvasNodeDates = { markOpened: async (path, id) => { if (path && id) opened.push([path, id]); } };
  const canvasTarget = { canvasPath: f.canvas.path, nodeId: 'node' };
  await f.plugin.openGalleryFileTarget(f.file, { leaf: f.otherLeaf, canvasTarget });
  await f.plugin.openGalleryCanvasTarget(f.canvas.path, 'node', { leaf: f.otherLeaf });
  await f.plugin.openGalleryFileTarget(f.file, { action: 'external', canvasTarget });
  assert.deepEqual(opened, Array(3).fill([f.canvas.path, 'node']));
  opened.length = 0;
  await f.plugin.openGalleryFileTarget(f.file, { action: 'reveal', canvasTarget });
  await f.plugin.openGalleryCanvasTarget(f.canvas.path, 'missing', { leaf: f.otherLeaf });
  await f.plugin.openGalleryFileTarget(null, { canvasTarget });
  f.plugin.app.openWithDefaultApp = async () => { throw new Error('Failed open'); };
  await f.plugin.openGalleryFileTarget(f.file, { action: 'external', canvasTarget });
  f.otherLeaf.openFile = async () => { throw new Error('Failed open'); };
  await assert.rejects(f.plugin.openGalleryFileTarget(f.file, { leaf: f.otherLeaf, canvasTarget }), /Failed open/);
  assert.deepEqual(opened, []);
});
