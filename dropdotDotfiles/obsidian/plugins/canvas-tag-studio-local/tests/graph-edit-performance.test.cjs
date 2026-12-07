const { loadSource, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const { clone, createScopedPatch, applyScopedPatch } = require('../src/domain/services/graph/graph-clipboard-patch.js');
const { createFullGraphNodeAndEdge } = require('../src/domain/full-graph-mutations.js');
const history = require('../src/domain/services/graph/graph-history-service.js');
const relations = require('../src/domain/utils/relation-utils.js');
const preparation = require('../src/domain/services/graph/graph-edit-preparation.js');
const house = require('../src/domain/services/house/house-entry-avatar-service.js');
const { cloneFullGraphState, positionFullGraphNode } = require('../src/domain/full-graph-mutations.js');
const { entryVaultFilePath } = require('../src/domain/utils/entry-vault-path.js');
const { isInstanceLink } = require('../src/domain/services/instance-general-link-service.js');
const { tagPreset } = require('../src/domain/services/preset-tag-duplicate-service.js');
const { getGlobalRelations } = require('../src/domain/services/global-relation-rename-service.js');
const { keepGraphNodeFocus } = require('../src/domain/services/graph/graph-interaction-state.js');
const { readCanvasSidebarRoot, temporaryRoot, editTemporaryCanvasRoot, saveTemporaryCanvasRoot } = require('../src/graph/views/canvas-sidebar-root.js');
const { emptyCanvasEntryIds, reviewEmptyCanvasEntries } = require('../src/domain/services/graph/canvas-entry-lifecycle.js');
const { appendEntryEdit, deleteEntryEdit, registerEntryEditHistoryCommand, trackEntryInspector } = require('../src/domain/services/entry-edit-history.js');

function houseVault() {
  const files = new Map();
  const vault = {
    files, getAbstractFileByPath: name => files.get(name),
    async createFolder(name) { return add(name, true); },
    async readBinary() { return new Uint8Array([1, 2, 3]).buffer; },
    async createBinary(name) { await vault.beforeCreate?.(name); return add(name); },
    async delete(file) {
      files.delete(file.path);
      const parent = files.get(file.path.slice(0, file.path.lastIndexOf('/')));
      if (parent?.children) parent.children = parent.children.filter(child => child !== file);
    }
  };
  function add(name, folder = false) {
    const file = { path: name, name: name.split('/').at(-1), ...(folder ? { children: [] } : { extension: name.split('.').at(-1) }) };
    files.set(name, file);
    files.get(name.slice(0, name.lastIndexOf('/')))?.children?.push(file);
    return file;
  }
  add('House', true); add('House/_templates', true); add('House/_templates/placeholder.png');
  add('Icons', true); add('Icons/_templates', true); add('Icons/_templates/placeholder.png');
  add('House/Existing', true); add('House/photo.png'); add('House/document.pdf');
  return vault;
}

function houseWidget(db, plugin, vault) {
  db.app = plugin.app = { vault };
  plugin.housePath = 'House';
  plugin.houseFilesystemVersion = 1;
  const globals = { cloneFullGraphState, positionFullGraphNode, createHouseEntryWithAvatar: house.createHouseEntryWithAvatar,
    cleanupGeneratedHouseEntries: house.cleanupGeneratedHouseEntries,
    require: createRequire(path.resolve(__dirname, '../src/graph/views/HouseGraphSidebarWidget.js')) };
  const widget = { plugin, _db: () => db, _generatedHouseEntries: new Map(), _explicitHouseEntryNodes: new Set(),
    session: { retainDetachedNode() {} }, renderer: { nodes: [] }, refreshes: 0, _refreshGraph() { this.refreshes++; } };
  for (const name of ['_createHouseRelationEdge', '_createHouseEntryPath', 'createFullGraphNodeAndEdge']) {
    widget[name] = methodFromSource('src/graph/views/HouseGraphSidebarWidget.js', name, globals);
  }
  return widget;
}

function methodFromSource(filename, name, globals) {
  if (filename === 'src/main.js' && ['applyTagPresetToEntry', '_applyTagPresetToEntryNow'].includes(name)) return pluginMethods([name], { obsidian: globals.import_obsidian || {}, globals })[name];
  if (filename === 'src/graph/render/GraphRenderEngine.js') {
    return loadSource(filename, { obsidian: globals.import_obsidian || {}, globals }).GraphRenderEngine.prototype[name];
  }
  const source = fs.readFileSync(path.join(__dirname, '..', filename), 'utf8');
  const marker = new RegExp(`\\n  (?:async )?${name}\\(`).exec(source);
  const start = marker.index + 1;
  const following = /\n  (?:async )?\w+\(/.exec(source.slice(start + marker[0].length));
  const end = following ? start + marker[0].length + following.index : source.length;
  return vm.runInNewContext(`({ ${source.slice(start, end)}\n })`, globals)[name];
}

function pluginFor(db) {
  const plugin = { db, saveSettings: async () => {}, subtreeCutPasteRenderers: new Set(),
    showInstanceLinkNotice() {},
    refreshSidebarViews() {}, refreshFullGraphPages() {}, getFamilyRelationPolicy: () => ({ sharedTagRelationLabels: [] }) };
  db.plugin = plugin;
  history.installGraphHistory(plugin);
  history.historyFor(plugin);
  return plugin;
}

let runtime;
async function fixture(backend) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-edit-performance-'));
  let db, connection, database;
  if (backend === 'ladybug') {
    runtime ||= require('../vendor/ladybug-idbfs-sync.cjs');
    await runtime.init();
    const ladybug = require('../tagstudio-ladybugdb.js');
    database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
    connection = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(connection);
    await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))({}, 'test');
    db._lbugDb = database; db._lbugConn = connection;
    db._refreshProjectionSync();
  } else {
    db = new InlineTagStudioCompatDb({}, 'test');
    db.jsonPath = path.join(directory, 'graph.json');
    db.data = db._defaultData(); db._save();
    db.data._metaProperties.__tagstudio_full_graph = db.data.full_graph;
    db._save();
  }
  const parent = db.upsertTagDefinition('Parent').id;
  db.configureFamilyRelations?.({ sharedTagRelationLabels: [] });
  const plugin = pluginFor(db);
  const counts = { saves: 0, commits: 0, projections: 0 };
  if (connection) {
    const query = connection.query.bind(connection);
    connection.query = statement => {
      if (statement === 'COMMIT') counts.commits++;
      if (statement.includes('RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand')) counts.projections++;
      return query(statement);
    };
  } else {
    const save = db._save.bind(db);
    db._save = options => { counts.saves++; return save(options); };
  }
  return { db, plugin, parent, counts, close() { connection?.close(); database?.close(); fs.rmSync(directory, { recursive: true, force: true }); } };
}

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: a Canvas root saves with its first graph connection and dematerializes with its last`, async () => {
    const f = await fixture(backend);
    const { db, plugin, counts, parent } = f;
    const canvasPath = 'New.canvas';
    const node = { id: 'card', type: 'text', text: 'Native text' };
    const writes = () => backend === 'json' ? counts.saves : counts.commits;
    try {
      plugin.canvasNodeIndex = { getNodeTitle: node => node.text };
      const current = () => readCanvasSidebarRoot(plugin, canvasPath, node);
      const root = temporaryRoot(current().canvasCard, current().entryId);
      const { GraphRenderEngine } = loadSource('src/graph/render/GraphRenderEngine.js');
      const graph = new GraphRenderEngine(null, plugin, { session: { contextId: root.id },
        setEntryInspector(entry) { assert.equal(entry.temporaryCanvasRoot, true); } }, { temporaryCanvasRoot: root });
      graph.adapter = { initData(renderer) { renderer.nodes = []; renderer.edges = []; } };
      graph.render = graph._prepareNodeImages = graph.restartSim = () => {};
      graph.initData();
      graph._selectNode(graph.nodes[0]);
      assert.equal(writes(), 0);
      assert.equal(graph.nodes[0]._temporaryCanvasRoot, true);
      graph._createEdgeWithLabel(graph.nodes[0], { id: 'missing' }, 'contains');
      assert.equal(writes(), 0);
      assert.equal(current().entryId, null);

      const apply = db.applyGraphHistoryPatch;
      db.applyGraphHistoryPatch = () => { throw new Error('Failed first save'); };
      assert.throws(() => graph._createEdgeWithLabel(graph.nodes[0], { id: parent }, 'contains'), /Failed first save/);
      db.applyGraphHistoryPatch = apply;
      assert.equal(writes(), 0);
      assert.equal(current().entryId, null);
      assert.equal(history.historyFor(plugin).undo.length, 0);

      graph._createEdgeWithLabel(graph.nodes[0], { id: parent }, 'contains');
      assert.equal(writes(), 1);
      assert.equal(current().entryId, root.id);
      assert.ok(db.getEntryDetails(canvasPath, node.id).tags.length);
      assert.equal(await history.replayGraphHistory(plugin, false), true);
      assert.equal(current().entryId, null);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.equal(current().entryId, root.id);

      const beforeRemoval = writes();
      assert.ok(db.removeTagFromEntry(root.id, parent));
      assert.equal(writes(), beforeRemoval + 1);
      assert.equal(current().entryId, null);
      assert.equal(await history.replayGraphHistory(plugin, false), true);
      assert.equal(current().entryId, root.id);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.equal(current().entryId, null);

      assert.equal(saveTemporaryCanvasRoot({ renderer: graph }, '', {}), true);
      assert.equal(current().entryId, null);
      assert.equal(saveTemporaryCanvasRoot({ renderer: graph }, 'Card title', { rank: 0 }), true);
      assert.equal(db.data.entries.find(entry => entry.id === root.id).name, 'Card title');
      assert.equal(db.data.entries.find(entry => entry.id === root.id).properties.rank, 0);

      assert.ok(db.renameNamedNode({ entityType: 'entry', rawId: root.id }, '', { properties: {} }).ok);
      assert.equal(current().entryId, null);
    } finally { f.close(); }
  });

  test(`${backend}: inspector edit history and a saved avatar independently retain a Canvas Entry`, async () => {
    const f = await fixture(backend);
    const { db, plugin, counts } = f;
    const writes = () => backend === 'json' ? counts.saves : counts.commits;
    const canvasPath = 'Dates.canvas';
    const node = { id: 'card', type: 'text', text: 'Native text' };
    try {
      plugin.canvasNodeIndex = { getNodeTitle: card => card.text };
      const current = () => readCanvasSidebarRoot(plugin, canvasPath, node);
      const root = temporaryRoot(current().canvasCard, current().entryId);
      const renderer = { config: { temporaryCanvasRoot: root }, plugin };
      const writesBefore = writes();
      const date = new Date('2026-11-23T17:21:00Z');
      const timestamp = date.toISOString();
      let command, recorded;
      plugin.addCommand = value => { command = value; };
      registerEntryEditHistoryCommand(plugin, class Notice {});
      trackEntryInspector(plugin, {
        marker: { isConnected: true, getClientRects: () => [{}] },
        record: () => editTemporaryCanvasRoot({ renderer }, 'Record Canvas Entry edit',
          (staged, id) => appendEntryEdit(staged, id, date)),
        refresh: entry => { recorded = entry; }
      });
      command.callback();
      assert.equal(writes(), writesBefore + 1);
      assert.equal(recorded.id, root.id);
      const entry = () => db.data.entries.find(value => value.id === root.id);
      assert.deepEqual(entry().properties.editHistory, [timestamp]);
      assert.equal(entry().properties.lastModified, timestamp);

      assert.ok(deleteEntryEdit(db, root.id, 0, [timestamp]));
      assert.equal(current().entryId, null);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(entry().properties.editHistory, [timestamp]);

      const avatar = { imagePath: 'avatar.png', crop: { x: 0, y: 0, width: 1, height: 1 }, shape: 'circle' };
      assert.ok(db.updateEntryAvatar(root.id, avatar));
      assert.ok(deleteEntryEdit(db, root.id, 0, [timestamp]));
      assert.equal(current().entryId, root.id);
      assert.equal(entry().avatar.imagePath, avatar.imagePath);
      assert.ok(db.updateEntryAvatar(root.id, null));
      assert.equal(current().entryId, null);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(entry().avatar.imagePath, avatar.imagePath);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.equal(current().entryId, null);
    } finally { f.close(); }
  });

  test(`${backend}: connecting a Canvas root to a new House path undoes only the Canvas connection`, async () => {
    const f = await fixture(backend);
    const { db, plugin, counts } = f;
    try {
      const vault = houseVault();
      plugin.app = db.app = { vault };
      plugin.housePath = 'House';
      plugin.canvasNodeIndex = { getNodeTitle: () => 'Canvas card' };
      const root = temporaryRoot(readCanvasSidebarRoot(plugin, 'House/A.canvas', { id: 'card', type: 'text' }).canvasCard, null);
      const { HouseGraphSidebarWidget } = loadSource('src/graph/views/HouseGraphSidebarWidget.js');
      const widget = new HouseGraphSidebarWidget(plugin, null);
      widget.renderer = { config: { temporaryCanvasRoot: root, fullGraph: true }, plugin, nodes: [] };
      widget._refreshGraph = () => {};
      const result = await widget.createFullGraphNodeAndEdge({ id: `entry:${root.id}`, rawId: root.id, _temporaryCanvasRoot: true },
        'Entry', 'New path', 'contains', { houseEntry: { segments: ['New path'] } });
      assert.ok(result);
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      assert.ok(db.data.entries.some(entry => entry.id === root.id));
      assert.equal(await history.replayGraphHistory(plugin, false), true);
      assert.equal(db.data.entries.some(entry => entry.id === root.id), false);
      assert.ok(db.data.entries.some(entry => entry.id === result.rawId));
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.ok(db.data.entries.some(entry => entry.id === root.id));
    } finally { f.close(); }
  });
}

test('empty Entry review protects hidden data, pending cuts, standalone files and ambiguous legacy bindings', () => {
  const entry = (id, properties = {}, canvasPath = 'A.canvas') => ({ id, canvas_path: canvasPath,
    node_id: id, node_type: 'text', properties });
  const entries = [entry('empty', { __tagstudio_created_at: '2026-11-23T00:00:00Z' }), entry('hidden'),
    entry('field'), entry('flag'), entry('pending'), entry('history', { editHistory: ['2026-11-21'] }),
    entry('custom', { flag: false }), entry('legacy', {}, ''), entry('collision', {}, ''),
    { ...entry('standalone', {}, '__tagstudio_vault_file__'), node_type: 'file' }];
  const data = { entries, fields: [{ entry_id: 'field' }], tag_entry_attribute_flags: [{ entry_id: 'flag' }],
    full_graph: { edges: [{ source_id: 'tag:other', target_id: 'entry:hidden' }] } };
  const asCard = ({ node_id, node_type }) => ({ id: node_id, type: node_type });
  const canvases = [{ path: 'A.canvas', nodes: entries.slice(0, -1).map(asCard) }, { path: 'B.canvas', nodes: [asCard(entries[8])] }];
  const protectedIds = new Set(['pending']);
  assert.deepEqual([...emptyCanvasEntryIds(data, entries.slice(0, 7), protectedIds)], ['empty']);
  const report = reviewEmptyCanvasEntries(data, canvases, id => id === 'standalone', protectedIds);
  assert.deepEqual(report.ids, ['empty', 'legacy']);
  assert.deepEqual(report.review.map(entry => entry.id), ['collision']);
});

for (const backend of ['json', 'ladybug']) test(`${backend}: the empty Canvas Entry review waits for confirmation and records one undo action`, async () => {
  const f = await fixture(backend);
  const { db, plugin, counts } = f;
  const writes = () => backend === 'json' ? counts.saves : counts.commits;
  try {
    const card = { id: 'card', type: 'text', canvasFilterMeta: {
      createdAt: 100, lastOpenedAt: 200, modifiedDates: ['2026-11-23']
    } };
    const canvasJson = JSON.stringify({ nodes: [card] });
    const file = { path: 'A.canvas', extension: 'canvas', stat: { mtime: 1, size: canvasJson.length } };
    const id = db.ensureEntryForNode(file.path, card);
    plugin.app = { vault: { getFiles: () => [file], getAbstractFileByPath: () => null,
      read: async () => canvasJson,
      process: () => assert.fail('Entry cleanup must not rewrite native Canvas metadata') } };
    const commands = new Map(), notices = [];
    plugin.addCommand = command => commands.set(command.id, command.callback);
    let openModal;
    const buttons = new Map();
    class Modal {
      titleEl = { setText() {} };
      contentEl = { createEl: (tag, options) => ({ addEventListener: (_event, listener) => buttons.set(options.text, listener) }) };
      open() { this.onOpen(); openModal(); }
      close() { this.onClose(); }
    }
    const { registerCanvasEntryMigrationCommands } = loadSource('src/plugin/commands/canvas-entry-migration-commands.js', { obsidian: { Modal } });
    registerCanvasEntryMigrationCommands(plugin, class Notice { constructor(message) { notices.push(message); } });
    const review = commands.get('review-empty-canvas-entries');
    const initialWrites = writes();
    for (const choice of ['Cancel', 'Remove empty Entries']) {
      const opened = new Promise(resolve => { openModal = resolve; });
      const waiting = review();
      await opened;
      assert.equal(writes(), initialWrites);
      buttons.get(choice)();
      await waiting;
    }
    assert.equal(writes(), initialWrites + 1);
    assert.equal(db.getEntryDetails(file.path, card.id), null);
    assert.equal(history.historyFor(plugin).undo.length, 1);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.equal(db.getEntryDetails(file.path, card.id).entry.id, id);
    assert.equal(await history.replayGraphHistory(plugin, true), true);
    assert.equal(db.getEntryDetails(file.path, card.id), null);
    assert.deepEqual(JSON.parse(await plugin.app.vault.read(file)).nodes[0].canvasFilterMeta, card.canvasFilterMeta);
    assert.equal(notices.at(-1), 'Removed 1 empty Canvas Entry.');
  } finally { f.close(); }
});

test('patches preserve duplicates, positions, missing fields and unrelated record identity', () => {
  const unchanged = { id: 'keep', nested: { value: 3 } };
  const before = { rows: [{ kind: 'duplicate' }, { kind: 'duplicate' }, unchanged], metadata: { missing: undefined } };
  const after = { rows: [{ kind: 'duplicate' }, { id: 'new', value: 1 }, unchanged], metadata: {} };
  const original = clone(before);
  const patch = createScopedPatch(before, after);
  const next = applyScopedPatch(before, patch);
  assert.deepEqual(next.rows, after.rows);
  assert.equal(next.rows[2], unchanged);
  assert.equal(Object.hasOwn(next.metadata, 'missing'), false);
  assert.deepEqual(clone(before), original);
  const restored = applyScopedPatch(next, patch, true);
  assert.deepEqual(restored.rows, before.rows);
  assert.equal(Object.hasOwn(restored.metadata, 'missing'), true);
  assert.throws(() => applyScopedPatch({ ...before, rows: [{ kind: 'duplicate' }, { id: 'new' }, unchanged] }, patch), /conflicts/);
});

test('patch matching scales by record count rather than repeated equality searches', () => {
  let reads = 0;
  const rows = Array.from({ length: 2000 }, (_, index) => ({ id: index, get value() { reads++; return index; } }));
  const before = { rows };
  const after = { rows: rows.slice(100) };
  const patch = createScopedPatch(before, after);
  assert.equal(patch[0].removed.length, 100);
  assert.ok(reads < 10000, `canonicalization read ${reads} records`);
  assert.deepEqual(applyScopedPatch(before, patch).rows, after.rows);
});

test('full graph refresh bursts coalesce and queued work ignores unload', () => {
  const frames = new Map();
  let nextId = 0, renders = 0;
  const refresh = methodFromSource('src/main.js', 'refreshFullGraphPages', {
    TAGSTUDIO_FULL_GRAPH_VIEW_TYPE: 'full', TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE: 'superset',
    requestAnimationFrame(callback) { const id = nextId++; frames.set(id, callback); return id; }
  });
  const plugin = { app: { workspace: { getLeavesOfType: type => type === 'full' ? [{ view: { renderFromPluginState() { renders++; } } }] : [] } } };
  for (let index = 0; index < 20; index++) refresh.call(plugin);
  assert.equal(frames.size, 1);
  const first = [...frames.values()][0]; frames.clear(); first();
  assert.equal(renders, 1);
  refresh.call(plugin);
  plugin._tagStudioUnloading = true;
  [...frames.values()][0]();
  assert.equal(renders, 1);
});

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: removing membership and orphaned contains descendants is one atomic gesture`, async () => {
    const f = await fixture(backend), { db, plugin, counts, parent } = f;
    try {
      let entry, descendant;
      db.runGraphEditBatch('Containment fixture', staged => {
        entry = staged.createGraphEntry('Root entry').id;
        descendant = staged.upsertTagDefinition('Descendant').id;
        const state = clone(staged.getFullGraphState());
        state.edges.push({ id: randomUUID(), source_id: entry, target_id: parent, relation_type: '()', properties: { relationType: 'contains' } },
          { id: randomUUID(), source_id: parent, target_id: descendant, relation_type: 'contains', properties: {} });
        staged.setFullGraphState(state); return true;
      });
      const before = clone(db.data);
      counts.saves = counts.commits = counts.projections = 0;
      plugin.graphClipboardHistory.undo.length = 0;
      let fullRefreshes = 0, sidebarRefreshes = 0;
      plugin.refreshFullGraphPages = () => { fullRefreshes++; };
      plugin.refreshSidebarViews = () => { sidebarRefreshes++; };
      plugin.addToCanvasJumplistFromEntryId = () => {};
      plugin.fullGraphStateSnapshot = function() { return clone(this.db.getFullGraphState()); };
      const globals = { isInstanceLink, tagStudioSameEntryId: (a, b) => String(a) === String(b) };
      plugin.cleanupOrphanedContains = methodFromSource('src/main.js', 'cleanupOrphanedContains', globals);
      plugin.removeTagFromEntry = methodFromSource('src/main.js', 'removeTagFromEntry', globals);
      history.installGraphHistory(plugin);
      plugin.removeTagFromEntry(entry, parent);
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      if (backend === 'ladybug') assert.equal(counts.projections, 1);
      assert.equal(fullRefreshes, 1); assert.equal(sidebarRefreshes, 1);
      assert.equal(db.data.tags.filter(tag => !tagPreset(tag)).length, 0);
      assert.equal(db.data.tags.length, 2, 'reusable presets survive instance removal');
      assert.equal(db.data.entries.length, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(db.data, before);
    } finally { f.close(); }
  });

  test(`${backend}: full-graph containment cleanup saves its state and all definitions once`, async () => {
    const f = await fixture(backend), { db, plugin, parent, counts } = f;
    try {
      const state = clone(db.getFullGraphState());
      const persist = methodFromSource('src/graph/views/GraphPage.js', '_persistContainmentCleanup', {});
      assert.equal(persist.call({ plugin }, state, { deletedIds: new Set([parent]) }), true);
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      if (backend === 'ladybug') assert.equal(counts.projections, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      assert.equal(db.data.tags.filter(tag => !tagPreset(tag)).length, 0);
      assert.equal(db.data.tags.length, 1, 'reusable preset survives instance removal');
    } finally { f.close(); }
  });

  test(`${backend}: staged House folders, flat images and PDFs preserve target identity`, async () => {
    const f = await fixture(backend), { db, plugin, counts } = f;
    try {
      const vault = houseVault(); houseWidget(db, plugin, vault);
      const avatarEntry = db.createGraphEntry('Existing photo').id;
      db.updateEntryAvatar(avatarEntry, { imagePath: 'House/photo.png', crop: { x: 0, y: 0, width: 1, height: 1 }, shape: 'circle' });
      counts.saves = counts.commits = counts.projections = 0;
      plugin.graphClipboardHistory.undo.length = 0;
      let folderId, imageId, pdfId;
      db.runGraphEditBatch('Ensure House targets', staged => {
        folderId = staged.ensureVaultFileEntry('House/Existing');
        imageId = staged.ensureVaultFileEntry('House/photo.png');
        pdfId = staged.ensureVaultFileEntry('House/document.pdf', 'pdf');
        return true;
      });
      assert.equal(imageId, avatarEntry);
      const folder = db.data.entries.find(row => row.id === folderId);
      const image = db.data.entries.find(row => row.id === imageId);
      const pdf = db.data.entries.find(row => row.id === pdfId);
      assert.equal(folder.node_type, 'folder');
      assert.equal(entryVaultFilePath(folder), 'House/Existing');
      assert.equal(image.node_id, '');
      assert.equal(entryVaultFilePath(image), 'House/photo.png');
      assert.equal(image.avatar.imagePath, 'House/photo.png');
      assert.equal(pdf.node_type, backend === 'ladybug' ? 'pdf' : 'file');
      assert.equal(entryVaultFilePath(pdf), 'House/document.pdf');
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      if (backend === 'ladybug') assert.equal(counts.projections, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(db.data.entries.length, 1);
      assert.equal(db.data.entries[0].id, avatarEntry);
    } finally { f.close(); }
  });

  test(`${backend}: asynchronous House paths prepare assets before one commit and refresh`, async () => {
    const f = await fixture(backend), { db, plugin, counts, parent } = f;
    try {
      const vault = houseVault(), widget = houseWidget(db, plugin, vault);
      plugin.houseFilesystemVersion = 2; plugin.iconsPath = 'Icons';
      vault.beforeCreate = () => assert.equal(backend === 'json' ? counts.saves : counts.commits, 0);
      const created = await widget._createHouseEntryPath({ segments: ['First folder', 'Second folder'] }, { x: 10, y: 20 },
        { sourceId: parent, relationType: 'contains' });
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      if (backend === 'ladybug') assert.equal(counts.projections, 1);
      assert.equal(widget.refreshes, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 0);
      assert.equal(db.data.entries.length, 2);
      assert.ok(db.data.entries.every(row => row.node_type === 'folder' && row.properties.__tagstudio_house_generated_avatar));
      assert.ok(db.data.full_graph.edges.some(row => row.target_id === created.id && row.source_id === parent));
      assert.equal(widget._generatedHouseEntries.size, 2);
    } finally { f.close(); }
  });

  test(`${backend}: House asset compensation survives failed commits and connection changes`, async () => {
    const f = await fixture(backend), { db, plugin, counts } = f;
    try {
      const vault = houseVault(), widget = houseWidget(db, plugin, vault);
      const initialFiles = [...vault.files.keys()];
      const before = clone(db.data);
      const save = db._save;
      const query = db._lbugConn?.query.bind(db._lbugConn);
      if (backend === 'json') db._save = () => { throw new Error('commit failure'); };
      else db._lbugConn.query = statement => { if (statement === 'COMMIT') throw new Error('commit failure'); return query(statement); };
      await assert.rejects(widget._createHouseEntryPath({ segments: ['Failed one', 'Failed two'] }), /commit failure/);
      assert.deepEqual(db.data, before);
      assert.deepEqual([...vault.files.keys()], initialFiles);
      assert.equal(widget.refreshes, 0);
      assert.equal(plugin.graphClipboardHistory.undo.length, 0);
      db._save = save;
      if (query) db._lbugConn.query = query;
      counts.saves = counts.commits = 0;
      const connection = db._lbugConn;
      vault.beforeCreate = () => { db._lbugConn = {}; };
      try {
        await assert.rejects(widget._createHouseEntryPath({ segments: ['Obsolete'] }), /active database changed/);
      } finally { db._lbugConn = connection; }
      assert.deepEqual(db.data, before);
      assert.deepEqual([...vault.files.keys()], initialFiles);
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 0);
      assert.equal(widget.refreshes, 0);
    } finally { f.close(); }
  });

  test(`${backend}: connecting an existing House entry saves and refreshes once; duplicates do nothing`, async () => {
    const f = await fixture(backend), { db, plugin, counts, parent } = f;
    try {
      const widget = houseWidget(db, plugin, houseVault());
      const entry = db.createGraphEntry('Existing');
      counts.saves = counts.commits = counts.projections = 0;
      plugin.graphClipboardHistory.undo.length = 0;
      await widget.createFullGraphNodeAndEdge({ rawId: parent }, 'Entry', 'Existing', 'contains', { houseEntry: { existingEntryId: entry.id } });
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      assert.equal(widget.refreshes, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      await widget.createFullGraphNodeAndEdge({ rawId: parent }, 'Entry', 'Existing', 'contains', { houseEntry: { existingEntryId: entry.id } });
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      assert.equal(widget.refreshes, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
    } finally { f.close(); }
  });

  test(`${backend}: sidebar create/connect rebuilds once and keeps the persisted connection`, async () => {
    const fixtureState = await fixture(backend);
    const { db, plugin, parent, counts } = fixtureState;
    try {
      const globals = { import_obsidian: { Notice: class {} }, ...relations };
      const renderer = { plugin, config: {}, nodes: [{ id: parent, entityType: 'tag' }], edges: [], _pendingPinPositions: new Map(),
        _isHouseGraph: () => false, _selectEdge() { assert.fail('Adding a child must not select its edge'); },
        _keepNodeFocus(source) { keepGraphNodeFocus(this, source); },
        _persistEdgeWithLabel: methodFromSource('src/graph/render/GraphRenderEngine.js', '_persistEdgeWithLabel', globals) };
      let rebuilds = 0, restarts = 0;
      renderer.initData = () => { rebuilds++; renderer.edges = []; };
      renderer.restartSim = () => { restarts++; };
      const create = methodFromSource('src/graph/render/GraphRenderEngine.js', '_createTagInstanceAndEdge', globals);
      create.call(renderer, renderer.nodes[0], 'Sidebar child', '', { x: 20, y: 30 }, 'contains', true);
      assert.equal(rebuilds, 1);
      assert.equal(restarts, 1);
      assert.equal(renderer.selectedNode.id, parent);
      assert.ok(renderer.selectedNodeIds.has(parent));
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      const child = db.data.tags.find(tag => tag.name === 'Sidebar child' && !tagPreset(tag));
      assert.ok(child);
      assert.ok(backend === 'json' ? db.data.full_graph.edges.some(row => row.source_id === parent && row.target_id === child.id)
        : db.data.tag_parents.some(row => row.parent_id === parent && row.child_id === child.id));
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
    } finally { fixtureState.close(); }
  });

  test(`${backend}: actual preset entry point commits all preset nodes and connections together`, async () => {
    const fixtureState = await fixture(backend);
    const { db, plugin, counts } = fixtureState;
    try {
      const entry = db.createGraphEntry('Preset destination').id;
      counts.saves = counts.commits = counts.projections = 0;
      plugin.graphClipboardHistory.undo.length = 0;
      const globals = { ...relations, tagStudioClonePresetProperties: clone };
      plugin.tagPresets = [{ id: 'preset', tags: [{ key: 'first', name: 'First', forceNewInstance: true }, { key: 'second', name: 'Second', forceNewInstance: true }],
        edges: [{ kind: 'entry', targetKey: 'first', label: 'member', propertiesDefined: true, properties: { keep: 1 } },
          { kind: 'global', sourceKey: 'first', targetKey: 'second', label: 'contains', propertiesDefined: true, properties: { keep: 2 } }] }];
      plugin._normalizeTagPresetPayload = value => value;
      plugin._resolvePresetTagRef = () => null;
      plugin.upsertTagDefinition = function(name, options) { return this.db.upsertTagDefinition(name, options); };
      plugin._applyTagPresetToEntryNow = methodFromSource('src/main.js', '_applyTagPresetToEntryNow', globals);
      plugin.applyTagPresetToEntry = methodFromSource('src/main.js', 'applyTagPresetToEntry', globals);
      history.installGraphHistory(plugin);
      assert.equal(await plugin.applyTagPresetToEntry('preset', entry, '', ''), true);
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      assert.ok(db.data.tags.some(tag => tag.name === 'First'));
      assert.ok(db.data.tags.some(tag => tag.name === 'Second'));
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.ok(!db.data.tags.some(tag => ['First', 'Second'].includes(tag.name)));
    } finally { fixtureState.close(); }
  });

  test(`${backend}: create/connect, multiple removals and no-op batches use one commit per gesture`, async () => {
    const fixtureState = await fixture(backend);
    const { db, plugin, parent, counts } = fixtureState;
    try {
      const before = clone(db.data);
      const created = createFullGraphNodeAndEdge(db, { id: `tag:${parent}`, rawId: parent }, 'Tag', 'Child', 'contains');
      assert.ok(created?.record.id);
      assert.equal(backend === 'json' ? counts.saves : counts.commits, 1);
      if (backend === 'ladybug') assert.equal(counts.projections, 1);
      assert.equal(plugin.graphClipboardHistory.undo.length, 1);
      assert.ok(db.data.full_graph.edges.some(edge => edge.source_id === parent && edge.target_id === created.record.id));
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(db.data, before);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.ok(db.data.tags.some(tag => tag.id === created.record.id));
      const baseline = backend === 'json' ? counts.saves : counts.commits;
      db.runGraphEditBatch('Remove selected definitions', staged => {
        staged.deleteTagDefinitionById(created.record.id);
        staged.deleteTagDefinitionById(parent);
        return true;
      });
      assert.equal(backend === 'json' ? counts.saves : counts.commits, baseline + 1);
      assert.equal(db.data.tags.filter(tag => !tagPreset(tag)).length, 0);
      assert.equal(db.data.tags.length, 2, 'reusable presets survive instance removal');
      const unchanged = backend === 'json' ? counts.saves : counts.commits;
      const actions = plugin.graphClipboardHistory.undo.length;
      db.runGraphEditBatch('Unchanged', () => true);
      db.runGraphEditBatch('Canceled', staged => { staged.upsertTagDefinition('Canceled'); return false; });
      assert.equal(backend === 'json' ? counts.saves : counts.commits, unchanged);
      assert.equal(plugin.graphClipboardHistory.undo.length, actions);
    } finally { fixtureState.close(); }
  });

  test(`${backend}: a failed compound save publishes neither partial nodes nor undo`, async () => {
    const fixtureState = await fixture(backend);
    const { db, plugin, parent } = fixtureState;
    try {
      const before = clone(db.data);
      if (backend === 'json') db._save = () => { throw new Error('save failed'); };
      else {
        const query = db._lbugConn.query.bind(db._lbugConn);
        db._lbugConn.query = statement => { if (statement === 'COMMIT') throw new Error('save failed'); return query(statement); };
      }
      assert.throws(() => createFullGraphNodeAndEdge(db, { rawId: parent }, 'Tag', 'Failed child', 'contains'), /save failed/);
      assert.deepEqual(db.data, before);
      assert.equal(plugin.graphClipboardHistory.undo.length, 0);
    } finally { fixtureState.close(); }
  });
}

test('prepared asynchronous drafts retain unrelated edits and reject connection changes', async () => {
  const fixtureState = await fixture('json');
  const { db, parent } = fixtureState;
  const { createGraphEditDraft, commitGraphEditDraft } = require('../src/domain/services/graph/graph-edit-preparation.js');
  try {
    const draft = createGraphEditDraft(db, true);
    draft.createGraphEntry('Prepared entry');
    db.updateTagProperties(parent, { external: true });
    commitGraphEditDraft(db, draft, true);
    assert.equal(db.data.tags.find(tag => tag.id === parent).properties.external, true);
    assert.ok(db.data.entries.some(entry => entry.name === 'Prepared entry'));
    const obsolete = createGraphEditDraft(db, true);
    obsolete.createGraphEntry('Wrong connection');
    db._lbugConn = {};
    assert.throws(() => commitGraphEditDraft(db, obsolete, true), /active database changed/);
    assert.ok(!db.data.entries.some(entry => entry.name === 'Wrong connection'));
  } finally { fixtureState.close(); }
});

test('Ladybug single-tag deletion reads one projection and keeps the frozen baseline on rollback', async () => {
  const fixtureState = await fixture('ladybug');
  const { db, parent, counts } = fixtureState;
  try {
    assert.ok(Object.isFrozen(db.data));
    const before = db.data;
    const query = db._lbugConn.query.bind(db._lbugConn);
    db._lbugConn.query = statement => { if (statement === 'COMMIT') throw new Error('commit failed'); return query(statement); };
    assert.throws(() => db.deleteTagDefinitionById(parent), /commit failed/);
    assert.equal(db.data, before);
    db._lbugConn.query = query;
    counts.projections = 0;
    db.deleteTagDefinitionById(parent);
    assert.equal(counts.projections, 1);
  } finally { fixtureState.close(); }
});

test('Ladybug live reads see committed changes without forcing a disk checkpoint', async () => {
  const fixtureState = await fixture('ladybug');
  try {
    let flushes = 0;
    fixtureState.db._flushLadybug = async () => { flushes++; };
    const hits = await fixtureState.db.searchEntriesLive(null, 'untagged');
    assert.ok(Array.isArray(hits));
    assert.equal(flushes, 0);
  } finally { fixtureState.close(); }
});

test('Ladybug staged shared relations materialize and disappear across matching families', async () => {
  const fixtureState = await fixture('ladybug');
  const { db } = fixtureState;
  try {
    db.configureFamilyRelations({ sharedTagRelationLabels: ['family'] });
    const first = db.upsertTagDefinition('Family source', { forceNewInstance: true }).id;
    const second = db.upsertTagDefinition('Family source', { forceNewInstance: true }).id;
    const target = db.upsertTagDefinition('Family target', { forceNewInstance: true }).id;
    db.runGraphEditBatch('Add family relation', staged => staged.addTagParent(first, target, { relationType: 'family', properties: { keep: 1 } }));
    assert.ok(db.data.tag_parents.some(row => row.parent_id === first && row.child_id === target));
    assert.ok(db.data.tag_parents.some(row => row.parent_id === second && row.child_id === target));
    db.runGraphEditBatch('Update family relation', staged => staged.updateTagParentRecord(first, target, { properties: { changed: 2 } }));
    assert.ok(db.data.tag_parents.filter(row => row.child_id === target).every(row => row.properties.changed === 2 && row.properties.keep === undefined));
    db.runGraphEditBatch('Remove family relation', staged => staged.removeTagParent(first, target));
    assert.ok(!db.data.tag_parents.some(row => row.child_id === target));
    db.runGraphEditBatch('Add then edit a materialized sibling', staged => {
      staged.addTagParent(first, target, { relationType: 'family', properties: { first: 1 } });
      assert.ok(staged.data.tag_parents.some(row => row.parent_id === second && row.child_id === target));
      assert.equal(staged.updateTagParentRecord(second, target, { properties: { second: 2 } }), true);
      assert.ok(staged.data.tag_parents.filter(row => row.child_id === target).every(row => row.properties.second === 2));
      return true;
    });
    assert.ok(db.data.tag_parents.filter(row => row.child_id === target).every(row => row.properties.second === 2));
    const commits = fixtureState.counts.commits;
    db.runGraphEditBatch('Add then remove a materialized sibling', staged => {
      staged.addTagParent(first, target, { relationType: 'family' });
      return staged.removeTagParent(second, target);
    });
    assert.equal(fixtureState.counts.commits, commits + 1);
    assert.ok(!db.data.tag_parents.some(row => row.child_id === target));
  } finally { fixtureState.close(); }
});

test('Ladybug close retains the live connection after a failed flush', async () => {
  const f = await fixture('ladybug'), { db, parent } = f;
  try {
    const connection = db._lbugConn;
    const flush = db._flushLadybug;
    db._flushLadybug = async () => { throw new Error('disk unavailable'); };
    await assert.rejects(db.close(), /disk unavailable/);
    assert.equal(db._lbugConn, connection);
    assert.equal(db._closed, false);
    db._flushLadybug = flush;
    assert.equal(db.updateTagProperties(parent, { stillWritable: true }), true);
    await db._flushLadybug();
  } finally { f.close(); }
});

test('Ladybug last-use cleanup updates the actual settings handler without a second transaction', async () => {
  const f = await fixture('ladybug'), { db, plugin, parent, counts } = f;
  try {
    plugin.sharedTagRelationLabels = ['contains'];
    plugin.getFamilyRelationPolicy = () => ({ sharedTagRelationLabels: plugin.sharedTagRelationLabels });
    plugin.getGlobalRelations = () => getGlobalRelations(db.data);
    plugin.handleUnusedRelationTypesRemoved = methodFromSource('src/main.js', 'handleUnusedRelationTypesRemoved', {
      require: createRequire(path.resolve(__dirname, '../src/main.js')), window: { dispatchEvent() {} }, CustomEvent: class {}, import_obsidian: { Notice: class {} }
    });
    db.configureFamilyRelations(plugin.getFamilyRelationPolicy());
    db.runGraphEditBatch('Last-use fixture', staged => {
      const child = staged.upsertTagDefinition('Last-use child').id;
      const state = clone(staged.getFullGraphState());
      state.edges.push({ id: randomUUID(), source_id: parent, target_id: child, relation_type: 'contains', properties: {} });
      staged.setFullGraphState(state); return true;
    });
    counts.commits = counts.projections = 0;
    plugin.graphClipboardHistory.undo.length = 0;
    db.deleteTagDefinitionById(parent);
    await plugin._graphHistorySettingsSave;
    assert.equal(counts.commits, 1);
    assert.equal(counts.projections, 1);
    assert.deepEqual(plugin.sharedTagRelationLabels, []);
    assert.deepEqual(db._familyRelationPolicy.sharedTagRelationLabels, []);
    assert.equal(plugin.graphClipboardHistory.undo.length, 1);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.deepEqual(plugin.sharedTagRelationLabels, ['contains']);
    assert.ok(db.data.tags.some(tag => tag.id === parent));
  } finally { f.close(); }
});

test('Ladybug serializes IndexedDB saves, drains edits during a save, and retries failures explicitly', async () => {
  const f = await fixture('ladybug'), { db, plugin, parent } = f;
  const callbacks = [], errors = [];
  let active = 0, attempts = 0, checkpoints = 0;
  try {
    db._lbugFs = { syncfs(populate, callback) {
      assert.equal(populate, false);
      assert.equal(active++, 0, 'IndexedDB synchronization overlapped');
      attempts++;
      callbacks.push(error => { active--; callback(error); });
    } };
    db._idbfsMountPath = '/isolated-test-mount';
    plugin.showInstanceLinkNotice = message => errors.push(message);
    const query = db._lbugConn.query.bind(db._lbugConn);
    db._lbugConn.query = statement => { if (statement === 'CHECKPOINT') checkpoints++; return query(statement); };
    db.updateTagProperties(parent, { first: true });
    db.updateTagProperties(parent, { second: true });
    assert.equal(checkpoints, 0);
    db._deferredCheckpoint.flush();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checkpoints, 1);
    assert.equal(attempts, 1);
    db.updateTagProperties(parent, { duringSave: true });
    const drained = db._flushLadybug();
    assert.equal(checkpoints, 2);
    callbacks.shift()(null);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    callbacks.shift()(null);
    await drained;
    assert.equal(db._needsFsSync, false);
    assert.equal(db._deferredCheckpoint.dirty, false);
    db.updateTagProperties(parent, { failedSave: true });
    const failure = assert.rejects(db._flushLadybug(), /IndexedDB unavailable/);
    await new Promise(resolve => setImmediate(resolve));
    callbacks.shift()(new Error('IndexedDB unavailable'));
    await failure;
    assert.equal(db._needsFsSync, true);
    assert.equal(errors.length, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(callbacks.length, 0, 'Failed sync must not poll');
    const retry = db._flushLadybug();
    await new Promise(resolve => setImmediate(resolve));
    callbacks.shift()(null);
    await retry;
    assert.equal(db._needsFsSync, false);
    assert.equal(db._fsSyncError, null);
  } finally { db._deferredCheckpoint?.cancel(); f.close(); }
});

function checkpointHarness(withFrames = true) {
  let connection = {}, time = 0, nextId = 0, attempts = 0, fail = false;
  const timers = new Map(), frames = new Map(), errors = [];
  const sandbox = { module: { exports: {} }, setTimeout(callback, delay) { const id = nextId++; timers.set(id, { callback, time: time + delay }); return id; }, clearTimeout: id => timers.delete(id) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/domain/services/deferred-db-checkpoint.js'), 'utf8'), sandbox);
  const frameWindow = withFrames ? { requestAnimationFrame(callback) { const id = nextId++; frames.set(id, callback); return id; }, cancelAnimationFrame: id => frames.delete(id) } : null;
  const checkpoint = new sandbox.module.exports.DeferredDbCheckpoint({ getConnection: () => connection, frameWindow,
    checkpoint(target) { assert.equal(target, connection); attempts++; if (fail) throw new Error('disk failure'); }, onError: error => errors.push(error) });
  return { checkpoint, timers, frames, errors, attempts: () => attempts, fail: value => { fail = value; }, replace: () => { connection = {}; },
    frame() { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(); },
    advance(milliseconds) { time += milliseconds; for (const [id, timer] of [...timers]) if (timer.time <= time) { timers.delete(id); timer.callback(); } } };
}

test('checkpoints coalesce after a frame and never continue polling', () => {
  const harness = checkpointHarness();
  for (let index = 0; index < 20; index++) harness.checkpoint.request();
  assert.equal(harness.attempts(), 0);
  assert.equal(harness.frames.size, 1);
  harness.frame();
  assert.equal(harness.attempts(), 0);
  harness.advance(0);
  assert.equal(harness.attempts(), 1);
  assert.equal(harness.checkpoint.dirty, false);
  assert.equal(harness.timers.size, 0);
  harness.advance(10000);
  assert.equal(harness.attempts(), 1);
});

test('hidden fallback and explicit lifecycle flush drain pending checkpoints', () => {
  const harness = checkpointHarness(false);
  harness.checkpoint.request();
  harness.advance(249);
  assert.equal(harness.attempts(), 0);
  harness.advance(1);
  assert.equal(harness.attempts(), 1);
  harness.checkpoint.request();
  harness.checkpoint.flush();
  assert.equal(harness.attempts(), 2);
  assert.equal(harness.timers.size, 0);
});

test('failed checkpoints remain dirty, retry explicitly, and never save a replaced connection', () => {
  const harness = checkpointHarness();
  harness.fail(true);
  harness.checkpoint.request(); harness.frame(); harness.advance(0);
  assert.equal(harness.checkpoint.dirty, true);
  assert.equal(harness.errors.length, 1);
  assert.equal(harness.timers.size, 0);
  harness.fail(false); harness.checkpoint.flush();
  assert.equal(harness.checkpoint.dirty, false);
  harness.checkpoint.request(); harness.replace(); harness.advance(250);
  assert.equal(harness.attempts(), 2);
  assert.throws(() => harness.checkpoint.flush(), /replaced/);
});
