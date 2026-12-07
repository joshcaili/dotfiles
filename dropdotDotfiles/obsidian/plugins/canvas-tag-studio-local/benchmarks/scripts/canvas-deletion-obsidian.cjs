// Real native Canvas + in-memory LadybugDB. No fixture files or live database writes.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const root = path.resolve(__dirname, '../..');

exports.run = async function(app, helperPath) {
  const helpers = new Module(helperPath, module);
  helpers.filename = helperPath; helpers.paths = Module._nodeModulePaths(root);
  const load = helpers.require.bind(helpers);
  helpers.require = name => name === 'obsidian' ? { Notice: class {}, Modal: class {} } : load(name);
  helpers._compile(fs.readFileSync(helperPath, 'utf8'), helperPath);
  const { registerNativeEntryClipboard, history } = helpers.exports;
  const live = app.plugins.plugins['canvas-filter'], liveDb = live.db, projection = liveDb.data;
  const settings = fs.readFileSync(path.join(root, 'data.json'), 'utf8');
  const runtime = require(path.join(root, 'vendor/ladybug-idbfs-sync.cjs')); await runtime.init();
  const ladybug = require(path.join(root, 'tagstudio-ladybugdb.js'));
  const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
  const connection = new runtime.Connection(database, 1);
  const type = `canvas-deletion-validation-${randomUUID()}`, canvasPath = `${type}.canvas`;
  const prior = app.workspace.activeLeaf, cleanups = [];
  let leaf, registered = false, db;
  const clone = value => JSON.parse(JSON.stringify(value));
  const snapshot = data => {
    const next = clone(data); delete next._metaProperties?.__tagstudio_full_graph; return next;
  };
  try {
    await ladybug.ensureSchema(connection); await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    const cards = ['a', 'b', 'keep'].map((id, index) => ({ id, type: 'text', text: id, x: index * 300, y: 0, width: 200, height: 120 }));
    const initial = { nodes: cards, edges: [{ id: 'edge', fromNode: 'a', toNode: 'keep', fromSide: 'right', toSide: 'left' }] };
    const fixtureApp = Object.create(app), fixtureVault = Object.create(app.vault);
    fixtureVault.read = fixtureVault.cachedRead = async file => {
      assert.equal(file.path, canvasPath); return JSON.stringify(initial);
    };
    fixtureApp.vault = fixtureVault;
    fixtureApp.workspace = {
      get activeLeaf() { return leaf; }, getLeavesOfType: requested => requested === 'canvas' && leaf ? [leaf] : [],
      on: () => ({}), onLayoutReady: callback => callback()
    };
    const factory = app.viewRegistry.viewByType.canvas;
    app.viewRegistry.registerView(type, current => {
      const view = factory(current);
      view.app = fixtureApp;
      view.getViewType = () => type;
      view.getDisplayText = () => 'Canvas deletion validation';
      // FileView normally replaces a file-less view with an empty leaf. This
      // fixture loads its virtual file explicitly after the native view opens.
      view.setState = async () => {};
      view.requestSave = () => {};
      view.save = async () => {};
      return view;
    });
    registered = true;
    leaf = app.workspace.getLeaf('tab');
    await leaf.setViewState({ type, active: false, state: {} });
    const view = leaf.view;
    view.file = { path: canvasPath, extension: 'canvas', name: canvasPath };
    await view.onLoadFile(view.file);
    const canvas = view.canvas;
    canvas.importData(initial, true);
    canvas.requestPushHistory?.cancel?.();
    canvas.pushHistory(clone(canvas.getData()));
    db = new liveDb.constructor(fixtureApp, type);
    db._lbugDb = database; db._lbugConn = connection; db._refreshProjectionSync();
    db.configureFamilyRelations({ sharedTagRelationLabels: [] });
    const plugin = { app: fixtureApp, db, subtreeCutPasteRenderers: new Set(),
      register: callback => cleanups.push(callback), registerEvent() {}, registerDomEvent() {},
      saveSettings: async () => {}, refreshSidebarViews() {}, refreshFullGraphPages() {}, scheduleGalleryRefresh() {}
    };
    db.plugin = plugin; history.installGraphHistory(plugin);
    db.runGraphEditBatch('Seed Canvas deletion fixture', staged => {
      const entries = cards.map(card => staged.ensureEntryForNode(canvasPath, card));
      const parent = staged.upsertTagDefinition('Delete fixture parent', { forceNewInstance: true }).id;
      const child = staged.upsertTagDefinition('Delete fixture child', { forceNewInstance: true }).id;
      for (const entry of entries.slice(0, 2)) staged.addTagToEntryById(entry, parent);
      staged.addTagParent(parent, child, { relationType: 'contains', exactEndpoints: true });
      staged.upsertField(entries[0], 'Status', 'restore exactly');
      return true;
    });
    history.historyFor(plugin).undo.length = 0;
    registerNativeEntryClipboard(plugin, {});
    const before = snapshot(db.data), nativeBefore = clone(canvas.getData());
    const select = () => {
      canvas.deselectAll();
      canvas.select(canvas.nodes.get('a')); canvas.select(canvas.nodes.get('b'));
    };
    select(); canvas.deleteSelection();
    await Promise.resolve();
    assert.equal(canvas.nodes.size, 1); assert.equal(db.data.entries.length, 1); assert.equal(db.data.tags.length, 0);
    assert.equal(history.historyFor(plugin).undo.length, 1);
    const after = snapshot(db.data), nativeAfter = clone(canvas.getData());
    for (let index = 0; index < 3; index++) {
      assert.equal(await canvas.undo(), true);
      assert.deepEqual(snapshot(db.data), before); assert.deepEqual(canvas.getData(), nativeBefore);
      assert.equal(await canvas.redo(), true);
      assert.deepEqual(snapshot(db.data), after); assert.deepEqual(canvas.getData(), nativeAfter);
    }
    assert.equal(await canvas.undo(), true);
    const query = connection.query;
    connection.query = function(statement, ...args) {
      if (statement === 'COMMIT') throw new Error('Injected native Canvas fixture commit failure');
      return query.call(this, statement, ...args);
    };
    try {
      select(); canvas.deleteSelection(); await Promise.resolve();
      assert.deepEqual(snapshot(db.data), before); assert.deepEqual(canvas.getData(), nativeBefore);
    } finally { connection.query = query; }
    await view.onUnloadFile(view.file); await Promise.resolve();
    assert.deepEqual(snapshot(db.data), before, 'Closing the native view must preserve all attachments');
    assert.equal(live.db, liveDb); assert.equal(liveDb.data, projection);
    assert.equal(fs.readFileSync(path.join(root, 'data.json'), 'utf8'), settings);
    return { nativeCanvas: true, backend: 'LadybugDB in memory', multiCardDeletion: true,
      undoRedoCycles: 3, commitFailureRollback: true, tabClosePreservesAttachments: true, liveDatabaseUnchanged: true };
  } finally {
    cleanups.reverse().forEach(callback => callback());
    if (db) { db._closed = true; clearTimeout(db._instanceLinkRefreshTimer); }
    if (leaf) { leaf.view.file = null; leaf.detach(); }
    if (registered) app.viewRegistry.unregisterView(type);
    if (prior) app.workspace.setActiveLeaf(prior, { focus: false });
    connection.close(); database.close();
  }
};

if (require.main === module) (async () => {
  const helperPath = '/private/tmp/canvas-deletion-live-helpers.cjs';
  require('esbuild').buildSync({ stdin: { contents: `module.exports = {
    registerNativeEntryClipboard: require('../../src/plugin/native-entry-clipboard.js').registerNativeEntryClipboard,
    history: require('../../src/domain/services/graph/graph-history-service.js')
  };`, resolveDir: __dirname }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: helperPath });
  const code = `(()=>{delete require('node:module')._cache[${JSON.stringify(__filename)}];return require(${JSON.stringify(__filename)}).run(app, ${JSON.stringify(helperPath)}).then(result => JSON.stringify(result));})()`;
  const { stdout } = await promisify(execFile)('/opt/homebrew/bin/obsidian', ['vault=SharedVault', 'eval', `code=${code}`], { timeout: 60000 });
  process.stdout.write(stdout);
  if (!stdout.includes('"liveDatabaseUnchanged":true')) throw new Error('Native Canvas validation did not complete.');
})().catch(error => { console.error(error); process.exitCode = 1; });
