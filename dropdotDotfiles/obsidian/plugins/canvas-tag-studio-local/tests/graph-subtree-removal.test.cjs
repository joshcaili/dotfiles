const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const load = Module._load;
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class {}, Modal: class {}, TFolder: class {} };
  return load.call(this, name, ...args);
};
const { prepareGraphSubtreeRemoval: prepare } = require('../src/domain/services/graph/graph-subtree-removal.js');
const { removeGraphSubtree, removeGraphWidgetNode } = require('../src/domain/services/graph/graph-node-removal-service.js');
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const history = require('../src/domain/services/graph/graph-history-service.js');
const { clone } = require('../src/domain/services/graph/graph-clipboard-patch.js');
function data(edges) {
  return { tags: ['a', 'b', 'c', 'd', 'x'].map(id => ({ id, name: id })), entries: [],
    tag_parents: edges.map(([parent_id, child_id]) => ({ parent_id, child_id })), full_graph: { nodes: [], edges: [] } };
}
test('removes all exclusive descendants and leaves unrelated nodes unchanged', () => {
  const before = data([['a', 'b'], ['b', 'c'], ['a', 'd']]);
  const result = prepare(before, 'tag:a');
  assert.deepEqual(new Set(result.removedNodeIds), new Set(['a', 'b', 'c', 'd']));
  assert.deepEqual(result.data.tags.map(t => t.id), ['x']);
  assert.equal(before.tags.length, 5, 'planning does not mutate the database');
});
test('hidden external parent preserves shared node and the complete branch below it', () => {
  const result = prepare(data([['a', 'b'], ['b', 'c'], ['a', 'd'], ['x', 'b']]), 'a');
  assert.deepEqual(new Set(result.removedNodeIds), new Set(['a', 'd']));
  assert.deepEqual(result.data.tag_parents, [{ parent_id: 'b', child_id: 'c' }, { parent_id: 'x', child_id: 'b' }]);
});
test('cycles terminate and shared protection does not traverse back through deleted root', () => {
  const result = prepare(data([['a', 'b'], ['b', 'a'], ['a', 'd'], ['x', 'b']]), 'a');
  assert.deepEqual(new Set(result.removedNodeIds), new Set(['a', 'd']));
  assert.deepEqual(result.data.tags.map(t => t.id), ['b', 'c', 'x']);
});
test('both membership directions preserve a tag assigned to another Entry', () => {
  for (const direction of ['incoming', 'outgoing']) {
    const before = data([['a', 'b'], ['b', 'c']]);
    before.entries = [{ id: 'entry' }];
    before.tag_entries = [{ entry_id: 'entry', tag_id: 'b', direction }];
    const result = prepare(before, 'a');
    assert.deepEqual(result.removedNodeIds, ['a']);
    assert.deepEqual(result.data.tag_entries, before.tag_entries);
  }
});
test('attribute contexts, metadata, and automatic instance identities are preserved', () => {
  const before = data([['a', 'b'], ['b', 'c'], ['a', 'd']]);
  before.entries = [{ id: 'other' }];
  before.tag_compositions = [{ entry_id: 'other', subject_id: 'b', attribute_id: 'c' }];
  before.tag_meta_tags = [{ tag_id: 'x', meta_tag_id: 'd' }];
  before.full_graph.edges = [{ id: 'instance', source_id: 'a', target_id: 'x', relation_type: 'hasInstance', properties: { __tagstudio_auto_instance_link: true } }];
  const result = prepare(before, 'a');
  assert.deepEqual(result.removedNodeIds, ['a']);
  assert.equal(result.data.full_graph.edges.length, 0);
  assert.equal(result.data.tag_compositions.length, 1);
  assert.equal(result.data.tag_meta_tags.length, 1);
});
test('Entry and graph nodes remove exclusive descendants across storage kinds', () => {
  const before = data([]);
  before.entries = [{ id: 'e' }];
  before.fields = [{ entry_id: 'e', id: 'field' }];
  before.tag_entries = [{ entry_id: 'e', tag_id: 'a' }];
  before.tag_permanent_attributes = [{ subject_id: 'a', attribute_id: 'b' }];
  before.full_graph.nodes = [{ id: 'custom' }];
  before.full_graph.edges = [{ id: 'edge', source_id: 'b', target_id: 'custom', relation_type: 'contains' }];
  const result = prepare(before, 'entry:e');
  assert.deepEqual(new Set(result.removedNodeIds), new Set(['e', 'a', 'b', 'custom']));
  for (const bucket of ['entries', 'fields', 'tag_entries', 'tag_permanent_attributes']) assert.equal(result.data[bucket].length, 0);
  assert.equal(result.data.full_graph.nodes.length, 0);
  assert.equal(result.data.full_graph.edges.length, 0);
});
test('Canvas Entry cleanup follows incoming attachments and preserves other Entry boundaries and their branches', () => {
  const before = data([['a', 'b']]);
  before.entries = [{ id: 'deleted' }, { id: 'other' }];
  before.tag_entries = [{ entry_id: 'deleted', tag_id: 'a', direction: 'incoming' }, { entry_id: 'other', tag_id: 'c' }];
  before.full_graph.edges = [{ id: 'reference', source_id: 'deleted', target_id: 'other', relation_type: 'references' }];
  const result = prepare(before, 'deleted', { contextEntryId: 'deleted', preserveOtherEntries: true });
  assert.deepEqual(new Set(result.removedNodeIds), new Set(['deleted', 'a', 'b']));
  assert.deepEqual(result.data.entries, [{ id: 'other' }]);
  assert.deepEqual(result.data.tag_entries, [{ entry_id: 'other', tag_id: 'c' }]);
});
test('preset root detaches current use but retains a hidden external use', () => {
  const before = data([['a', 'b']]);
  before.tags[0].properties = { preset: 'Example' };
  before.entries = [{ id: 'current' }, { id: 'other' }];
  before.tag_entries = [{ entry_id: 'current', tag_id: 'a' }, { entry_id: 'other', tag_id: 'a' }];
  const result = prepare(before, 'a', { contextEntryId: 'current' });
  assert.equal(result.definitionRetained, true);
  assert.deepEqual(result.removedNodeIds, ['b']);
  assert.deepEqual(result.data.tag_entries, [{ entry_id: 'other', tag_id: 'a' }]);
});
test('preset removal preserves its instances for either hasInstance arrow direction', () => {
  for (const reversed of [false, true]) {
    const before = data([]);
    before.tags = [{ id: 'preset', name: 'Plastic', preset: 'preset' }, { id: 'instance', name: 'Plastic' }];
    before.full_graph.edges = [{ id: 'association', source_id: reversed ? 'instance' : 'preset',
      target_id: reversed ? 'preset' : 'instance', relation_type: 'hasInstance',
      properties: { __tagstudio_auto_instance_link: true } }];
    const result = prepare(before, 'preset');
    assert.deepEqual(result.removedNodeIds, ['preset']);
    assert.deepEqual(result.data.tags.map(tag => tag.id), ['instance']);
  }
});
let runtime;
async function fixture(backend) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'subtree-removal-'));
  const app = { vault: { adapter: { getBasePath: () => directory }, configDir: '.obsidian' } };
  let db, close = () => {};
  if (backend === 'json') {
    db = new InlineTagStudioCompatDb(app, 'test');
    db.jsonPath = path.join(directory, 'data.json');
    db.data = db._defaultData(); db._save();
  } else {
    runtime ||= require('../vendor/ladybug-idbfs-sync.cjs'); await runtime.init();
    const ladybug = require('../tagstudio-ladybugdb.js');
    const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
    const connection = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(connection); await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))(app, 'test');
    db._lbugDb = database; db._lbugConn = connection; db._ready = true; db._refreshProjectionSync();
    close = () => { connection.close(); database.close(); };
  }
  const ids = ['Root', 'Exclusive', 'Shared', 'Below shared', 'Other'].map(name => db.upsertTagDefinition(name).id);
  const [a,b,c,d,x] = ids;
  for (const [parent,child] of [[a,b],[a,c],[c,d],[x,c]]) db.addTagParent(parent, child);
  const plugin = { db, app: { workspace: {} }, refreshSidebarViews() {}, refreshFullGraphPages() {}, saveSettings: async () => {} };
  db.plugin = plugin; history.installGraphHistory(plugin);
  let detached = ids.map(id => ({ id: `tag:${id}`, rawId: id, entityType: 'tag', x: 1, y: 2 }));
  const session = { contextId: null, getDetachedNodes: () => detached, getRenderer: () => renderer,
    forgetDetachedNode(id) { detached = detached.filter(n => n.rawId !== id); }, restoreDetachedNodes(records) { detached = clone(records); } };
  const view = { session, rootIds: new Set(ids.map(id => `tag:${id}`)),
    captureHistoryState() { return { roots: [...this.rootIds] }; }, restoreHistoryState(state) { this.rootIds = new Set(state.roots); } };
  const renderer = { editorView: view, config: {}, nodes: [], edges: [], _pendingPinPositions: new Map(ids.map(id => [`tag:${id}`, { x: 1, y: 2 }])), render() {} };
  plugin.subtreeCutPasteRenderers = new Set([renderer]);
  return { db, plugin, session, view, ids, close() { close(); fs.rmSync(directory, { recursive: true, force: true }); } };
}
for (const backend of ['json', 'ladybug']) {
  test(`${backend}: widget removal commits one undoable subtree action, preserving shared identities`, async () => {
    const f = await fixture(backend);
    try {
      const [a,b,c,d,x] = f.ids;
      const presetIds = f.db.data.tags.filter(tag => !f.ids.includes(tag.id)).map(tag => tag.id);
      const survivingPresetIds = f.db.data.tags.filter(tag => ['Shared', 'Below shared', 'Other'].includes(tag.name) && !f.ids.includes(tag.id)).map(tag => tag.id);
      const result = removeGraphWidgetNode(f.plugin, f.session, a);
      assert.equal(result.ok, true);
      assert.deepEqual(new Set(f.db.data.tags.map(t => t.id)), new Set([c,d,x, ...survivingPresetIds]));
      assert.equal(f.plugin.graphClipboardHistory.undo.length, 1);
      assert.equal(f.session.getDetachedNodes().some(n => n.rawId === c), false, 'shared node cannot later be finalized');
      assert.equal(f.view.rootIds.has(`tag:${b}`), false);
      assert.equal(await history.replayGraphHistory(f.plugin), true);
      assert.deepEqual(new Set(f.db.data.tags.map(t => t.id)), new Set([...f.ids, ...presetIds]));
      assert.equal(f.view.rootIds.has(`tag:${b}`), true);
      assert.equal(await history.replayGraphHistory(f.plugin, true), true);
      assert.deepEqual(new Set(f.db.data.tags.map(t => t.id)), new Set([c,d,x, ...survivingPresetIds]));
    } finally { f.close(); }
  });
}
test('failed persistence leaves subtree and retained UI state intact', async () => {
  const f = await fixture('json');
  try {
    const before = clone(f.db.data), roots = [...f.view.rootIds], detached = clone(f.session.getDetachedNodes());
    f.db._save = () => { throw new Error('disk failure'); };
    assert.equal(removeGraphSubtree(f.plugin, f.session, f.ids[0]).ok, false);
    assert.deepEqual(f.db.data, before);
    assert.deepEqual([...f.view.rootIds], roots);
    assert.deepEqual(f.session.getDetachedNodes(), detached);
    assert.equal(f.plugin.graphClipboardHistory.undo.length, 0);
  } finally { f.close(); }
});
test('Ladybug COMMIT failure rolls back all descendant deletions', async () => {
  const f = await fixture('ladybug');
  const query = f.db._lbugConn.query;
  try {
    const before = clone(f.db.data), roots = [...f.view.rootIds];
    f.db._lbugConn.query = function(statement, ...args) {
      if (statement === 'COMMIT') throw new Error('commit failure');
      return query.call(this, statement, ...args);
    };
    assert.equal(removeGraphSubtree(f.plugin, f.session, f.ids[0]).ok, false);
    assert.deepEqual(f.db.data, before);
    assert.deepEqual([...f.view.rootIds], roots);
    assert.equal(f.plugin.graphClipboardHistory.undo.length, 0);
    f.db._lbugConn.query = query;
    f.db._refreshProjectionSync();
    assert.deepEqual(f.db.data, before, 'transaction rollback preserves stored records');
  } finally { f.db._lbugConn.query = query; f.close(); }
});
