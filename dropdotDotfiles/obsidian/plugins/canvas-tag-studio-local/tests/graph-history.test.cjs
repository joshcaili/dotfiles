const { pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const notices = [];
const originalLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class { constructor(message) { notices.push(message); } }, Modal: class {}, TFolder: class {} };
  return originalLoad.call(this, name, ...args);
};
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const history = require('../src/domain/services/graph/graph-history-service.js');
const { clone } = require('../src/domain/services/graph/graph-clipboard-patch.js');
const { tagPreset } = require('../src/domain/services/preset-tag-duplicate-service.js');
function snapshot(data) { const copy = clone(data); if(copy._metaProperties) { delete copy._metaProperties.__tagstudio_full_graph; delete copy._metaProperties.__tagstudio_full_graph_state; } return copy; }
const { deleteRelationSettingsPatch, getGlobalRelations } = require('../src/domain/services/global-relation-rename-service.js');
const { attachResolvedTagToGraphTarget } = require('../src/domain/services/global-tag-add-service.js');
const clipboard = require('../src/domain/services/graph/graph-cut-paste.js');
const root = path.resolve(__dirname, '..');
function sourceMethod(name, next) {
  const source = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  const start = source.indexOf(`  async ${name}(`);
  return source.slice(start, source.indexOf(`\n  ${next}`, start));
}
const vm = require('node:vm');
const globalAdd = pluginMethods(['applyGlobalTagAddSelectionToTargets']).applyGlobalTagAddSelectionToTargets;

function pluginFor(db) {
  const plugin = { db, app: { workspace: { activeLeaf: { view: { getViewType: () => 'tagstudio-full-graph' } } } },
    sharedTagRelationLabels: [], fullGraphHiddenEdgeRelations: [], savedAddTagCommands: [], tagPresets: [],
    syncSavedAddRelationCommands() {},
    refreshFullGraphPages() {}, refreshSidebarViews() {}, syncSavedAddTagCommands() {}, saveSettings: async () => {},
    getFamilyRelationPolicy() { return { sharedTagRelationLabels: this.sharedTagRelationLabels }; },
    async handleUnusedRelationTypesRemoved(names, sourceDb) {
      if (sourceDb !== this.db) return;
      const used = new Set(getGlobalRelations(db.data).map(group => group.name.toLowerCase()));
      for (const name of names.filter(name => !used.has(name.toLowerCase()))) {
        Object.assign(this, deleteRelationSettingsPatch(this, name));
        notices.push(`Removed unused relation ${name}`);
      }
      db.configureFamilyRelations?.(this.getFamilyRelationPolicy());
      await this.saveSettings();
    },
    applyGlobalTagAddSelectionToTargets: globalAdd,
    upsertTagDefinition(name, options) { return db.upsertTagDefinition(name, options); },
    getGlobalTagAddEntryEdgeLabel: () => 'relatedTo',
    getActiveCanvasContext: () => null,
    attachResolvedGlobalTagToEntry(entryId, tagId, label) {
      const added = db.addTagToEntryById(entryId, tagId);
      return db.updateEntryTagRecord(entryId, tagId, { relationType: label, label }) || added;
    }
  };
  plugin.clipboardVaultId = 'test-vault';
  plugin.graphClipboardTransport = { text: '', async readText() { return this.text; }, async writeText(text) { this.text = text; } };
  db.plugin = plugin;
  history.installGraphHistory(plugin);
  return plugin;
}
let runtime;
async function fixture(backend = 'json') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-history-'));
  const app = { vault: { adapter: { getBasePath: () => directory }, configDir: '.obsidian' } };
  let db, close;
  if (backend === 'json') {
    db = new InlineTagStudioCompatDb(app, 'test');
    db.jsonPath = path.join(directory, 'data.json');
    db.data = db._defaultData();
    db._save();
    close = () => {};
  } else {
    runtime ||= require('../vendor/ladybug-idbfs-sync.cjs');
    await runtime.init();
    const ladybug = require('../tagstudio-ladybugdb.js');
    const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
    const connection = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(connection);
    await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))(app, 'test');
    db._lbugDb = database; db._lbugConn = connection; db._ready = true;
    db._refreshProjectionSync();
    close = () => { connection.close(); database.close(); };
  }
  // Fixtures are deliberately created before authoring recording is installed.
  const dad = db.upsertTagDefinition('Dad').id;
  const mom = db.upsertTagDefinition('Mom').id;
  const grandpa = db.upsertTagDefinition('Grandpa').id;
  const entry = db.createGraphEntry('Entry').id;
  db.configureFamilyRelations?.({ sharedTagRelationLabels: [] });
  const plugin = pluginFor(db);
  return { db, plugin, dad, mom, grandpa, entry, directory, close() { close(); fs.rmSync(directory, { recursive: true, force: true }); } };
}
const targets = (...ids) => ids.map(rawId => ({ targetKind: 'graph-node', entityType: 'tag', rawId }));

test('Ladybug tag filters distinguish direct tags, ancestors, and unrelated branches', async () => {
  const f = await fixture('ladybug');
  try {
    const { db } = f;
    const canvasPath = 'Uni Notes.canvas';
    const uni = db.upsertTagDefinition('Uni').id;
    const mathematics = db.upsertTagDefinition('Mathematics').id;
    const math124 = db.upsertTagDefinition('Math 124').id;
    const cpp = db.upsertTagDefinition('03.CPP').id;
    const japanese = db.upsertTagDefinition('• 0  Japanese').id;
    for (const [parent, child] of [[uni, mathematics], [mathematics, math124], [uni, cpp], [uni, japanese]]) {
      assert.ok(db.addTagParent(parent, child, { relationType: 'is_a', exactEndpoints: true }));
    }
    for (const [id, tag] of [['root-card', uni], ['math-card', math124], ['cpp-card', cpp], ['japanese-card', japanese]]) {
      const entry = db.ensureEntryForNode(canvasPath, { id, type: 'text' });
      assert.ok(db.addTagToEntryById(entry, tag));
    }
    const ids = async query => (await db.searchEntriesLive(canvasPath, query)).map(row => row.node_id).sort();
    assert.deepEqual(await ids('direct:Uni'), ['root-card']);
    assert.deepEqual(await ids('tags:Mathematics'), ['math-card']);
    assert.deepEqual(await ids('direct:Mathematics'), []);
    assert.deepEqual(await ids('tags:"• 0  Japanese"'), ['japanese-card']);
    assert.deepEqual(await ids('direct:Math 124'), ['math-card']);
    assert.deepEqual(await ids('tags:03.CPP AND tags:Mathematics'), []);
    assert.deepEqual(await ids('tags:Uni AND NOT tags:03.CPP AND NOT tags:"• 0  Japanese"'), ['math-card', 'root-card']);
    assert.deepEqual(await ids('tags:"Math 124" OR tags:Unknown'), ['math-card']);
  } finally {
    f.close();
  }
});

for (const backend of ['json', 'ladybug']) test(`${backend}: explicit preset updates and clearing persist with properties`, async () => {
  const f = await fixture(backend);
  try {
    const tag = f.db.upsertTagDefinition('Preset test', { preset: 'old' });
    f.db.updateTagDefinitionById(tag.id, { preset: 'new', properties: { preset: 'new', __preset: 'old', other: 'kept' } });
    const { tagPreset } = require('../src/domain/services/preset-tag-duplicate-service.js');
    assert.equal(tagPreset(f.db.data.tags.find(node => node.id === tag.id)), 'new');
    f.db.updateTagDefinitionById(tag.id, { preset: '', properties: { preset: '', __preset: 'old', other: 'kept' } });
    const saved = f.db.data.tags.find(node => node.id === tag.id);
    assert.equal(tagPreset(saved), '');
    assert.equal(saved.properties.other, 'kept');
    assert.equal(saved.properties.__preset, undefined);
  } finally { f.close(); }
});
const hasConnection = (db, a, b) => require('../src/domain/services/graph/graph-clipboard-data.js').connectionRecords(db.data).some(r => r.source === a && r.target === b);
function rendererFor(plugin, selectedId) {
  let detached = [];
  const session = { contextId: 'standalone', getDetachedNodes: () => detached,
    retainDetachedNode(id, position, name, record) { detached.push({ id, ...position, name, ...record }); },
    forgetDetachedNode(id) { detached = detached.filter(record => String(record.id).replace(/^tag:/, '') !== id); },
    restoreDetachedNodes(records) { detached = clone(records); } };
  const renderer = { plugin, config: {}, adapter: {}, selectedNodeIds: new Set(),
    nodes: plugin.db.data.tags.map(tag => ({ ...tag, rawId: tag.id, entityType: 'tag', x: 10, y: 10 })),
    selectedNode: { id: selectedId, rawId: selectedId, entityType: 'tag' },
    canvas: { getBoundingClientRect: () => ({ width: 200, height: 200 }) },
    _screenToSim: () => ({ x: 20, y: 20 }), _pendingPinPositions: new Map(), render() {},
    editorView: { session } };
  plugin.subtreeCutPasteRenderers = new Set([renderer]);
  history.installGraphViewHistory(renderer);
  return renderer;
}
for (const backend of ['json', 'ladybug']) {
  test(`${backend}: global add across async target resolution is one undoable action`, async () => {
    const f = await fixture(backend), { db, plugin, dad, entry } = f;
    try {
      const before = snapshot(db.data);
      plugin.getNodeByCanvasPathNodeId = async () => {
        await Promise.resolve();
        return { title: 'Entry' };
      };
      plugin.ensureEntryForNode = () => entry;
      const result = await plugin.applyGlobalTagAddSelectionToTargets(
        { tagName: 'Async child', forceNewInstance: true, edgeLabel: 'relatedTo' },
        [...targets(dad), { canvasPath: 'test.canvas', nodeId: 'entry-node' }]);
      assert.equal(result.updatedCount, 2);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      const after = snapshot(db.data);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), before);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), after);
    } finally { f.close(); }
  });
  test(`${backend}: global add, edge edit, remove, and clipboard share chronological history`, async () => {
    const f = await fixture(backend), { db, plugin, dad, mom, grandpa } = f;
    try {
      const baseline = snapshot(db.data);
      const result = await plugin.applyGlobalTagAddSelectionToTargets({ tagName: 'Child', forceNewInstance: true, edgeLabel: 'relatedTo' }, targets(dad, grandpa));
      assert.equal(result.ok, true);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1, 'multi-target add is one action');
      const child = db.data.tags.find(tag => tag.name === 'Child' && !tagPreset(tag)).id;
      const afterAdd = snapshot(db.data);
      db.updateTagParentRecord(dad, child, { relationType: 'familyOf', properties: { note: 'Edited' } });
      const afterEdit = snapshot(db.data);
      db.removeTagParent(dad, child);
      const afterRemove = snapshot(db.data);
      assert.equal(plugin.graphClipboardHistory.undo.length, 3);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), afterEdit);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), afterAdd);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), baseline);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), afterAdd, 'redo reuses IDs');
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), afterEdit);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), afterRemove);
      const renderer = rendererFor(plugin, child);
      assert.equal(await clipboard.copySubtree(plugin, renderer), true);
      const count = plugin.graphClipboardHistory.undo.length;
      renderer.selectedNode = { id: mom, rawId: mom, entityType: 'tag' };
      assert.equal(await clipboard.pasteSubtree(plugin, renderer), true);
      assert.equal(plugin.graphClipboardHistory.undo.length, count + 1);
      const pasted = db.data.tags.find(tag => tag.name === 'Child' && !tagPreset(tag) && tag.id !== child).id;
      db.updateTagProperties(pasted, { later: true });
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.ok(!db.data.tags.some(tag => tag.id === pasted));
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.ok(db.data.tags.some(tag => tag.id === pasted));
    } finally { f.close(); }
  });
  test(`${backend}: last relation cleanup, hidden connections, references and definitions undo together`, async () => {
    const f = await fixture(backend), { db, plugin, dad, mom, grandpa } = f;
    try {
      db.addTagParent(dad, mom, { relationType: 'relatedTo' });
      db.addTagParent(dad, grandpa, { relationType: 'relatedTo' });
      plugin.fullGraphHiddenEdgeRelations = ['relatedTo'];
      plugin.globalTagAddEntryEdgeLabel = 'relatedTo';
      plugin.savedAddTagCommands = [{ id: 'command', name: 'Add', edgeLabel: 'relatedTo' }];
      plugin.savedAddRelationCommands = [{ id: 'relation-command', name: 'Global: Add relation: relatedto', edgeLabel: 'relatedTo' }];
      const before = snapshot(db.data), settingsBefore = history.settingsSnapshot(plugin);
      const startNotices = notices.length;
      db.removeTagParent(dad, mom);
      assert.ok(getGlobalRelations(db.data).some(group => group.name.toLowerCase() === 'relatedto'));
      db.removeTagParent(dad, grandpa);
      // Settings I/O completes before the next authoring/replay request.
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(!getGlobalRelations(db.data).some(group => group.name.toLowerCase() === 'relatedto'));
      assert.deepEqual(plugin.fullGraphHiddenEdgeRelations, []);
      assert.deepEqual(plugin.savedAddRelationCommands, []);
      assert.equal(notices.slice(startNotices).filter(n => n.toLowerCase().includes('removed unused relation relatedto')).length, 1);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(history.settingsSnapshot(plugin), settingsBefore);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), before);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(plugin.fullGraphHiddenEdgeRelations, []);
      assert.deepEqual(plugin.savedAddRelationCommands, []);
      assert.equal(notices.slice(startNotices).filter(n => n.toLowerCase().includes('removed unused relation relatedto')).length, 1, 'replay does not duplicate notices');
    } finally { f.close(); }
  });
  test(`${backend}: node and property edits preserve unrelated records and reject foreign references`, async () => {
    const f = await fixture(backend), { db, plugin, mom, grandpa } = f;
    try {
      db.updateTagProperties(mom, { note: 'updated' });
      // A committed edit outside an authoring operation models an external writer.
      if (backend === 'json') { db.data.tags.find(t => t.id === grandpa).properties = { external: true }; db._save(); }
      else db._runDbMutationSync('external edit', conn => { const result = conn.prepare('MATCH (t:Tag {id: $id}) SET t.properties = $props'); const out = conn.execute(result, { id: grandpa, props: JSON.stringify({ external: true }) }); out.close(); });
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(db.data.tags.find(t => t.id === grandpa).properties.external, true);
      const entry = db.createGraphEntry('Created').id;
      db.updateEntryProperties(entry, { foo: 'bar' });
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.ok(!db.data.entries.some(e => e.id === entry));
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.ok(db.data.entries.some(e => e.id === entry));
      const created = db.upsertTagDefinition('Foreign reference target', { forceNewInstance: true }).id;
      if (backend === 'json') { const state = clone(db.data.full_graph); state.edges.push({ id: 'foreign', source_id: mom, target_id: created, relation_type: 'external', properties: {} }); db.data.full_graph = state; db._save(); }
      else db._runDbMutationSync('external edge', conn => { const result = conn.prepare('MATCH (a:Tag {id: $a}), (b:Tag {id: $b}) CREATE (a)-[:IS_A {label: $label, properties: $props}]->(b)'); const out = conn.execute(result, { a: mom, b: created, label: 'external', props: '{}' }); out.close(); });
      const committed = snapshot(db.data), count = plugin.graphClipboardHistory.undo.length;
      assert.equal(await history.replayGraphHistory(plugin), false);
      assert.deepEqual(snapshot(db.data), committed);
      assert.equal(plugin.graphClipboardHistory.undo.length, count);
      assert.match(notices.at(-1), /Could not undo.*newer connection/);
    } finally { f.close(); }
  });
}
for (const backend of ['json', 'ladybug']) {
  test(`${backend}: individual membership, direction, deletion, custom nodes, and names replay`, async () => {
    const f = await fixture(backend), { db, plugin, dad, mom, entry } = f;
    try {
      const states = [snapshot(db.data)];
      const commit = mutation => { mutation(); states.push(snapshot(db.data)); };
      commit(() => db.addTagToEntryById(entry, dad));
      commit(() => db.updateEntryTagRecord(entry, dad, { relationType: 'member', properties: { custom: 42 } }));
      commit(() => db.swapEntryTagDirection(entry, dad));
      commit(() => db.removeTagFromEntry(entry, dad));
      // Wait for automatic postcommit relation settings persistence.
      await new Promise(resolve => setImmediate(resolve));
      commit(() => db.updateTagLabel(mom, 'Person'));
      commit(() => db.renameNamedNode({ entityType: 'tag', rawId: mom }, 'Mother'));
      commit(() => db.updateEntryById(entry, { name: 'New Entry name' }));
      commit(() => db.deleteEntryById(entry));
      commit(() => { const state = clone(db.getFullGraphState()); state.nodes.push({ id: 'custom', labels: ['Custom'], properties: { name: 'Custom', value: 1 } }); db.setFullGraphState(state); });
      commit(() => { const state = clone(db.getFullGraphState()); state.edges.push({ id: 'custom-edge', source_id: 'custom', target_id: dad, relation_type: 'customTo', properties: { custom: true } }); db.setFullGraphState(state); });
      const edgeIds = db.data.full_graph.edges.map(edge => edge.id);
      commit(() => { const state = clone(db.getFullGraphState()); state.nodes = state.nodes.filter(node => node.id !== 'custom'); state.edges = state.edges.filter(edge => edge.id !== 'custom-edge'); db.setFullGraphState(state); });
      for (let i = states.length - 2; i >= 0; i--) {
        assert.equal(await history.replayGraphHistory(plugin), true, `undo index ${i}`);
        assert.deepEqual(snapshot(db.data), states[i], `undo state ${i}`);
      }
      for (let i = 1; i < states.length; i++) {
        assert.equal(await history.replayGraphHistory(plugin, true), true, `redo index ${i}`);
        assert.deepEqual(snapshot(db.data), states[i], `redo state ${i}`);
      }
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(db.data.full_graph.edges.map(edge => edge.id), edgeIds);
      if (backend === 'json') { const reloaded = new InlineTagStudioCompatDb({}, 'test'); reloaded.jsonPath = db.jsonPath; reloaded._load(); assert.deepEqual(snapshot(reloaded.data), snapshot(db.data)); }
      else { db._refreshProjectionSync(); assert.deepEqual(snapshot(db.data), states.at(-2)); }
    } finally { f.close(); }
  });
  test(`${backend}: global relation rename/delete includes reference changes without duplicate notices`, async () => {
    const f = await fixture(backend), { db, plugin, dad, mom, grandpa } = f;
    try {
      db.addTagParent(dad, mom, { relationType: 'relatedTo' });
      db.addTagParent(dad, grandpa, { relationType: 'relatedTo' });
      const source = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
      const globals = vm.runInNewContext(`({ ${sourceMethod('deleteGlobalRelation', 'async renameGlobalRelation(')}, ${sourceMethod('renameGlobalRelation', 'getNamedGraphNodes(')} })`, {
        require: name => require(path.resolve(root, 'src', name)), window: { dispatchEvent() {} }, CustomEvent: class {},
        import_obsidian: { Notice: class { constructor(message) { notices.push(message); } } }, console
      });
      plugin.deleteGlobalRelation = globals.deleteGlobalRelation;
      plugin.renameGlobalRelation = globals.renameGlobalRelation;
      plugin.fullGraphHiddenEdgeRelations = ['relatedTo'];
      plugin.globalTagAddEntryEdgeLabel = 'relatedTo';
      history.installGraphHistory(plugin);
      const original = snapshot(db.data), references = history.settingsSnapshot(plugin), count = plugin.graphClipboardHistory.undo.length;
      assert.equal(await plugin.renameGlobalRelation('relatedTo', 'familyOf'), true);
      const renamed = snapshot(db.data);
      assert.equal(plugin.graphClipboardHistory.undo.length, count + 1);
      assert.deepEqual(plugin.fullGraphHiddenEdgeRelations, ['familyOf']);
      assert.equal(await plugin.deleteGlobalRelation('familyOf'), true);
      assert.equal(plugin.graphClipboardHistory.undo.length, count + 2);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), renamed);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), original);
      assert.deepEqual(history.settingsSnapshot(plugin), references);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.ok(!getGlobalRelations(db.data).some(group => group.name.toLowerCase() === 'familyof'));
    } finally { f.close(); }
  });
  test(`${backend}: failed saves and replay leave records, references, notices and stacks unchanged`, async () => {
    const f = await fixture(backend), { db, plugin, dad, mom } = f;
    const injectFailure = () => {
      if (backend === 'json') {
        const write = fs.writeFileSync;
        fs.writeFileSync = (...args) => { if (String(args[0]).startsWith(db.jsonPath)) throw new Error('Injected disk failure'); return write(...args); };
        return () => { fs.writeFileSync = write; };
      }
      const query = db._lbugConn.query;
      db._lbugConn.query = function(statement, ...args) { if (statement === 'COMMIT') throw new Error('Injected COMMIT failure'); return query.call(this, statement, ...args); };
      return () => { db._lbugConn.query = query; };
    };
    try {
      db.addTagParent(dad, mom, { relationType: 'family' });
      plugin.fullGraphHiddenEdgeRelations = ['family'];
      const before = snapshot(db.data), settings = history.settingsSnapshot(plugin), count = plugin.graphClipboardHistory.undo.length, noticeCount = notices.length;
      let restore = injectFailure();
      try { assert.throws(() => db.removeTagParent(dad, mom), /Injected/); } finally { restore(); }
      assert.deepEqual(snapshot(db.data), before);
      assert.deepEqual(history.settingsSnapshot(plugin), settings);
      assert.equal(plugin.graphClipboardHistory.undo.length, count);
      assert.equal(notices.length, noticeCount);
      restore = injectFailure();
      try { assert.equal(await history.replayGraphHistory(plugin), false); } finally { restore(); }
      assert.deepEqual(snapshot(db.data), before);
      assert.equal(plugin.graphClipboardHistory.undo.length, count);
      assert.equal(plugin.graphClipboardHistory.redo.length, 0);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
    } finally { f.close(); }
  });
  test(`${backend}: immediate cut, mixed copy, generated associations and transient layouts replay`, async () => {
    const f = await fixture(backend), { db, plugin, dad, mom, grandpa, entry } = f;
    try {
      const preset = db.upsertTagDefinition('Dad', { preset: 'Template' }).id;
      db.addTagParent(dad, mom, { relationType: 'family', exactEndpoints: true });
      db.addTagParent(mom, dad, { relationType: 'cycle', exactEndpoints: true });
      db.addTagParent(dad, preset, { relationType: 'shared', exactEndpoints: true });
      db.addTagParent(grandpa, mom, { relationType: 'otherParent', exactEndpoints: true });
      db.addTagToEntryById(entry, dad);
      const before = snapshot(db.data), renderer = rendererFor(plugin, dad);
      assert.equal(await clipboard.cutSubtree(plugin, renderer), true);
      assert.ok(!hasConnection(db, entry, dad));
      assert.ok(hasConnection(db, grandpa, mom));
      assert.ok((db.data._metaProperties.__tagstudio_cut_instance_link_suppressions || []).includes(dad));
      renderer._pendingPinPositions.clear(); // Simulation consumed the pins since the cut.
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), before);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      renderer.selectedNode = { id: entry, rawId: entry, entityType: 'entry' };
      assert.equal(await clipboard.pasteSubtree(plugin, renderer), true);
      assert.ok(hasConnection(db, entry, dad));
      assert.ok(!(db.data._metaProperties.__tagstudio_cut_instance_link_suppressions || []).includes(dad));
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(await history.replayGraphHistory(plugin), true);
      renderer.selectedNode = { id: dad, rawId: dad, entityType: 'tag' };
      assert.equal(await clipboard.copySubtree(plugin, renderer), true);
      renderer.selectedNode = null;
      assert.equal(await clipboard.pasteSubtree(plugin, renderer), true);
      const afterPaste = snapshot(db.data);
      assert.equal(db.data.tags.filter(tag => tag.id === preset).length, 1);
      assert.equal(db.data.tags.filter(tag => tag.name === 'Dad').length, 4, 'two presets and two instances');
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), afterPaste);
    } finally { f.close(); }
  });
}

test('partial operation success is undoable; no-op, cancellation, redo branch, cap and database isolation', async () => {
  const f = await fixture(), { db, plugin, dad, mom } = f;
  try {
    const baseline = snapshot(db.data);
    assert.throws(() => history.runGraphOperation(plugin, 'Partial edit', () => { db.updateTagProperties(dad, { changed: true }); throw new Error('Second step failed'); }), /Second step/);
    assert.equal(plugin.graphClipboardHistory.undo.length, 1);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.deepEqual(snapshot(db.data), baseline);
    history.runGraphOperation(plugin, 'Cancelled', () => false);
    assert.equal(plugin.graphClipboardHistory.redo.length, 1);
    db.removeTagParent(dad, mom); // Nothing existed.
    assert.equal(plugin.graphClipboardHistory.redo.length, 1);
    db.updateTagProperties(mom, { branch: true });
    assert.equal(plugin.graphClipboardHistory.redo.length, 0);
    for (let i = 0; i < 102; i++) db.updateTagProperties(mom, { revision: i });
    assert.equal(plugin.graphClipboardHistory.undo.length, 100);
    plugin.graphSubtreeClipboard = { mode: 'copy' };
    plugin.db = { ...db };
    assert.equal(history.historyFor(plugin).undo.length, 0);
    assert.equal(plugin.graphSubtreeClipboard, null);
  } finally { f.close(); }
});
test('shortcuts work from graph controls and after commands, preserving text and native Canvas undo', async () => {
  const f = await fixture(), { db, plugin, dad, mom } = f;
  try {
    const renderer = rendererFor(plugin, dad), control = { closest: () => null };
    renderer.editorView.containerEl = { contains: target => target === control };
    plugin.app.workspace.activeLeaf.view = renderer.editorView;
    db.updateTagProperties(dad, { change: true });
    const key = (target, shiftKey = false) => ({ key: 'z', metaKey: true, shiftKey, target, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} });
    const text = key({ closest: () => ({}) });
    assert.equal(history.handleGraphHistoryKey(plugin, text), false);
    const event = key(control);
    assert.equal(history.handleGraphHistoryKey(plugin, event), true);
    assert.equal(event.prevented, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(history.handleGraphHistoryKey(plugin, key(control, true)), true);
    await new Promise(resolve => setImmediate(resolve));
    const gallery = { getViewType: () => 'gallery' };
    plugin.app.workspace.activeLeaf.view = gallery;
    await plugin.applyGlobalTagAddSelectionToTargets({ tagName: 'Child', edgeLabel: 'family' }, targets(mom));
    assert.equal(history.handleGraphHistoryKey(plugin, key(control)), true);
    await new Promise(resolve => setImmediate(resolve));
    plugin.app.workspace.activeLeaf.view = { getViewType: () => 'canvas' };
    assert.equal(history.handleGraphHistoryKey(plugin, key({ closest: () => null })), false);
    const inspectorControl = { closest: () => null };
    renderer.editorView.panelView = { containerEl: { contains: target => target === inspectorControl } };
    assert.equal(history.handleGraphHistoryKey(plugin, key(inspectorControl)), true);
    await new Promise(resolve => setImmediate(resolve));
    plugin.app.workspace.activeLeaf.view = { getViewType: () => 'unrelated' };
    assert.equal(history.handleGraphHistoryKey(plugin, key({ closest: () => null })), false);
  } finally { f.close(); }
});
for (const backend of ['json', 'ladybug']) test(`${backend}: Entry subtree undo remains reachable after sidebar removal loses focus to Gallery`, async () => {
  const f = await fixture(backend), { db, plugin, entry, dad } = f;
  try {
    history.withoutGraphHistory(() => {
      db.updateEntryById(entry, { canvas_path: '__tagstudio_vault_file__', node_id: '', node_type: 'folder',
        properties: { node_file: 'House/Tools/Ryobi', avatar: 'icons/Ryobi.png', custom: 'preserve' },
        avatar: { imagePath: 'icons/Ryobi.png', shape: 'circle' } });
      db.addTagToEntryById(entry, dad);
    });
    const baseline = snapshot(db.data);
    const gallery = { getViewType: () => 'tagstudio-preview-gallery-view' };
    plugin.app.workspace.activeLeaf.view = gallery;
    const renderer = rendererFor(plugin, dad);
    const { removeGraphSubtree } = require('../src/domain/services/graph/graph-node-removal-service.js');
    assert.equal(removeGraphSubtree(plugin, renderer.editorView.session, `entry:${entry}`).ok, true);
    const removed = snapshot(db.data);
    assert(!db.data.entries.some(row => row.id === entry));
    const event = target => ({ key: 'z', metaKey: true, target, preventDefault() {}, stopImmediatePropagation() {} });
    assert.equal(history.handleGraphHistoryKey(plugin, event({ closest: () => ({}) })), false, 'text inputs keep their own undo');
    const blurTarget = { closest: () => null };
    assert.equal(history.handleGraphHistoryKey(plugin, event(blurTarget)), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(snapshot(db.data), baseline, 'Entry identity, avatar, properties and incident graph records return');
    assert.equal(history.handleGraphHistoryKey(plugin, { ...event(blurTarget), shiftKey: true }), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(snapshot(db.data), removed);
    plugin.app.workspace.activeLeaf.view = { getViewType: () => 'unrelated' };
    assert.equal(history.handleGraphHistoryKey(plugin, event(blurTarget)), false);
    plugin.app.workspace.activeLeaf.view = { getViewType: () => 'canvas' };
    assert.equal(history.handleGraphHistoryKey(plugin, event(blurTarget)), false);
  } finally { f.close(); }
});
test('async operations queue without merging; separately loaded persistence code shares grouping', async () => {
  const f = await fixture(), { db, plugin, dad, mom } = f;
  try {
    let proceed;
    const gate = new Promise(resolve => { proceed = resolve; });
    const first = history.runGraphOperation(plugin, 'Slow edit', async () => { db.updateTagProperties(dad, { first: true }); await gate; db.updateTagProperties(dad, { second: true }); });
    const second = plugin.applyGlobalTagAddSelectionToTargets({ tagName: 'Queued', edgeLabel: 'family' }, targets(mom));
    proceed();
    await first; await second;
    assert.equal(plugin.graphClipboardHistory.undo.length, 2);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.ok(!db.data.tags.find(tag => tag.id === dad).properties?.first);
    delete require.cache[require.resolve('../src/domain/services/graph/graph-history-service.js')];
    const separate = require('../src/domain/services/graph/graph-history-service.js');
    history.runGraphOperation(plugin, 'Separate wrapper', () => {
      const before = clone(db.data); db.data.tags.find(tag => tag.id === dad).properties = { separate: true };
      separate.recordCommittedGraphChange(db, before, clone(db.data), 'external module');
      // Restore this synthetic change: the assertion concerns the shared context only.
      db.data = before;
    });
    assert.equal(plugin.graphClipboardHistory.undo.length, 1);
  } finally { f.close(); }
});
for (const backend of ['json', 'ladybug']) {
  test(`${backend}: saved commands and preset application group all created records`, async () => {
    const f = await fixture(backend), { db, plugin, dad, mom, entry } = f;
    try {
      const saved = pluginMethods(['runSavedAddTagCommand']).runSavedAddTagCommand;
      plugin.runSavedAddTagCommand = saved;
      plugin.getGlobalTagAddTargets = () => targets(dad, mom);
      plugin.savedAddTagCommands = [{ id: 'saved', name: 'Add Family', tagName: 'Saved child', forceNewInstance: true, edgeLabel: 'family' }];
      const prototype = require('../src/domain/services/preset-workflow-service.js').createPresetWorkflowService({
        TAGSTUDIO_PRESET_ENTRY_ID: 'preset-entry', newGraphId: require('crypto').randomUUID,
        normalizeRelType: value => value || '()', normalizeEntryLabel: value => value || '()',
        cloneProperties: clone, draftTagProperties: value => value || {}, sameEntryId: (a, b) => String(a) === String(b)
      });
      plugin.applyTagPresetToEntry = prototype.applyTagPresetToEntry;
      plugin._normalizeTagPresetPayload = preset => preset;
      plugin._resolvePresetTagRef = ref => ref.id && db.data.tags.find(tag => tag.id === ref.id);
      plugin.clearEntryTagsAndInstanceCompositions = prototype.clearEntryTagsAndInstanceCompositions;
      plugin.removeTagFromEntry = (entryId, tagId) => db.removeTagFromEntry(entryId, tagId);
      plugin.tagPresets = [{ id: 'preset', tags: [{ key: 'first', name: 'First', forceNewInstance: true }, { key: 'second', name: 'Second', forceNewInstance: true }],
        edges: [{ kind: 'entry', sourceKey: 'preset-entry', targetKey: 'first', relationType: 'member', propertiesDefined: true, properties: { original: true } },
          { kind: 'global', sourceKey: 'first', targetKey: 'second', relationType: 'family', propertiesDefined: true, properties: { note: 'nested' } }] }];
      history.installGraphHistory(plugin);
      const baseline = snapshot(db.data);
      assert.equal(await plugin.runSavedAddTagCommand('saved'), true);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      const afterCommand = snapshot(db.data);
      assert.equal(await plugin.applyTagPresetToEntry('preset', entry, '', '', 'merge'), true);
      assert.equal(plugin.graphClipboardHistory.undo.length, 2);
      const afterPreset = snapshot(db.data);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), afterCommand);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), baseline);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), afterPreset);
    } finally { f.close(); }
  });
  test(`${backend}: deferred orphan finalization records deletion and detached state`, async () => {
    const f = await fixture(backend), { db, plugin, mom } = f;
    try {
      const { GraphEditingSession } = require('../src/domain/services/graph/graph-editing-session.js');
      const { finalizeDetachedGraphNodes } = require('../src/domain/services/graph/graph-node-removal-service.js');
      const renderer = rendererFor(plugin, mom);
      const session = new GraphEditingSession({ finalizeNodes: records => finalizeDetachedGraphNodes(plugin, records) });
      renderer.editorView.session = session;
      session.retainDetachedNode(mom, { x: 1, y: 2 }, 'Mom', { entityType: 'tag', rawId: mom });
      history.installGraphViewHistory(renderer);
      const baseline = snapshot(db.data), detached = clone(session.getDetachedNodes());
      session.finalizeDetachedNodes();
      assert.ok(!db.data.tags.some(tag => tag.id === mom));
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), baseline);
      assert.deepEqual(session.getDetachedNodes(), detached);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.ok(!db.data.tags.some(tag => tag.id === mom));
      assert.deepEqual(session.getDetachedNodes(), []);
    } finally { f.close(); }
  });
}
test('Ladybug family materialization and last-use reference cleanup remain consistent through replay', async () => {
  const f = await fixture('ladybug'), { db, plugin } = f;
  try {
    plugin.sharedTagRelationLabels = ['family'];
    db.configureFamilyRelations(plugin.getFamilyRelationPolicy());
    const dad = db.upsertTagDefinition('Dad', { preset: 'Template' }).id;
    const mom = db.upsertTagDefinition('Mom', { preset: 'Template' }).id;
    db.addTagParent(dad, mom, { relationType: 'family', properties: { marker: 'keep' } });
    assert.ok(db.data._metaProperties.__tagstudio_family_relations.definitions.length);
    plugin.fullGraphHiddenEdgeRelations = ['family'];
    const before = snapshot(db.data), settings = history.settingsSnapshot(plugin);
    db.removeTagParent(dad, mom);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!getGlobalRelations(db.data).some(group => group.name === 'family'));
    assert.deepEqual(db.data._metaProperties.__tagstudio_family_relations.definitions, []);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.deepEqual(snapshot(db.data), before);
    assert.deepEqual(history.settingsSnapshot(plugin), settings);
    assert.equal(await history.replayGraphHistory(plugin, true), true);
    db.configureFamilyRelations(plugin.getFamilyRelationPolicy());
    assert.ok(!getGlobalRelations(db.data).some(group => group.name === 'family'));
    assert.deepEqual(db.data._metaProperties.__tagstudio_family_relations.definitions, []);
  } finally { f.close(); }
});
test('foreign changes between grouped commits are preserved and do not turn a committed save into an error', async () => {
  const f = await fixture(), { db, plugin, dad } = f;
  try {
    history.runGraphOperation(plugin, 'Interleaved external edit', () => {
      db.updateTagProperties(dad, { first: true });
      history.withoutGraphHistory(() => { db.data.tags.find(tag => tag.id === dad).properties = { foreign: true }; db._save(); });
      db.updateTagProperties(dad, { final: true });
    });
    const committed = snapshot(db.data);
    assert.equal(plugin.graphClipboardHistory.undo.length, 1);
    assert.equal(await history.replayGraphHistory(plugin), false, 'replay must not overwrite the foreign change between commits');
    assert.deepEqual(snapshot(db.data), committed);
  } finally { f.close(); }
});
test('connection changes reject pending authoring before it writes to the new connection', async () => {
  const f = await fixture(), { db, plugin, dad } = f;
  try {
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    const pending = history.runGraphOperation(plugin, 'Pending old connection', async () => { await gate; db.updateTagProperties(dad, { shouldNotWrite: true }); });
    const before = snapshot(db.data);
    db._lbugConn = {};
    history.historyFor(plugin);
    resume();
    await assert.rejects(pending, /active database changed/);
    assert.deepEqual(snapshot(db.data), before);
    assert.equal(plugin.graphClipboardHistory.undo.length, 0);
    assert.equal(plugin._graphHistoryOperation, null);
  } finally { f.close(); }
});
test('maintenance and excluded filesystem workflows do not become graph history actions', async () => {
  const f = await fixture(), { db, plugin, dad } = f;
  try {
    plugin.deleteGraphNode = async node => { db.deleteTagDefinitionById(node.rawId); };
    history.installGraphHistory(plugin);
    await plugin.deleteGraphNode({ entityType: 'entry', rawId: dad });
    assert.equal(history.historyFor(plugin).undo.length, 0);
    history.withoutGraphHistory(() => db.upsertTagDefinition('Imported'));
    assert.equal(history.historyFor(plugin).undo.length, 0);
    db.createGraphEntry('Authored');
    assert.equal(plugin.graphClipboardHistory.undo.length, 1);
  } finally { f.close(); }
});
test('paste relation picker supports cancellation and a chosen relation without altering history on cancellation', async () => {
  const f = await fixture(), { db, plugin, dad, mom } = f;
  try {
    const renderer = rendererFor(plugin, mom);
    await clipboard.copySubtree(plugin, renderer);
    renderer.selectedNode = { id: dad, rawId: dad, entityType: 'tag' };
    const before = snapshot(db.data), count = history.historyFor(plugin).undo.length;
    assert.equal(await clipboard.pasteSubtree(plugin, renderer, { promptForGraphMoveRelationType: async () => null }), false);
    assert.deepEqual(snapshot(db.data), before);
    assert.equal(plugin.graphClipboardHistory.undo.length, count);
    assert.equal(await clipboard.pasteSubtree(plugin, renderer, { promptForGraphMoveRelationType: async (app, options) => { assert.ok(options.knownTypes); return 'family'; } }), true);
    assert.equal(plugin.graphClipboardHistory.undo.length, count + 1);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.deepEqual(snapshot(db.data), before);
  } finally { f.close(); }
});
test('Ladybug typed instance and permanent relations record create, rename and remove operations', async () => {
  const f = await fixture('ladybug'), { db, plugin, dad, mom, grandpa, entry } = f;
  try {
    const states = [snapshot(db.data)];
    const operations = [() => db.addInstanceAttribute(entry, dad, mom, 'instance'),
      () => db.setInstanceAttributeRelType(entry, dad, mom, 'instance_new'),
      () => db.addPermanentAttribute(dad, grandpa, 'permanent'),
      () => db.setPermanentAttributeRelType(dad, grandpa, 'permanent_new'),
      () => db.removePermanentAttribute(dad, grandpa),
      () => db.removeInstanceAttribute(entry, dad, mom)];
    for (const operation of operations) { operation(); states.push(snapshot(db.data)); }
    assert.equal(plugin.graphClipboardHistory.undo.length, operations.length);
    for (let i = states.length - 2; i >= 0; i--) {
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), states[i]);
    }
    for (let i = 1; i < states.length; i++) {
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), states[i]);
    }
  } finally { f.close(); }
});
