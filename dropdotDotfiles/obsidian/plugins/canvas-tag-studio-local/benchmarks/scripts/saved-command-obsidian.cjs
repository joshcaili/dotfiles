// Uses installed view factories and a disposable Ladybug connection. No vault
// files, user graph records, or saved settings are written by the fixture.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '../..');

exports.run = async function(app) {
  const live = app.plugins.plugins['canvas-filter'], userDb = live.db, projection = userDb.data;
  const settings = fs.readFileSync(path.join(root, 'data.json'), 'utf8');
  assert.equal(document.querySelectorAll('.canvas-emacs-editor').length, 0);
  assert.ok(!document.hidden);
  const history = require(path.join(root, 'src/domain/services/graph/graph-history-service.js'));
  const runtime = require(path.join(root, 'vendor/ladybug-idbfs-sync.cjs')); await runtime.init();
  const ladybug = require(path.join(root, 'tagstudio-ladybugdb.js'));
  const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1), connection = new runtime.Connection(database, 1);
  const prior = app.workspace.activeLeaf, cleanups = [], registrations = [], leaves = [], results = [];
  const file = { path: `saved-command-validation-${randomUUID()}.canvas`, extension: 'canvas' };
  const node = { id: 'fixture', type: 'text', text: 'Saved command validation', x: 0, y: 0, width: 240, height: 120 };
  const context = { file, data: { nodes: [node], edges: [] }, nodeIndex: new Map([[node.id, node]]), canvas: {} };
  const fixtureApp = Object.create(app), vault = Object.create(app.vault);
  vault.getAbstractFileByPath = requested => requested === file.path ? file : null;
  vault.getFiles = () => [];
  vault.create = vault.createFolder = vault.createBinary = vault.modify = vault.delete = () => { throw new Error('fixture attempted filesystem write'); };
  fixtureApp.vault = vault;
  let db, plugin, views = [];
  try {
    await ladybug.ensureSchema(connection);
    // Use the current saved graph size so command timing includes realistic
    // projection/history work, while all changes stay in the in-memory copy.
    await ladybug.saveCompatData(connection, projection);
    db = new userDb.constructor(fixtureApp, 'saved-command-validation', 'isolated');
    db._lbugDb = database; db._lbugConn = connection; db._refreshProjectionSync();
    db.configureFamilyRelations({ sharedTagRelationLabels: [] });
    const entry = db.ensureEntryForNode(file.path, node);
    plugin = Object.create(live);
    for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(live))) {
      if (key !== 'constructor' && typeof Object.getPrototypeOf(live)[key] === 'function') plugin[key] = Object.getPrototypeOf(live)[key];
    }
    const counts = { commits: 0, projectionReads: 0, refreshRequests: 0, mounts: 0 };
    const timings = { queries: 0, prepareAndApply: 0, applyPatch: 0, mutation: 0, widgetRefresh: 0 };
    const timeMethod = (owner, key, category) => {
      const original = owner[key]; owner[key] = function(...args) { const start = performance.now();
        try { return original.apply(this, args); } finally { timings[category] += performance.now() - start; }
      };
    };
    const query = connection.query.bind(connection);
    connection.query = statement => {
      if (statement === 'COMMIT') counts.commits++;
      if (statement.includes('RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand')) counts.projectionReads++;
      const start = performance.now();
      try { return query(statement); } finally { timings.queries += performance.now() - start; }
    };
    Object.assign(plugin, { app: fixtureApp, db, graphClipboardHistory: null, subtreeCutPasteRenderers: new Set(), _tagStudioUnloading: false,
      sidebarTarget: null, sidebarTargetActive: false, sidebarTargetSelectionSignature: '', hierarchyWidgetEditorView: null,
      sidebarWidgetOrder: ['node-preview', 'hierarchy-graph', 'graph-properties'], houseSidebarWidgetOrder: ['node-preview', 'house-graph', 'graph-properties'],
      sidebarWidgetSizes: {}, sidebarWidgetCollapsed: {}, sidebarTagGraphMode: 'is_a', sidebarTagGraphShowEntryNode: true,
      graphSurfaceContentFilters: {}, houseCardSidebarMode: 'entry', housePath: '', iconsPath: '',
      sharedTagRelationLabels: [], tagPresets: [], savedAddTagCommands: [{ id: 'fixture', tagName: 'Saved command live fixture', forceNewInstance: true, edgeLabel: 'contains' }],
      savedAddRelationCommands: [{ id: 'fixture', edgeLabel: 'contains' }], ignoredPaths: [], ignoredTags: [],
      getFamilyRelationPolicy: () => ({ sharedTagRelationLabels: [] }),
      getActiveCanvasContext: () => context, getSelectedNodeIds: () => [node.id], getSidebarPdfTagPath: () => null,
      getGlobalTagAddTargets: () => [{ canvasPath: file.path, nodeId: node.id }],
      saveSettings: async () => {}, handleUnusedRelationTypesRemoved: async () => {}, showInstanceLinkNotice() {},
      syncSavedAddTagCommands() {}, syncSavedAddRelationCommands() {}, scheduleGalleryRefresh() {}, scheduleTagGraphStandaloneCleanup() {},
      observeSidebarView() {}, canRenderSidebarView: () => true, sidebarUpdates: null,
      refreshSidebarViews() {
        counts.refreshRequests++;
        for (const view of views) { view._sidebarDataRevision = (view._sidebarDataRevision || 0) + 1; view.renderFromPluginState(); }
      }, refreshFullGraphPages() {},
      register: callback => cleanups.push(callback), registerDomEvent(target, name, callback, options) {
        target.addEventListener(name, callback, options); cleanups.push(() => target.removeEventListener(name, callback, options));
      }
    });
    db.plugin = plugin; history.installGraphHistory(plugin); history.historyFor(plugin);
    timeMethod(db, 'applyGraphHistoryPatch', 'applyPatch');
    timeMethod(db, '_runDbMutationSync', 'mutation');
    timeMethod(plugin, 'applyGlobalTagAddSelectionToTargets', 'prepareAndApply');
    for (const key of ['tagStudioRenderHierarchyGraphWidget', 'tagStudioRenderHouseHierarchyGraphWidget']) {
      const mount = plugin[key]; plugin[key] = function(...args) { counts.mounts++; return mount.apply(this, args); };
    }
    for (const type of ['tagstudio-canvas-sidebar', 'tagstudio-house-sidebar']) {
      const unique = `saved-command-validation-${randomUUID()}`, factory = app.viewRegistry.viewByType[type];
      app.viewRegistry.registerView(unique, leaf => {
        const view = factory(leaf); view.plugin = plugin; view.app = fixtureApp;
        view.getViewType = () => unique; view.getDisplayText = () => 'Saved command validation'; return view;
      });
      registrations.push(unique);
      const leaf = app.workspace.getLeaf('tab'); leaves.push(leaf);
      await leaf.setViewState({ type: unique, active: true }); app.workspace.setActiveLeaf(leaf, { focus: true });
      views.push(leaf.view);
    }
    // Both remain connected; the active House view is visible for paint timing.
    const settled = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    await settled();
    const originals = views.map(view => {
      const host = view._hierarchyWidgetHost || view._houseHierarchyWidgetHost;
      assert.ok(host?.renderer && host.rootEl.isConnected);
      timeMethod(host, 'refresh', 'widgetRefresh');
      return { view, root: view._widgetRootEl, preview: view.previewSectionRoot, host, renderer: host.renderer, canvas: host.renderer.canvas, session: host.session };
    });
    const verify = () => {
      for (const original of originals) {
        assert.ok(original.view._widgetRootEl === original.root, 'sidebar root replaced');
        assert.ok(original.view.previewSectionRoot === original.preview, 'preview replaced');
        assert.ok((original.view._hierarchyWidgetHost || original.view._houseHierarchyWidgetHost) === original.host, 'widget remounted');
        assert.ok(original.host.renderer === original.renderer && original.host.renderer.canvas === original.canvas, 'renderer replaced');
        assert.ok(original.host.session === original.session, 'editing session replaced');
        assert.ok(original.renderer.nodes.some(item => String(item.rawId || item.id) === String(entry)), 'entry root missing');
      }
    };
    const measure = async (action, operation) => {
      for (const key of Object.keys(counts)) counts[key] = 0;
      for (const key of Object.keys(timings)) timings[key] = 0;
      const start = performance.now(); const ok = await operation(); const blockingMs = performance.now() - start;
      assert.equal(ok, true); await settled(); verify();
      results.push({ action, blockingMilliseconds: +blockingMs.toFixed(2), throughNextPaintMilliseconds: +(performance.now() - start).toFixed(2), ...counts, timingMilliseconds: Object.fromEntries(Object.entries(timings).map(([key, value]) => [key, +value.toFixed(2)])) });
    };
    await measure('saved Add-Tag with both sidebars', () => plugin.runSavedAddTagCommand('fixture'));
    assert.equal(history.historyFor(plugin).undo.length, 1);
    assert.equal(results.at(-1).commits, 1); assert.equal(results.at(-1).projectionReads, 1); assert.equal(results.at(-1).mounts, 0);
    await measure('saved Add-Tag warm', () => plugin.runSavedAddTagCommand('fixture'));
    await measure('saved Add-Tag warm repeat', () => plugin.runSavedAddTagCommand('fixture'));
    await measure('undo', () => history.replayGraphHistory(plugin));
    await measure('redo', () => history.replayGraphHistory(plugin, true));
    for (const result of results) assert.equal(result.mounts, 0);
    const start = performance.now();
    assert.equal(plugin.runSavedAddRelationCommand('fixture'), true);
    // Close only the modal opened by the fixture, using its Obsidian close button.
    const container = document.querySelector('.modal-container:last-child');
    assert.ok(container, 'Saved relation did not open picker');
    const pickerMs = performance.now() - start;
    container.querySelector('.modal-close-button')?.click();
    const unchanged = db.data;
    plugin.refreshSidebarViews(); plugin.refreshSidebarViews(); verify();
    assert.ok(db.data === unchanged, 'unchanged sidebar refresh wrote the database');
    for (const original of originals) {
      original.view.renderFromPluginState(true);
      assert.ok(original.view._widgetRootEl !== original.root, 'forced refresh must rebuild widgets');
    }
    assert.ok(live.db === userDb && live.db.data === projection, 'user database changed');
    assert.equal(fs.readFileSync(path.join(root, 'data.json'), 'utf8'), settings);
    return { environment: 'Installed Obsidian, real Ladybug in-memory copy, both actual sidebar widgets', tags: projection.tags.length,
      entries: projection.entries.length, results, savedRelationPickerMilliseconds: +pickerMs.toFixed(2), widgetsPreserved: true, userDatabaseUntouched: true };
  } finally {
    for (const leaf of leaves) leaf.detach();
    for (const callback of cleanups.reverse()) callback();
    for (const type of registrations) app.viewRegistry.unregisterView(type);
    if (prior) app.workspace.setActiveLeaf(prior, { focus: true });
    if (db) { db._closed = true; clearTimeout(db._instanceLinkRefreshTimer); }
    connection.close(); database.close();
  }
};

if (require.main === module) (async () => {
  const { promisify } = require('node:util'), { execFile } = require('node:child_process');
  const code = `(()=>{delete require('node:module')._cache[${JSON.stringify(__filename)}];return require(${JSON.stringify(__filename)}).run(app).then(result=>JSON.stringify(result)).catch(error=>JSON.stringify({error:error.message,stack:error.stack}));})()`;
  const { stdout } = await promisify(execFile)('/opt/homebrew/bin/obsidian', ['vault=SharedVault', 'eval', `code=${code}`], { timeout: 60000 });
  const match = stdout.match(/=> (\{.*\})/s); if (!match) throw new Error(stdout);
  const result = JSON.parse(match[1]); if (result.error) throw new Error(`${result.error}\n${result.stack}`);
  fs.writeFileSync(path.join(root, 'benchmarks/results/2026-10-19/2026-10-19-saved-command-obsidian.json'), JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
