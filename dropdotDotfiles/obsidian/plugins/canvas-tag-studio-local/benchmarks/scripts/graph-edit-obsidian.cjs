// Runs a disposable, in-memory graph through the installed Obsidian GraphPage.
// No user database, vault file, or persisted plugin setting is changed.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const root = path.resolve(__dirname, '../..');

async function mountedPersistence(app, runtime, ladybug, DbClass, history) {
  const filesystem = runtime.getFS(), idbfs = filesystem.filesystems.IDBFS;
  const mountPath = `/canvas-edit-validation-${randomUUID()}`;
  filesystem.mkdir(mountPath);
  let mount = filesystem.mount(idbfs, {}, mountPath).mount;
  let database, connection, db;
  const counts = { checkpoints: 0, indexedDbSaves: 0 };
  // Scope synchronization to this fixture mount. In particular, populating
  // the fixture must never reload an active user mount from IndexedDB.
  const sync = populate => new Promise((resolve, reject) => idbfs.syncfs(mount, populate, error => error ? reject(error) : resolve()));
  try {
    database = new runtime.Database(`${mountPath}/graph.lbug`, 64 * 1024 * 1024, 1);
    connection = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(connection); await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    db = new DbClass(app, 'isolated-persistence-validation');
    db._lbugDb = database; db._lbugConn = connection; db._refreshProjectionSync();
    db._idbfsMountPath = mountPath;
    db._lbugFs = { unmount: () => { filesystem.unmount(mountPath); mount = null; }, syncfs(populate, callback) {
      counts.indexedDbSaves++; idbfs.syncfs(mount, populate, callback);
    } };
    const plugin = { db, saveSettings: async () => {}, subtreeCutPasteRenderers: new Set() };
    db.plugin = plugin; history.installGraphHistory(plugin);
    const query = connection.query.bind(connection);
    connection.query = statement => { if (statement === 'CHECKPOINT') counts.checkpoints++; return query(statement); };
    const started = performance.now();
    db.runGraphEditBatch('Mounted create fixture', staged => {
      for (let index = 0; index < 10; index++) staged.upsertTagDefinition(`Persisted fixture ${index}`);
      return true;
    });
    assert.equal(counts.checkpoints, 0, 'Checkpoint blocked the gesture');
    assert.equal(counts.indexedDbSaves, 0, 'IndexedDB synchronization blocked the gesture');
    for (let index = 0; index < 10; index++) db.updateTagProperties(db.data.tags[0].id, { revision: index });
    assert.equal(counts.checkpoints, 0, 'Pending edits did not coalesce');
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    await db._flushLadybug();
    assert.equal(counts.checkpoints, 1);
    assert.equal(counts.indexedDbSaves, 1);
    assert.equal(db._deferredCheckpoint.dirty, false);
    const ids = db.data.tags.map(tag => tag.id).sort();
    await db.close(); db = connection = database = null;
    mount = filesystem.mount(idbfs, {}, mountPath).mount;
    await sync(true);
    database = new runtime.Database(`${mountPath}/graph.lbug`, 64 * 1024 * 1024, 1);
    connection = new runtime.Connection(database, 1);
    const restored = await ladybug.loadCompatData(connection);
    assert.deepEqual(restored.tags.map(tag => tag.id).sort(), ids);
    assert.ok(restored.tags.some(tag => tag.properties?.revision === 9));
    return { ...counts, checkpointAfterFrame: true, reopenedFromIndexedDb: true, elapsedMs: +(performance.now() - started).toFixed(3) };
  } finally {
    db?._deferredCheckpoint?.cancel();
    connection?.close(); database?.close();
    if (mount) filesystem.unmount(mountPath);
    idbfs.dbs[mountPath]?.close(); delete idbfs.dbs[mountPath];
    await new Promise((resolve, reject) => {
      const request = idbfs.indexedDB().deleteDatabase(mountPath);
      request.onsuccess = resolve; request.onerror = () => reject(request.error);
    });
    filesystem.rmdir(mountPath);
  }
}

exports.run = async function(app, helperPath) {
  const Module = require('node:module');
  const helperModule = new Module(helperPath, module);
  helperModule.filename = helperPath;
  helperModule.paths = Module._nodeModulePaths(root);
  const originalRequire = helperModule.require.bind(helperModule);
  helperModule.require = name => name === 'obsidian' ? { Notice: class {}, Modal: class {}, SuggestModal: class {}, FuzzySuggestModal: class {} } : originalRequire(name);
  helperModule._compile(fs.readFileSync(helperPath, 'utf8'), helperPath);
  const { history, clipboard, preparation, insertion, GraphEditingSession } = helperModule.exports;
  const live = app.plugins.plugins['canvas-filter'];
  assert.equal(document.querySelectorAll('.canvas-emacs-editor').length, 0);
  assert.equal(document.hidden, false, 'Bring Obsidian forward for the repaint measurements');
  const originalProjection = live.db.data, originalDb = live.db;
  const originalSettings = fs.readFileSync(path.join(root, 'data.json'), 'utf8');
  const runtime = require(path.join(root, 'vendor/ladybug-idbfs-sync.cjs'));
  await runtime.init();
  const ladybug = require(path.join(root, 'tagstudio-ladybugdb.js'));
  const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
  const connection = new runtime.Connection(database, 1);
  let leaf, view, registered = false;
  const cleanup = [], prior = app.workspace.activeLeaf;
  const type = `tagstudio-edit-validation-${randomUUID()}`;
  const result = { environment: 'Installed Obsidian GraphPage, real Ladybug WASM in memory; no disk mount', records: 500, actions: [] };
  try {
    const data = ladybug.defaultCompatData();
    data.tags = Array.from({ length: result.records }, (_, index) => ({ id: randomUUID(), name: `Validation tag ${index}` }));
    data.full_graph.migrated_legacy_edges = true;
    await ladybug.ensureSchema(connection); await ladybug.saveCompatData(connection, data);
    const db = new live.db.constructor(app, 'isolated-graph-validation');
    db._lbugDb = database; db._lbugConn = connection; db._refreshProjectionSync();
    db.configureFamilyRelations({ sharedTagRelationLabels: [] });
    const plugin = Object.create(live);
    // Installed authoring wrappers capture their owner. Use the unwrapped
    // prototype methods so fixture commands own only the fixture history.
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(live))) {
      if (name !== 'constructor' && typeof Object.getPrototypeOf(live)[name] === 'function') plugin[name] = Object.getPrototypeOf(live)[name];
    }
    Object.assign(plugin, { db, subtreeCutPasteRenderers: new Set(), sharedTagRelationLabels: [], tagPresets: [], savedAddTagCommands: [],
      fullGraphHiddenNodeLabels: [], fullGraphHiddenEdgeRelations: [], fullGraphUseNodeImages: false,
      saveSettings: async () => {}, getFamilyRelationPolicy: () => ({ sharedTagRelationLabels: [] }),
      refreshFullGraphPages: () => view?.refresh(), refreshSidebarViews() {}, scheduleGalleryRefresh() {}, syncSavedAddTagCommands() {},
      handleUnusedRelationTypesRemoved: async () => {}, removeTagGraphStandaloneNode() {},
      register: callback => cleanup.push(callback), registerDomEvent(target, name, callback, options) {
        target.addEventListener(name, callback, options); cleanup.push(() => target.removeEventListener(name, callback, options));
      }
    });
    db.plugin = plugin; history.installGraphHistory(plugin);
    const factory = app.viewRegistry.viewByType['tagstudio-full-graph'];
    app.viewRegistry.registerView(type, currentLeaf => {
      const current = factory(currentLeaf);
      current.plugin = plugin;
      current.session = new GraphEditingSession({ getRenderer: () => current.renderer,
        finalizeNodes: records => preparation.runPreparedGraphEdit(db, 'Finalize fixture nodes', staged => {
          for (const record of records) staged.deleteTagDefinitionById(String(record.rawId || record.id).replace(/^tag:/, ''));
          return true;
        }) });
      current.getViewType = () => type; current.getDisplayText = () => 'Graph edit validation';
      return current;
    });
    registered = true;
    leaf = app.workspace.getLeaf('tab');
    await leaf.setViewState({ type, active: true, state: {} }); app.workspace.setActiveLeaf(leaf, { focus: true }); view = leaf.view;
    for (let index = 0; index < 100 && !view.renderer; index++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(view.renderer?.canvas.isConnected, 'The fixture graph did not mount');
    const renderer = view.renderer;
    const counts = { commits: 0, projectionReads: 0, rebuilds: 0 };
    const query = connection.query.bind(connection), initData = renderer.initData.bind(renderer);
    connection.query = statement => {
      if (statement === 'COMMIT') counts.commits++;
      if (statement.includes('RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand')) counts.projectionReads++;
      return query(statement);
    };
    renderer.initData = () => { counts.rebuilds++; return initData(); };
    const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    const measure = async (name, callback, expectedCommits = 1) => {
      for (const key of Object.keys(counts)) counts[key] = 0;
      const actionsBefore = history.historyFor(plugin).undo.length;
      const started = performance.now();
      assert.notEqual(await callback(), false, name);
      const gestureMs = performance.now() - started;
      await afterPaint();
      const entry = { operation: name, gestureMs: +gestureMs.toFixed(3), afterPaintMs: +(performance.now() - started).toFixed(3),
        ...counts, historyActions: history.historyFor(plugin).undo.length - actionsBefore };
      assert.equal(entry.commits, expectedCommits, `${name}: commits`);
      assert.equal(entry.projectionReads, expectedCommits, `${name}: projection reads`);
      assert.equal(entry.rebuilds, expectedCommits, `${name}: graph rebuilds`);
      if (expectedCommits) assert.equal(entry.historyActions, 1, `${name}: history actions`);
      result.actions.push(entry);
    };
    const parent = data.tags[0].id;
    let child;
    await measure('single create', () => view.createFullGraphNode('Tag', 'Validation single'));
    await measure('create and connect', () => { child = view.createFullGraphNodeAndEdge({ rawId: parent }, 'Tag', 'Validation connected', 'contains'); return child; });
    const edge = db.data.full_graph.edges.find(row => row.target_id === child.rawId);
    const reference = insertion.captureInsertionEdge(db.data, { id: edge.id, storageKind: 'full_graph', edgeKind: 'global',
      source: { id: `tag:${parent}`, rawId: parent, entityType: 'tag' }, target: child, relationType: 'contains' });
    await measure('midpoint insertion', () => {
      const outcome = db.insertTagBetweenEdge({ edgeReference: reference, selection: { tagName: 'Validation midpoint', forceNewInstance: true }, visibleTagIds: [parent, child.rawId] });
      assert.equal(outcome.ok, true); view.refresh(); return true;
    });
    const ids = db.data.tags.slice(10, 30).map(tag => tag.id);
    await measure('remove 20', () => { db.runGraphEditBatch('Remove fixture selection', staged => { for (const id of ids) staged.deleteTagDefinitionById(id); return true; }); view.refresh(); return true; });
    await measure('subtree removal', () => view.deleteFullGraphNode(child.id));
    renderer.selectedNodeIds = new Set([`tag:${parent}`]); renderer.selectedNode = renderer.nodes.find(node => node.rawId === parent);
    assert.equal(clipboard.copySubtree(plugin, renderer), true);
    renderer.selectedNodeIds = new Set(); renderer.selectedNode = null;
    await measure('clipboard paste', () => clipboard.pasteSubtree(plugin, renderer));
    await measure('bulk add to 20 targets', async () => {
      const outcome = await plugin.applyGlobalTagAddSelectionToTargets({ tagName: 'Validation bulk', forceNewInstance: true, edgeLabel: 'contains' },
        db.data.tags.slice(40, 60).map(tag => ({ targetKind: 'graph-node', entityType: 'tag', rawId: tag.id })));
      assert.equal(outcome.ok, true); view.refresh(); return true;
    });
    await measure('unchanged gesture', () => { db.runGraphEditBatch('Unchanged fixture', () => true); return true; }, 0);
    const snapshot = JSON.stringify(db.data);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.equal(await history.replayGraphHistory(plugin, true), true);
    assert.equal(JSON.stringify(db.data), snapshot, 'Live undo/redo changed identity or metadata');
    result.persistence = await mountedPersistence(app, runtime, ladybug, live.db.constructor, history);
    assert.equal(live.db, originalDb); assert.equal(live.db.data, originalProjection);
    assert.equal(fs.readFileSync(path.join(root, 'data.json'), 'utf8'), originalSettings);
    result.userDatabaseUntouched = true;
    return result;
  } finally {
    view?.session.restoreDetachedNodes([]);
    if (view) for (const record of view.session.getDetachedNodes()) view.session.forgetDetachedNode(record.id);
    leaf?.detach();
    for (const callback of cleanup.reverse()) callback();
    if (registered) app.viewRegistry.unregisterView(type);
    if (prior) app.workspace.setActiveLeaf(prior, { focus: true });
    connection.close(); database.close();
  }
};

if (require.main === module) (async () => {
  const helperPath = '/private/tmp/canvas-graph-edit-live-helpers.cjs';
  require('esbuild').buildSync({ stdin: { contents: `module.exports = {
    history: require('../../src/domain/services/graph/graph-history-service.js'),
    clipboard: require('../../src/domain/services/graph/graph-cut-paste.js'),
    preparation: require('../../src/domain/services/graph/graph-edit-preparation.js'),
    insertion: require('../../src/domain/services/graph/graph-edge-insertion.js'),
    GraphEditingSession: require('../../src/domain/services/graph/graph-editing-session.js').GraphEditingSession
  };`, resolveDir: __dirname }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: helperPath });
  const code = `(()=>{delete require('node:module')._cache[${JSON.stringify(__filename)}];return require(${JSON.stringify(__filename)}).run(app, ${JSON.stringify(helperPath)}).then(result => JSON.stringify(result));})()`;
  const { stdout } = await promisify(execFile)('/opt/homebrew/bin/obsidian', ['vault=SharedVault', 'eval', `code=${code}`], { timeout: 60000 });
  const match = stdout.match(/=> (\{.*\})/s);
  if (!match) throw new Error(stdout);
  const result = JSON.parse(match[1]);
  fs.writeFileSync(path.join(root, 'benchmarks/results/2026-10-14/2026-10-14-graph-edit-obsidian.json'), JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
