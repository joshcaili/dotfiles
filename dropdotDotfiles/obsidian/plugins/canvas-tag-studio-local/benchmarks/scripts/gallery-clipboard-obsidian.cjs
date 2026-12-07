// Disposable validation against the installed Gallery. The Canvas and database
// exist only in memory; no user file, database, or setting is changed.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const root = path.resolve(__dirname, '../..');

exports.run = async function(app, helperPath) {
  const helpers = new Module(helperPath, module);
  helpers.filename = helperPath; helpers.paths = Module._nodeModulePaths(root);
  const load = helpers.require.bind(helpers);
  helpers.require = name => name === 'obsidian' ? { Notice: class {} } : load(name);
  helpers._compile(fs.readFileSync(helperPath, 'utf8'), helperPath);
  const history = helpers.exports;
  const live = app.plugins.plugins['canvas-filter'], userDb = live.db, projection = userDb.data;
  const settings = fs.readFileSync(path.join(root, 'data.json'), 'utf8');
  assert.equal(document.querySelectorAll('.canvas-emacs-editor').length, 0);
  assert.equal(document.hidden, false);
  const prior = app.workspace.activeLeaf;
  const type = `tagstudio-gallery-clipboard-validation-${randomUUID()}`;
  const fixturePath = `gallery-clipboard-validation-${randomUUID()}.canvas`;
  const nodes = Array.from({ length: 300 }, (_, index) => ({ id: `card-${index}`, type: 'text',
    text: `Gallery clipboard fixture ${index}`, x: index * 300, y: 0, width: 250, height: 160 }));
  const canvas = { nodes, edges: [] };
  const file = { path: fixturePath, name: fixturePath, extension: 'canvas' };
  const fixtureApp = Object.create(app), vault = Object.create(app.vault);
  let reads = 0, rebuilds = 0, graphRefreshes = 0, sidebarRefreshes = 0, leaf, view, registered = false;
  Object.assign(vault, { getFiles: () => [file], getAbstractFileByPath: target => target === fixturePath ? file : null,
    async read(target) { assert.equal(target.path, fixturePath); reads++; return JSON.stringify(canvas); } });
  fixtureApp.vault = vault;
  const runtime = require(path.join(root, 'vendor/ladybug-idbfs-sync.cjs')); await runtime.init();
  const ladybug = require(path.join(root, 'tagstudio-ladybugdb.js'));
  const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
  const connection = new runtime.Connection(database, 1);
  const cleanups = [], results = [];
  let stream;
  try {
    await ladybug.ensureSchema(connection); await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    const db = new userDb.constructor(fixtureApp, 'gallery-clipboard-validation');
    db._lbugDb = database; db._lbugConn = connection; db._refreshProjectionSync();
    db.configureFamilyRelations({ sharedTagRelationLabels: [] });
    const entryIds = [220, 221, 222].map(index => db.ensureEntryForNode(fixturePath, nodes[index]));
    const parent = db.upsertTagDefinition('Clipboard fixture parent', { forceNewInstance: true }).id;
    const child = db.upsertTagDefinition('Clipboard fixture child', { forceNewInstance: true }).id;
    db.addTagToEntryById(entryIds[0], parent);
    db.addTagParent(parent, child, { relationType: 'contains', exactEndpoints: true });
    const plugin = Object.create(live), prototype = Object.getPrototypeOf(live);
    for (const key of Object.getOwnPropertyNames(prototype)) if (key !== 'constructor' && typeof prototype[key] === 'function') plugin[key] = prototype[key];
    Object.assign(plugin, { app: fixtureApp, db, subtreeCutPasteRenderers: new Set(), galleryLastSearchQuery: '',
      galleryPath: '', housePath: '', iconsPath: '', hideOtherCards: false, textZoom: 15, groupZoom: 0, mediaZoom: 0, fileZoom: 0,
      gallerySidebarBehavior: 'never', sharedTagRelationLabels: [], savedAddTagCommands: [], savedAddRelationCommands: [], tagPresets: [],
      ignoredPaths: [], ignoredTags: [], getFamilyRelationPolicy: () => ({ sharedTagRelationLabels: [] }),
      saveSettings: async () => {}, handleUnusedRelationTypesRemoved: async () => {},
      syncSavedAddTagCommands() {}, syncSavedAddRelationCommands() {},
      refreshSidebarViews() { sidebarRefreshes++; }, refreshFullGraphPages() { graphRefreshes++; },
      getNodeByCanvasPathNodeId: async (target, id) => target === fixturePath ? nodes.find(node => node.id === id) : null,
      register: callback => cleanups.push(callback), registerDomEvent(target, name, callback, options) {
        target.addEventListener(name, callback, options); cleanups.push(() => target.removeEventListener(name, callback, options));
      }
    });
    // Limit the real scheduler to the disposable Gallery.
    plugin.app = Object.create(fixtureApp);
    plugin.app.workspace = Object.create(app.workspace);
    plugin.app.workspace.getLeavesOfType = requested => requested === 'tagstudio-preview-gallery-view' ? (leaf ? [leaf] : []) : [];
    Object.defineProperty(plugin.app.workspace, 'activeLeaf', { get: () => app.workspace.activeLeaf });
    db.plugin = plugin; history.installGraphHistory(plugin); history.historyFor(plugin).undo.length = 0;
    const factory = app.viewRegistry.viewByType['tagstudio-preview-gallery-view'];
    app.viewRegistry.registerView(type, currentLeaf => {
      const current = factory(currentLeaf);
      current.plugin = plugin; current.app = plugin.app;
      current.getViewType = () => type; current.getDisplayText = () => 'Gallery clipboard validation';
      const render = current.renderGallery;
      current.renderGallery = function(...args) { rebuilds++; return render.apply(this, args); };
      return current;
    });
    registered = true;
    leaf = app.workspace.getLeaf('tab');
    await leaf.setViewState({ type, active: true, state: {} }); app.workspace.setActiveLeaf(leaf, { focus: true }); view = leaf.view;
    const settle = async () => { await new Promise(resolve => setTimeout(resolve, 350)); await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))); };
    for (let index = 0; index < 100 && !view._galleryCardSpecs?.length; index++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(view._galleryCardSpecs.length, 300);
    view._galleryLoadMoreIO?.disconnect(); view._galleryLoadMoreIO = null;
    view._galleryGridEl.querySelector('.tagstudio-gallery-load-sentinel')?.remove();
    view._flushGalleryBatch(view.renderId, 180);
    const scroller = view.containerEl.children[1];
    scroller.scrollTop = Math.min(3000, scroller.scrollHeight - scroller.clientHeight - 500);
    await settle();
    assert.ok(scroller.scrollTop > 500, 'Fixture must be scrolled beyond the first batches');
    const keyFor = index => [...view.galleryCardDescriptors.values()].find(descriptor => descriptor.target.nodeId === nodes[index].id).key;
    const select = indices => view.setGallerySelection(indices.map(keyFor), { syncSidebar: false });
    select([220]);
    const grid = view._galleryGridEl, shells = [...view.renderedGalleryCards.values()];
    const baseline = { scroll: scroller.scrollTop, batch: view._galleryCardSpecIndex, reads, rebuilds };
    // Keep a real playing video inside the visible grid, independent of lazy
    // card-content mounting. Its stream never leaves the process.
    const pixels = document.createElement('canvas'); pixels.width = pixels.height = 16;
    pixels.getContext('2d').fillRect(0, 0, 16, 16);
    stream = pixels.captureStream(10);
    const media = document.createElement('video'); media.muted = true; media.srcObject = stream;
    Object.assign(media.style, { position: 'absolute', width: '16px', height: '16px' });
    grid.append(media); await media.play();
    const check = async operation => {
      await settle();
      assert.ok(view._galleryGridEl === grid, `${operation}: grid replaced`);
      const currentShells = [...view.renderedGalleryCards.values()];
      assert.ok(currentShells.length === shells.length && currentShells.every((card, index) => card === shells[index]), `${operation}: card shells replaced`);
      assert.equal(scroller.scrollTop, baseline.scroll, `${operation}: scroll changed`);
      assert.equal(view._galleryCardSpecIndex, baseline.batch, `${operation}: loaded batches reset`);
      assert.equal(reads, baseline.reads, `${operation}: Canvas files reread`);
      assert.equal(rebuilds, baseline.rebuilds, `${operation}: gallery rebuilt`);
      assert.ok(document.activeElement === view.gridContainer, `${operation}: focus lost (${document.activeElement?.className})`);
      assert.ok(media.isConnected && !media.paused, `${operation}: media interrupted`);
      results.push({ operation, scrollTop: scroller.scrollTop, loadedCards: view._galleryCardSpecIndex,
        galleryRebuilds: rebuilds - baseline.rebuilds, canvasReads: reads - baseline.reads, mediaPlaying: !media.paused });
    };
    const press = async key => {
      const event = new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'target', { value: view.gridContainer });
      assert.equal(view.handleGallerySelectionShortcut(event), true);
      for (let index = 0; index < 100 && plugin._entryClipboardResolving; index++) await new Promise(resolve => setTimeout(resolve, 10));
    };
    await press('c'); await check('copy');
    select([221, 222]); await press('v'); await check('paste onto two cards');
    assert.equal(view.selectedGalleryCardKeys.size, 2);
    assert.equal(history.historyFor(plugin).undo.length, 1);
    assert.equal(await history.replayGraphHistory(plugin), true); await check('undo paste');
    assert.equal(await history.replayGraphHistory(plugin, true), true); await check('redo paste');
    select([220]); await press('x'); await check('cut attachments');
    select([221]); await press('v'); await check('paste cut attachments');
    assert.equal(await history.replayGraphHistory(plugin), true); await check('undo cut paste');
    assert.equal(await history.replayGraphHistory(plugin), true); await check('undo cut');
    assert.equal(await history.replayGraphHistory(plugin, true), true); await check('redo cut');
    assert.equal(await history.replayGraphHistory(plugin, true), true); await check('redo cut paste');
    plugin.scheduleGalleryRefresh(); await settle();
    assert.ok(rebuilds > baseline.rebuilds, 'A real file/card refresh must still rebuild');
    assert.ok(live.db === userDb); assert.ok(live.db.data === projection, 'User projection changed during the fixture');
    assert.equal(fs.readFileSync(path.join(root, 'data.json'), 'utf8'), settings);
    return { backend: 'real Ladybug WASM in installed Obsidian Gallery', fixtureCards: nodes.length,
      actions: results, graphRefreshes, sidebarRefreshes, fullRefreshStillWorks: true, userDatabaseUntouched: true };
  } finally {
    stream?.getTracks().forEach(track => track.stop());
    clearTimeout(view?.plugin?._galleryRefreshTimer);
    leaf?.detach();
    for (const callback of cleanups.reverse()) callback();
    if (registered) app.viewRegistry.unregisterView(type);
    if (prior) app.workspace.setActiveLeaf(prior, { focus: true });
    connection.close(); database.close();
  }
};

if (require.main === module) (async () => {
  const helperPath = '/private/tmp/gallery-clipboard-live-helpers.cjs';
  require('esbuild').buildSync({ stdin: { contents: "module.exports = require('../../src/domain/services/graph/graph-history-service.js');", resolveDir: __dirname },
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: helperPath });
  const code = `(()=>{delete require('node:module')._cache[${JSON.stringify(__filename)}];return require(${JSON.stringify(__filename)}).run(app, ${JSON.stringify(helperPath)}).then(result => JSON.stringify(result)).catch(error => JSON.stringify({error:error.message,stack:error.stack}));})()`;
  const { stdout } = await promisify(execFile)('/opt/homebrew/bin/obsidian', ['vault=SharedVault', 'eval', `code=${code}`], { timeout: 60000 });
  const match = stdout.match(/=> (\{.*\})/s);
  if (!match) throw new Error(stdout);
  const result = JSON.parse(match[1]);
  if (result.error) throw new Error(`${result.error}\n${result.stack}`);
  fs.writeFileSync(path.join(root, 'benchmarks/results/2026-10-18/2026-10-18-gallery-clipboard-obsidian.json'), JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
