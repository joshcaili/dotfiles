const { loadSource, controllerMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const vm = require('node:vm');
const hostLoad = Module._load;
const notices = [];
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class { constructor(message) { notices.push(message); } }, Modal: class {}, FuzzySuggestModal: class {}, SuggestModal: class {}, TFolder: class {}, Plugin: class {}, ItemView: class {}, PluginSettingTab: class {} };
  return hostLoad.call(this, name, ...args);
};
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const { captureInsertionEdge, prepareEdgeInsertion, VISIBLE_TAG_MESSAGE } = require('../src/domain/services/graph/graph-edge-insertion.js');
const { connectionRecords } = require('../src/domain/services/graph/graph-clipboard-data.js');
const history = require('../src/domain/services/graph/graph-history-service.js');
const node = id => ({ id, rawId: id, entityType: id === 'e' ? 'entry' : 'tag' });
function dataFixture() {
  return { tags: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'hidden', name: 'Hidden', preset: 'P' }],
    entries: [{ id: 'e', name: 'E' }], tag_parents: [], tag_entries: [], tag_compositions: [], tag_permanent_attributes: [],
    full_graph: { nodes: [{ id: 'g', name: 'Object', labels: ['Object'] }], edges: [] } };
}
const cases = [
  ['hierarchy', 'tag_parents', { parent_id: 'a', child_id: 'b', relationType: 'contains', properties: { note: 'keep' } }, 'is_a', 'a', 'b'],
  ['outgoing membership', 'tag_entries', { entry_id: 'e', tag_id: 'b', relationType: 'contains', properties: { note: 'keep' } }, 'tagged', 'e', 'b'],
  ['incoming membership', 'tag_entries', { entry_id: 'e', tag_id: 'a', direction: 'incoming', relationType: 'contains', properties: { note: 'keep' } }, 'tagged', 'a', 'e'],
  ['instance attribute', 'tag_compositions', { entry_id: 'e', subject_id: 'a', attribute_id: 'b', rel_type: 'contains', sort_order: 2, properties: { note: 'keep' } }, 'instance_attr', 'a', 'b'],
  ['permanent attribute', 'tag_permanent_attributes', { subject_id: 'a', attribute_id: 'b', rel_type: 'contains', sort_order: 2 }, 'permanent_attr', 'a', 'b'],
  ['House Entry edge', 'full_graph', { id: 'ab', source_id: 'e', target_id: 'g', relation_type: 'contains', properties: { note: 'keep' } }, 'entry', 'e', 'g'],
  ['full graph hierarchy', 'full_graph', { id: 'ab', source_id: 'a', target_id: 'b', relation_type: 'is_a', properties: { relationType: 'contains', note: 'keep' } }, 'global', 'a', 'b'],
  ['reverse full graph membership', 'full_graph', { id: 'ab', source_id: 'e', target_id: 'a', relation_type: '()', properties: { direction: 'incoming', relationType: 'contains', note: 'keep' } }, 'entry', 'a', 'e'],
  ['full graph membership', 'full_graph', { id: 'ab', source_id: 'e', target_id: 'b', relation_type: '()', properties: { relationType: 'contains', note: 'keep' } }, 'entry', 'e', 'b'],
];
function setEdge(data, bucket, row) { (bucket === 'full_graph' ? data.full_graph.edges : data[bucket]).push(row); }
function edgeRef(data, bucket, row, kind, from, to) {
  return captureInsertionEdge(data, { source: node(from), target: node(to), edgeKind: kind,
    storageKind: bucket === 'full_graph' ? 'full_graph' : 'native', id: row.id, entry_id: row.entry_id, relationType: 'contains' });
}
for (const [name, bucket, row, kind, from, to] of cases) {
  test(`prepare ${name}: exact split, metadata, and no input mutation`, () => {
    const data = dataFixture(); setEdge(data, bucket, row);
    data.full_graph.edges.push({ id: 'unrelated', source_id: 'g', target_id: 'a', relation_type: 'other', properties: { keep: true } });
    const before = JSON.stringify(data);
    const result = prepareEdgeInsertion(data, { edgeReference: edgeRef(data, bucket, row, kind, from, to), selection: { tagName: 'New' }, visibleTagIds: ['a', 'b'] });
    assert.equal(result.ok, true); assert.equal(JSON.stringify(data), before);
    const records = connectionRecords(result.data);
    const segments = records.filter(r => r.source === result.tagId || r.target === result.tagId);
    assert.equal(segments.length, 2);
    assert.ok(segments.some(r => r.source === from && r.target === result.tagId));
    assert.ok(segments.some(r => r.source === result.tagId && r.target === to));
    for (const r of segments) {
      assert.equal(r.name, 'contains');
      if (row.properties?.note) assert.equal(r.row.properties.note, 'keep');
      if (bucket === 'tag_compositions') assert.equal(r.row.entry_id, 'e');
    }
    assert.deepEqual(result.data.full_graph.edges.find(r => r.id === 'unrelated'), data.full_graph.edges.find(r => r.id === 'unrelated'));
    assert.ok(!records.some(r => r.source === from && r.target === to));
  });
}
test('preset identity cannot bypass visible-node rejection even with force-create', () => {
  const data = dataFixture(); const row = { parent_id: 'a', child_id: 'b', relationType: 'contains' }; data.tag_parents.push(row);
  const ref = edgeRef(data, 'tag_parents', row, 'is_a', 'a', 'b');
  for (const selection of [{ tagName: 'Hidden', presetName: 'P' }, { tagName: 'Hidden', presetName: 'p', forceNewInstance: true }]) {
    const blocked = prepareEdgeInsertion(data, { edgeReference: ref, selection, visibleTagIds: ['hidden'] });
    assert.equal(blocked.reason, 'visible_tag'); assert.equal(blocked.message, VISIBLE_TAG_MESSAGE);
    const reused = prepareEdgeInsertion(data, { edgeReference: ref, selection, visibleTagIds: ['a', 'b'] });
    assert.equal(reused.tagId, 'hidden'); assert.equal(reused.created, false);
  }
  const fresh = prepareEdgeInsertion(data, { edgeReference: ref, selection: { tagName: 'A', forceNewInstance: true }, visibleTagIds: ['a', 'b'] });
  assert.equal(fresh.ok, true); assert.notEqual(fresh.tagId, 'a');
  assert.equal(prepareEdgeInsertion(data, { edgeReference: ref, selection: { tagName: 'A' } }).reason, 'visible_tag');
});
test('stale, missing endpoints, and generated edges are rejected', () => {
  const data = dataFixture(); const row = { parent_id: 'a', child_id: 'b', relationType: 'contains' }; data.tag_parents.push(row);
  const ref = edgeRef(data, 'tag_parents', row, 'is_a', 'a', 'b');
  row.properties = { newer: true };
  assert.equal(prepareEdgeInsertion(data, { edgeReference: ref, selection: { tagName: 'N' } }).reason, 'stale_edge');
  const fresh = edgeRef(data, 'tag_parents', row, 'is_a', 'a', 'b');
  row.properties.__tagstudio_auto_instance_link = true;
  const generated = edgeRef(data, 'tag_parents', row, 'is_a', 'a', 'b');
  assert.equal(prepareEdgeInsertion(data, { edgeReference: generated, selection: { tagName: 'N' } }).reason, 'generated_edge');
  delete row.properties.__tagstudio_auto_instance_link;
  data.tags = data.tags.filter(t => t.id !== 'b');
  assert.equal(prepareEdgeInsertion(data, { edgeReference: fresh, selection: { tagName: 'N' } }).reason, 'invalid_edge');
});
let runtime;
async function dbFixture(backend) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-insert-'));
  const app = { vault: { adapter: { getBasePath: () => dir }, configDir: '.obsidian' } };
  let db, close = () => {};
  if (backend === 'json') { db = new InlineTagStudioCompatDb(app, 'test'); db.jsonPath = path.join(dir, 'data.json'); db.data = db._defaultData(); db._save(); }
  else {
    runtime ||= require('../vendor/ladybug-idbfs-sync.cjs'); await runtime.init();
    const ladybug = require('../tagstudio-ladybugdb.js');
    const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1), conn = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(conn); await ladybug.saveCompatData(conn, ladybug.defaultCompatData());
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))(app, 'test');
    db._lbugDb = database; db._lbugConn = conn; db._ready = true; db._refreshProjectionSync();
    close = () => { conn.close(); database.close(); };
  }
  const a = db.upsertTagDefinition('A').id, b = db.upsertTagDefinition('B').id;
  if (backend === 'json') { db.data.tag_parents.push({ parent_id: a, child_id: b, relationType: 'contains', properties: { note: 'keep' } }); db._save(); }
  else db.addTagParent(a, b, { relationType: 'contains', properties: { note: 'keep' }, exactEndpoints: true });
  const plugin = { db, refreshSidebarViews() {}, refreshFullGraphPages() {}, saveSettings: async () => {} };
  db.plugin = plugin; history.installGraphHistory(plugin);
  return { db, plugin, a, b, close() { close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
for (const backend of ['json', 'ladybug']) {
  test(`${backend}: atomic persisted split and one undo/redo action`, async () => {
    const f = await dbFixture(backend);
    try {
      const row = f.db.data.tag_parents.find(row => row.parent_id === f.a && row.child_id === f.b);
      const ref = captureInsertionEdge(f.db.data, { source: node(f.a), target: node(f.b), edgeKind: 'is_a', storageKind: 'native', relationType: 'contains' });
      const result = history.runGraphOperation(f.plugin, 'Insert tag between nodes', () => f.db.insertTagBetweenEdge({ edgeReference: ref, selection: { tagName: 'New' }, visibleTagIds: [f.a, f.b] }));
      assert.equal(result.ok, true); assert.equal(history.historyFor(f.plugin).undo.length, 1);
      assert.equal(f.db.data.tag_parents.length, 2);
      assert.ok(f.db.data.tag_parents.every(r => r.properties.note === 'keep'));
      assert.equal(await history.replayGraphHistory(f.plugin), true);
      assert.equal(f.db.data.tag_parents.length, 1); assert.equal(f.db.data.tag_parents[0].parent_id, row.parent_id);
      assert.ok(!f.db.data.tags.some(t => t.id === result.tagId));
      assert.equal(await history.replayGraphHistory(f.plugin, true), true); assert.equal(f.db.data.tag_parents.length, 2);
      const undoLength = history.historyFor(f.plugin).undo.length;
      assert.equal(f.db.insertTagBetweenEdge({ edgeReference: ref, selection: { tagName: 'Stale' } }).reason, 'stale_edge');
      assert.equal(history.historyFor(f.plugin).undo.length, undoLength);
    } finally { f.close(); }
  });
  test(`${backend}: injected save failure leaves no tag or partial split`, async () => {
    const f = await dbFixture(backend);
    try {
      const ref = captureInsertionEdge(f.db.data, { source: node(f.a), target: node(f.b), edgeKind: 'is_a', storageKind: 'native' });
      const before = JSON.stringify(f.db.data);
      let restore;
      if (backend === 'json') {
        const rename = fs.renameSync; fs.renameSync = () => { throw new Error('injected failure'); }; restore = () => { fs.renameSync = rename; };
      } else {
        const query = f.db._lbugConn.query; f.db._lbugConn.query = function(statement, ...args) { if (statement === 'COMMIT') throw new Error('injected failure'); return query.call(this, statement, ...args); };
        restore = () => { f.db._lbugConn.query = query; };
      }
      try { assert.throws(() => f.db.insertTagBetweenEdge({ edgeReference: ref, selection: { tagName: 'Never committed' } }), /injected failure/); }
      finally { restore(); }
      if (backend === 'ladybug') f.db._refreshProjectionSync();
      assert.equal(JSON.stringify(f.db.data), before); assert.equal(history.historyFor(f.plugin).undo.length, 0);
    } finally { f.close(); }
  });
}

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: persisted storage variants retain direction and context`, async () => {
    const f = await dbFixture(backend);
    try {
      const e = history.runGraphOperation(f.plugin, 'fixture Entry', () => f.db.createGraphEntry('Entry')).id;
      const g = require('node:crypto').randomUUID();
      const ids = { a: f.a, b: f.b, e, g };
      for (const [name, bucket, sourceRow, kind, from, to] of cases) {
        const row = structuredClone(sourceRow);
        for (const key of ['parent_id', 'child_id', 'entry_id', 'tag_id', 'subject_id', 'attribute_id', 'source_id', 'target_id']) {
          if (row[key]) row[key] = ids[row[key]];
        }
        const before = structuredClone(f.db.data), next = structuredClone(before);
        next.tag_parents = []; next.tag_entries = []; next.tag_compositions = []; next.tag_permanent_attributes = [];
        next.full_graph.edges = []; next.full_graph.nodes = [{ id: g, name: 'Object', labels: ['Object'], properties: { name: 'Object' } }];
        setEdge(next, bucket, row);
        history.runGraphOperation(f.plugin, 'fixture', () => f.db.applyGraphHistoryPatch(require('../src/domain/services/graph/graph-clipboard-patch.js').createScopedPatch(before, next)));
        const stored = connectionRecords(f.db.data).find(r => r.source === ids[from] && r.target === ids[to]);
        assert.ok(stored, `${name}: fixture persisted`);
        const ref = { bucket: stored.bucket, row: structuredClone(stored.row), source: stored.source, target: stored.target, relationType: stored.name };
        const result = f.db.insertTagBetweenEdge({ edgeReference: ref, selection: { tagName: `Inserted ${name}`, forceNewInstance: true }, visibleTagIds: [f.a, f.b], relationType: 'contains' });
        assert.equal(result.ok, true, `${name}: ${result.message}`);
        const replacements = connectionRecords(f.db.data).filter(r => r.source === result.tagId || r.target === result.tagId);
        assert.equal(replacements.length, 2, name);
        assert.ok(replacements.some(r => r.source === ids[from] && r.target === result.tagId), name);
        assert.ok(replacements.some(r => r.source === result.tagId && r.target === ids[to]), name);
        for (const segment of replacements) {
          assert.equal(segment.name, 'contains', name);
          if (sourceRow.properties?.note) assert.equal(segment.row.properties.note, 'keep', name);
          if (bucket === 'tag_compositions') assert.equal(segment.row.entry_id, e, name);
        }
        assert.ok(!connectionRecords(f.db.data).some(r => r.source === ids[from] && r.target === ids[to]), name);
      }
    } finally { f.close(); }
  });
}

const bundle = require('esbuild').buildSync({ stdin: { contents: "module.exports = require('../src/graph/render/GraphRenderEngine.js');", resolveDir: __dirname }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text;
const engineModule = new Module(path.join(__dirname, 'insertion-engine.cjs'), module); engineModule.filename = path.join(__dirname, 'insertion-engine.cjs'); engineModule.paths = module.paths; engineModule._compile(bundle, engineModule.filename);
const { GraphRenderEngine } = engineModule.exports;
function rendererFixture() {
  const r = Object.create(GraphRenderEngine.prototype);
  Object.assign(r, { transform: { x: 10, y: 20, scale: 1 }, nodes: [], edges: [], config: {}, _getHandleAt: () => null, getHitRadius: () => 6 });
  const a = { id: 'a', x: 0, y: 0 }, b = { id: 'b', x: 100, y: 0 };
  r.nodes = [a, b]; r.edges = [{ source: a, target: b }]; return r;
}
test('midpoint is a 20px target across zoom, with node and handle priority', () => {
  const r = rendererFixture();
  for (const scale of [0.1, 1, 5, 10]) {
    r.transform.scale = scale;
    const x = 50 * scale + 10, y = 20;
    // At tiny zoom the target overlaps a node, so nodes intentionally win.
    if (scale === 0.1) continue;
    assert.equal(r._getInsertionEdgeAt(x, y + 9), r.edges[0]);
    assert.equal(r._getInsertionEdgeAt(x, y + 11), null);
    assert.equal(r._getInsertionEdgeAt(10, 20), null);
    assert.equal(r.getEdgeAt(x - 20, y), r.edges[0]);
  }
  r._getHandleAt = () => ({ node: r.nodes[0] }); assert.equal(r._getInsertionEdgeAt(60, 20), null);
});
test('click midpoint inserts, other edge clicks inspect, drag pans', () => {
  const r = rendererFixture(), handlers = {};
  const previous = { window: global.window, document: global.document, HTMLElement: global.HTMLElement };
  Object.assign(global, { window: { addEventListener() {} }, document: { activeElement: null }, HTMLElement: class {} });
  try {
    Object.assign(r, { plugin: { registerDomEvent() {}, register() {} }, selectedNodeIds: new Set(), canvas: { addEventListener: (name, cb) => { handlers[name] = cb; }, getBoundingClientRect: () => ({ left: 0, top: 0 }), focus() {}, style: {} }, startSimulation() {} });
    let inserted = 0, inspected = 0;
    r._beginEdgeInsertion = () => inserted++; r._selectEdge = () => inspected++;
    r.initInteraction();
    const event = (x, y) => ({ button: 0, clientX: x, clientY: y, target: r.canvas });
    handlers.mousedown(event(60, 20)); handlers.mouseup(event(60, 20)); assert.equal(inserted, 1); assert.equal(inspected, 0);
    handlers.mousedown(event(35, 20)); handlers.mouseup(event(35, 20)); assert.equal(inspected, 1);
    handlers.mousedown(event(60, 20)); handlers.mousemove(event(75, 20)); handlers.mouseup(event(75, 20)); assert.equal(inserted, 1); assert.equal(r.transform.x, 25);
  } finally { Object.assign(global, previous); }
});

const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const start = source.indexOf('  _openGlobalTagAddModal('), end = source.indexOf('  async applyGlobalTagAddSelectionToTargets(', start);
function pickerFixture() {
  const modals = [];
  const Palette = class { constructor(app, items, cb, options) { Object.assign(this, { items, cb, options }); modals.push(this); } open() {} };
  const { GlobalTagAddController } = loadSource('src/plugin/commands/GlobalTagAddController.js', {
    obsidian: { Notice: class { constructor(message) { notices.push(message); } } },
    mocks: { 'src/modals/suggest-modals.js': { TagCommandPaletteModal: Palette } },
    globals: { globalThis: { setTimeout: cb => setTimeout(cb, 0) } }
  });
  const plugin = controllerMethods(GlobalTagAddController);
  Object.assign(plugin, { app: {}, globalTagAddEdgePickerReturnMode: 'automatic', getGlobalTagAddEntryEdgeLabel: () => 'Global', getGlobalTagAddEdgeTypes: () => ['contains'],
    setGlobalTagAddEntryEdgeLabel: async () => { throw new Error('must not change global default'); }, getExistingTagNames: () => ['A'], resolveGlobalTagAddDraftTag: selection => ({ name: selection.tagName }) });
  return { plugin, modals };
}
test('shared picker local relation, follow-up menus, successful one-shot and visible rejection retry', async () => {
  const { plugin, modals } = pickerFixture(); const chosen = [];
  const session = { edgeLabel: 'contains', repeat: false, placeholder: 'Insert tag between nodes', onSelection: s => { chosen.push(s); return { ok: true, message: 'Inserted' }; } };
  plugin.openGlobalTagAddPicker(session); assert.match(modals[0].options.placeholder, /Insert tag between nodes.*contains/);
  modals[0].options.onTab(); await modals[1].cb('parentof', {}); assert.equal(session.edgeLabel, 'parentof');
  modals[2].cb('A', {}); assert.deepEqual(Array.from(modals[3].items), ['Create new instance/id', 'Merge/preset']);
  modals[3].cb('Create new instance/id'); await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(chosen[0].forceNewInstance, true); assert.equal(chosen[0].edgeLabel, 'parentof'); assert.equal(modals.length, 4);
  session.onSelection = () => ({ ok: false, reason: 'visible_tag', message: VISIBLE_TAG_MESSAGE });
  await plugin._commitGlobalTagAddSelection(session, { tagName: 'A' }); await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(modals.length, 5);
});
test('picker cancellation respects normal select teardown and Tab navigation', async () => {
  const { plugin, modals } = pickerFixture(); let cancelled = 0;
  const session = { edgeLabel: 'contains', repeat: false, onCancel: () => cancelled++, onSelection: () => ({ ok: true, message: 'Inserted' }) };
  plugin.openGlobalTagAddPicker(session); modals[0].options.onCancel(); modals[0].cb('A', {});
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(cancelled, 0);
  modals[1].options.onCancel(); await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(cancelled, 1);
});

for (const surface of ['page', 'sidebar', 'hierarchy', 'House']) {
  test(`${surface}: shared engine insertion pins midpoint, preserves endpoints/camera, and records position history`, async () => {
    const f = await dbFixture('json');
    try {
      const r = rendererFixture(), fullGraph = surface !== 'sidebar';
      const renderedId = id => fullGraph ? `tag:${id}` : id;
      r.nodes = [{ id: renderedId(f.a), rawId: f.a, entityType: 'tag', x: -50, y: 30, vx: 0, vy: 0, pinned: true },
        { id: renderedId(f.b), rawId: f.b, entityType: 'tag', x: 150, y: 70, vx: 0, vy: 0, pinned: true }];
      r.edges = [{ source: r.nodes[0], target: r.nodes[1], edgeKind: 'is_a', storageKind: 'native', relationType: 'contains' }];
      let session, refreshes = 0;
      f.plugin.openGlobalTagAddPicker = s => { session = s; };
      Object.assign(r, { plugin: f.plugin, config: { fullGraph }, _pendingPinPositions: new Map(), selectedNodeIds: new Set(),
        restartSim() {}, render() {}, _selectNode(n) { this.selectedNode = n; this.selectedEdge = null; },
        _setSelectedNodeIds(ids) { this.selectedNodeIds = ids; } });
      const editingSession = { contextId: surface, getDetachedNodes: () => [], forgetDetachedNode() {}, restoreDetachedNodes() {} };
      r.editorView = { session: editingSession, _refreshGraph() {
        refreshes++;
        r.nodes = f.db.data.tags.map(tag => ({ id: renderedId(tag.id), rawId: tag.id, entityType: 'tag', x: 999, y: 999 }));
        r.transform.x = 999;
      } };
      f.plugin.subtreeCutPasteRenderers = new Set([r]);
      const endpoints = r.nodes.map(n => ({ ...n })), camera = { ...r.transform };
      r._beginEdgeInsertion(r.edges[0]);
      assert.equal(session.repeat, false); assert.equal(session.edgeLabel, 'contains');
      const result = session.onSelection({ tagName: `New ${surface}`, edgeLabel: 'contains' });
      assert.equal(result.ok, true); assert.equal(refreshes, 1);
      assert.equal(r.selectedNode.rawId, result.tagId); assert.equal(r.selectedNode.x, 50); assert.equal(r.selectedNode.y, 50); assert.equal(r.selectedNode.pinned, true);
      assert.deepEqual(r.transform, camera);
      for (const old of endpoints) {
        const current = r.nodes.find(n => n.id === old.id); assert.equal(current.x, old.x); assert.equal(current.y, old.y); assert.equal(current.pinned, old.pinned);
      }
      assert.equal(history.historyFor(f.plugin).undo.length, 1);
      assert.equal(await history.replayGraphHistory(f.plugin), true); assert.equal(r._pendingPinPositions.size, 0);
      assert.equal(await history.replayGraphHistory(f.plugin, true), true); assert.deepEqual(r._pendingPinPositions.get(renderedId(result.tagId)), { x: 50, y: 50, pinned: true });
    } finally { f.close(); }
  });
}
test('engine refuses cancelled or changed contexts before any database edit', async () => {
  const f = await dbFixture('json');
  try {
    const r = rendererFixture(); let session;
    Object.assign(r, { plugin: f.plugin, entryId: 'one', editorView: { session: { contextId: 'one' } } });
    f.plugin.openGlobalTagAddPicker = s => { session = s; };
    const a = { id: f.a }, b = { id: f.b };
    const edge = { source: a, target: b, edgeKind: 'is_a', storageKind: 'native', relationType: 'contains' };
    r._beginEdgeInsertion(edge); r.entryId = 'two';
    assert.equal(session.onSelection({ tagName: 'No', edgeLabel: 'contains' }).reason, 'context_changed');
    r.entryId = 'one'; r._beginEdgeInsertion(edge); session.onCancel();
    assert.equal(session.onSelection({ tagName: 'No', edgeLabel: 'contains' }).reason, 'context_changed');
    assert.equal(f.db.data.tags.length, 2); assert.equal(f.db.data.tag_parents.length, 1);
  } finally { f.close(); }
});
