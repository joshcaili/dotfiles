const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const commands = require('../src/plugin/saved-preview-gallery-commands.js');
const clone = value => JSON.parse(JSON.stringify(value));
const main = fs.readFileSync(require.resolve('../src/main.js'), 'utf8');
const gallery = fs.readFileSync(require.resolve('../src/views/CardGalleryView.js'), 'utf8');

function fixture() {
  const registry = new Map(), leaves = [], saves = [], timers = new Map(), editors = [];
  let nextTimer = 0;
  const methods = ['syncSavedPreviewGalleryCommands', 'openSavedPreviewGallery', 'savePreviewGalleryCommand', 'deleteSavedPreviewGalleryCommand'];
  const plugin = pluginMethods(methods);
  const View = vm.runInNewContext(gallery.slice(gallery.indexOf('class CardGalleryView'), gallery.indexOf('module.exports')) + '\nCardGalleryView;', {
    TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE: "tagstudio-preview-gallery-view",
    normalizeGallerySettings: commands.normalizeGallerySettings,
    require: path => path === "../gallery/gallery-sort.js" ? require("../src/gallery/gallery-sort.js") : require(path),
    resolveGroupLabelHoverArea: require("../src/gallery/gallery-group-labels.js").resolveGroupLabelHoverArea,
    import_obsidian: { ItemView: class {
      constructor(leaf) { this.leaf = leaf; this.app = plugin.app; }
      async setState() {}
    } },
    mountCodeMirrorSearchInput(parent, options) {
      const editor = { options, view: { state: { doc: { toString: () => options.value } } }, destroy() {} };
      editors.push(editor); return editor;
    },
    gallerySearchCompletionCatalog: () => [],
    setTimeout(fn) { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  const tabGroup = { children: [] };
  const workspace = {
    getMostRecentLeaf() { return this.currentLeaf || leaves.at(-1) || null; },
    createLeafInParent(parent, index) {
      const leaf = this.getLeaf('tab');
      parent.children.splice(parent.children.indexOf(leaf), 1);
      parent.children.splice(index, 0, leaf);
      return leaf;
    },
    getLeavesOfType: () => leaves,
    getLeaf(destination) {
      if (destination === false && this.currentLeaf) return this.currentLeaf;
      const leaf = { updateHeader() { this.title = this.view.getDisplayText(); },
        async setViewState(state) { await this.view.setState(state.state); } };
      leaf.view = new View(leaf, plugin);
      leaf.view.onOpen = async () => {};
      leaf.view.gridContainer = {isConnected:true};
      leaf.view.renderGallery = async () => {};
      leaf.view.submitQuery = async function(view) { this.submitted = view.state.doc.toString(); };
      leaf.parent = tabGroup;
      tabGroup.children.push(leaf);
      leaves.push(leaf); return leaf;
    },
    revealLeaf(leaf) { this.revealed = leaf; this.currentLeaf = leaf; }, requestSaveLayout() {}
  };
  Object.assign(plugin, { savedPreviewGalleries: [], galleryLastSearchQuery: 'ordinary', mediaZoom: 5,
    manifest: { id: 'test' }, app: { workspace, commands: { removeCommand: id => registry.delete(id) } },
    addCommand: command => registry.set(`test:${command.id}`, command),
    async saveSettings() { saves.push(clone(this.savedPreviewGalleries)); }
  });
  return { plugin, registry, leaves, saves, timers, editors };
}

test('name-only creation starts blank; duplicate names, reload, rename and deletion retain command identity correctly', async () => {
  const f = fixture(), p = f.plugin;
  assert.equal(await p.savePreviewGalleryCommand('  '), false);
  await p.savePreviewGalleryCommand(' Photos ');
  await p.savePreviewGalleryCommand('photos');
  const row = p.savedPreviewGalleries[0], id = row.id, key = `test:saved-preview-gallery-${id}`;
  assert.equal(row.name, 'Photos'); assert.equal(p.savedPreviewGalleries[1].name, 'photos (2)');
  assert.equal(row.searchQuery, ''); assert.equal(row.settings.mediaZoom, 5);
  assert.equal(f.leaves.length, 0);
  assert.equal(f.registry.get(key).name, 'New tab Preview Gallery: "Photos"');
  const restored = fixture();
  restored.plugin.savedPreviewGalleries = commands.normalizeSavedPreviewGalleries(f.saves.at(-1));
  restored.plugin.syncSavedPreviewGalleryCommands();
  assert.ok(restored.registry.has(key));
  await p.openSavedPreviewGallery(id);
  row.searchQuery = 'saved'; row.settings.textZoom = 9;
  await p.savePreviewGalleryCommand('Renamed', id);
  assert.equal(row.id, id); assert.equal(row.searchQuery, 'saved'); assert.equal(row.settings.textZoom, 9);
  assert.equal(f.leaves[0].title, 'Renamed'); assert.equal(f.registry.get(key).name, 'New tab Preview Gallery: "Renamed"');
  await p.deleteSavedPreviewGalleryCommand(id);
  assert.ok(!f.registry.has(key)); assert.equal(await p.openSavedPreviewGallery(id), false);
});

test('named tabs isolate search and every result control; new-tab commands allow concurrent and sequential duplicates', async () => {
  const f = fixture(), p = f.plugin;
  await p.savePreviewGalleryCommand('A'); await p.savePreviewGalleryCommand('B');
  const [a, b] = p.savedPreviewGalleries;
  await Promise.all([p.openSavedPreviewGallery(a.id), p.openSavedPreviewGallery(a.id)]);
  assert.equal(f.leaves.length, 2);
  assert.notEqual(f.leaves[0], f.leaves[1]);
  assert.equal(f.leaves[0].view.savedGalleryId, a.id);
  assert.equal(f.leaves[1].view.savedGalleryId, a.id);
  await p.openSavedPreviewGallery(b.id);
  const av = f.leaves[0].view, bv = f.leaves[2].view;
  av.mountSearchEditor({}); bv.mountSearchEditor({});
  assert.equal(f.editors[0].options.value, ''); assert.equal(f.editors[1].options.value, '');
  f.editors[0].options.onChange(':Tag{name:blue}');
  assert.equal(a.searchQuery, ':Tag{name:blue}'); assert.equal(b.searchQuery, ''); assert.equal(p.galleryLastSearchQuery, 'ordinary');
  assert.equal(f.timers.size, 1);
  await av.flushGallerySearchSave();
  assert.equal(f.saves.at(-1)[0].searchQuery, ':Tag{name:blue}'); assert.equal(f.timers.size, 0);
  for (const setting of ['mediaZoom', 'textZoom', 'groupZoom', 'fileZoom']) await av.commitZoom(setting, 7);
  for (const setting of ['hideHouseCards', 'hideGalleryCards', 'hideOtherCards']) await av.commitToggle(setting, true);
  // The hover controls normalize and save only this gallery's settings.
  av.app.workspace.getLeavesOfType = () => f.leaves;
  await av.commitGroupLabelHoverArea('width', 400);
  await av.commitGroupLabelHoverArea('height', 150);
  assert.deepEqual(clone(a.settings), { mediaZoom: 7, textZoom: 7, groupZoom: 7, fileZoom: 7,
    hideHouseCards: true, hideGalleryCards: true, hideOtherCards: true, gallerySortMode: 'default', gallerySortReverse: false, groupLabelHoverAreaWidth: 400, groupLabelHoverAreaHeight: 150 });
  assert.equal(b.settings.mediaZoom, 5); assert.equal(p.mediaZoom, 5);
  await p.openSavedPreviewGallery();
  assert.equal(f.leaves.length, 4); assert.equal(f.leaves[3].view.getGallerySearchQuery(), 'ordinary');
  await p.openSavedPreviewGallery(a.id); assert.equal(f.leaves.length, 5); assert.equal(p.app.workspace.revealed, f.leaves[4]);
  assert.equal(f.leaves[4].view.savedGalleryId, a.id);
});

test('workspace state restores saved search and close flushes clearing; deleted open gallery stays detached', async () => {
  const f = fixture(), p = f.plugin;
  await p.savePreviewGalleryCommand('Keep'); const row = p.savedPreviewGalleries[0]; row.searchQuery = 'persisted';
  await p.openSavedPreviewGallery(row.id); const view = f.leaves[0].view;
  const cleanup = view.mountSearchEditor({});
  assert.equal(view.submitted, 'persisted');
  assert.deepEqual(clone(view.getState()), { savedGalleryId: row.id });
  f.editors.at(-1).options.onChange('');
  await view.onClose(); cleanup();
  assert.equal(f.saves.at(-1)[0].searchQuery, '');
  view.setGallerySearchQuery('keep after delete');
  await p.deleteSavedPreviewGalleryCommand(row.id);
  assert.equal(view.savedGalleryId, null); assert.equal(view.getGallerySearchQuery(), 'keep after delete');
  view.setGallerySearchQuery('unsaved edit'); await view.commitZoom('mediaZoom', 8);
  assert.equal(p.savedPreviewGalleries.length, 0); assert.equal(p.galleryLastSearchQuery, 'ordinary');
  const state = clone(view.getState());
  const other = p.app.workspace.getLeaf().view;
  await other.setState(state);
  assert.equal(other.getGallerySearchQuery(), 'unsaved edit'); assert.equal(other.gallerySettings.mediaZoom, 8);
  assert.equal(other.getDisplayText(), 'Keep (unsaved)');
});

test('normalization tolerates missing/malformed data and preserves valid state and stable IDs', () => {
  assert.deepEqual(commands.normalizeSavedPreviewGalleries(undefined), []);
  const rows = commands.normalizeSavedPreviewGalleries([null, {}, { id: 'a', name: ' A ', searchQuery: 'q', settings: { mediaZoom: 0 } },
    { id: 'a', name: 'duplicate' }, { id: 'b', name: 'a', settings: {} }]);
  assert.equal(rows.length, 2); assert.equal(rows[0].settings.mediaZoom, 0); assert.equal(rows[1].name, 'a (2)');
  assert.deepEqual(commands.normalizeSavedPreviewGalleries(clone(rows)), rows);
});


test('sort mode and direction stay scoped to a saved gallery and survive restoration', async () => {
  const f = fixture();
  await f.plugin.savePreviewGalleryCommand('Sorted');
  await f.plugin.savePreviewGalleryCommand('Other');
  const [sorted, other] = f.plugin.savedPreviewGalleries;
  await f.plugin.openSavedPreviewGallery(sorted.id);
  await f.leaves[0].view.commitSort('modified', true);
  assert.equal(sorted.settings.gallerySortMode, 'modified');
  assert.equal(sorted.settings.gallerySortReverse, true);
  assert.equal(other.settings.gallerySortMode, 'default');
  assert.equal(f.plugin.gallerySortMode, undefined);
  const restored = commands.normalizeSavedPreviewGalleries(f.saves.at(-1));
  assert.equal(restored[0].settings.gallerySortMode, 'modified');
  assert.equal(restored[0].settings.gallerySortReverse, true);
});


test('current-tab commands replace the source even when the saved gallery exists elsewhere', async () => {
  const { plugin: p, registry, leaves } = fixture();
  await p.savePreviewGalleryCommand('Photos');
  const row = p.savedPreviewGalleries[0];
  row.searchQuery = 'saved search'; row.settings.mediaZoom = 8;
  await p.openSavedPreviewGallery(row.id);
  const existing = leaves[0];
  await p.openSavedPreviewGallery();
  const current = leaves[1];
  const key = `test:saved-preview-gallery-${row.id}-current-tab`;
  assert.equal(registry.get(key).name, 'replace tab Preview Gallery: "Photos"');
  await Promise.all([registry.get(key).callback(), registry.get(key).callback()]);
  assert.equal(leaves.length, 2);
  assert.equal(p.app.workspace.revealed, current);
  assert.equal(existing.view.savedGalleryId, row.id);
  assert.equal(current.view.savedGalleryId, row.id);
  assert.equal(current.view.getGallerySearchQuery(), 'saved search');
  assert.equal(current.view.gallerySettings.mediaZoom, 8);
  await p.openSavedPreviewGallery(null, 'current');
  assert.equal(leaves.length, 2);
  assert.equal(p.app.workspace.revealed, current);
  assert.equal(current.view.savedGalleryId, null);
  assert.equal(current.view.getGallerySearchQuery(), 'ordinary');
  await p.openSavedPreviewGallery(row.id);
  assert.equal(leaves.length, 3);
  assert.equal(p.app.workspace.revealed, leaves[2], 'New-tab command creates another gallery');
  assert.equal(leaves[2].view.savedGalleryId, row.id);
  await p.savePreviewGalleryCommand('Renamed', row.id);
  assert.equal(registry.get(key).name, 'replace tab Preview Gallery: "Renamed"');
  await p.deleteSavedPreviewGalleryCommand(row.id);
  assert.equal(registry.has(key), false);
  assert.equal(await p.openSavedPreviewGallery(row.id, 'current'), false);
});

test('current-tab opening requests are isolated by source leaf', async () => {
  const { plugin: p, leaves } = fixture();
  await p.savePreviewGalleryCommand('Photos');
  await p.openSavedPreviewGallery();
  const first = leaves[0];
  const second = p.app.workspace.getLeaf('tab');
  p.app.workspace.currentLeaf = first;
  const a = p.openSavedPreviewGallery(p.savedPreviewGalleries[0].id, 'current');
  p.app.workspace.currentLeaf = second;
  const b = p.openSavedPreviewGallery(p.savedPreviewGalleries[0].id, 'current');
  await Promise.all([a, b]);
  assert.equal(first.view.savedGalleryId, p.savedPreviewGalleries[0].id);
  assert.equal(second.view.savedGalleryId, p.savedPreviewGalleries[0].id);
  assert.equal(leaves.length, 2);
});


for (const saved of [false, true]) {
  test(`${saved ? 'saved' : 'ordinary'} new-tab gallery leaves an active empty tab intact`, async () => {
    const f = fixture(), p = f.plugin, workspace = p.app.workspace;
    if (saved) await p.savePreviewGalleryCommand('Photos');
    const id = saved ? p.savedPreviewGalleries[0].id : null;
    const blank = workspace.getLeaf('tab');
    const emptyView = { getViewType: () => 'empty' };
    blank.view = emptyView;
    blank.setViewState = async () => assert.fail('The empty source tab must not be replaced');
    workspace.currentLeaf = blank;
    workspace.getLeavesOfType = () => f.leaves.filter(leaf => leaf !== blank);
    // Model Obsidian returning the active empty leaf for a new-tab request.
    const allocate = workspace.getLeaf.bind(workspace);
    let explicitCreations = 0;
    workspace.getLeaf = () => blank;
    workspace.createLeafInParent = (parent, index) => {
      explicitCreations++;
      assert.equal(parent, blank.parent);
      assert.equal(index, parent.children.indexOf(blank) + 1);
      return allocate('tab');
    };
    assert.equal(await p.openSavedPreviewGallery(id), true);
    assert.equal(explicitCreations, 1);
    assert.equal(f.leaves.length, 2);
    assert.equal(blank.view, emptyView);
    assert.notEqual(workspace.revealed, blank);
    assert.equal(workspace.revealed.view.savedGalleryId, id);
    assert.equal(workspace.revealed.view.getGallerySearchQuery(), saved ? '' : 'ordinary');
  });
}

for (const saved of [false, true]) {
  test(`${saved ? 'saved' : 'ordinary'} new-tab command creates a distinct tab on every invocation`, async () => {
    const f = fixture(), p = f.plugin;
    if (saved) await p.savePreviewGalleryCommand('Photos');
    const id = saved ? p.savedPreviewGalleries[0].id : null;
    const run = saved ? f.registry.get(`test:saved-preview-gallery-${id}`).callback : () => p.openSavedPreviewGallery();
    await run(); const first = f.leaves[0];
    await run();
    assert.equal(f.leaves.length, 2); assert.notEqual(f.leaves[1], first);
    await Promise.all([run(), run(), run()]);
    assert.equal(f.leaves.length, 5); assert.equal(new Set(f.leaves).size, 5);
    assert.ok(f.leaves.every(leaf => leaf.view.savedGalleryId === id));
    assert.equal(p.app.workspace.revealed, f.leaves.at(-1));
  });
}
