const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { CanvasJumpHistory } = require('../src/history.js');
const { observeSelections } = require('../src/canvas.js');
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

function fixture() {
  const events = new Map(), cleanups = [], commands = [], notices = [], views = new Map();
  const subscribe = (name, callback) => {
    if (!events.has(name)) events.set(name, new Set());
    events.get(name).add(callback);
    return { name, callback };
  };
  const emit = (name, ...args) => { for (const callback of events.get(name) || []) callback(...args); };
  class Plugin {
    constructor(app) { this.app = app; }
    register(cleanup) { cleanups.push(cleanup); }
    registerEvent(ref) { cleanups.push(() => events.get(ref.name)?.delete(ref.callback)); }
    registerView(type, factory) { views.set(type, factory); }
    addCommand(command) { commands.push(command); }
  }
  const host = { Plugin, ItemView: class {}, Notice: class { constructor(message) { notices.push(message); } } };
  const file = require.resolve('../main.js');
  const localRequire = createRequire(file);
  const context = { require: name => name === 'obsidian' ? host : localRequire(name), module: { exports: {} }, console, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const PluginClass = context.module.exports;
  const files = new Map(), leaves = [];
  const app = { vault: { on: subscribe, getAbstractFileByPath: path => files.get(path),
    cachedRead: async file => JSON.stringify(file.data), getResourcePath: file => 'resource:' + file.path },
    workspace: { activeLeaf: null, getLeavesOfType: type => type === 'canvas' ? leaves : [],
      on: subscribe, onLayoutReady: callback => callback(),
      revealLeaf(leaf) { this.activeLeaf = leaf; }, setActiveLeaf(leaf) { this.activeLeaf = leaf; },
      getLeaf() {
        const leaf = { async openFile(file) { leaf.view = makeView(file.path, file.data.nodes.map(node => node.id)); leaves.push(leaf); } };
        return leaf;
      } } };
  function makeView(path, ids = ['a', 'b', 'c']) {
    const canvas = { selection: new Set(), nodes: new Map(ids.map(id => [id, { id, getData: () => ({ id, type: 'text', text: id }) }])),
      updateSelection(callback) { callback(); return 'original'; }, deselectAll() { this.selection.clear(); },
      zoomToSelection() { this.zoomed = true; } };
    return { file: { path, extension: 'canvas' }, canvas };
  }
  const first = { view: makeView('one.canvas') }; leaves.push(first); app.workspace.activeLeaf = first;
  const plugin = new PluginClass(app); plugin.onload();
  const select = id => first.view.canvas.updateSelection(() => {
    first.view.canvas.selection.clear(); first.view.canvas.selection.add(first.view.canvas.nodes.get(id));
  });
  const dispose = () => { plugin.onunload(); cleanups.reverse().forEach(cleanup => cleanup()); };
  return { plugin, app, first, files, leaves, commands, notices, views, emit, select, dispose, makeView };
}

test('history deduplicates, caps at 50, rejects non-Canvas files, and branches after back', () => {
  const history = new CanvasJumpHistory();
  assert.equal(history.record('__tagstudio_vault_file__', 'image.png'), false);
  for (let i = 0; i < 55; i++) history.record('one.canvas', String(i));
  assert.equal(history.entries.length, 50);
  assert.equal(history.entries[0].nodeId, '5');
  assert.equal(history.record('one.canvas', '54'), false);
  history.index = 20;
  history.record('two.canvas', 'new');
  assert.equal(history.entries.length, 22);
  assert.equal(history.entries.at(-1).nodeId, 'new');
});

test('renames and deletes retain a valid current index and do not match sibling folders', () => {
  const history = new CanvasJumpHistory();
  history.record('folder/a.canvas', 'a'); history.record('folder/b.canvas', 'b'); history.record('folder2/c.canvas', 'c');
  history.index = 1;
  assert.equal(history.rename('folder', 'renamed'), true);
  assert.equal(history.entries[0].canvasPath, 'renamed/a.canvas');
  assert.equal(history.entries[2].canvasPath, 'folder2/c.canvas');
  history.remove('renamed/a.canvas'); assert.equal(history.index, 0);
  history.remove('renamed/b.canvas'); assert.equal(history.index, -1);
  assert.equal(history.entries.length, 1);
});

test('standalone plugin registers commands, tracks selections, and keeps forward history during navigation', async () => {
  const f = fixture();
  try {
    assert.deepEqual(f.commands.map(command => command.id), ['jump-back', 'jump-forward', 'zoom-and-record', 'open-panel']);
    assert.ok(f.views.has('canvas-jumplist-view'));
    for (const id of ['a', 'b', 'c']) { assert.equal(f.select(id), 'original'); await tick(); }
    assert.deepEqual(Array.from(f.plugin.history.entries, item => item.nodeId), ['a', 'b', 'c']);
    assert.equal(await f.plugin.back(), true); await tick();
    assert.equal(f.plugin.history.index, 1);
    assert.equal(f.first.view.canvas.selection.values().next().value.id, 'b');
    assert.equal(await f.plugin.forward(), true); await tick();
    assert.equal(f.plugin.history.index, 2);
    assert.deepEqual(Array.from(f.plugin.history.entries, item => item.nodeId), ['a', 'b', 'c']);
    assert.equal(f.first.view.canvas.zoomed, true);
  } finally { f.dispose(); }
});

test('navigation skips missing and ignored nodes and reopens closed canvases without Canvas Filter', async () => {
  const f = fixture();
  try {
    f.files.set('closed.canvas', { path: 'closed.canvas', extension: 'canvas', data: { nodes: [{ id: 'old' }] } });
    f.plugin.record('closed.canvas', 'old'); f.plugin.record('one.canvas', 'missing'); f.plugin.record('one.canvas', 'b'); f.plugin.record('one.canvas', 'c');
    f.first.view.canvas.selection.add(f.first.view.canvas.nodes.get('c'));
    f.app.plugins = { getPlugin: () => ({ isIgnoredCanvasNode: (_, node) => node.id === 'b' }) };
    assert.equal(await f.plugin.back(), true);
    assert.equal(f.plugin.history.index, 0);
    assert.equal(f.app.workspace.activeLeaf.view.file.path, 'closed.canvas');
    assert.equal(f.app.workspace.activeLeaf.view.canvas.selection.values().next().value.id, 'old');
    assert.equal(await f.plugin.back(), false);
    assert.equal(f.plugin.history.index, 0);
    assert.match(f.notices.at(-1), /At start/);
  } finally { f.dispose(); }
});

test('direct history navigation updates the index without adding a second entry', async () => {
  const f = fixture();
  try {
    f.plugin.record('one.canvas', 'a'); f.plugin.record('one.canvas', 'b'); f.plugin.record('one.canvas', 'c');
    assert.equal(await f.plugin.goTo(0), true); await tick();
    assert.equal(f.plugin.history.index, 0);
    assert.equal(f.plugin.history.entries.length, 3);
    assert.equal(await f.plugin.forward(), true);
    assert.equal(f.plugin.history.index, 1);
  } finally { f.dispose(); }
});

test('vault lifecycle events update targets and unload cancels hooks without replacing newer wrappers', async () => {
  const f = fixture();
  f.select('a'); await tick();
  f.emit('rename', { path: 'renamed.canvas' }, 'one.canvas');
  assert.equal(f.plugin.history.entries[0].canvasPath, 'renamed.canvas');
  f.emit('delete', { path: 'renamed.canvas' }); assert.equal(f.plugin.history.index, -1);
  const wrapped = f.first.view.canvas.updateSelection;
  const newer = function(...args) { return wrapped.apply(this, args); };
  f.first.view.canvas.updateSelection = newer;
  f.dispose();
  assert.equal(f.first.view.canvas.updateSelection, newer);
  f.select('b'); await tick();
  assert.equal(f.plugin.history.entries.length, 0);
  assert.equal(f.plugin.record('one.canvas', 'c'), false);
});

test('selection observer restores own/prototype methods and clears queued work', async () => {
  const cleanups = [], original = () => 'value';
  const canvas = Object.create({ updateSelection: original });
  const leaf = { view: { canvas } };
  let recorded = 0;
  const plugin = { app: { workspace: { activeLeaf: leaf, getLeavesOfType: () => [leaf], on: () => ({}), onLayoutReady: cb => cb() } },
    registerEvent() {}, register: cleanup => cleanups.push(cleanup), observeSelection: () => recorded++ };
  observeSelections(plugin);
  assert.equal(canvas.updateSelection(), 'value');
  cleanups.forEach(cleanup => cleanup()); await tick();
  assert.equal(Object.hasOwn(canvas, 'updateSelection'), false);
  assert.equal(canvas.updateSelection, original);
  assert.equal(recorded, 0);
});

test('unload during asynchronous navigation prevents focusing a stale result', async () => {
  const f = fixture();
  try {
    f.files.set('closed.canvas', { path: 'closed.canvas', extension: 'canvas' });
    let resolve;
    f.app.vault.cachedRead = () => new Promise(done => { resolve = done; });
    f.plugin.record('closed.canvas', 'old'); f.plugin.record('one.canvas', 'c');
    f.first.view.canvas.selection.add(f.first.view.canvas.nodes.get('c'));
    const pending = f.plugin.back();
    f.plugin.onunload(); resolve(JSON.stringify({ nodes: [{ id: 'old' }] }));
    assert.equal(await pending, false);
    assert.equal(f.app.workspace.activeLeaf, f.first);
  } finally { f.dispose(); }
});
