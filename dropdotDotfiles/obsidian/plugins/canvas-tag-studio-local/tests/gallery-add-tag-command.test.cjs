const { pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class {}, Modal: class {} };
  return originalLoad.call(this, name, ...args);
};
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
Module._load = originalLoad;
const { getSelectedGraphTagTargets, attachResolvedTagToGraphTarget } = require('../src/domain/services/global-tag-add-service.js');
const { getSelectedGalleryTargets, galleryCardKey } = require('../src/gallery/gallery-selection.js');
const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const methods = ['getGalleryPresetOverwriteTargets', 'getGlobalTagAddTargets', 'applyGlobalTagAddSelectionToTargets'];
const code = methods.map(name => source.match(new RegExp(`^  (?:async )?${name}\\([^\\n]*\\) \\{[\\s\\S]*?^  \\}`, 'm'))[0]).join('\n');
const sentinel = '__tagstudio_vault_file__';
function fixture(count, sidebar = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-add-tag-'));
  const db = new InlineTagStudioCompatDb({ vault: { adapter: { getBasePath: () => directory }, configDir: '.obsidian' } }, 'test');
  db.jsonPath = path.join(directory, 'data.json');
  db.data = db._defaultData();
  const records = Array.from({ length: count }, (_, i) => db.createGraphEntry(`Card ${i}`));
  const unrelated = db.upsertTagDefinition('Retained graph selection');
  const descriptors = new Map(records.map((entry, i) => {
    const target = { canvasPath: sentinel, nodeId: `icons/card-${i}.png` };
    const key = galleryCardKey(target.canvasPath, target.nodeId);
    return [key, { key, target, entry }];
  }));
  const selected = new Set(descriptors.keys());
  const gallery = { getViewType: () => 'tagstudio-preview-gallery-view', getSelectedTagTargets: () => getSelectedGalleryTargets(selected, descriptors) };
  const renderer = { nodes: [{ id: unrelated.id, rawId: unrelated.id, entityType: 'tag' }], selectedNodeIds: new Set([unrelated.id]) };
  const view = sidebar ? { getViewType: () => 'tagstudio-canvas-sidebar', _houseHierarchyWidgetHost: { renderer } } : gallery;
  gallery._houseHierarchyWidgetHost = { renderer };
  const plugin = pluginMethods(methods);
  Object.assign(plugin, {
    db, app: { workspace: { activeLeaf: { view }, getActiveViewOfType: () => view } }, gallerySelectionOwner: gallery,
    isIgnoredVaultPath: () => false,
    getEntryDetails: (canvasPath, nodeId) => ({ entry: [...descriptors.values()].find(d => d.target.nodeId === nodeId)?.entry }),
    getActiveCanvasContext: () => null,
    getGlobalTagAddEntryEdgeLabel: () => '()',
    getTagCommandTargets: () => [],
    ensureEntryForVaultPdf: () => { throw new Error('Must use the displayed Entry, not create an icon Entry'); }
  });
  return { plugin, db, records, unrelated, view, gallery, selected, directory };
}
for (const sidebar of [false, true]) {
  for (const count of [1, 3]) {
    test(`${sidebar ? 'gallery sidebar' : 'gallery'}: Add Tag persists to ${count} selected card(s), despite retained graph selection`, async () => {
      const f = fixture(count, sidebar);
      try {
        const targets = f.plugin.getGlobalTagAddTargets();
        assert.deepEqual(Array.from(targets, t => t.rawId), f.records.map(e => e.id));
        const result = await f.plugin.applyGlobalTagAddSelectionToTargets({ tagName: 'Chosen', edgeLabel: '()' }, targets);
        assert.equal(result.ok, true);
        assert.equal(result.updatedCount, count);
        const tag = f.db.data.tags.find(t => t.name === 'Chosen');
        const saved = JSON.parse(fs.readFileSync(f.db.jsonPath, 'utf8'));
        for (const entry of f.records) {
          assert.ok(saved.full_graph.edges.some(e => e.source_id === entry.id && e.target_id === tag.id && e.relation_type === '()'));
        }
        assert.ok(!saved.full_graph.edges.some(e => e.source_id === f.unrelated.id && e.target_id === tag.id));
        assert.equal(saved.entries.length, count, 'no duplicate Entries created');
      } finally { fs.rmSync(f.directory, { recursive: true, force: true }); }
    });
  }
}
test('an active graph retains priority outside gallery context', () => {
  const f = fixture(1, true);
  try {
    f.view.getViewType = () => 'full-graph';
    const targets = f.plugin.getGlobalTagAddTargets();
    assert.equal(targets.length, 1);
    assert.equal(targets[0].rawId, f.unrelated.id);
  } finally { fs.rmSync(f.directory, { recursive: true, force: true }); }
});

test('a saved relation attaches a new instance to the group shown in the sidebar', async () => {
  const f = fixture(1, true);
  try {
    const canvasPath = 'Storage/electronicanki.canvas';
    const group = { id: '0434f301b23f0c85', type: 'group' };
    const entryId = f.db.ensureEntryForNode(canvasPath, group);
    const displayedContext = { file: { path: canvasPath }, nodeIndex: new Map([[group.id, group]]) };
    f.view.lastContext = displayedContext;
    f.view.selectedNodeIds = [group.id];
    f.plugin.getActiveCanvasContext = () => null;
    f.plugin.isIgnoredCanvasNode = () => false;
    f.plugin.getNodeByCanvasPathNodeId = async (path, id) => path === canvasPath && displayedContext.nodeIndex.get(id);
    f.plugin.ensureEntryForNode = function(path, node) { return this.db.ensureEntryForNode(path, node); };
    f.plugin.runSavedAddRelationCommand = pluginMethods(['runSavedAddRelationCommand']).runSavedAddRelationCommand;
    f.plugin.savedAddRelationCommands = [{ id: 'fixed', edgeLabel: 'indirectlyrelated' }];
    f.plugin.openGlobalTagAddPicker = session => { f.plugin.session = session; };
    f.db.upsertTagDefinition('8bitdocontroller', { preset: 'preset' });

    assert.equal(f.plugin.runSavedAddRelationCommand('fixed'), true);
    const { edgeLabel, targets } = f.plugin.session;
    assert.deepEqual(targets, [{ canvasPath, nodeId: group.id }]);
    const result = await f.plugin.applyGlobalTagAddSelectionToTargets({ tagName: '8bitdocontroller', edgeLabel, forceNewInstance: true }, targets);
    assert.equal(result.ok, true);
    const saved = JSON.parse(fs.readFileSync(f.db.jsonPath, 'utf8'));
    const instance = saved.tags.find(tag => tag.name === '8bitdocontroller' && !tag.preset);
    const membership = saved.full_graph.edges.filter(edge => edge.target_id === instance.id && edge.relation_type === '()');
    assert.deepEqual(membership.map(edge => [edge.source_id, edge.properties.label]), [[entryId, 'indirectlyrelated']]);
  } finally { fs.rmSync(f.directory, { recursive: true, force: true }); }
});

test('a native canvas cannot inherit a background canvas selection', () => {
  const f = fixture(1);
  try {
    f.view.getViewType = () => 'canvas';
    f.view.canvas = {};
    f.plugin.getActiveCanvasContext = () => ({ canvas: {}, file: { path: 'background.canvas' } });
    f.plugin.getTagCommandTargets = () => [{ canvasPath: 'background.canvas', nodeId: 'group' }];
    assert.deepEqual(f.plugin.getGlobalTagAddTargets(), []);
  } finally { fs.rmSync(f.directory, { recursive: true, force: true }); }
});

for (const sidebar of [false, true]) {
  test(`${sidebar ? 'gallery sidebar' : 'gallery'}: saved relation command applies its fixed relation to all selected cards`, async () => {
    const f = fixture(3, sidebar);
    try {
      f.plugin.runSavedAddRelationCommand = pluginMethods(['runSavedAddRelationCommand']).runSavedAddRelationCommand;
      f.plugin.savedAddRelationCommands = [{ id: 'fixed', edgeLabel: 'selected-relation' }];
      f.plugin.openGlobalTagAddPicker = session => { f.plugin.session = session; };
      assert.equal(f.plugin.runSavedAddRelationCommand('fixed'), true);
      assert.equal(f.plugin.session.fixedRelation, true);
      const result = await f.plugin.applyGlobalTagAddSelectionToTargets({ tagName: 'Chosen', edgeLabel: f.plugin.session.edgeLabel }, f.plugin.session.targets);
      assert.equal(result.ok, true);assert.equal(result.updatedCount, 3);
      const tag = f.db.data.tags.find(row => row.name === 'Chosen');
      for (const record of f.records) {
        const membership = f.db.data.full_graph.edges.find(row => row.source_id === record.id && row.target_id === tag.id && row.relation_type === '()');
        assert.equal(membership.properties.label, 'selected-relation');
      }
      assert.ok(!f.db.data.full_graph.edges.some(row => row.source_id === f.unrelated.id && row.target_id === tag.id));
    } finally { fs.rmSync(f.directory, { recursive: true, force: true }); }
  });
}
