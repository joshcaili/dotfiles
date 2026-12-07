const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const { createScopedPatch, applyScopedPatch } = require('../src/domain/services/graph/graph-clipboard-patch.js');
const { refreshSidebarWidgets } = require('../src/domain/services/sidebar-widget-refresh.js');
const ladybug = require('../tagstudio-ladybugdb.js');

const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const getNames = pluginMethods(['getExistingTagNames']).getExistingTagNames;
test('saved picker names use the projection without decorating hierarchies', () => {
  const db = { enabled: true, data: { tags: Array.from({ length: 1400 }, (_, index) => ({ name: `Tag ${index}` })) },
    searchTags() { throw new Error('must not run hierarchy queries'); } };
  db.data.tags.push({ name: 'white' }, { name: ' white ' }, { name: '' });
  const names = Array.from(getNames.call({ db }));
  assert.equal(names.length, 1401);
  assert.ok(names.includes('white'));
  assert.deepEqual(names, names.slice().sort((a, b) => a.localeCompare(b)));
  assert.deepEqual(Array.from(getNames.call({ db: { enabled: false } })), []);
  assert.deepEqual(Array.from(getNames.call({ db: { enabled: true, searchTags: () => [{ name: 'Legacy' }] } })), ['Legacy']);
});

test('JSON unchanged sidebar entry reads do not save, while real changes do', () => {
  const db = new InlineTagStudioCompatDb({ vault: { getAbstractFileByPath: () => null } }, 'test'); db.data = db._defaultData();
  let saves = 0; db._save = () => { saves++; };
  const node = { id: 'node', type: 'text' };
  const entry = db.ensureEntryForNode('fixture.canvas', node);
  const file = db.ensureVaultFileEntry('Notes/fixture.md', 'file');
  saves = 0;
  for (let i = 0; i < 4; i++) {
    assert.equal(db.ensureEntryForNode('fixture.canvas', node), entry);
    assert.equal(db.ensureVaultFileEntry('Notes/fixture.md', 'file'), file);
  }
  assert.equal(saves, 0);
  assert.equal(db.ensureEntryForNode('fixture.canvas', { ...node, type: 'file' }), entry);
  assert.equal(saves, 1);
});

test('real Ladybug unchanged Canvas and House entry reads do no database work', async () => {
  const runtime = require('../vendor/ladybug-idbfs-sync.cjs'); await runtime.init();
  const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
  const conn = new runtime.Connection(database, 1);
  let db;
  try {
    await ladybug.ensureSchema(conn); await ladybug.saveCompatData(conn, ladybug.defaultCompatData());
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))({}, 'test', 'isolated');
    db._lbugDb = database; db._lbugConn = conn; db.housePath = 'House'; db._refreshProjectionSync();
    const node = { id: 'node', type: 'text' };
    const entry = db.ensureEntryForNode('fixture.canvas', node);
    const house = db.ensureVaultFileEntry('House/photo.png', 'file');
    const note = db.ensureVaultFileEntry('Notes/note.md', 'file');
    const projection = db.data, statements = [], query = conn.query.bind(conn);
    conn.query = statement => { statements.push(statement); return query(statement); };
    for (let i = 0; i < 4; i++) {
      assert.equal(db.ensureEntryForNode('fixture.canvas', node), entry);
      assert.equal(db.ensureEntryForNode('__tagstudio_vault_file__', { id: 'House/photo.png', type: 'file', file: 'House/photo.png' }), house);
      assert.equal(db.ensureVaultFileEntry('House/photo.png', 'file'), house);
      assert.deepEqual(db.ensureVaultFileEntries(['House/photo.png', 'Notes/note.md']), [house, note]);
    }
    assert.equal(statements.length, 0);
    assert.ok(db.data === projection);
    assert.equal(db.ensureEntryForNode('fixture.canvas', { ...node, type: 'file' }), entry);
    assert.equal(statements.filter(sql => sql === 'COMMIT').length, 1);
    assert.equal(statements.filter(sql => sql.includes('RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand')).length, 1);
    assert.ok(db.data !== projection);
    statements.length = 0;
    db._rebuilding = true;
    assert.throws(() => db.ensureEntryForNode('fixture.canvas', { ...node, type: 'file' }), /not ready/i);
    assert.equal(statements.length, 0);
  } finally {
    if (db) { db._closed = true; db._deferredCheckpoint?.cancel?.(); }
    conn.close(); database.close();
  }
});

// Compare the scoped writer with the import/repair writer without adding test
// exports to the external runtime module.
const filename = path.join(__dirname, '../tagstudio-ladybugdb.js');
const compiled = new Module(filename, module); compiled.filename = filename; compiled.paths = Module._nodeModulePaths(path.dirname(filename));
compiled._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.testDelta = { buildCompatDelta, buildCompatPatchDelta };', filename);
const { buildCompatDelta, buildCompatPatchDelta } = compiled.exports.testDelta;
function comparable(delta) {
  return Object.fromEntries(['changed', 'metaChanged', 'tags', 'entries', 'fields', 'isA', 'tagged', 'instanceAttrs', 'permanentAttrs', 'attrFlags'].map(key => [key, delta[key]]));
}
test('scoped persistence matches full conversion for duplicate relations, metadata, fields and endpoint deletion', () => {
  const before = ladybug.normalizeCompatData({
    tags: [{ id: 't1', name: 'First', properties: { nested: [1, 2] } }, { id: 't2', name: 'Second' }],
    entries: [{ id: 'e1', canvas_path: 'fixture.canvas', node_id: 'n1', node_type: 'text', name: 'Entry' }],
    fields: [{ entry_id: 'e1', key: 'field', name: 'Field', value: 'value' }],
    tag_entries: Array.from({ length: 3 }, () => ({ entry_id: 'e1', tag_id: 't1', relationType: 'related', properties: { a: 1 } })),
    tag_parents: [{ parent_id: 't1', child_id: 't2', relationType: 'contains', properties: { x: true } }]
  });
  for (const edit of [
    after => { after.tag_entries.pop(); },
    after => { after.tags[0].name = 'Renamed'; after.tags[0].newProperty = 'extra'; },
    after => { after.entries[0].name = 'New title'; after.entries[0].properties = { custom: { p: 1 } }; },
    after => { after.fields[0].value = 'changed'; },
    after => { after.entries = []; },
    after => { after.tags.splice(0, 1); },
    after => { after._metaProperties.custom = { value: true }; },
    after => { after.full_graph.nodes.push({ id: 'graph', labels: ['Example'], properties: { a: 1 } }); }
  ]) {
    const edited = structuredClone(before); edit(edited);
    const patch = createScopedPatch(before, edited), after = applyScopedPatch(before, patch);
    assert.deepEqual(comparable(buildCompatPatchDelta(before, after, patch, false)), comparable(buildCompatDelta(before, after)));
    const restored = applyScopedPatch(after, patch, true);
    assert.deepEqual(comparable(buildCompatPatchDelta(after, restored, patch, true)), comparable(buildCompatDelta(after, restored)));
  }
});
test('scoped conversion leaves untouched primary record properties alone', () => {
  const before = ladybug.normalizeCompatData({ tags: [{ id: 't1', name: 'First' }, { id: 't2', name: 'Second' }] });
  const edited = structuredClone(before); edited.tags[0].name = 'Changed';
  const patch = createScopedPatch(before, edited), after = applyScopedPatch(before, patch);
  Object.defineProperty(before.tags[1], 'properties', { get() { throw new Error('untouched primary record converted'); } });
  const delta = buildCompatPatchDelta(before, after, patch, false);
  assert.equal(delta.tags.changed.length, 1);
});

for (const kind of ['hierarchy', 'house']) {
  test(`${kind}: data refresh reuses widgets and preserves graph interaction, context/settings rebuild`, () => {
    const context = { file: { path: 'fixture.canvas' } }, node = { id: 'node', text: 'Original' };
    const entry = { id: 'entry', name: 'Name' };
    const plugin = { db: { data: { entries: [entry] }, _lbugConn: {} } };
    let refreshes = 0, selections = 0;
    const selected = { id: 'selected' };
    const renderer = { plugin, nodes: [selected], edges: [], selectedNode: selected, selectedNodeIds: new Set(['selected']),
      connectionFocusId: 'selected', _selectNode() { selections++; } };
    const host = { renderer, rootEl: { isConnected: true }, refresh() {
      refreshes++; renderer.nodes = [{ id: 'selected' }]; renderer.selectedNode = null; renderer.selectedNodeIds.clear();
    } };
    const view = { plugin, selectedNodeIds: ['node'], _widgetRootEl: { isConnected: true },
      [kind === 'house' ? '_houseHierarchyWidgetHost' : '_hierarchyWidgetHost']: host };
    const refresh = () => refreshSidebarWidgets(view, context, node, 'entry', kind);
    assert.equal(refresh(), false);
    plugin.db.data = { entries: [{ ...entry }] };
    assert.equal(refresh(), true);
    assert.equal(refreshes, 1); assert.equal(selections, 1);
    assert.equal(renderer.selectedNode.id, 'selected'); assert.deepEqual([...renderer.selectedNodeIds], ['selected']);
    assert.equal(renderer.connectionFocusId, 'selected'); assert.ok(view._hierarchyWidgetHost === host || view._houseHierarchyWidgetHost === host);
    view._sidebarForceRender = true; assert.equal(refresh(), false); view._sidebarForceRender = false;
    plugin.db = { ...plugin.db }; assert.equal(refresh(), false);
    plugin.db._lbugConn = {}; assert.equal(refresh(), false);
    plugin.sidebarWidgetCollapsed = { preview: true }; assert.equal(refresh(), false);
    plugin.db.data.entries[0].avatar = { imagePath: 'image.png' }; assert.equal(refresh(), false);
    plugin.db.data.entries[0].properties = { node_file: 'House/renamed' }; assert.equal(refresh(), false);
    node.text = 'Edited'; assert.equal(refresh(), false);
    assert.equal(refreshes, 1);
  });
}

test('reused sidebar clears the inspector when its selected graph object was removed', () => {
  const plugin = { db: { data: { entries: [{ id: 'entry' }] } } };
  const renderer = { plugin, nodes: [{ id: 'gone' }], edges: [], selectedNode: { id: 'gone' }, selectedNodeIds: new Set(['gone']) };
  let cleared = 0;
  const host = { renderer, rootEl: { isConnected: true }, refresh() { renderer.nodes = []; }, clearInspector() { cleared++; } };
  const view = { plugin, selectedNodeIds: ['node'], _widgetRootEl: { isConnected: true }, _hierarchyWidgetHost: host };
  const context = { file: { path: 'fixture.canvas' } }, node = { id: 'node' };
  assert.equal(refreshSidebarWidgets(view, context, node, 'entry', 'hierarchy'), false);
  assert.equal(refreshSidebarWidgets(view, context, node, 'entry', 'hierarchy'), true);
  assert.equal(cleared, 1); assert.equal(renderer.selectedNode, null);
  assert.equal(renderer.selectedNodeIds.size, 0);
});
