const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const commands = require('../src/plugin/saved-add-relation-commands.js');
const relations = require('../src/domain/services/global-relation-rename-service.js');
const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const normalizeEdge = value => ['()', '(unlabeled)'].includes(String(value || '').trim().toLowerCase()) ? '' : String(value || '').trim().toLowerCase();
function fixture(definitions = []) {
  const registry = new Map(), notices = [], menus = [], persisted = [];
  class Palette {
    constructor(app, items, onChoose, options) { Object.assign(this, { items, onChoose, options }); }
    open() { menus.push(this); }
  }
  const names = ['syncSavedAddRelationCommands', 'saveSavedAddRelationCommandSelection', 'beginSavedAddRelationCommandFactory',
    'runSavedAddRelationCommand', 'renameSavedAddRelationCommand', 'deleteSavedAddRelationCommand',
    '_openGlobalTagAddModal', '_globalTagAddSessionEdgeLabel', '_globalTagAddSessionEdgeDisplayLabel',
    'openGlobalTagAddPicker', '_globalTagAddMenuInstructions', '_openGlobalTagAddTagPicker',
    '_openGlobalTagAddExistingActionPicker', '_openGlobalTagAddNewPresetPicker', '_openGlobalTagAddExistingPresetPicker',
    '_openGlobalTagAddEdgePicker', '_commitGlobalTagAddSelection'];
  const plugin = pluginMethods(names, {
    obsidian: { Notice: class { constructor(message) { notices.push(message); } } },
    mocks: { 'src/modals/suggest-modals.js': { TagCommandPaletteModal: Palette } },
    globals: { globalThis: { setTimeout: callback => callback() } }
  });
  Object.assign(plugin, {
    manifest: { id: 'fixture' }, savedAddRelationCommands: clone(definitions), globalTagAddEntryEdgeLabel: 'default',
    app: { commands: { removeCommand: id => registry.delete(id) } },
    addCommand: command => registry.set(`fixture:${command.id}`, command),
    async saveSettings() { persisted.push(clone(this.savedAddRelationCommands)); },
    getGlobalTagAddTargets: () => [{ rawId: 'entry-one' }, { rawId: 'entry-two' }],
    getGlobalTagAddEntryEdgeLabel() { return this.globalTagAddEntryEdgeLabel; },
    async setGlobalTagAddEntryEdgeLabel(value) { this.globalTagAddEntryEdgeLabel = normalizeEdge(value); },
    getGlobalTagAddEdgeTypes: () => ['contains', 'related'],
    getExistingTagNames: () => ['Existing'], getConfiguredTagPresetValues: () => ['Preset'],
    db: { data: { tags: [{ name: 'Existing', preset: 'Preset' }] } },
    resolveGlobalTagAddDraftTag: selection => selection,
    async applyGlobalTagAddSelectionToTargets(selection, targets) { this.applied = clone({ selection, targets }); return { ok: true, message: 'Added' }; },
    refreshSidebarViews() {}, refreshFullGraphPages() {}
  });
  plugin.syncSavedAddRelationCommands();
  return { plugin, registry, notices, menus, persisted };
}
const definition = (id, edgeLabel, name) => ({ id, edgeLabel, name });
test('normalization validates persisted definitions, accepts () and repairs generated names without changing IDs', () => {
  const input = [null, {}, definition('a', ' Contains ', 'Global: Add relation: old'), definition('b', 'contains'),
    definition('a', 'other'), definition('empty', '()'), definition('custom', 'RELATED', 'Shopping')];
  const saved = commands.normalizeSavedAddRelationCommands(input);
  assert.deepEqual(saved, [
    definition('a', 'contains', 'Global: Add relation: contains'), definition('b', 'contains', 'Global: Add relation: contains (2)'),
    definition('empty', '', 'Global: Add relation: ()'), definition('custom', 'related', 'Shopping')
  ]);
  assert.deepEqual(commands.normalizeSavedAddRelationCommands(JSON.parse(JSON.stringify(saved))), saved);
  assert.equal(commands.savedAddRelationCommandDisplayName(saved[3]), 'Shopping — Add relation: related');
});
test('factory cancellation changes no commands or defaults; choosing/reconfiguring persists and retains shortcut ID', async () => {
  const f = fixture(), p = f.plugin;
  assert.equal(p.beginSavedAddRelationCommandFactory(), true);
  f.menus.at(-1).options.onCancel();
  assert.equal(f.persisted.length, 0);assert.equal(p.savedAddRelationCommands.length, 0);
  assert.equal(p.globalTagAddEntryEdgeLabel, 'default');
  p.beginSavedAddRelationCommandFactory();
  await f.menus.at(-1).onChoose('contains', {});
  const saved = p.savedAddRelationCommands[0], id = saved.id, key = `fixture:saved-add-relation-${id}`;
  assert.equal(f.persisted.length, 1);assert.ok(f.registry.has(key));
  assert.equal(p.globalTagAddEntryEdgeLabel, 'default');
  p.beginSavedAddRelationCommandFactory(id);
  await f.menus.at(-1).onChoose('related', {});
  assert.equal(p.savedAddRelationCommands[0].id, id);
  assert.equal(f.registry.get(key).name, 'Global: Add relation: related');
  assert.equal(p.globalTagAddEntryEdgeLabel, 'default');
  const restored = fixture(f.persisted.at(-1));
  assert.ok(restored.registry.has(key));
});
test('saved command uses selected cards/nodes and fixed edge for new tags, repeats, and leaves Global default unchanged', async () => {
  const f = fixture([definition('one', 'contains')]);
  f.registry.get('fixture:saved-add-relation-one').callback();
  const menu = f.menus.at(-1);
  assert.match(menu.options.placeholder, /edge: contains/);
  assert.equal(menu.options.onTab, undefined);
  assert.ok(!menu.options.instructions.some(item => item.command === 'Tab'));
  menu.onChoose('New tag');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.plugin.applied, { selection: { tagName: 'New tag', presetName: null, forceNewInstance: false, edgeLabel: 'contains' },
    targets: [{ rawId: 'entry-one' }, { rawId: 'entry-two' }] });
  assert.match(f.menus.at(-1).options.placeholder, /edge: contains/);
  assert.equal(f.plugin.globalTagAddEntryEdgeLabel, 'default');
});
test('existing tag action and preset paths retain locked relation; forced creation uses the same instance policy', async () => {
  const f = fixture([definition('one', '')]), p = f.plugin;
  p.runSavedAddRelationCommand('one');
  f.menus.at(-1).onChoose('Existing');
  assert.deepEqual(clone(f.menus.at(-1).items), ['Create new instance/id', 'Merge/preset']);
  assert.equal(f.menus.at(-1).options.onTab, undefined);
  f.menus.at(-1).onChoose('Merge/preset');
  f.menus.at(-1).onChoose('Preset');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(p.applied.selection, { tagName: 'Existing', presetName: 'Preset', forceNewInstance: false, edgeLabel: '' });
  f.menus.at(-1).onChoose('Typed', { forceCreate: true });
  f.menus.at(-1).onChoose({ kind: 'preset', preset: 'Preset' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.applied.selection.forceNewInstance, true);assert.equal(p.applied.selection.edgeLabel, '');
  const count = f.menus.length;
  assert.equal(p._openGlobalTagAddEdgePicker({ fixedRelation: true, edgeLabel: '' }, () => {}), false);
  assert.equal(f.menus.length, count);assert.equal(p.globalTagAddEntryEdgeLabel, 'default');
});
test('missing commands and empty selections do not open a picker; cancellation applies nothing', () => {
  const f = fixture([definition('one', 'contains')]);
  assert.equal(f.plugin.runSavedAddRelationCommand('missing'), false);
  f.plugin.getGlobalTagAddTargets = () => [];
  assert.equal(f.plugin.runSavedAddRelationCommand('one'), false);assert.equal(f.menus.length, 0);
  f.plugin.getGlobalTagAddTargets = () => [{ rawId: 'a' }];
  f.plugin.runSavedAddRelationCommand('one');f.menus.at(-1).options.onCancel();
  assert.equal(f.plugin.applied, undefined);assert.equal(f.persisted.length, 0);
});
test('normal Global picker still exposes Tab and updates the configurable relation', async () => {
  const f = fixture(), p = f.plugin;
  p.openGlobalTagAddPicker({ targets: [] });
  assert.ok(f.menus.at(-1).options.instructions.some(item => item.command === 'Tab'));
  f.menus.at(-1).options.onTab();await f.menus.at(-1).onChoose('related', {});
  assert.equal(p.globalTagAddEntryEdgeLabel, 'related');
});
test('renaming and deleting commands update registration and persisted definitions', async () => {
  const f = fixture([definition('one', 'contains')]), p = f.plugin;
  assert.equal(await p.renameSavedAddRelationCommand('one', 'Shopping'), true);
  assert.equal(f.registry.get('fixture:saved-add-relation-one').name, 'Shopping — Add relation: contains');
  assert.equal(await p.renameSavedAddRelationCommand('one', 'Global: Add relation: wrong'), false);
  assert.equal(await p.deleteSavedAddRelationCommand('one'), true);
  assert.equal(f.registry.size, 0);assert.deepEqual(f.persisted.at(-1), []);
});
test('global relation rename/delete patches update only matching saved commands, retaining custom names and IDs', () => {
  const plugin = { savedAddRelationCommands: [definition('a', 'contains'), definition('b', 'related', 'Shopping'), definition('c', '')] };
  const renamed = relations.relationSettingsPatch(plugin, 'CONTAINS', 'Nested');
  const f = fixture(renamed.savedAddRelationCommands);
  assert.equal(f.registry.get('fixture:saved-add-relation-a').name, 'Global: Add relation: nested');
  assert.equal(f.plugin.savedAddRelationCommands[0].id, 'a');
  assert.equal(f.plugin.savedAddRelationCommands[1].name, 'Shopping');
  assert.deepEqual(relations.deleteRelationSettingsPatch(plugin, 'contains').savedAddRelationCommands.map(row => row.id), ['b', 'c']);
  assert.deepEqual(relations.deleteRelationSettingsPatch(plugin, '()').savedAddRelationCommands.map(row => row.id), ['a', 'b']);
});

const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const { connectionRecords } = require('../src/domain/services/graph/graph-clipboard-data.js');
const history = require('../src/domain/services/graph/graph-history-service.js');
function selectedEdgeFixture(bucket, row, kind, from = 'a', to = 'b') {
  const f = fixture([definition('one', 'isexactly'), definition('empty', '')]), p = f.plugin;
  const db = p.db = new InlineTagStudioCompatDb(p.app, 'test'); db.data = db._defaultData();
  db.data.tags = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]; db.data.entries = [{ id: 'e', name: 'Entry' }];
  (bucket === 'full_graph' ? db.data.full_graph.edges : db.data[bucket]).push(clone(row));
  db._save(); db.plugin = p; history.installGraphHistory(p);
  const a = { id: from, rawId: from, entityType: from === 'e' ? 'entry' : 'tag' }, b = { id: to, rawId: to, entityType: to === 'e' ? 'entry' : 'tag' };
  const edge = { id: row.id, source: a, target: b, edgeKind: kind, entry_id: row.entry_id, relationType: 'old', storageKind: bucket === 'full_graph' ? 'full_graph' : 'native' };
  const renderer = { nodes: [a, b], edges: [edge], selectedEdge: edge, selectedNodeIds: new Set(),
    initData() {
      const record = connectionRecords(db.data).find(record => record.source === from && record.target === to);
      this.edges = record ? [{ ...edge, relationType: record.name }] : [];
    }, _selectEdge(edge) { this.selectedEdge = edge; }, render() {} };
  renderer.editorView = { refresh() { renderer.initData(); } };
  p.app.workspace = { activeLeaf: { view: { renderer } } };
  p.getGlobalTagAddTargets = () => { throw new Error('Must not open tag chooser for selected edge'); };
  return { ...f, db, renderer };
}
for (const [name, bucket, row, kind, from, to] of [
  ['hierarchy', 'tag_parents', { parent_id: 'a', child_id: 'b', relationType: 'old', properties: { note: 'keep' } }, 'is_a'],
  ['membership', 'tag_entries', { entry_id: 'e', tag_id: 'b', relationType: 'old', properties: { note: 'keep' } }, 'tagged', 'e', 'b'],
  ['incoming membership', 'tag_entries', { entry_id: 'e', tag_id: 'a', direction: 'incoming', relationType: 'old', properties: { note: 'keep' } }, 'tagged', 'a', 'e'],
  ['instance attribute', 'tag_compositions', { entry_id: 'e', subject_id: 'a', attribute_id: 'b', rel_type: 'old', properties: { note: 'keep' } }, 'instance_attr'],
  ['permanent attribute', 'tag_permanent_attributes', { subject_id: 'a', attribute_id: 'b', rel_type: 'old' }, 'permanent_attr'],
  ['House/full graph', 'full_graph', { id: 'ab', source_id: 'a', target_id: 'b', relation_type: 'old', properties: { note: 'keep' } }, 'global'],
  ['compatibility hierarchy', 'full_graph', { id: 'ab', source_id: 'a', target_id: 'b', relation_type: 'is_a', properties: { relationType: 'old', note: 'keep' } }, 'is_a'],
]) {
  test(`saved shortcut changes selected ${name} edge, preserving endpoints and metadata; undo/redo is one action`, async () => {
    const f = selectedEdgeFixture(bucket, row, kind, from, to);
    assert.equal(f.plugin.runSavedAddRelationCommand('one'), true);
    assert.equal(f.menus.length, 0); assert.equal(f.plugin.globalTagAddEntryEdgeLabel, 'default');
    const selectedRecord = () => connectionRecords(f.db.data).find(r => r.source === (from || 'a') && r.target === (to || 'b'));
    const record = selectedRecord();
    assert.equal(record.name, 'isexactly'); assert.equal(record.source, from || 'a'); assert.equal(record.target, to || 'b');
    if (row.properties?.note) assert.equal(record.row.properties.note, 'keep');
    if (row.entry_id) assert.equal(record.row.entry_id, row.entry_id);
    assert.equal(f.renderer.selectedEdge.relationType, 'isexactly');
    assert.equal(history.historyFor(f.plugin).undo.length, 1);
    assert.equal(await history.replayGraphHistory(f.plugin), true); assert.equal(selectedRecord().name, 'old');
    assert.equal(await history.replayGraphHistory(f.plugin, true), true); assert.equal(selectedRecord().name, 'isexactly');
  });
}
test('empty relation shortcut clears the selected edge label; stale selections fail without opening the chooser', () => {
  const f = selectedEdgeFixture('tag_parents', { parent_id: 'a', child_id: 'b', relationType: 'old' }, 'is_a');
  assert.equal(f.plugin.runSavedAddRelationCommand('empty'), true);
  assert.equal(connectionRecords(f.db.data).find(r => r.source === 'a' && r.target === 'b').name, '()');
  f.renderer.edges = [];
  assert.equal(f.plugin.runSavedAddRelationCommand('one'), false); assert.equal(f.menus.length, 0);
  assert.match(f.notices.at(-1), /no longer available/);
});
test('parallel full graph edges are edited by exact selected ID', () => {
  const f = selectedEdgeFixture('full_graph', { id: 'selected', source_id: 'a', target_id: 'b', relation_type: 'old' }, 'global');
  f.db.data.full_graph.edges.push({ id: 'other', source_id: 'a', target_id: 'b', relation_type: 'other', properties: { keep: true } });
  assert.equal(f.plugin.runSavedAddRelationCommand('one'), true);
  assert.equal(f.db.data.full_graph.edges.find(e => e.id === 'selected').relation_type, 'isexactly');
  assert.equal(f.db.data.full_graph.edges.find(e => e.id === 'other').relation_type, 'other');
});
test('inactive graph selections do not override the active card/node context', () => {
  const f = fixture([definition('one', 'contains')]);
  f.plugin.app.workspace = { activeLeaf: { view: {} } };
  f.plugin.hierarchyWidgetEditorView = { renderer: { nodes: [], selectedEdge: {} }, panelView: {} };
  assert.equal(f.plugin.runSavedAddRelationCommand('one'), true); assert.equal(f.menus.length, 1);
});

test('generated and failed-save edge edits do not fall back to adding tags', () => {
  const generated = selectedEdgeFixture('full_graph', { id: 'auto', source_id: 'a', target_id: 'b', relation_type: 'hasInstance', properties: {} }, 'global');
  generated.db.data.full_graph.edges.find(row => row.id === 'auto').properties.__tagstudio_auto_instance_link = true;
  assert.equal(generated.plugin.runSavedAddRelationCommand('one'), false);
  assert.equal(generated.menus.length, 0); assert.match(generated.notices.at(-1), /generated relationship/);
  const f = selectedEdgeFixture('tag_parents', { parent_id: 'a', child_id: 'b', relationType: 'old' }, 'is_a');
  const before = clone(f.db.data);
  f.db.applyGraphHistoryPatch = () => false;
  assert.equal(f.plugin.runSavedAddRelationCommand('one'), false);
  assert.deepEqual(f.db.data, before); assert.equal(f.menus.length, 0);
  assert.equal(history.historyFor(f.plugin).undo.length, 0);
});
test('full graph unlabeled shortcut replaces old compatibility label metadata', () => {
  const f = selectedEdgeFixture('full_graph', { id: 'ab', source_id: 'a', target_id: 'b', relation_type: 'old', properties: { relationType: 'old', label: 'old', note: 'keep' } }, 'global');
  assert.equal(f.plugin.runSavedAddRelationCommand('empty'), true);
  const row = f.db.data.full_graph.edges.find(r => r.id === 'ab');
  assert.equal(row.relation_type, '()'); assert.equal(row.properties.relationType, '()');
  assert.equal(row.properties.note, 'keep');
});
