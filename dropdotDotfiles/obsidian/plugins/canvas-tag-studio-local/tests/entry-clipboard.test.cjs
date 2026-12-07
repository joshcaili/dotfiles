const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const originalLoad = Module._load;
const notices = [];
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class { constructor(message) { notices.push(message); } }, Modal: class {} };
  return originalLoad.call(this, name, ...args);
};
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const history = require('../src/domain/services/graph/graph-history-service.js');
const clipboard = require('../src/domain/services/graph/graph-cut-paste.js');
const domain = require('../src/domain/services/graph/graph-clipboard-data.js');
const { clone, createScopedPatch } = require('../src/domain/services/graph/graph-clipboard-patch.js');
const { registerNativeEntryClipboard, CLIPBOARD_TYPE } = require('../src/plugin/native-entry-clipboard.js');
const { handleGalleryClipboardKey } = require('../src/ui/entry-clipboard-shortcuts.js');

function galleryRefreshQueue(plugin, views) {
  const timers = new Map();
  let id = 0;
  const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  const method = source.match(/^  scheduleGalleryRefresh\([^\n]*\) \{[\s\S]*?^  \}/m)[0];
  plugin.scheduleGalleryRefresh = require('node:vm').runInNewContext(`({ ${method} })`, {
    TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE: 'gallery', window: {
      setTimeout(callback) { const key = ++id; timers.set(key, callback); return key; },
      clearTimeout(key) { timers.delete(key); }
    }
  }).scheduleGalleryRefresh;
  const getLeaves = plugin.app.workspace.getLeavesOfType;
  plugin.app.workspace.getLeavesOfType = type => type === 'gallery' ? views.map(view => ({ view })) : getLeaves(type);
  return { timers, flush() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); } };
}

test('attachment refresh requests leave full file/card refreshes queued and coalesced', () => {
  const plugin = { app: { workspace: { getLeavesOfType: () => [] } } };
  let rebuilds = 0;
  const queue = galleryRefreshQueue(plugin, [{ renderGallery() { rebuilds++; } }, { renderGallery() { rebuilds++; } }]);
  plugin.scheduleGalleryRefresh({ reason: 'attachments' });
  assert.equal(queue.timers.size, 0);
  plugin.scheduleGalleryRefresh();
  const pending = plugin._galleryRefreshTimer;
  plugin.scheduleGalleryRefresh({ reason: 'attachments' });
  assert.equal(plugin._galleryRefreshTimer, pending);
  assert.equal(queue.timers.size, 1);
  plugin.scheduleGalleryRefresh({ reason: 'content' });
  plugin.scheduleGalleryRefresh({ reason: 'attachments' });
  assert.equal(queue.timers.size, 1);
  queue.flush();
  assert.equal(rebuilds, 2, 'each gallery receives its required full refresh');
  plugin.scheduleGalleryRefresh({ reason: 'attachments' });
  plugin.scheduleGalleryRefresh();
  queue.flush();
  assert.equal(rebuilds, 4, 'a later full request is not suppressed');
});

test('native Canvas history and explicit content changes retain full gallery invalidation', async () => {
  const f = await fixture();
  try {
    let rebuilds = 0;
    const queue = galleryRefreshQueue(f.plugin, [{ renderGallery() { rebuilds++; } }]);
    history.runGraphOperation(f.plugin, 'Joined native card change', () => {
      f.db.updateTagProperties(f.dad, { native: true });
      history.addNativeHistoryStep(f.plugin, { prepare: () => ({ apply() {}, rollback() {} }) });
    }, { galleryRefresh: 'attachments' });
    assert.equal(await history.replayGraphHistory(f.plugin), true);
    queue.flush(); assert.equal(rebuilds, 1);
    assert.equal(await history.replayGraphHistory(f.plugin, true), true);
    queue.flush(); assert.equal(rebuilds, 2);
    history.runGraphOperation(f.plugin, 'Mixed content operation', () => {
      history.runGraphOperation(f.plugin, 'Actual content change', () => f.db.updateTagProperties(f.dad, { content: true }), { galleryRefresh: 'content' });
    }, { galleryRefresh: 'attachments' });
    assert.equal(history.historyFor(f.plugin).undo.at(-1).galleryRefresh, 'content');
    assert.equal(await history.replayGraphHistory(f.plugin), true);
    queue.flush(); assert.equal(rebuilds, 3);
    f.db.updateTagProperties(f.dad, { ordinary: true });
    assert.equal(await history.replayGraphHistory(f.plugin), true);
    queue.flush(); assert.equal(rebuilds, 4, 'ordinary history keeps its existing refresh behavior');
  } finally { f.close(); }
});

function branchRenderer(f, id, type = 'tag') {
  let detached = [];
  const renderer = { plugin: f.plugin, config: {}, selectedNodeIds: new Set(),
    selectedNode: { id: `${type}:${id}`, rawId: id, entityType: type },
    nodes: [...f.db.data.tags.map(row => ({ id: `tag:${row.id}`, rawId: row.id, entityType: 'tag' })),
      ...f.db.data.entries.map(row => ({ id: `entry:${row.id}`, rawId: row.id, entityType: 'entry' }))],
    canvas: { getBoundingClientRect: () => ({ width: 200, height: 200 }) },
    _screenToSim: () => ({ x: 0, y: 0 }), _pendingPinPositions: new Map(), render() {},
    editorView: { session: { contextId: 'standalone', getDetachedNodes: () => detached,
      retainDetachedNode(id, position, name, record) { detached.push({ id, position, name, ...record }); },
      forgetDetachedNode(id) { detached = detached.filter(row => domain.cleanId(row.id) !== domain.cleanId(id)); },
      restoreDetachedNodes(rows) { detached = clone(rows); } } }
  };
  f.plugin.subtreeCutPasteRenderers = new Set([renderer]);
  return renderer;
}

function snapshot(data) {
  const copy = clone(data);
  delete copy._metaProperties?.__tagstudio_full_graph;
  delete copy._metaProperties?.__tagstudio_full_graph_state;
  return copy;
}
let runtime;
async function fixture(backend = 'json', empty = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clipboard-'));
  const app = { vault: { adapter: { getBasePath: () => directory }, configDir: '.obsidian' } };
  let db, close;
  if (backend === 'json') {
    db = new InlineTagStudioCompatDb(app, 'test'); db.jsonPath = path.join(directory, 'data.json');
    db.data = db._defaultData(); db._save(); close = () => {};
  } else {
    runtime ||= require('../vendor/ladybug-idbfs-sync.cjs'); await runtime.init();
    const ladybug = require('../tagstudio-ladybugdb.js');
    const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
    const connection = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(connection); await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))(app, 'test');
    db._lbugDb = database; db._lbugConn = connection; db._ready = true; db.fallbackMode = 'ladybugdb'; db._refreshProjectionSync();
    close = () => { connection.close(); database.close(); };
  }
  db.enabled = true;
  const events = new Map(), leaves = [], cleanups = [];
  app.workspace = { activeLeaf: { view: { getViewType: () => 'tagstudio-full-graph' } },
    getLeavesOfType: type => type === 'canvas' ? leaves : [], on: () => ({}), onLayoutReady: fn => fn() };
  let refreshes = 0;
  const plugin = { db, app, register: fn => cleanups.push(fn), registerEvent() {},
    registerDomEvent(target, event, fn) { events.set(event, e => {
      const result = fn(e);
      if (['copy', 'cut'].includes(e.type) && e.defaultPrevented && e.clipboardData.getData('text/plain')) plugin.graphClipboardTransport.text = e.clipboardData.getData('text/plain');
      return result;
    }); },
    getEntryDetails: (canvasPath, nodeId) => db.getEntryDetails(canvasPath, nodeId),
    refreshFullGraphPages() {}, refreshSidebarViews() {}, scheduleGalleryRefresh() { refreshes++; },
    isEditableDomTarget: target => target?.editable === true };
  plugin.clipboardVaultId = 'test-vault';
  plugin.graphClipboardTransport = { text: '', async readText() { return this.text; }, async writeText(text) { this.text = text; } };
  db.plugin = plugin; history.installGraphHistory(plugin);
  const common = { db, plugin, events, leaves, cleanups,
    get refreshes() { return refreshes; },
    close() { cleanups.forEach(fn => fn()); db._closed = true; clearTimeout(db._instanceLinkRefreshTimer); close(); fs.rmSync(directory, { recursive: true, force: true }); } };
  if (empty) return common;
  const source = db.createGraphEntry('Source').id, target = db.createGraphEntry('Target').id, other = db.createGraphEntry('Other').id;
  const preset = db.upsertTagDefinition('Dad', { preset: 'Template' }).id;
  const dad = db.upsertTagDefinition('Dad', { forceNewInstance: true }).id;
  const mom = db.upsertTagDefinition('Mom', { forceNewInstance: true }).id;
  const outside = db.upsertTagDefinition('Outside', { forceNewInstance: true }).id;
  db.addTagToEntryById(source, dad);
  db.updateEntryTagRecord(source, dad, { relationType: 'owns', properties: { custom: [1, 2] } });
  db.addTagToEntryById(source, preset);
  db.updateEntryTagRecord(source, preset, { relationType: 'explicitPreset' });
  db.addTagParent(dad, mom, { relationType: 'child', exactEndpoints: true, properties: { weight: 3 } });
  db.addTagParent(mom, dad, { relationType: 'cycle', exactEndpoints: true });
  db.addTagParent(preset, outside, { relationType: 'unrelated', exactEndpoints: true });
  db.addTagToEntryById(other, mom);
  db.upsertField(source, 'Status', 'source'); db.upsertField(target, 'Status', 'target'); db.upsertField(target, 'Extra', 'keep');
  db.updateEntryProperties(target, { preserve: true });
  db.updateTagProperties(dad, { details: { a: [1, 2] } });
  history.historyFor(plugin).undo.length = 0;
  return { ...common, source, target, other, dad, mom, preset, outside,
    get refreshes() { return refreshes; },
  };
}
const records = data => domain.connectionRecords(data).filter(row => !row.row.properties?.__tagstudio_auto_instance_link);
const attached = (data, entryId) => new Set(records(data).filter(row => row.source === entryId).map(row => row.target));

for (const backend of ['json', 'ladybug']) {
  for (const settle of ['paste', 'cancel']) test(`${backend}: overlapping Tag cuts protect Canvas bindings until the last cut ${settle === 'paste' ? 'is pasted' : 'is cancelled'}`, async () => {
    const f = await fixture(backend, true), { db, plugin } = f;
    try {
      const canvasPath = 'Source.canvas';
      const first = db.ensureEntryForNode(canvasPath, { id: 'first', type: 'text' });
      const second = db.ensureEntryForNode(canvasPath, { id: 'second', type: 'text' });
      const shared = db.upsertTagDefinition('Shared').id;
      const extra = db.upsertTagDefinition('Extra').id;
      const target = db.createGraphEntry('Destination').id;
      db.addTagToEntryById(first, shared);
      db.addTagToEntryById(second, shared);
      db.addTagToEntryById(first, extra);
      assert.ok(await clipboard.cutSubtree(plugin, branchRenderer(f, shared)));
      const olderText = plugin.graphClipboardTransport.text;
      assert.ok(await clipboard.cutSubtree(plugin, branchRenderer(f, extra)));
      assert.ok(await clipboard.pasteGraphClipboardToEntries(plugin, [target]));
      assert.ok(db.getEntryDetails(canvasPath, 'first'), 'older pending cut still protects the first card');
      assert.ok(db.getEntryDetails(canvasPath, 'second'));

      const refreshes = f.refreshes;
      if (settle === 'paste') {
        plugin.graphClipboardTransport.text = olderText;
        assert.ok(await clipboard.pasteGraphClipboardToEntries(plugin, [target]));
      } else clipboard.cancelGraphCut(plugin);
      assert.equal(db.getEntryDetails(canvasPath, 'first'), null);
      assert.equal(db.getEntryDetails(canvasPath, 'second'), null);
      assert.ok(f.refreshes > refreshes);
      assert.ok(await history.replayGraphHistory(plugin));
      assert.ok(db.getEntryDetails(canvasPath, 'first'));
      assert.ok(db.getEntryDetails(canvasPath, 'second'));
      assert.equal(systemClipboard.protectedCuts(plugin).length, 1);
      assert.ok(await history.replayGraphHistory(plugin, true));
      assert.equal(db.getEntryDetails(canvasPath, 'first'), null);
      assert.equal(db.getEntryDetails(canvasPath, 'second'), null);
    } finally { f.close(); }
  });

  test(`${backend}: pasted attachments promote a temporary Canvas root and retire the settled empty source`, async () => {
    const f = await fixture(backend, true), { db, plugin } = f;
    try {
      const sourcePath = 'Source.canvas', targetPath = 'Target.canvas';
      const source = db.ensureEntryForNode(sourcePath, { id: 'a', type: 'text' });
      const tag = db.upsertTagDefinition('Attachment').id;
      db.addTagToEntryById(source, tag);
      history.historyFor(plugin).undo.length = 0;
      assert.equal(await clipboard.cutEntryAttachments(plugin, source), true);
      assert.ok(db.getEntryDetails(sourcePath, 'a'), 'pending cut retains the source binding');
      const { readCanvasSidebarRoot, temporaryRoot } = require('../src/graph/views/canvas-sidebar-root.js');
      plugin.canvasNodeIndex = { getNodeTitle: () => 'Card' };
      const root = temporaryRoot(readCanvasSidebarRoot(plugin, targetPath, { id: 'b', type: 'text' }).canvasCard, null);
      const renderer = branchRenderer(f, root.id, 'entry');
      renderer.config = { fullGraph: true, temporaryCanvasRoot: root };
      renderer.selectedNode._temporaryCanvasRoot = true;
      renderer.nodes.push(renderer.selectedNode);
      const paste = () => clipboard.pasteSubtree(plugin, renderer);
      assert.equal(await history.runGraphOperation(plugin, 'Paste attachments', paste), true);
      assert.equal(db.getEntryDetails(sourcePath, 'a'), null);
      assert.equal(db.getEntryDetails(targetPath, 'b').entry.id, root.id);
      assert.ok(attached(db.data, root.id).has(tag));
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.ok(db.getEntryDetails(sourcePath, 'a'));
      assert.equal(db.getEntryDetails(targetPath, 'b'), null);
    } finally { f.close(); }
  });
}

for (const backend of ['json', 'ladybug']) for (const kind of ['tag', 'branch']) for (const mode of ['copy', 'cut']) {
  test(`${backend}: graph ${kind} ${mode} pastes through graph or selected Gallery cards without rebuilding`, async () => {
    const f = await fixture(backend);
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<div tabindex="0"><div class="card"></div></div>');
    try {
      const { plugin, db } = f;
      db.removeTagParent(f.mom, f.dad); // one unambiguous incoming relation for ordinary subtree paste
      const next = clone(db.data);
      for (const [id, name] of [[f.target, 'target'], [f.other, 'other']]) {
        Object.assign(next.entries.find(row => row.id === id), { canvas_path: '__tagstudio_vault_file__', node_id: name, node_type: 'file' });
      }
      db.applyGraphClipboardPatch(createScopedPatch(db.data, next));
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data), renderer = branchRenderer(f, f.dad);
      const grid = dom.window.document.querySelector('div'), card = grid.firstElementChild;
      grid.scrollTop = 9000; grid.focus();
      let selected = [{ canvasPath: '__tagstudio_vault_file__', nodeId: 'target' }], rebuilds = 0, graphUpdates = 0, sidebarUpdates = 0;
      const view = { plugin, _galleryCardSpecIndex: 240, isGalleryEditableKeyTarget: () => false, isGalleryKeyboardContext: () => true,
        getSelectedTagTargets: () => selected, stopGalleryEvent: e => e.preventDefault(), renderGallery() { rebuilds++; grid.scrollTop = 0; grid.replaceChildren(); } };
      plugin.app.workspace.activeLeaf.view = view;
      plugin.app.vault.getAbstractFileByPath = path => ({ path, extension: 'png' });
      plugin.refreshSidebarViews = () => { sidebarUpdates++; };
      plugin.refreshFullGraphPages = () => { graphUpdates++; };
      const queue = galleryRefreshQueue(plugin, [view]);
      const check = () => {
        queue.flush(); assert.equal(rebuilds, 0); assert.equal(grid.scrollTop, 9000);
        assert.equal(grid.firstElementChild, card); assert.equal(dom.window.document.activeElement, grid);
        assert.equal(view._galleryCardSpecIndex, 240);
      };
      if (mode === 'cut') assert.equal(await clipboard.cutSubtree(plugin, renderer, { branchOnly: kind === 'branch' }), true);
      else assert.equal(await clipboard.copySubtree(plugin, renderer, { branchOnly: kind === 'branch' }), true);
      check();
      assert.equal(plugin.graphSubtreeClipboard.kind, kind);
      // Graph destination path: same operation as focusing the next card's graph.
      renderer.selectedNode = { id: `entry:${f.target}`, rawId: f.target, entityType: 'entry' };
      assert.equal(await clipboard.pasteSubtree(plugin, renderer), true); check();
      const graphResult = snapshot(db.data);
      assert.equal(history.historyFor(plugin).undo.at(-1).galleryRefresh, 'attachments');
      assert.equal(await history.replayGraphHistory(plugin), true); check();
      assert.equal(await history.replayGraphHistory(plugin, true), true); check();
      assert.deepEqual(snapshot(db.data), graphResult);
      assert.equal(await history.replayGraphHistory(plugin), true); check();
      // Now paste the same graph clipboard by selecting cards directly, with
      // no selected graph Entry required. Copy fans out; cut has one owner.
      if (mode === 'copy') selected.push({ canvasPath: '__tagstudio_vault_file__', nodeId: 'other' });
      let commits = 0;
      const save = db._save.bind(db), query = db._lbugConn?.query.bind(db._lbugConn);
      if (query) db._lbugConn.query = statement => { if (statement === 'COMMIT') commits++; return query(statement); };
      else db._save = (...args) => { commits++; return save(...args); };
      const e = { ...event('paste', { 'text/plain': plugin.graphClipboardTransport.text }, grid), key: 'v' };
      assert.equal(handleGalleryClipboardKey(view, e), true);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(plugin._entryClipboardResolving, false);
      assert.equal(commits, 1, 'all selected destinations commit as one gesture');
      check();
      const edge = records(db.data).find(row => row.source === f.target && row.name === (kind === 'branch' ? 'child' : 'owns'));
      assert.ok(edge, 'the copied graph data is attached to the selected card');
      if (mode === 'copy') {
        assert.notEqual(edge.target, kind === 'branch' ? f.mom : f.dad);
        const other = records(db.data).find(row => row.source === f.other && row.name === (kind === 'branch' ? 'child' : 'owns') && row.target !== f.mom);
        assert.ok(other); assert.notEqual(other.target, edge.target);
      } else assert.equal(edge.target, kind === 'branch' ? f.mom : f.dad);
      const after = snapshot(db.data);
      assert.equal(history.historyFor(plugin).undo.at(-1).galleryRefresh, 'attachments');
      assert.equal(await history.replayGraphHistory(plugin), true); check();
      assert.equal(await history.replayGraphHistory(plugin, true), true); check();
      assert.deepEqual(snapshot(db.data), after);
      assert.ok(graphUpdates > 0 && graphUpdates === sidebarUpdates);
      if (mode === 'cut') {
        assert.equal(await history.replayGraphHistory(plugin), true);
        assert.equal(await history.replayGraphHistory(plugin), true); check();
        assert.deepEqual(snapshot(db.data), before);
      }
    } finally { dom.window.close(); f.close(); }
  });
}

test('Gallery graph paste cancellation, stale contexts, missing cards and failed commits are atomic', async () => {
  const f = await fixture();
  try {
    const { plugin, db } = f;
    db.addTagToEntryById(f.other, f.dad);
    db.updateEntryTagRecord(f.other, f.dad, { relationType: 'secondary' });
    const renderer = branchRenderer(f, f.dad);
    assert.equal(await clipboard.copySubtree(plugin, renderer), true);
    const clip = plugin.graphSubtreeClipboard, before = snapshot(db.data), actions = history.historyFor(plugin).undo.length;
    const options = { clipboard: clip, promptForGraphMoveRelationType: async () => null };
    assert.equal(await clipboard.pasteGraphClipboardToEntries(plugin, [f.target], options), false);
    assert.deepEqual(snapshot(db.data), before);
    assert.equal(history.historyFor(plugin).undo.length, actions);
    assert.equal(plugin.graphSubtreeClipboard, clip);
    let selected = true;
    assert.equal(await clipboard.pasteGraphClipboardToEntries(plugin, [f.target], { ...options, isCurrent: () => selected,
      promptForGraphMoveRelationType: async () => { selected = false; return 'owns'; } }), false);
    assert.deepEqual(snapshot(db.data), before);
    await assert.rejects(clipboard.pasteGraphClipboardToEntries(plugin, [f.target, 'missing'], options), /destination Entry/);
    const apply = db.applyGraphClipboardPatch;
    db.applyGraphClipboardPatch = () => { throw new Error('Gallery subtree save failed'); };
    await assert.rejects(clipboard.pasteGraphClipboardToEntries(plugin, [f.target], { ...options,
      promptForGraphMoveRelationType: async () => 'owns' }), /Gallery subtree save failed/);
    db.applyGraphClipboardPatch = apply;
    assert.deepEqual(snapshot(db.data), before);
    assert.equal(plugin.graphSubtreeClipboard, clip); assert.equal(plugin.graphPasteBusy, false);
    assert.equal(history.historyFor(plugin).undo.length, actions);
    assert.equal(await clipboard.pasteGraphClipboardToEntries(plugin, [f.target], { ...options,
      promptForGraphMoveRelationType: async () => 'owns' }), true);
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: Entry copy creates independent branches, reuses presets, overwrites fields, and replays`, async () => {
    const f = await fixture(backend), { db, plugin, source, target, other, dad, mom, preset, outside } = f;
    try {
      const before = snapshot(db.data), originalTarget = clone(db.data.entries.find(row => row.id === target));
      const captured = domain.captureEntryAttachments(db.data, source);
      assert.deepEqual(new Set(captured.ids), new Set([dad, mom, preset]));
      assert.ok(!captured.records.some(row => row.row.properties?.__tagstudio_auto_instance_link));
      assert.equal(await clipboard.copyEntryAttachments(plugin, source), true);
      assert.equal(await clipboard.pasteEntryAttachments(plugin, [target, other]), true);
      assert.equal(history.historyFor(plugin).undo.length, 1);
      assert.deepEqual(db.data.entries.find(row => row.id === target), originalTarget);
      assert.equal(db.data.tags.filter(row => row.id === preset).length, 1);
      assert.equal(db.data.tags.filter(row => row.id === outside).length, 1);
      const targetDad = [...attached(db.data, target)].find(id => id !== preset);
      const otherDad = [...attached(db.data, other)].find(id => id !== mom && id !== preset);
      assert.ok(targetDad && otherDad && targetDad !== otherDad && targetDad !== dad);
      assert.deepEqual(db.data.tags.find(row => row.id === targetDad).properties.details, { a: [1, 2] });
      const child = records(db.data).find(row => row.source === targetDad && row.name === 'child');
      assert.ok(child && child.target !== mom);
      assert.ok(records(db.data).some(row => row.source === child.target && row.target === targetDad && row.name === 'cycle'));
      assert.ok(db.data.full_graph.edges.some(row => row.source_id === preset && row.target_id === targetDad && row.properties?.__tagstudio_auto_instance_link));
      assert.equal(db.data.fields.find(row => row.entry_id === target && row.key === 'STATUS').value, 'source');
      assert.equal(db.data.fields.find(row => row.entry_id === target && row.key === 'EXTRA').value, 'keep');
      const pasted = snapshot(db.data);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), before);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      assert.deepEqual(snapshot(db.data), pasted);
      assert.equal(await clipboard.pasteEntryAttachments(plugin, [target]), true);
      assert.equal(db.data.tags.filter(row => row.name === 'Dad' && !row.preset && !row.properties?.preset).length, 4);
    } finally { f.close(); }
  });
  test(`${backend}: cut moves existing identities and scoped attributes, preserves shared and Entry-to-Entry edges`, async () => {
    const f = await fixture(backend), { db, plugin, source, target, other, dad, mom, preset } = f;
    try {
      const staged = clone(db.data);
      staged.full_graph.edges.push({ id: require('crypto').randomUUID(), source_id: other, target_id: source, relation_type: 'contains', properties: {} });
      staged.tag_compositions.push({ entry_id: source, subject_id: dad, attribute_id: mom, rel_type: 'attribute', properties: { local: true } });
      staged.tag_entry_attribute_flags.push({ entry_id: source, tag_id: dad, properties: { visible: true } });
      db.applyGraphClipboardPatch(createScopedPatch(db.data, staged));
      const before = snapshot(db.data), count = db.data.tags.length;
      assert.equal(await clipboard.cutEntryAttachments(plugin, source), true);
      assert.equal(attached(db.data, source).size, 0);
      assert.ok(attached(db.data, other).has(mom));
      assert.ok(records(db.data).some(row => row.source === other && row.target === source));
      assert.ok(records(db.data).some(row => row.source === dad && row.target === mom));
      assert.ok(!db.data.fields.some(row => row.entry_id === source));
      const cutText = plugin.graphClipboardTransport.text;
      assert.equal(await clipboard.copyEntryAttachments(plugin, other), true);
      assert.ok(plugin.pendingSubtreeCut);
      plugin.graphClipboardTransport.text = cutText;
      const cutState = snapshot(db.data);
      assert.equal(await clipboard.pasteEntryAttachments(plugin, [target, other]), false);
      assert.deepEqual(snapshot(db.data), cutState);
      assert.equal(await clipboard.pasteEntryAttachments(plugin, [target]), true);
      assert.equal(db.data.tags.length, count);
      assert.deepEqual(attached(db.data, target), new Set([dad, preset]));
      assert.equal(db.data.tag_compositions.find(row => row.entry_id === target).properties.local, true);
      assert.equal(db.data.tag_entry_attribute_flags.find(row => row.entry_id === target).tag_id, dad);
      assert.equal(plugin.graphSubtreeClipboard, null);
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.equal(plugin.pendingSubtreeCut.kind, 'entry');
      assert.equal(await history.replayGraphHistory(plugin), true);
      assert.deepEqual(snapshot(db.data), before);
    } finally { f.close(); }
  });
  test(`${backend}: graph Entry dispatch and invalid destinations preserve data and clipboard`, async () => {
    const f = await fixture(backend), { db, plugin, source, target } = f;
    try {
      const renderer = { selectedNode: { id: `entry:${source}`, rawId: source, entityType: 'entry' }, selectedNodeIds: new Set(), config: { fixedRelationType: 'hidden' },
        nodes: [], render() {}, editorView: { session: { contextId: source, getDetachedNodes: () => [] } } };
      plugin.subtreeCutPasteRenderers = new Set([renderer]);
      assert.equal(await clipboard.copySubtree(plugin, renderer), true);
      const clip = plugin.graphSubtreeClipboard, before = snapshot(db.data);
      renderer.selectedNode = null;
      assert.equal(await clipboard.pasteSubtree(plugin, renderer), false);
      assert.deepEqual(snapshot(db.data), before);
      renderer.selectedNode = { id: `entry:${target}`, entityType: 'entry', rawId: target };
      assert.equal(await clipboard.pasteSubtree(plugin, renderer), true);
      assert.equal(plugin.graphSubtreeClipboard, clip);
      assert.ok(attached(db.data, target).size > 0);
    } finally { f.close(); }
  });
}

function nativeCanvas(f, canvasPath, nodes) {
  const { plugin, leaves } = f;
  const canvas = { selection: new Set(), nodes: new Map(), edges: new Map(), data: {},
    history: { data: [], current: -1 }, updateHistoryUI() {},
    getData() { return { nodes: [...this.nodes.values()].map(node => node.getData()), edges: [...this.edges.values()].map(clone) }; },
    importData(data, clear) {
      if (clear) { this.nodes.clear(); this.edges.clear(); }
      const added = new Set();
      for (const row of data.nodes || []) {
        const node = { id: row.id, getData: () => clone(row) }; this.nodes.set(row.id, node); added.add(node);
      }
      for (const edge of data.edges || []) this.edges.set(edge.id, clone(edge));
      return added;
    },
    removeNode(node) {
      this.nodes.delete(node.id); this.selection.delete(node);
      for (const edge of this.edges.values()) if (edge.fromNode === node.id || edge.toNode === node.id) this.removeEdge(edge);
    },
    removeEdge(edge) { this.edges.delete(edge.id); this.selection.delete(edge); },
    deleteSelection() {
      for (const item of this.selection) {
        if (this.nodes.has(item.id)) this.removeNode(item); else this.edges.delete(item.id);
      }
      this.requestSave();
    },
    clear() { for (const node of this.nodes.values()) this.removeNode(node); this.edges.clear(); this.selection.clear(); },
    unload() { this.clear(); },
    pushHistory(data) { this.history.data.length = this.history.current + 1; this.history.data.push(data); this.history.current++; },
    requestSave(push = true) { this.data = this.getData(); if (push) this.pushHistory(clone(this.data)); },
    undo() { if (this.history.current > 0) this.importData(this.history.data[--this.history.current], true); },
    redo() { if (this.history.current < this.history.data.length - 1) this.importData(this.history.data[++this.history.current], true); }
  };
  canvas.importData({ nodes, edges: [] }, false); canvas.pushHistory(clone(canvas.getData()));
  const leaf = { view: { file: { path: canvasPath }, canvas, requestSave() {}, getViewType: () => 'canvas' } };
  canvas.view = leaf.view; leaves.push(leaf); plugin.app.workspace.activeLeaf = leaf;
  return { canvas, leaf };
}
function event(type, values = {}, target = {}) {
  return { type, target, clipboardData: { getData: key => values[key] || '', setData: (key, value) => { values[key] = value; } },
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() { this.stopped = true; } };
}
function bindSource(f, path = 'source.canvas') {
  const next = clone(f.db.data), entry = next.entries.find(row => row.id === f.source);
  entry.canvas_path = path; entry.node_id = 'card'; entry.node_type = 'text';
  f.db.applyGraphClipboardPatch(createScopedPatch(f.db.data, next));
  history.historyFor(f.plugin).undo.length = 0;
}

const deletionCard = (id = 'card') => ({ id, type: 'text', text: id, x: 0, y: 0, width: 100, height: 100 });
const settledDeletion = () => new Promise(resolve => queueMicrotask(resolve));
for (const backend of ['json', 'ladybug']) test(`${backend}: an empty native cut can move its card but does not allocate an attachment destination`, async () => {
  const f = await fixture(backend, true), { db, plugin } = f;
  try {
    const sourcePath = 'source.canvas', destinationPath = 'destination.canvas';
    const card = deletionCard();
    const sourceId = db.ensureEntryForNode(sourcePath, card);
    const source = nativeCanvas(f, sourcePath, [card]);
    const destination = nativeCanvas(f, destinationPath, [deletionCard('target')]);
    registerNativeEntryClipboard(plugin, {});
    plugin.app.workspace.activeLeaf = source.leaf;
    source.canvas.selection.add(source.canvas.nodes.get(card.id));
    f.events.get('cut')(event('cut'));
    assert.ok(!source.canvas.nodes.has(card.id));
    const text = plugin.graphClipboardTransport.text, detached = snapshot(db.data);
    const undoCount = history.historyFor(plugin).undo.length;

    plugin.app.workspace.activeLeaf = destination.leaf;
    destination.canvas.selection.add(destination.canvas.nodes.get('target'));
    f.events.get('paste')(event('paste', { 'text/plain': text }));
    assert.deepEqual(snapshot(db.data), detached);
    assert.equal(db.getEntryDetails(destinationPath, 'target'), null);
    assert.equal(history.historyFor(plugin).undo.length, undoCount);
    assert.equal(systemClipboard.decode(plugin, text).mode, 'cut');

    destination.canvas.selection.clear();
    f.events.get('paste')(event('paste', { 'text/plain': text }));
    assert.ok(destination.canvas.nodes.has(card.id));
    assert.equal(db.getEntryDetails(destinationPath, card.id).entry.id, sourceId);
    assert.equal(db.getEntryDetails(sourcePath, card.id), null);
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: Canvas deletion removes exclusive attachments and presets, and native history restores exact records`, async () => {
    const f = await fixture(backend, true);
    try {
      const { db, plugin } = f, card = deletionCard(), keep = deletionCard('keep');
      const entry = db.ensureEntryForNode('source.canvas', card);
      const parent = db.upsertTagDefinition('Parent', { forceNewInstance: true }).id;
      const child = db.upsertTagDefinition('Child', { forceNewInstance: true }).id;
      db.addTagToEntryById(entry, parent);
      db.addTagParent(parent, child, { relationType: 'contains', exactEndpoints: true, properties: { note: 'keep on undo' } });
      db.updateTagProperties(parent, { custom: { values: [1, 2] } });
      db.upsertField(entry, 'Status', 'original');
      const next = clone(db.data);
      (next.tag_aliases ||= []).push({ tag_id: child, alias: 'child alias' });
      (next.tag_entry_attribute_flags ||= []).push({ entry_id: entry, tag_id: child, show_in_attributes: true });
      db.applyGraphClipboardPatch(createScopedPatch(db.data, next));
      const { canvas } = nativeCanvas(f, 'source.canvas', [card, keep]);
      canvas.edges.set('edge', { id: 'edge', fromNode: 'card', toNode: 'keep', fromSide: 'right', toSide: 'left' });
      canvas.requestSave();
      registerNativeEntryClipboard(plugin, {});
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data), nativeBefore = clone(canvas.getData()), nativeSteps = canvas.history.data.length;
      canvas.removeNode(canvas.nodes.get('card')); canvas.edges.delete('edge'); canvas.requestSave();
      assert.ok(db.data.entries.some(row => row.id === entry), 'database changes wait for the complete synchronous gesture');
      await settledDeletion();
      for (const bucket of ['entries', 'tags', 'fields', 'tag_aliases', 'tag_entry_attribute_flags']) assert.equal((db.data[bucket] || []).length, 0, bucket);
      assert.equal(history.historyFor(plugin).undo.length, 1);
      assert.equal(canvas.history.data.length, nativeSteps + 1);
      assert.ok(f.refreshes > 0);
      const after = snapshot(db.data), nativeAfter = clone(canvas.getData());
      // A newer native edit undoes normally before the paired deletion.
      canvas.importData({ nodes: [deletionCard('new')], edges: [] }, false); canvas.requestSave();
      await canvas.undo(); assert.deepEqual(canvas.getData(), nativeAfter); assert.deepEqual(snapshot(db.data), after);
      for (let index = 0; index < 3; index++) {
        assert.equal(await canvas.undo(), true);
        assert.deepEqual(snapshot(db.data), before); assert.deepEqual(canvas.getData(), nativeBefore);
        assert.equal(await canvas.redo(), true);
        assert.deepEqual(snapshot(db.data), after); assert.deepEqual(canvas.getData(), nativeAfter);
      }
    } finally { f.close(); }
  });

  test(`${backend}: Canvas deletion preserves shared branches, referenced presets, and other Entries`, async () => {
    const f = await fixture(backend, true);
    try {
      const { db, plugin } = f, card = deletionCard();
      const entry = db.ensureEntryForNode('source.canvas', card), other = db.createGraphEntry('Other').id;
      const exclusive = db.upsertTagDefinition('Exclusive', { forceNewInstance: true }).id;
      const shared = db.upsertTagDefinition('Shared', { forceNewInstance: true }).id;
      const below = db.upsertTagDefinition('Below shared', { forceNewInstance: true }).id;
      const outside = db.upsertTagDefinition('Outside', { preset: 'Template' }).id;
      const general = db.data.tags.find(tag => tag.id !== exclusive && tag.name === 'Exclusive').id;
      db.addTagToEntryById(entry, exclusive); db.addTagToEntryById(entry, shared);
      db.addTagToEntryById(other, shared);
      db.addTagParent(shared, below, { relationType: 'contains', exactEndpoints: true });
      db.addTagParent(general, outside, { relationType: 'references', exactEndpoints: true });
      const state = clone(db.getFullGraphState());
      state.edges.push({ id: require('node:crypto').randomUUID(), source_id: entry, target_id: other, relation_type: 'references', properties: {} });
      db.setFullGraphState(state);
      const renderer = branchRenderer(f, exclusive), view = renderer.editorView;
      view.rootIds = new Set([`tag:${exclusive}`, `tag:${shared}`]);
      view.captureHistoryState = () => ({ roots: [...view.rootIds] });
      view.restoreHistoryState = state => { view.rootIds = new Set(state.roots); };
      for (const id of [exclusive, shared, below]) view.session.retainDetachedNode(`tag:${id}`, { x: 1, y: 2 }, id, { rawId: id, entityType: 'tag' });
      const detached = clone(view.session.getDetachedNodes());
      const { canvas } = nativeCanvas(f, 'source.canvas', [card]); registerNativeEntryClipboard(plugin, {});
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data);
      canvas.removeNode(canvas.nodes.get('card')); canvas.requestSave(); await settledDeletion();
      assert.ok(!db.data.tags.some(row => row.id === exclusive));
      for (const id of [shared, below, outside, general]) assert.ok(db.data.tags.some(row => row.id === id), id);
      assert.ok(db.data.entries.some(row => row.id === other));
      assert.ok(attached(db.data, other).has(shared));
      assert.equal(view.session.getDetachedNodes().length, 0, 'shared descendants cannot be finalized when the deleted card sidebar closes');
      assert.ok(!view.rootIds.has(`tag:${exclusive}`)); assert.ok(view.rootIds.has(`tag:${shared}`));
      assert.equal(await canvas.undo(), true); assert.deepEqual(snapshot(db.data), before);
      assert.deepEqual(view.session.getDetachedNodes(), detached); assert.ok(view.rootIds.has(`tag:${exclusive}`));
      assert.equal(await canvas.redo(), true); assert.ok(!db.data.entries.some(row => row.id === entry));
    } finally { f.close(); }
  });

  test(`${backend}: multi-card Canvas deletion shares one transaction and removes the final shared instance and preset`, async () => {
    const f = await fixture(backend, true);
    try {
      const { db, plugin } = f, cards = [deletionCard('a'), deletionCard('b'), deletionCard('untagged')];
      const entries = cards.slice(0, 2).map(card => db.ensureEntryForNode('source.canvas', card));
      const shared = db.upsertTagDefinition('Shared', { forceNewInstance: true }).id;
      const first = db.upsertTagDefinition('Same name', { forceNewInstance: true }).id;
      const second = db.upsertTagDefinition('Same name', { forceNewInstance: true }).id;
      for (const entry of entries) db.addTagToEntryById(entry, shared);
      db.addTagToEntryById(entries[0], first); db.addTagToEntryById(entries[1], second);
      // Selected cards may reference each other through their attached branches.
      // Neither branch should be protected by another card in the same deletion.
      const state = clone(db.getFullGraphState());
      for (const [source, target] of [[first, entries[1]], [second, entries[0]]]) {
        state.edges.push({ id: require('node:crypto').randomUUID(), source_id: source, target_id: target, relation_type: 'references', properties: {} });
      }
      db.setFullGraphState(state);
      const { canvas } = nativeCanvas(f, 'source.canvas', cards); registerNativeEntryClipboard(plugin, {});
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data);
      let commits = 0;
      const save = db._save.bind(db), query = db._lbugConn?.query.bind(db._lbugConn);
      if (query) db._lbugConn.query = (...args) => { if (args[0] === 'COMMIT') commits++; return query(...args); };
      else db._save = (...args) => { commits++; return save(...args); };
      for (const id of ['untagged', 'a', 'b']) { canvas.removeNode(canvas.nodes.get(id)); canvas.requestSave(); }
      await settledDeletion();
      assert.equal(commits, 1); assert.equal(db.data.entries.length, 0); assert.equal(db.data.tags.length, 0);
      assert.equal(history.historyFor(plugin).undo.length, 1); assert.equal(canvas.history.data.length, 2);
      assert.equal(await canvas.undo(), true); assert.deepEqual(snapshot(db.data), before); assert.equal(canvas.nodes.size, 3);
      assert.equal(await canvas.redo(), true); assert.equal(db.data.tags.length, 0); assert.equal(canvas.nodes.size, 0);
    } finally { f.close(); }
  });

  test(`${backend}: deleting an incoming file-card attachment is scoped by Canvas path and leaves the vault file alone`, async () => {
    const f = await fixture(backend, true);
    try {
      const { db, plugin } = f, card = { ...deletionCard(), type: 'file', file: 'Notes.md' };
      const entry = db.ensureEntryForNode('source.canvas', card), other = db.ensureEntryForNode('other.canvas', card);
      const fileEntry = db.ensureEntryForNode('__tagstudio_vault_file__', { id: 'Notes.md', type: 'file' });
      const tag = db.upsertTagDefinition('Only source', { forceNewInstance: true }).id;
      db.addTagToEntryById(entry, tag); db.updateEntryTagRecord(entry, tag, { direction: 'incoming' });
      const { canvas } = nativeCanvas(f, 'source.canvas', [card]); nativeCanvas(f, 'other.canvas', [card]);
      plugin.app.vault.delete = plugin.app.vault.trash = () => { throw new Error('Must not delete the underlying vault file'); };
      registerNativeEntryClipboard(plugin, {}); history.historyFor(plugin).undo.length = 0;
      canvas.removeNode(canvas.nodes.get('card')); canvas.requestSave(); await settledDeletion();
      assert.ok(!db.data.entries.some(row => row.id === entry)); assert.equal(db.data.tags.length, 0);
      for (const id of [other, fileEntry]) assert.ok(db.data.entries.some(row => row.id === id));
      assert.equal(await canvas.undo(), true); assert.ok(db.data.tags.some(row => row.id === tag));
    } finally { f.close(); }
  });

  test(`${backend}: immediate native Undo flushes pending deletion before replay`, async () => {
    const f = await fixture(backend, true);
    try {
      const { db, plugin } = f, card = deletionCard();
      const entry = db.ensureEntryForNode('source.canvas', card);
      db.addTagToEntryById(entry, db.upsertTagDefinition('Tag', { forceNewInstance: true }).id);
      const { canvas } = nativeCanvas(f, 'source.canvas', [card]); registerNativeEntryClipboard(plugin, {});
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data);
      canvas.removeNode(canvas.nodes.get('card')); canvas.requestSave();
      assert.equal(await canvas.undo(), true); await settledDeletion();
      assert.deepEqual(snapshot(db.data), before); assert.ok(canvas.nodes.has('card'));
      assert.equal(await canvas.redo(), true); assert.equal(db.data.entries.length, 0); assert.equal(db.data.tags.length, 0);
    } finally { f.close(); }
  });

  test(`${backend}: failed Canvas deletion commit restores cards, selection, clipboard, and both history stacks`, async () => {
    const f = await fixture(backend, true);
    let restore;
    try {
      const { db, plugin } = f, card = deletionCard();
      const entry = db.ensureEntryForNode('source.canvas', card);
      const tag = db.upsertTagDefinition('Tag', { forceNewInstance: true }).id;
      db.addTagToEntryById(entry, tag);
      const { canvas } = nativeCanvas(f, 'source.canvas', [card]); registerNativeEntryClipboard(plugin, {});
      history.historyFor(plugin).undo.length = 0;
      db.updateTagProperties(tag, { revision: 1 }); await history.replayGraphHistory(plugin);
      plugin.graphSubtreeClipboard = clipboard.captureEntryClipboard(plugin, entry, 'copy');
      const clip = plugin.graphSubtreeClipboard, before = snapshot(db.data), native = clone(canvas.getData());
      const stack = history.historyFor(plugin), undo = stack.undo.slice(), redo = stack.redo.slice(), nativeHistory = canvas.history.data.slice();
      if (db._lbugConn) {
        const query = db._lbugConn.query;
        db._lbugConn.query = function(statement, ...args) { if (statement === 'COMMIT') throw new Error('Injected deletion commit failure'); return query.call(this, statement, ...args); };
        restore = () => { db._lbugConn.query = query; db._refreshProjectionSync(); };
      } else {
        const save = db._save; db._save = () => { throw new Error('Injected deletion write failure'); };
        restore = () => { db._save = save; db._load(); };
      }
      canvas.selection.add(canvas.nodes.get('card'));
      canvas.removeNode(canvas.nodes.get('card')); canvas.requestSave(); await settledDeletion();
      restore(); restore = null;
      assert.deepEqual(snapshot(db.data), before); assert.deepEqual(canvas.getData(), native);
      assert.ok([...canvas.selection].some(node => node.id === 'card'));
      assert.deepEqual(canvas.history.data, nativeHistory); assert.equal(canvas.history.current, 0);
      assert.deepEqual(stack.undo, undo); assert.deepEqual(stack.redo, redo); assert.equal(plugin.graphSubtreeClipboard, clip);
    } finally { restore?.(); f.close(); }
  });

  test(`${backend}: a native save failure compensates committed Canvas attachment cleanup`, async () => {
    const f = await fixture(backend, true);
    try {
      const { db, plugin } = f, card = deletionCard();
      const entry = db.ensureEntryForNode('source.canvas', card);
      db.addTagToEntryById(entry, db.upsertTagDefinition('Tag', { forceNewInstance: true }).id);
      const { canvas } = nativeCanvas(f, 'source.canvas', [card]);
      canvas.requestSave = () => { throw new Error('Injected native save failure'); };
      registerNativeEntryClipboard(plugin, {}); history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data), native = clone(canvas.getData());
      canvas.removeNode(canvas.nodes.get('card')); canvas.requestSave(); await settledDeletion();
      assert.deepEqual(snapshot(db.data), before); assert.deepEqual(canvas.getData(), native);
      assert.equal(history.historyFor(plugin).undo.length, 0); assert.equal(canvas.history.current, 0);
    } finally { f.close(); }
  });
}

test('Canvas imports and untagged deletion stay native; unload drains a pending tagged deletion and removes its hooks', async () => {
  const f = await fixture('json', true);
  try {
    const { db, plugin } = f, card = deletionCard();
    const entry = db.ensureEntryForNode('source.canvas', card);
    db.addTagToEntryById(entry, db.upsertTagDefinition('Tag', { forceNewInstance: true }).id);
    const { canvas } = nativeCanvas(f, 'source.canvas', [card]);
    const importData = canvas.importData;
    canvas.importData = function(data, clear) {
      if (clear) for (const node of this.nodes.values()) this.removeNode(node);
      return importData.call(this, data, clear);
    };
    const originalRemove = canvas.removeNode, originalSave = canvas.requestSave;
    const bridge = registerNativeEntryClipboard(plugin, {}); history.historyFor(plugin).undo.length = 0;
    const before = snapshot(db.data);
    canvas.importData({ nodes: [deletionCard('untagged')], edges: [] }, true); canvas.requestSave(); await settledDeletion();
    assert.deepEqual(snapshot(db.data), before); assert.equal(history.historyFor(plugin).undo.length, 0);
    canvas.removeNode(canvas.nodes.get('untagged')); canvas.requestSave(); await settledDeletion();
    assert.deepEqual(snapshot(db.data), before); assert.equal(history.historyFor(plugin).undo.length, 0);
    await canvas.undo(); assert.ok(canvas.nodes.has('untagged'));
    canvas.importData({ nodes: [card], edges: [] }, true); canvas.requestSave();
    canvas.removeNode(canvas.nodes.get('card')); canvas.requestSave();
    bridge.dispose(); await settledDeletion();
    assert.equal(db.data.entries.length, 0); assert.equal(db.data.tags.length, 0);
    assert.equal(canvas.removeNode, originalRemove); assert.equal(canvas.requestSave, originalSave);
  } finally { f.close(); }
});

test('Canvas selection deletion includes edges removed before cards; clearing or unloading the view preserves attachments', async () => {
  const f = await fixture('json', true);
  try {
    const { db, plugin } = f, cards = [deletionCard(), deletionCard('keep'), deletionCard('other')];
    const entry = db.ensureEntryForNode('source.canvas', cards[0]);
    db.addTagToEntryById(entry, db.upsertTagDefinition('Tag', { forceNewInstance: true }).id);
    const { canvas } = nativeCanvas(f, 'source.canvas', cards);
    const edge = { id: 'separate-edge', fromNode: 'keep', toNode: 'other' };
    canvas.edges.set(edge.id, edge); canvas.requestSave();
    registerNativeEntryClipboard(plugin, {}); history.historyFor(plugin).undo.length = 0;
    const before = snapshot(db.data), native = clone(canvas.getData());
    canvas.selection.add(edge); canvas.selection.add(canvas.nodes.get('card'));
    canvas.deleteSelection(); await settledDeletion();
    assert.equal(db.data.tags.length, 0); assert.equal(history.historyFor(plugin).undo.length, 1);
    assert.equal(await canvas.undo(), true); assert.deepEqual(canvas.getData(), native); assert.deepEqual(snapshot(db.data), before);
    for (const name of ['clear', 'unload']) {
      canvas.importData(native, true);
      canvas[name](); await settledDeletion();
      assert.deepEqual(snapshot(db.data), before, name);
      assert.equal(history.historyFor(plugin).undo.length, 0);
    }
  } finally { f.close(); }
});

test('Canvas copy: selected target merges; empty space and unrelated clipboards stay native', async () => {
  const f = await fixture();
  try {
    bindSource(f);
    const row = { id: 'card', type: 'text', text: 'native source', x: 0, y: 0, width: 100, height: 100 };
    const { canvas } = nativeCanvas(f, 'source.canvas', [row, { ...row, id: 'target', text: 'keep' }]);
    registerNativeEntryClipboard(f.plugin, {});
    canvas.selection.add(canvas.nodes.get('card'));
    const values = {}, copied = event('copy', values); f.events.get('copy')(copied);
    assert.ok(values['text/plain'].includes('\n\nCANVAS_TAG_STUDIO_CLIPBOARD_V1\n'));
    canvas.selection.clear(); const empty = event('paste', values), before = snapshot(f.db.data);
    f.events.get('paste')(empty);
    assert.ok(empty.defaultPrevented); assert.deepEqual(snapshot(f.db.data), before);
    canvas.selection.add(canvas.nodes.get('target'));
    const unrelated = event('paste', { 'text/plain': 'different clipboard' }); f.events.get('paste')(unrelated);
    assert.ok(!unrelated.defaultPrevented);
    const pasted = event('paste', values); f.events.get('paste')(pasted);
    assert.ok(pasted.defaultPrevented);
    assert.equal(canvas.nodes.get('target').getData().text, 'keep');
    const target = f.db.data.entries.find(row => row.node_id === 'target').id;
    assert.ok(attached(f.db.data, target).size);
    assert.equal(await canvas.undo(), true);
    assert.deepEqual(snapshot(f.db.data), before);
    assert.equal(await canvas.redo(), true);
    assert.ok(attached(f.db.data, target).size);
  } finally { f.close(); }
});

test('Canvas preserved-ID cut moves across canvases and native undo/redo restore both sides', async () => {
  const f = await fixture();
  try {
    bindSource(f);
    const row = { id: 'card', type: 'text', text: 'native', x: 0, y: 0, width: 100, height: 100 };
    const source = nativeCanvas(f, 'source.canvas', [row]);
    const originalUndo = source.canvas.undo;
    const dest = nativeCanvas(f, 'dest.canvas', []);
    const bridge = registerNativeEntryClipboard(f.plugin, {});
    f.plugin.app.workspace.activeLeaf = source.leaf; source.canvas.selection.add(source.canvas.nodes.get('card'));
    const before = snapshot(f.db.data); f.events.get('cut')(event('cut'));
    // This is Canvas Cut ID Preserve's confirmed native removal path.
    assert.equal(f.plugin.pendingSubtreeCut.kind, 'entry');
    assert.equal(attached(f.db.data, f.source).size, 0);
    f.plugin.app.workspace.activeLeaf = dest.leaf;
    const paste = event('paste', { 'text/plain': f.plugin.graphClipboardTransport.text });
    f.events.get('paste')(paste); assert.ok(paste.defaultPrevented);
    assert.equal(f.plugin.graphSubtreeClipboard, null);
    assert.equal(f.db.data.entries.find(row => row.id === f.source).canvas_path, 'dest.canvas');
    assert.deepEqual(attached(f.db.data, f.source), new Set([f.dad, f.preset]));
    const moved = snapshot(f.db.data);
    // Undoing the source cut first must not duplicate the transferred data.
    assert.equal(await source.canvas.undo(), false);
    assert.equal(await dest.canvas.undo(), true);
    assert.ok(!dest.canvas.nodes.has('card')); assert.ok(f.plugin.pendingSubtreeCut);
    assert.equal(await source.canvas.undo(), true);
    assert.ok(source.canvas.nodes.has('card')); assert.deepEqual(snapshot(f.db.data), before);
    assert.equal(await source.canvas.redo(), true);
    assert.equal(await dest.canvas.redo(), true);
    assert.deepEqual(snapshot(f.db.data), moved);
    bridge.dispose();
    assert.equal(source.canvas.undo, originalUndo);
  } finally { f.close(); }
});

test('Canvas failed cut save restores the native card and preserves metadata, clipboard, and stacks', async () => {
  const f = await fixture();
  try {
    bindSource(f); const row = { id: 'card', type: 'text', text: 'native' };
    const { canvas } = nativeCanvas(f, 'source.canvas', [row]); registerNativeEntryClipboard(f.plugin, {});
    canvas.selection.add(canvas.nodes.get('card'));
    const before = snapshot(f.db.data), undo = history.historyFor(f.plugin).undo.length;
    const original = f.db.applyGraphClipboardPatch;
    f.db.applyGraphClipboardPatch = () => { throw new Error('Injected save failure'); };
    f.events.get('cut')(event('cut'));
    f.db.applyGraphClipboardPatch = original;
    assert.ok(canvas.nodes.has('card')); assert.deepEqual(snapshot(f.db.data), before);
    assert.equal(f.plugin.pendingSubtreeCut, null); assert.equal(history.historyFor(f.plugin).undo.length, undo);
  } finally { f.close(); }
});

test('gallery shortcuts share graph clipboard, group targets, and ignore graph focus/text editing', async () => {
  const f = await fixture();
  try {
    const next = clone(f.db.data);
    for (const [id, nodeId] of [[f.source, 's'], [f.target, 't'], [f.other, 'o']]) Object.assign(next.entries.find(row => row.id === id), { canvas_path: 'test.canvas', node_id: nodeId, node_type: 'text' });
    f.db.applyGraphClipboardPatch(createScopedPatch(f.db.data, next));
    history.historyFor(f.plugin).undo.length = 0;
    f.plugin.getNodeByCanvasPathNodeId = async (path, id) => ({ id, type: 'text' });
    let targets = [{ canvasPath: 'test.canvas', nodeId: 's' }];
    const view = { plugin: f.plugin, isGalleryEditableKeyTarget: target => !!target.editable, isGalleryKeyboardContext: () => true,
      getSelectedTagTargets: () => targets, stopGalleryEvent: e => e.preventDefault() };
    f.plugin.app.workspace.activeLeaf.view = view;
    assert.equal(handleGalleryClipboardKey(view, { ...event('keydown'), key: 'c', ctrlKey: true }), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.plugin.graphSubtreeClipboard.kind, 'entry');
    targets = [{ canvasPath: 'test.canvas', nodeId: 't' }, { canvasPath: 'test.canvas', nodeId: 'o' }];
    assert.equal(handleGalleryClipboardKey(view, { ...event('keydown'), key: 'v', ctrlKey: true }), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(history.historyFor(f.plugin).undo.length, 1); assert.ok(attached(f.db.data, f.target).size);
    assert.equal(handleGalleryClipboardKey(view, { ...event('keydown', {}, { editable: true }), key: 'c', ctrlKey: true }), false);
    const canvas = {}; f.plugin.subtreeCutPasteRenderers = new Set([{ canvas }]);
    assert.equal(handleGalleryClipboardKey(view, { ...event('keydown', {}, canvas), key: 'c', ctrlKey: true }), false);
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) for (const mode of ['copy', 'cut']) {
  test(`${backend}: gallery ${mode}/paste and undo/redo retain scrolled batches, card DOM, focus and media`, async () => {
    const f = await fixture(backend);
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<div class="view-content"><div tabindex="-1"></div></div>');
    try {
      const { plugin, db } = f;
      const next = clone(db.data);
      for (const [id, name] of [[f.source, 'source'], [f.target, 'target'], [f.other, 'other']]) {
        Object.assign(next.entries.find(row => row.id === id), { canvas_path: '__tagstudio_vault_file__', node_id: name, node_type: 'file' });
      }
      db.applyGraphClipboardPatch(createScopedPatch(db.data, next));
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data);
      const source = fs.readFileSync(path.join(__dirname, '../src/views/CardGalleryView.js'), 'utf8');
      const View = require('node:vm').runInNewContext(source.slice(source.indexOf('class CardGalleryView'), source.indexOf('module.exports')) + '\nCardGalleryView;', {
        ...require('../src/gallery/gallery-selection.js'), Map, Set, import_obsidian: { ItemView: class {} },
        Element: dom.window.Element, document: dom.window.document,
        TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE: 'gallery'
      });
      const view = new View(null, plugin), scroller = dom.window.document.querySelector('.view-content');
      view.app = plugin.app;
      view.gridContainer = scroller.firstElementChild;
      plugin.app.workspace.activeLeaf.view = view;
      let reads = 0, rebuilds = 0, graphs = 0, sidebars = 0;
      plugin.app.vault.getAbstractFileByPath = name => ({ path: name, extension: 'png' });
      plugin.app.vault.read = () => { reads++; throw new Error('Attachment changes must not reread gallery Canvas files'); };
      plugin.refreshFullGraphPages = () => { graphs++; };
      plugin.refreshSidebarViews = () => { sidebars++; };
      view.renderGallery = () => { rebuilds++; scroller.scrollTop = 0; view.gridContainer.replaceChildren(); };
      const queue = galleryRefreshQueue(plugin, [view]);
      const keys = [];
      for (let index = 0; index < 240; index++) {
        const name = index === 220 ? 'source' : index === 221 ? 'target' : index === 222 ? 'other' : `card-${index}`;
        const descriptor = view.createGalleryCardDescriptor('__tagstudio_vault_file__', name);
        view.galleryCardDescriptors.set(descriptor.key, descriptor);
        const card = dom.window.document.createElement('div');
        view.gridContainer.append(card); view.registerGalleryCard(card, descriptor);
        keys.push(descriptor.key);
      }
      const media = dom.window.document.createElement('video');
      media.currentTime = 27;
      Object.defineProperty(media, 'paused', { value: false });
      view.gridContainer.children[219].append(media);
      const shells = [...view.gridContainer.children];
      view._galleryCardSpecs = Array.from({ length: 360 }, () => () => {});
      view._galleryCardSpecIndex = 240;
      scroller.scrollTop = 12000;
      const searchHits = new Map([['unchanged-query', new Set(['unchanged-result'])]]);
      view.activeSearchHits = searchHits;
      const select = selected => view.setGallerySelection(selected, { syncSidebar: false });
      const checkView = expectedKeys => {
        queue.flush();
        assert.equal(rebuilds, 0); assert.equal(reads, 0);
        assert.equal(scroller.scrollTop, 12000);
        assert.equal(view._galleryCardSpecIndex, 240);
        assert.equal(view._galleryCardSpecs.length, 360);
        assert.deepEqual([...view.gridContainer.children], shells);
        assert.equal(dom.window.document.activeElement, view.gridContainer);
        assert.deepEqual([...view.selectedGalleryCardKeys], expectedKeys);
        assert.equal(media.currentTime, 27); assert.equal(media.paused, false); assert.ok(media.isConnected);
        assert.equal(view.activeSearchHits, searchHits, 'clipboard handling does not change search behavior');
      };
      const press = async (key, native = false) => {
        const e = { ...event(native ? key === 'v' ? 'paste' : mode : 'keydown', {}, view.gridContainer), key, metaKey: true };
        assert.equal(handleGalleryClipboardKey(view, e), true);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(plugin._entryClipboardResolving, false);
      };
      select([keys[220]]);
      await press(mode === 'copy' ? 'c' : 'x', true);
      checkView([keys[220]]);
      const clip = plugin.graphSubtreeClipboard;
      assert.equal(clip.mode, mode);
      assert.equal(attached(db.data, f.source).has(f.preset), mode === 'copy');
      const destinations = mode === 'copy' ? [keys[221], keys[222]] : [keys[221]];
      select(destinations);
      await press('v');
      checkView(destinations);
      assert.ok(attached(db.data, f.target).has(f.preset));
      if (mode === 'copy') assert.ok(attached(db.data, f.other).has(f.preset));
      const pasted = snapshot(db.data);
      assert.equal(plugin.graphSubtreeClipboard, mode === 'copy' ? clip : null);
      assert.equal(history.historyFor(plugin).undo.at(-1).galleryRefresh, 'attachments');
      assert.equal(await history.replayGraphHistory(plugin), true);
      checkView(destinations);
      assert.equal(await history.replayGraphHistory(plugin, true), true);
      checkView(destinations);
      assert.deepEqual(snapshot(db.data), pasted);
      if (mode === 'cut') {
        assert.equal(await history.replayGraphHistory(plugin), true);
        assert.equal(await history.replayGraphHistory(plugin), true);
        checkView(destinations);
        assert.deepEqual(snapshot(db.data), before);
      }
      assert.equal(graphs, sidebars);
      assert.ok(graphs >= 3, 'the graph and sidebar still refresh after successful changes');
      // Failed persistence must leave the view, clipboard and history intact.
      if (mode === 'copy') {
        const actions = history.historyFor(plugin).undo.length;
        const apply = db.applyGraphClipboardPatch;
        db.applyGraphClipboardPatch = () => { throw new Error('Injected gallery save failure'); };
        await press('v');
        db.applyGraphClipboardPatch = apply;
        checkView(destinations);
        assert.deepEqual(snapshot(db.data), pasted);
        assert.equal(history.historyFor(plugin).undo.length, actions);
        assert.equal(plugin.graphSubtreeClipboard, clip);
        const escape = { ...event('keydown', {}, view.gridContainer), key: 'Escape' };
        assert.equal(handleGalleryClipboardKey(view, escape), false);
        checkView(destinations);
        assert.equal(plugin.graphSubtreeClipboard, clip);
      }
    } finally { dom.window.close(); f.close(); }
  });
}

for (const mode of ['copy', 'cut']) {
  test(`normal gallery card click then Cmd+${mode === 'copy' ? 'C' : 'X'}/Cmd+V works without selecting a graph Entry`, async () => {
    const f = await fixture();
    try {
      const next = clone(f.db.data);
      for (const [id, nodeId] of [[f.source, 's'], [f.target, 't']]) {
        Object.assign(next.entries.find(row => row.id === id), { canvas_path: 'test.canvas', node_id: nodeId, node_type: 'text' });
      }
      f.db.applyGraphClipboardPatch(createScopedPatch(f.db.data, next));
      f.plugin.getNodeByCanvasPathNodeId = async (_, id) => ({ id, type: 'text' });
      const gallerySource = fs.readFileSync(path.join(__dirname, '../src/views/CardGalleryView.js'), 'utf8');
      const selection = require('../src/gallery/gallery-selection.js');
      const doc = { activeElement: { editable: true }, querySelector: () => null };
      const View = require('node:vm').runInNewContext(gallerySource.slice(gallerySource.indexOf('class CardGalleryView'), gallerySource.indexOf('module.exports')) + '\nCardGalleryView;', {
        ...selection, Map, Set, import_obsidian: { ItemView: class {} },
        require: () => ({ handleGalleryClipboardKey }), window: {}, document: doc,
        TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE: 'gallery', TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE: 'house-sidebar',
        TAGSTUDIO_VAULT_FILE_SENTINEL: '__tagstudio_vault_file__',
        TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE: 'universal-sidebar',
        import_tagstudio_panel_view: { TAGSTUDIO_PANEL_VIEW_TYPE: 'sidebar' },
        isHouseGalleryTarget: () => false
      });
      const view = new View(null, f.plugin);
      view.app = f.plugin.app;
      f.plugin.app.workspace.activeLeaf.view = view;
      view.gridContainer = { ownerDocument: doc, focus() { doc.activeElement = this; } };
      view.isGalleryEditableKeyTarget = target => !!target.editable;
      view.isGalleryInteractiveMediaTarget = () => false;
      view.isGalleryMultiSelectEvent = () => false;
      f.plugin.addToCanvasJumplist = () => {};
      f.plugin.pinSidebarToCanvasNode = () => {};
      f.plugin.gallerySidebarBehavior = 'onSelect';
      const sidebarOptions = [];
      f.plugin.activateSidebarView = async (_, options) => { sidebarOptions.push(options); };
      // A graph can remain selected/focused before the gallery card is clicked.
      const graphCanvas = { ownerDocument: doc };
      doc.activeElement = graphCanvas;
      f.plugin.subtreeCutPasteRenderers = new Set([{ canvas: graphCanvas, render() {} }]);
      let onKey;
      view.registerDomEvent = (_, name, fn) => { if (name === 'keydown') onKey = fn; };
      view.installGalleryKeyboardHandler();
      const descriptor = nodeId => ({ key: selection.galleryCardKey('test.canvas', nodeId), target: { canvasPath: 'test.canvas', nodeId } });
      const source = descriptor('s'), dest = descriptor('t');
      view.galleryCardDescriptors.set(source.key, source);
      view.galleryCardDescriptors.set(dest.key, dest);
      await view.handleGalleryCardClick({ button: 0, target: view.gridContainer }, source, () => view.activateGalleryCardNormally(source.target));
      assert.equal(view.getSelectedTagTargets().length, 1, 'ordinary click selects the clipboard source');
      assert.equal(doc.activeElement, view.gridContainer, 'card selection owns keyboard focus');
      assert.equal(sidebarOptions[0].focus, false, 'sidebar does not steal clipboard keyboard focus');
      const copied = { ...event('keydown', {}, doc.activeElement), metaKey: true, key: mode === 'copy' ? 'c' : 'x' };
      onKey(copied);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(copied.defaultPrevented, true);
      assert.equal(f.plugin.graphSubtreeClipboard?.sourceId, f.source);
      await view.handleGalleryCardClick({ ...event('click', {}, view.gridContainer), button: 0 }, dest, () => {});
      await new Promise(resolve => setImmediate(resolve));
      const pasted = { ...event('keydown', {}, doc.activeElement), metaKey: true, key: 'v' };
      onKey(pasted);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(pasted.defaultPrevented, true);
      assert.ok(attached(f.db.data, f.target).has(f.preset));
      assert.equal(attached(f.db.data, f.source).has(f.preset), mode === 'copy');
    } finally { f.close(); }
  });
}

for (const mode of ['copy', 'cut']) {
  test(`gallery native ${mode}/paste events transfer attachments to selected cards`, async () => {
    const f = await fixture();
    try {
      const next = clone(f.db.data);
      for (const [id, name] of [[f.source, 'source'], [f.target, 'target'], [f.other, 'other']]) {
        Object.assign(next.entries.find(row => row.id === id), {
          canvas_path: '__tagstudio_vault_file__', node_id: '', node_type: 'folder', properties: { node_file: `House/${name}` }
        });
      }
      f.db.applyGraphClipboardPatch(createScopedPatch(f.db.data, next));
      history.historyFor(f.plugin).undo.length = 0;
      // Gallery cards show icons, while their persisted Entry belongs to a House folder.
      const ids = { 'icons/source.png': f.source, 'icons/target.png': f.target, 'icons/other.png': f.other };
      f.plugin.getEntryDetails = (_, nodeId) => ({ entry: f.db.data.entries.find(row => row.id === ids[nodeId]) });
      f.plugin.app.vault.getAbstractFileByPath = name => name.startsWith('House/') ? { children: [], name } : null;
      let targets = [{ canvasPath: '__tagstudio_vault_file__', nodeId: 'icons/source.png' }];
      const view = { plugin: f.plugin, isGalleryEditableKeyTarget: target => !!target.editable,
        isGalleryKeyboardContext: () => true, getSelectedTagTargets: () => targets,
        stopGalleryEvent: e => { e.preventDefault(); e.stopImmediatePropagation(); } };
      f.plugin.app.workspace.activeLeaf.view = { getViewType: () => 'gallery-sidebar' };
      f.plugin.gallerySelectionOwner = view;
      registerNativeEntryClipboard(f.plugin, {});
      const before = attached(f.db.data, f.source);
      const copied = event(mode);
      f.events.get(mode)(copied);
      assert.equal(copied.defaultPrevented, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.plugin.graphSubtreeClipboard?.kind, 'entry');
      assert.equal(f.plugin.graphSubtreeClipboard.mode, mode);
      assert.equal(f.plugin.graphSubtreeClipboard.sourceId, f.source);
      if (mode === 'cut') assert.equal(attached(f.db.data, f.source).size, 0);
      targets = [{ canvasPath: '__tagstudio_vault_file__', nodeId: 'icons/target.png' }];
      if (mode === 'copy') targets.push({ canvasPath: '__tagstudio_vault_file__', nodeId: 'icons/other.png' });
      const pasted = event('paste', { 'text/plain': f.plugin.graphClipboardTransport.text });
      f.events.get('paste')(pasted);
      assert.equal(pasted.defaultPrevented, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(attached(f.db.data, f.target).has(f.preset));
      if (mode === 'copy') {
        assert.ok(attached(f.db.data, f.other).has(f.preset));
        assert.deepEqual(attached(f.db.data, f.source), before);
      } else {
        assert.deepEqual(attached(f.db.data, f.target), before);
        assert.equal(f.plugin.graphSubtreeClipboard, null);
      }
      assert.equal(f.db.data.entries.length, 3, 'uses existing folder Entries rather than creating icon Entries');
      const saved = snapshot(f.db.data);
      f.events.get('copy')(event('copy', {}, { editable: true }));
      assert.deepEqual(snapshot(f.db.data), saved, 'text editing leaves Entry attachments untouched');
    } finally { f.close(); }
  });
}

test('copy snapshots preserve incoming memberships, aliases and flags; stale presets and sources reject safely', () => {
  const data = { entries: [{ id: 's' }, { id: 't' }], tags: [{ id: 'i', name: 'I', properties: {} }, { id: 'p', name: 'Preset', preset: 'Template' }],
    tag_entries: [{ entry_id: 's', tag_id: 'i', direction: 'incoming', relationType: 'incoming', properties: { x: 1 } }, { entry_id: 's', tag_id: 'p', relationType: 'ref' }],
    tag_aliases: [{ tag_id: 'i', name: 'Alias' }], tag_entry_attribute_flags: [{ entry_id: 's', tag_id: 'i', properties: { visible: true } }],
    tag_parents: [], fields: [], full_graph: { nodes: [], edges: [] } };
  const captured = domain.captureEntryAttachments(data, 's');
  let counter = 0;
  const result = domain.prepareEntryPaste(data, { mode: 'copy', snapshot: captured }, ['t'], () => `new-${counter++}`).data;
  const incoming = result.tag_entries.find(row => row.entry_id === 't' && row.direction === 'incoming');
  assert.ok(incoming && incoming.tag_id !== 'i'); assert.deepEqual(incoming.properties, { x: 1 });
  assert.ok(result.tag_aliases.some(row => row.tag_id === incoming.tag_id && row.name === 'Alias'));
  assert.ok(result.tag_entry_attribute_flags.some(row => row.entry_id === 't' && row.tag_id === incoming.tag_id));
  data.tags[1].preset = 'changed';
  assert.throws(() => domain.prepareEntryPaste(data, { mode: 'copy', snapshot: captured }, ['t']), /preset has changed/);
  assert.throws(() => domain.prepareEntryCut(data, captured), /attachments changed/);
});

const preservePluginPath = path.resolve(__dirname, '../../canvas-cut-id-preserve/main.js');
for (const backend of ['json', 'ladybug']) test(`${backend}: installed Canvas Cut ID Preserve handlers integrate with the clipboard bridge`,
  { skip: !fs.existsSync(preservePluginPath) }, async () => {
    const f = await fixture(backend);
    try {
      bindSource(f);
      const node = { id: 'card', type: 'text', text: 'native', x: 0, y: 0, width: 100, height: 100 };
      const source = nativeCanvas(f, 'source.canvas', [node]), dest = nativeCanvas(f, 'dest.canvas', []);
      for (const { canvas } of [source, dest]) {
        canvas.getViewportBBox = () => ({ minX: 0, minY: 0, maxX: 800, maxY: 600 });
        canvas.deselectAll = () => canvas.selection.clear(); canvas.select = node => canvas.selection.add(node);
      }
      const handlers = new Map(), doc = { activeElement: null };
      let systemText;
      const preserveClass = require('node:vm').runInNewContext(fs.readFileSync(preservePluginPath, 'utf8'), {
        module: { exports: {} }, require: name => {
          assert.equal(name, 'obsidian'); return { Notice: class {}, ItemView: class {}, Plugin: class {
            constructor() { this.app = f.plugin.app; }
            registerDomEvent(target, name, handler) { handlers.set(name, handler); }
          } };
        }, document: doc, navigator: { clipboard: { async writeText(text) { systemText = text; } } },
        setTimeout: fn => fn(), console
      });
      // CommonJS module assignment is the script's completion value.
      const preserve = new preserveClass(); await preserve.onload();
      f.plugin.app.workspace.getActiveViewOfType = () => f.plugin.app.workspace.activeLeaf.view;
      registerNativeEntryClipboard(f.plugin, {});
      f.plugin.app.workspace.activeLeaf = source.leaf; source.canvas.selection.add(source.canvas.nodes.get('card'));
      const before = snapshot(f.db.data), cut = event('cut');
      f.events.get('cut')(cut); if (!cut.stopped) await handlers.get('cut')(cut);
      assert.equal(systemText, undefined, 'document ID-preservation listener cannot overwrite our envelope');
      systemText = f.plugin.graphClipboardTransport.text;
      assert.ok(!source.canvas.nodes.has('card')); assert.ok(f.plugin.pendingSubtreeCut);
      f.plugin.app.workspace.activeLeaf = dest.leaf;
      const paste = event('paste', { 'text/plain': systemText });
      f.events.get('paste')(paste); if (!paste.stopped) await handlers.get('paste')(paste);
      assert.ok(dest.canvas.nodes.has('card')); assert.equal(f.plugin.pendingSubtreeCut, null);
      assert.equal(f.db.data.entries.find(row => row.id === f.source).canvas_path, 'dest.canvas');
      assert.deepEqual(attached(f.db.data, f.source), new Set([f.dad, f.preset]));
      assert.equal(await dest.canvas.undo(), true); assert.equal(await source.canvas.undo(), true);
      assert.deepEqual(snapshot(f.db.data), before);
    } finally { f.close(); }
  });

for (const backend of ['json', 'ladybug']) test(`${backend}: failed batch persistence leaves the operation intact`, async () => {
  const f = await fixture(backend);
  try {
    assert.equal(await clipboard.copyEntryAttachments(f.plugin, f.source), true);
    const clip = f.plugin.graphSubtreeClipboard, before = snapshot(f.db.data);
    let restore;
    if (backend === 'json') {
      const save = f.db._save;
      f.db._save = () => { throw new Error('Injected write failure'); }; restore = () => { f.db._save = save; };
    } else {
      const query = f.db._lbugConn.query.bind(f.db._lbugConn);
      f.db._lbugConn.query = text => { if (text === 'COMMIT') throw new Error('Injected COMMIT failure'); return query(text); };
      restore = () => { f.db._lbugConn.query = query; };
    }
    assert.equal(await clipboard.pasteEntryAttachments(f.plugin, [f.target, f.other]), false);
    assert.deepEqual(snapshot(f.db.data), before); assert.equal(f.plugin.graphSubtreeClipboard, clip);
    assert.equal(history.historyFor(f.plugin).undo.length, 0);
    restore();
    assert.equal(await clipboard.pasteEntryAttachments(f.plugin, [f.target, f.other]), true);
  } finally { f.close(); }
});

test('native cut onto a selected card transfers attachments without creating a card; failed undo is atomic', async () => {
  const f = await fixture();
  try {
    bindSource(f); const row = { id: 'card', type: 'text', text: 'source' };
    const { canvas } = nativeCanvas(f, 'source.canvas', [row, { ...row, id: 'target', text: 'keep' }]);
    registerNativeEntryClipboard(f.plugin, {}); canvas.selection.add(canvas.nodes.get('card'));
    f.events.get('cut')(event('cut'));
    canvas.selection.add(canvas.nodes.get('target'));
    const paste = event('paste', { 'text/plain': f.plugin.graphClipboardTransport.text });
    f.events.get('paste')(paste); assert.ok(paste.stopped); assert.equal(canvas.nodes.size, 1);
    const targetId = f.db.data.entries.find(row => row.node_id === 'target').id;
    assert.deepEqual(attached(f.db.data, targetId), new Set([f.dad, f.preset]));
    const before = snapshot(f.db.data), state = canvas.history.current, original = f.db.applyGraphHistoryPatch;
    f.db.applyGraphHistoryPatch = () => { throw new Error('Injected undo failure'); };
    assert.equal(await canvas.undo(), false);
    f.db.applyGraphHistoryPatch = original;
    assert.deepEqual(snapshot(f.db.data), before); assert.equal(canvas.history.current, state);
    assert.equal(await canvas.undo(), true); assert.equal(await canvas.undo(), true);
    assert.ok(canvas.nodes.has('card'));
  } finally { f.close(); }
});

test('gallery resolution is atomic when a target disappears or the database changes while awaiting a card', async () => {
  const f = await fixture();
  try {
    assert.equal(await clipboard.copyEntryAttachments(f.plugin, f.source), true);
    const before = snapshot(f.db.data);
    let targets = [{ canvasPath: 'test.canvas', nodeId: 'new' }, { canvasPath: 'test.canvas', nodeId: 'missing' }];
    f.plugin.getNodeByCanvasPathNodeId = async (path, id) => id === 'missing' ? null : { id, type: 'text' };
    const view = { plugin: f.plugin, isGalleryEditableKeyTarget: () => false, isGalleryKeyboardContext: () => true,
      getSelectedTagTargets: () => targets, stopGalleryEvent: e => e.preventDefault() };
    f.plugin.app.workspace.activeLeaf.view = view;
    assert.equal(handleGalleryClipboardKey(view, { ...event('keydown'), ctrlKey: true, key: 'v' }), true);
    await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(snapshot(f.db.data), before);
    targets = [{ canvasPath: 'test.canvas', nodeId: 'new' }];
    let resolve;
    f.plugin.getNodeByCanvasPathNodeId = () => new Promise(done => { resolve = done; });
    assert.equal(handleGalleryClipboardKey(view, { ...event('keydown'), ctrlKey: true, key: 'v' }), true);
    await new Promise(done => setImmediate(done));
    f.plugin.db = { ...f.db }; resolve({ id: 'new', type: 'text' });
    await new Promise(done => setImmediate(done)); assert.deepEqual(snapshot(f.db.data), before);
    assert.equal(f.plugin._entryClipboardResolving, false);
  } finally { f.close(); }
});

test('cancelling an Entry cut never finalizes instances still connected to another Entry', async () => {
  const f = await fixture();
  try {
    assert.equal(await clipboard.cutEntryAttachments(f.plugin, f.source), true);
    f.plugin.pendingSubtreeCut.deferredFinalizers.push({ records: [f.dad, f.mom, f.preset].map(id => ({ id, rawId: id, entityType: 'tag' })), options: { contextId: f.source } });
    clipboard.cancelGraphCut(f.plugin);
    assert.ok(f.db.data.tags.some(row => row.id === f.dad)); assert.ok(f.db.data.tags.some(row => row.id === f.mom));
    assert.ok(attached(f.db.data, f.other).has(f.mom));
  } finally { f.close(); }
});

test('ordinary native edits remain ahead of a clipboard boundary in undo history', async () => {
  const f = await fixture();
  try {
    bindSource(f); const row = { id: 'card', type: 'text', text: 'source' };
    const { canvas } = nativeCanvas(f, 'source.canvas', [row, { ...row, id: 'target', text: 'keep' }]);
    registerNativeEntryClipboard(f.plugin, {}); canvas.selection.add(canvas.nodes.get('card'));
    const values = {}; f.events.get('copy')(event('copy', values));
    canvas.selection.clear(); canvas.selection.add(canvas.nodes.get('target'));
    f.events.get('paste')(event('paste', values));
    const targetId = f.db.data.entries.find(row => row.node_id === 'target').id;
    canvas.importData({ nodes: [{ ...row, id: 'unrelated', text: 'later native edit' }], edges: [] }, false);
    canvas.requestSave();
    canvas.undo(); assert.ok(!canvas.nodes.has('unrelated')); assert.ok(attached(f.db.data, targetId).size);
    assert.equal(await canvas.undo(), true); assert.ok(!attached(f.db.data, targetId).size);
    assert.equal(await canvas.redo(), true); canvas.redo();
    assert.ok(canvas.nodes.has('unrelated')); assert.ok(attached(f.db.data, targetId).size);
  } finally { f.close(); }
});

test('graph undo/redo restores a cut card after its Canvas tab closes, preserving unrelated saved edits', async () => {
  const f = await fixture();
  try {
    bindSource(f); const row = { id: 'card', type: 'text', text: 'source' };
    const { canvas, leaf } = nativeCanvas(f, 'source.canvas', [row]);
    const bridge = registerNativeEntryClipboard(f.plugin, {});
    canvas.selection.add(canvas.nodes.get('card')); const before = snapshot(f.db.data);
    f.events.get('cut')(event('cut'));
    let saved = { nodes: [{ ...row, id: 'later', text: 'unrelated saved edit' }], edges: [] };
    const file = { path: 'source.canvas', extension: 'canvas' };
    f.plugin.app.vault.getAbstractFileByPath = path => path === file.path ? file : null;
    f.plugin.app.vault.cachedRead = async () => JSON.stringify(saved);
    f.plugin.app.vault.modify = async (file, text) => { saved = JSON.parse(text); };
    f.leaves.splice(f.leaves.indexOf(leaf), 1); bridge.reconcile();
    assert.equal(await history.replayGraphHistory(f.plugin), true);
    assert.deepEqual(snapshot(f.db.data), before); assert.ok(saved.nodes.some(node => node.id === 'card'));
    assert.ok(saved.nodes.some(node => node.id === 'later'));
    assert.equal(await history.replayGraphHistory(f.plugin, true), true);
    assert.ok(!saved.nodes.some(node => node.id === 'card')); assert.ok(saved.nodes.some(node => node.id === 'later'));
    assert.ok(f.plugin.pendingSubtreeCut);
    const cutState = snapshot(f.db.data), originalModify = f.plugin.app.vault.modify;
    f.plugin.app.vault.modify = async () => { throw new Error('Injected Canvas file write failure'); };
    assert.equal(await history.replayGraphHistory(f.plugin), false);
    f.plugin.app.vault.modify = originalModify;
    assert.deepEqual(snapshot(f.db.data), cutState); assert.ok(!saved.nodes.some(node => node.id === 'card'));
    assert.ok(f.plugin.pendingSubtreeCut);
  } finally { f.close(); }
});

test('copying an untagged native card onto a selected card is a no-op, while empty-space paste remains native', async () => {
  const f = await fixture();
  try {
    const row = { id: 'empty', type: 'text', text: 'native' };
    const { canvas } = nativeCanvas(f, 'empty.canvas', [row, { ...row, id: 'target' }]);
    registerNativeEntryClipboard(f.plugin, {}); canvas.selection.add(canvas.nodes.get('empty'));
    const before = snapshot(f.db.data), values = {};
    f.events.get('copy')(event('copy', values));
    assert.ok(values['text/plain'].startsWith('native\n\nCANVAS_TAG_STUDIO_CLIPBOARD_V1\n')); canvas.selection.clear(); canvas.selection.add(canvas.nodes.get('target'));
    const selected = event('paste', values); f.events.get('paste')(selected);
    assert.ok(selected.stopped); assert.equal(canvas.nodes.size, 2); assert.deepEqual(snapshot(f.db.data), before);
    canvas.selection.clear(); const empty = event('paste', values); f.events.get('paste')(empty);
    assert.ok(empty.defaultPrevented);
  } finally { f.close(); }
});

test('native cuts preserve an existing empty Entry identity and properties across moves and undo', async () => {
  const f = await fixture();
  try {
    const data = domain.prepareEntryCut(f.db.data, domain.captureEntryAttachments(f.db.data, f.source));
    f.db.applyGraphClipboardPatch(createScopedPatch(f.db.data, data));
    bindSource(f); const before = snapshot(f.db.data);
    const row = { id: 'card', type: 'text', text: 'native' };
    const source = nativeCanvas(f, 'source.canvas', [row]), dest = nativeCanvas(f, 'dest.canvas', []);
    registerNativeEntryClipboard(f.plugin, {}); f.plugin.app.workspace.activeLeaf = source.leaf;
    source.canvas.selection.add(source.canvas.nodes.get('card'));
    f.events.get('cut')(event('cut'));
    assert.ok(f.plugin.pendingSubtreeCut); assert.equal(history.historyFor(f.plugin).undo.at(-1).data.length, 0);
    f.plugin.app.workspace.activeLeaf = dest.leaf;
    f.events.get('paste')(event('paste', { 'text/plain': f.plugin.graphClipboardTransport.text }));
    assert.equal(f.db.data.entries.find(row => row.id === f.source).canvas_path, 'dest.canvas');
    assert.equal(f.db.data.entries.find(row => row.id === f.source).name, 'Source');
    assert.equal(await dest.canvas.undo(), true); assert.equal(await source.canvas.undo(), true);
    assert.deepEqual(snapshot(f.db.data), before); assert.ok(source.canvas.nodes.has('card'));
  } finally { f.close(); }
});

test('card dates follow cut moves and their latest open survives paired undo and redo', async () => {
  const f = await fixture();
  const { CanvasNodeDates } = require('../src/plugin/canvas-node-dates.js');
  const { nodeDates } = require('../src/domain/canvas-node-dates.js');
  let service;
  try {
    bindSource(f);
    const card = { id: 'card', type: 'text', text: 'native', canvasFilterMeta: { createdAt: 1, lastOpenedAt: 2, modifiedDates: ['2024-02-29'] } };
    const source = nativeCanvas(f, 'source.canvas', [card]), dest = nativeCanvas(f, 'dest.canvas', []);
    for (const { canvas } of [source, dest]) {
      const decorate = () => {
        for (const node of canvas.nodes.values()) {
          let data = node.getData();
          node.getData = () => clone(data);
          node.setData = value => { data = clone(value); };
        }
      };
      const importData = canvas.importData;
      canvas.importData = function(...args) { const result = importData.apply(this, args); decorate(); return result; };
      decorate();
    }
    registerNativeEntryClipboard(f.plugin, {});
    service = f.plugin.canvasNodeDates = new CanvasNodeDates(f.plugin, true, () => 100);
    service.reconcile();
    f.plugin.app.workspace.activeLeaf = source.leaf;
    source.canvas.selection.add(source.canvas.nodes.get('card'));
    f.events.get('cut')(event('cut'));
    f.plugin.app.workspace.activeLeaf = dest.leaf;
    f.events.get('paste')(event('paste', { 'text/plain': f.plugin.graphClipboardTransport.text }));
    await service.markOpened('dest.canvas', 'card');
    assert.equal(nodeDates(dest.canvas.nodes.get('card').getData()).lastOpenedAt, 100);
    assert.equal(await dest.canvas.undo(), true);
    assert.equal(await source.canvas.undo(), true);
    assert.deepEqual(nodeDates(source.canvas.nodes.get('card').getData()), { createdAt: 1, lastOpenedAt: 100, modifiedDates: ['2024-02-29'] });
    assert.equal(await source.canvas.redo(), true);
    assert.equal(await dest.canvas.redo(), true);
    assert.equal(nodeDates(dest.canvas.nodes.get('card').getData()).lastOpenedAt, 100);
  } finally { service?.dispose(); f.close(); }
});

for (const backend of ['json', 'ladybug']) {
  for (const sourceType of ['tag', 'entry']) for (const targetType of ['tag', 'entry']) {
    test(`${backend}: branch copy ${sourceType} to ${targetType} substitutes root and preserves relationship properties`, async () => {
      const f = await fixture(backend);
      try {
        const sourceId = sourceType === 'tag' ? f.dad : f.source;
        const targetId = targetType === 'tag' ? f.db.upsertTagDefinition('Destination', { forceNewInstance: true }).id : f.target;
        history.historyFor(f.plugin).undo.length = 0;
        const renderer = branchRenderer(f, sourceId, sourceType);
        const before = snapshot(f.db.data);
        const originalTarget = clone((targetType === 'tag' ? f.db.data.tags : f.db.data.entries).find(row => row.id === targetId));
        assert.equal(await clipboard.copySubtree(f.plugin, renderer, { branchOnly: true }), true);
        const clip = f.plugin.graphSubtreeClipboard;
        assert.equal(clip.kind, 'branch'); assert.ok(!clip.snapshot.ids.includes(sourceId));
        assert.ok(!clip.componentIds.has(sourceId)); assert.ok(!clip.snapshot.records.some(row => row.target === sourceId));
        renderer.selectedNode = { id: `${targetType}:${targetId}`, rawId: targetId, entityType: targetType };
        assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), true);
        assert.deepEqual((targetType === 'tag' ? f.db.data.tags : f.db.data.entries).find(row => row.id === targetId), originalTarget);
        assert.deepEqual(f.db.data.fields, before.fields);
        assert.equal(f.db.data.tags.filter(row => row.name === (sourceType === 'tag' ? 'Dad' : 'Source')).length,
          before.tags.filter(row => row.name === (sourceType === 'tag' ? 'Dad' : 'Source')).length);
        const relation = sourceType === 'tag' ? 'child' : 'owns';
        const edge = records(f.db.data).find(row => row.source === targetId && row.name === relation);
        assert.ok(edge); assert.notEqual(edge.target, sourceType === 'tag' ? f.mom : f.dad);
        const original = records(before).find(row => row.source === sourceId && row.name === relation);
        for (const [key, value] of Object.entries(original.row.properties || {})) assert.deepEqual(edge.row.properties[key], value);
        assert.ok(!records(f.db.data).some(row => row.source === edge.target && row.target === targetId && row.name === 'cycle'));
        const after = snapshot(f.db.data);
        assert.equal(await history.replayGraphHistory(f.plugin), true); assert.deepEqual(snapshot(f.db.data), before);
        assert.equal(await history.replayGraphHistory(f.plugin, true), true); assert.deepEqual(snapshot(f.db.data), after);
      } finally { f.close(); }
    });
    test(`${backend}: branch cut ${sourceType} to ${targetType} moves attachments and keeps shared descendants and root parents`, async () => {
      const f = await fixture(backend);
      try {
        const sourceId = sourceType === 'tag' ? f.dad : f.source;
        const targetId = targetType === 'tag' ? f.db.upsertTagDefinition('Destination', { forceNewInstance: true }).id : f.target;
        history.historyFor(f.plugin).undo.length = 0;
        const renderer = branchRenderer(f, sourceId, sourceType);
        const before = snapshot(f.db.data), count = f.db.data.tags.length;
        const parents = records(before).filter(row => row.target === sourceId);
        assert.equal(await clipboard.cutSubtree(f.plugin, renderer, { branchOnly: true }), true);
        assert.ok(!records(f.db.data).some(row => row.source === sourceId && row.name === (sourceType === 'tag' ? 'child' : 'owns')));
        for (const parent of parents) assert.ok(records(f.db.data).some(row => row.source === parent.source && row.target === sourceId && row.name === parent.name));
        assert.ok(attached(f.db.data, f.other).has(f.mom));
        assert.deepEqual(f.db.data.fields, before.fields); assert.ok(!f.plugin.pendingSubtreeCut.componentIds.has(sourceId));
        renderer.selectedNode = { id: `${targetType}:${targetId}`, rawId: targetId, entityType: targetType };
        assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), true);
        assert.equal(f.db.data.tags.length, count); assert.equal(f.plugin.pendingSubtreeCut, null);
        assert.ok(records(f.db.data).some(row => row.source === targetId && row.target === (sourceType === 'tag' ? f.mom : f.dad)
          && row.name === (sourceType === 'tag' ? 'child' : 'owns')));
        const after = snapshot(f.db.data);
        assert.equal(await history.replayGraphHistory(f.plugin), true); assert.ok(f.plugin.pendingSubtreeCut);
        assert.equal(await history.replayGraphHistory(f.plugin), true); assert.deepEqual(snapshot(f.db.data), before);
        assert.equal(await history.replayGraphHistory(f.plugin, true), true);
        assert.equal(await history.replayGraphHistory(f.plugin, true), true); assert.deepEqual(snapshot(f.db.data), after);
      } finally { f.close(); }
    });
  }
}

test('branch keyboard shortcuts preserve ordinary shortcuts and ignore text, modals and native Canvas', async () => {
  const f = await fixture();
  try {
    const renderer = branchRenderer(f, f.dad);
    const key = (key, extra = {}) => ({ ...event('keydown', {}, renderer.canvas), key, metaKey: true, ...extra });
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('C', { shiftKey: true })), true);
    await new Promise(done => setImmediate(done));
    assert.equal(f.plugin.graphSubtreeClipboard.kind, 'branch');
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('v', { shiftKey: true })), true);
    await f.plugin._graphHistoryOperation?.done;
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('c')), true);
    await new Promise(done => setImmediate(done));
    assert.equal(f.plugin.graphSubtreeClipboard.kind, 'tag');
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('C', { shiftKey: true, target: { editable: true } })), false);
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('X', { shiftKey: true, target: {} })), false);
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('C', { shiftKey: true, target: { ownerDocument: { querySelector: () => ({}) } } })), false);
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('X', { shiftKey: true })), true);
    await f.plugin._graphHistoryOperation?.done;
    assert.equal(f.plugin.pendingSubtreeCut.kind, 'branch');
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('z')), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(clipboard.handleSubtreeCutPasteKey(f.plugin, key('Z', { shiftKey: true })), true);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(f.plugin.pendingSubtreeCut.kind, 'branch');
  } finally { f.close(); }
});

test('empty branches and invalid destinations leave clipboard and history intact; fixed-relation scope is enforced', async () => {
  const f = await fixture();
  try {
    const renderer = branchRenderer(f, f.dad);
    assert.equal(await clipboard.copySubtree(f.plugin, renderer, { branchOnly: true }), true);
    const clip = f.plugin.graphSubtreeClipboard, before = snapshot(f.db.data);
    renderer.selectedNode = null;
    assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), false);
    renderer.selectedNode = { id: 'graph:unsupported', entityType: 'graph' };
    assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), false);
    renderer.selectedNode = { id: `tag:${f.outside}`, rawId: f.outside, entityType: 'tag' };
    assert.equal(await clipboard.copySubtree(f.plugin, renderer, { branchOnly: true }), false);
    assert.equal(await clipboard.cutSubtree(f.plugin, renderer, { branchOnly: true }), false);
    assert.equal(f.plugin.graphSubtreeClipboard, clip); assert.equal(history.historyFor(f.plugin).undo.length, 0);
    renderer.selectedNode = { id: `tag:${f.dad}`, rawId: f.dad, entityType: 'tag' };
    renderer.config.fixedRelationType = 'child';
    assert.equal(await clipboard.copySubtree(f.plugin, renderer, { branchOnly: true }), true);
    assert.deepEqual(f.plugin.graphSubtreeClipboard.snapshot.ids, [f.mom]);
    renderer.selectedNode = { id: `entry:${f.target}`, rawId: f.target, entityType: 'entry' };
    assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), true);
    assert.ok(records(f.db.data).some(row => row.source === f.target && row.name === 'child'));
    assert.ok(!records(f.db.data).some(row => row.source !== f.mom && row.name === 'cycle'));
    assert.equal(await history.replayGraphHistory(f.plugin), true); assert.deepEqual(snapshot(f.db.data), before);
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) test(`${backend}: branch save failures preserve data, clipboard and undo stacks`, async () => {
  const f = await fixture(backend);
  try {
    const renderer = branchRenderer(f, f.dad), before = snapshot(f.db.data);
    assert.equal(await clipboard.copySubtree(f.plugin, renderer, { branchOnly: true }), true);
    const copied = f.plugin.graphSubtreeClipboard;
    const installFailure = () => {
      if (backend === 'json') {
        const save = f.db._save; f.db._save = () => { throw new Error('Injected branch write failure'); };
        return () => { f.db._save = save; };
      }
      const query = f.db._lbugConn.query.bind(f.db._lbugConn);
      f.db._lbugConn.query = text => { if (text === 'COMMIT') throw new Error('Injected branch COMMIT failure'); return query(text); };
      return () => { f.db._lbugConn.query = query; };
    };
    let restore = installFailure();
    assert.equal(await clipboard.cutSubtree(f.plugin, renderer, { branchOnly: true }), false); restore();
    assert.deepEqual(snapshot(f.db.data), before); assert.equal(f.plugin.graphSubtreeClipboard, copied);
    assert.equal(history.historyFor(f.plugin).undo.length, 0);
    assert.equal(await clipboard.cutSubtree(f.plugin, renderer, { branchOnly: true }), true);
    const cut = f.plugin.pendingSubtreeCut, cutState = snapshot(f.db.data);
    renderer.selectedNode = { id: `tag:${f.mom}`, rawId: f.mom, entityType: 'tag' };
    assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), false);
    assert.equal(f.plugin.pendingSubtreeCut, cut);
    renderer.selectedNode = { id: `entry:${f.target}`, rawId: f.target, entityType: 'entry' };
    restore = installFailure();
    assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), false); restore();
    assert.deepEqual(snapshot(f.db.data), cutState); assert.equal(f.plugin.pendingSubtreeCut, cut);
    assert.equal(history.historyFor(f.plugin).undo.length, 1);
    assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), true);
  } finally { f.close(); }
});

test('branch capture excludes incoming roots and automatic links, preserves presets and scoped attributes', () => {
  const data = { tags: [{ id: 'a', name: 'Root', properties: { root: true } }, { id: 'b', name: 'Child' },
    { id: 'p', name: 'Preset', preset: 'T' }, { id: 'ancestor', name: 'Parent' }, { id: 'd', name: 'Destination' }],
    entries: [{ id: 'e' }], fields: [{ entry_id: 'e', key: 'ROOT_FIELD', value: 'do not copy' }],
    full_graph: { nodes: [{ id: 'a', properties: { root: true } }], edges: [
      { id: 'ab', source_id: 'a', target_id: 'b', relation_type: 'is_a', properties: { relationType: 'child', array: [1, 2] } },
      { id: 'bp', source_id: 'b', target_id: 'p', relation_type: 'is_a', properties: { relationType: 'ref' } },
      { id: 'ba', source_id: 'b', target_id: 'a', relation_type: 'is_a', properties: { relationType: 'cycle' } },
      { id: 'parent', source_id: 'ancestor', target_id: 'a', relation_type: 'is_a', properties: { relationType: 'parent' } },
      { id: 'auto', source_id: 'a', target_id: 'ancestor', relation_type: 'hasInstance', properties: { __tagstudio_auto_instance_link: true } },
      { id: 'eb', source_id: 'e', target_id: 'b', relation_type: '()', properties: { relationType: 'owns' } }
    ] }, tag_compositions: [{ entry_id: 'e', subject_id: 'b', attribute_id: 'p', rel_type: 'attr', properties: { typed: true } }],
    tag_entry_attribute_flags: [{ entry_id: 'e', tag_id: 'b' }] };
  const snapshot = domain.captureNodeBranch(data, 'a');
  assert.deepEqual(new Set(snapshot.ids), new Set(['b', 'p'])); assert.deepEqual(snapshot.nodes, []);
  let counter = 0;
  const copied = domain.prepareBranchPaste(data, { mode: 'copy', snapshot }, 'd', () => `new-${++counter}`).data;
  assert.equal(copied.tags.filter(row => row.id === 'p').length, 1);
  assert.equal(copied.tags.filter(row => row.name === 'Root').length, 1);
  assert.ok(!records(copied).some(row => row.name === 'cycle' && row.source.startsWith('new-')));
  const entrySnapshot = domain.captureNodeBranch(data, 'e');
  const cutData = domain.prepareBranchCut(data, entrySnapshot);
  assert.deepEqual(cutData.fields, data.fields); assert.deepEqual(cutData.tag_entry_attribute_flags, data.tag_entry_attribute_flags);
  assert.equal(cutData.tag_compositions.length, 0);
  const pasted = domain.prepareBranchPaste(cutData, { mode: 'cut', snapshot: entrySnapshot }, 'd').data;
  assert.ok(pasted.tag_permanent_attributes.some(row => row.subject_id === 'b' && row.attribute_id === 'p' && !row.entry_id));
  assert.ok(records(pasted).some(row => row.source === 'd' && row.target === 'b' && row.name === 'owns'));
});

test('Ladybug branch cuts remove managed attachments without rematerializing them or deleting other family members', async () => {
  const f = await fixture('ladybug');
  try {
    const policy = { sharedTagRelationLabels: ['family'], familyIdentityRules: { Tag: ['name'] } };
    f.plugin.getFamilyRelationPolicy = () => policy;
    f.db.configureFamilyRelations(policy);
    const root = f.db.upsertTagDefinition('Managed root', { preset: 'Template' }).id;
    const sibling = f.db.upsertTagDefinition('Managed root', { forceNewInstance: true }).id;
    const child = f.db.upsertTagDefinition('Managed child', { preset: 'Template' }).id;
    f.db.addTagParent(root, child, { relationType: 'family', properties: { marker: 'keep' } });
    assert.ok(records(f.db.data).some(row => row.source === sibling && row.target === child && row.name === 'family'));
    const renderer = branchRenderer(f, root);
    const before = snapshot(f.db.data);
    history.historyFor(f.plugin).undo.length = 0;
    assert.equal(await clipboard.cutSubtree(f.plugin, renderer, { branchOnly: true }), true);
    f.db.configureFamilyRelations(policy);
    assert.ok(!records(f.db.data).some(row => row.source === root && row.target === child && row.name === 'family'));
    assert.ok(records(f.db.data).some(row => row.source === sibling && row.target === child && row.name === 'family'));
    renderer.selectedNode = { id: `entry:${f.target}`, rawId: f.target, entityType: 'entry' };
    assert.equal(await clipboard.pasteSubtree(f.plugin, renderer), true);
    f.db.configureFamilyRelations(policy);
    assert.ok(!records(f.db.data).some(row => row.source === root && row.target === child && row.name === 'family'));
    assert.ok(records(f.db.data).some(row => row.source === f.target && row.target === child && row.name === 'family'));
    assert.equal(await history.replayGraphHistory(f.plugin), true);
    assert.equal(await history.replayGraphHistory(f.plugin), true);
    assert.deepEqual(snapshot(f.db.data), before);
  } finally { f.close(); }
});

const systemClipboard = require('../src/domain/services/system-graph-clipboard.js');
const envelope = text => {
  const lines = text.split(/\r?\n/);
  return JSON.parse(lines.slice(lines.lastIndexOf(systemClipboard.HEADER) + 1).join('\n'));
};
const wireText = body => systemClipboard.HEADER + '\n' + JSON.stringify(body);
for (const backend of ['json', 'ladybug']) {
  test(`${backend}: scope invalidation releases tickets while old clipboard text remains a copy`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    const previousPath = db.jsonPath;
    try {
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.source));
      const consumedText = plugin.graphClipboardTransport.text;
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.target]));
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.other));
      const pendingText = plugin.graphClipboardTransport.text;
      const broker = systemClipboard.initialize(plugin);
      assert.equal(broker.tickets.size, 2);
      db.jsonPath = String(previousPath || '') + '.replaced-scope';
      history.historyFor(plugin);
      assert.equal(broker.tickets.size, 0);
      assert.equal(broker.cache, null);
      assert.equal(plugin.pendingSubtreeCut, null);
      assert.equal(plugin.graphSubtreeClipboard, null);
      assert.equal(systemClipboard.decode(plugin, consumedText).mode, 'copy');
      assert.equal(systemClipboard.decode(plugin, pendingText).mode, 'copy');
    } finally { db.jsonPath = previousPath; f.close(); }
  });

  test(`${backend}: current-scope pending cuts survive clipboard changes and history eviction`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.source));
      const first = plugin.graphClipboardTransport.text;
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.other));
      const second = plugin.graphClipboardTransport.text;
      assert.ok(await clipboard.copyEntryAttachments(plugin, f.target));
      plugin.graphClipboardTransport.text = 'ordinary clipboard text';
      assert.equal(await systemClipboard.read(plugin), null);
      for (let i = 0; i < 102; i++) db.updateTagProperties(f.preset, { memoryTestEdit: i });
      assert.equal(history.historyFor(plugin).undo.length, 100);
      assert.equal(systemClipboard.initialize(plugin).tickets.size, 2);
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      assert.equal(systemClipboard.decode(plugin, first).mode, 'cut');
      assert.equal(systemClipboard.decode(plugin, second).mode, 'cut');
    } finally { f.close(); }
  });
}

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: system text round-trips all graph kinds and restores older snapshots after cache clearing`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      const render = branchRenderer(f, f.dad);
      const originals = [];
      for (const kind of ['tag', 'branch', 'entry']) {
        if (kind === 'entry') assert.ok(await clipboard.copyEntryAttachments(plugin, f.source));
        else assert.ok(await clipboard.copySubtree(plugin, render, { branchOnly: kind === 'branch' }));
        const text = plugin.graphClipboardTransport.text, body = envelope(text);
        assert.equal(body.kind, kind); assert.equal(body.includeRoot, kind === 'tag');
        assert.equal(body.sourceRoot.type, kind === 'entry' ? 'entry' : 'tag');
        assert.equal(body.vaultId, plugin.clipboardVaultId);
        assert.ok(!text.includes('deferredFinalizers')); assert.ok(!text.includes('profileId'));
        originals.push(text);
      }
      const originalCount = db.data.tags.length;
      for (const text of originals) {
        plugin.graphSubtreeClipboard = null; systemClipboard.initialize(plugin).cache = null;
        plugin.graphClipboardTransport.text = text;
        assert.ok(await clipboard.pasteGraphClipboardToEntries(plugin, [f.target], { promptForGraphMoveRelationType: async () => 'restored' }));
      }
      assert.ok(db.data.tags.length > originalCount);
      assert.ok(attached(db.data, f.target).has(f.preset));
      const before = snapshot(db.data);
      plugin.graphClipboardTransport.text = 'ordinary text';
      assert.equal(await clipboard.pasteEntryAttachments(plugin, [f.target]), false);
      assert.deepEqual(snapshot(db.data), before);
      plugin.graphClipboardTransport.readText = async () => { throw new Error('clipboard denied'); };
      assert.equal(await clipboard.pasteEntryAttachments(plugin, [f.target]), false);
      assert.deepEqual(snapshot(db.data), before);
    } finally { f.close(); }
  });

  test(`${backend}: cut text moves once, completed text copies, and undo/redo alone changes move authority`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.source));
      const text = plugin.graphClipboardTransport.text, ticket = envelope(text).payloadId;
      assert.equal(systemClipboard.initialize(plugin).tickets.get(ticket).state, 'pending');
      const count = db.data.tags.length;
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.target]));
      assert.equal(db.data.tags.length, count);
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      plugin.graphClipboardTransport.text = 'user selected a different history item';
      assert.ok(await history.replayGraphHistory(plugin));
      assert.equal(plugin.graphClipboardTransport.text, 'user selected a different history item');
      plugin.graphClipboardTransport.text = text;
      assert.equal((await systemClipboard.read(plugin)).mode, 'cut');
      assert.ok(await history.replayGraphHistory(plugin, true));
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.other]));
      assert.ok(db.data.tags.length > count);
      assert.ok(!attached(db.data, f.other).has(f.dad));
      assert.ok(attached(db.data, f.other).has(f.preset));
      assert.ok(await history.replayGraphHistory(plugin)); // copy
      assert.ok(await history.replayGraphHistory(plugin)); // move
      assert.ok(await history.replayGraphHistory(plugin)); // original detachment
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      assert.ok(attached(db.data, f.source).has(f.dad));
      const restored = snapshot(db.data);
      await systemClipboard.read(plugin);
      assert.deepEqual(snapshot(db.data), restored, 'reading cut text never detaches');
      assert.ok(await history.replayGraphHistory(plugin, true));
      assert.equal((await systemClipboard.read(plugin)).mode, 'cut');
    } finally { f.close(); }
  });

  test(`${backend}: pending cut protection survives other copies; changed and previous-session text only copies`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.source));
      const text = plugin.graphClipboardTransport.text, pending = plugin.pendingSubtreeCut;
      assert.ok(await clipboard.copyEntryAttachments(plugin, f.other));
      assert.equal(plugin.pendingSubtreeCut, pending);
      await systemClipboard.read(plugin);
      assert.equal(plugin.pendingSubtreeCut, pending);
      const changed = envelope(text);
      changed.snapshot.tags.find(tag => tag.id === f.dad).properties = { ...changed.snapshot.tags.find(tag => tag.id === f.dad).properties, restored: true };
      plugin.graphClipboardTransport.text = wireText(changed);
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.target]));
      assert.equal(plugin.pendingSubtreeCut, pending);
      assert.ok(!attached(db.data, f.target).has(f.dad));
      const beforeShutdown = snapshot(db.data);
      pending.deferredFinalizers.push({ records: [{ id: f.dad, entityType: 'tag' }], options: {} });
      systemClipboard.shutdown(plugin);
      assert.equal(systemClipboard.initialize(plugin).tickets.size, 0);
      assert.ok(systemClipboard.protectedCuts(plugin).includes(pending));
      assert.deepEqual(snapshot(db.data), beforeShutdown, 'shutdown neither restores nor deletes detached data');
      const cleanup = require('../src/domain/services/graph/graph-node-removal-service.js').finalizeDetachedGraphNodes(plugin,
        [{ id: f.dad, rawId: f.dad, entityType: 'tag' }], {});
      assert.equal(cleanup.attempted, 0, 'teardown cleanup still protects the invalidated pending cut');
      assert.deepEqual(snapshot(db.data), beforeShutdown);
      plugin._systemGraphClipboard = null; plugin.graphSubtreeClipboard = null; plugin.graphClipboardHistory = null;
      plugin.graphClipboardTransport.text = text;
      const nextSession = systemClipboard.initialize(plugin);
      assert.notEqual(nextSession.sessionId, envelope(text).sessionId);
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.other]));
      assert.equal(attached(db.data, f.source).size, 0);
    } finally { f.close(); }
  });

  test(`${backend}: failed clipboard writes, failed cut saves, and changes during I/O cannot grant a move`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      const before = snapshot(db.data), actions = history.historyFor(plugin).undo.length;
      const transport = plugin.graphClipboardTransport, write = transport.writeText;
      transport.writeText = async () => { throw new Error('write denied'); };
      assert.equal(await clipboard.cutEntryAttachments(plugin, f.source), false);
      assert.deepEqual(snapshot(db.data), before); assert.equal(plugin.pendingSubtreeCut, null);
      assert.equal(history.historyFor(plugin).undo.length, actions);
      transport.writeText = write;
      const save = db.applyGraphClipboardPatch;
      db.applyGraphClipboardPatch = () => { throw new Error('save denied'); };
      assert.equal(await clipboard.cutEntryAttachments(plugin, f.source), false);
      db.applyGraphClipboardPatch = save;
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      assert.deepEqual(snapshot(db.data), before);
      const render = branchRenderer(f, f.dad);
      transport.writeText = async function(text) { this.text = text; render.selectedNode = { id: f.mom, rawId: f.mom, entityType: 'tag' }; };
      assert.equal(await clipboard.cutSubtree(plugin, render, { branchOnly: true }), false);
      assert.deepEqual(snapshot(db.data), before); assert.equal(plugin.pendingSubtreeCut, null);
      transport.writeText = async function(text) { this.text = text; db.updateEntryProperties(f.source, { changedDuringWrite: true }); };
      assert.equal(await clipboard.cutEntryAttachments(plugin, f.source), false);
      assert.ok(attached(db.data, f.source).has(f.dad));
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
    } finally { f.close(); }
  });

  test(`${backend}: simultaneous cut pastes cannot move the same identities twice`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.source));
      const results = await Promise.allSettled([
        Promise.resolve().then(() => clipboard.pasteEntryAttachments(plugin, [f.target])),
        Promise.resolve().then(() => clipboard.pasteEntryAttachments(plugin, [f.other]))
      ]);
      assert.equal(results.filter(result => result.status === 'fulfilled' && result.value).length, 1);
      assert.ok(attached(db.data, f.target).has(f.dad));
      assert.ok(!attached(db.data, f.other).has(f.dad));
      assert.equal(plugin.pendingSubtreeCut, null);
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.other]));
      assert.ok(!attached(db.data, f.other).has(f.dad));
    } finally { f.close(); }
  });
}

test('recognized malformed, foreign-vault, inconsistent root and invalid record payloads reject without native or database changes', async () => {
  const f = await fixture();
  try {
    assert.ok(await clipboard.copyEntryAttachments(f.plugin, f.source));
    const original = envelope(f.plugin.graphClipboardTransport.text), before = snapshot(f.db.data);
    const cases = [systemClipboard.HEADER + '\n{', 'CANVAS_TAG_STUDIO_CLIPBOARD_V2\n{}'];
    for (const edit of [body => body.vaultId = 'other-vault', body => body.includeRoot = true,
      body => body.snapshot.records[0].bucket = 'entries', body => body.snapshot.records[0].target = 'unrelated',
      body => body.snapshot.tags.push(body.snapshot.tags[0]), body => body.snapshot.ids.push(body.sourceRoot.id),
      body => body.sourceRoot.type = 'custom', body => body.snapshot.nodes.push({ bucket: '_metaProperties', row: { id: 'injected' } })]) {
      const body = clone(original); edit(body); cases.push(wireText(body));
    }
    const { canvas } = nativeCanvas(f, 'test.canvas', []);
    registerNativeEntryClipboard(f.plugin, {});
    for (const text of cases.flatMap(text => [text, 'Dad · Mom\n\n' + text])) {
      f.plugin.graphClipboardTransport.text = text;
      assert.equal(await clipboard.pasteEntryAttachments(f.plugin, [f.target]), false);
      const pasted = event('paste', { 'text/plain': text }); f.events.get('paste')(pasted);
      assert.ok(pasted.stopped); assert.equal(canvas.nodes.size, 0);
      assert.deepEqual(snapshot(f.db.data), before);
    }
  } finally { f.close(); }
});

test('native plain-text history copies use fresh card IDs without attachments; completed and previous-session cuts become native copies', async () => {
  const f = await fixture();
  try {
    bindSource(f);
    const row = { id: 'card', type: 'text', text: 'retained native contents', x: 2, y: 3, width: 100, height: 80 };
    const source = nativeCanvas(f, 'source.canvas', [row]), dest = nativeCanvas(f, 'dest.canvas', []);
    registerNativeEntryClipboard(f.plugin, {});
    f.plugin.app.workspace.activeLeaf = source.leaf; source.canvas.selection.add(source.canvas.nodes.get('card'));
    const copyValues = {}; f.events.get('copy')(event('copy', copyValues));
    f.events.get('cut')(event('cut'));
    const cutText = f.plugin.graphClipboardTransport.text;
    f.plugin.app.workspace.activeLeaf = dest.leaf;
    f.events.get('paste')(event('paste', { 'text/plain': cutText }));
    assert.ok(dest.canvas.nodes.has('card')); assert.equal(f.plugin.pendingSubtreeCut, null);
    const dbBefore = snapshot(f.db.data);
    for (const text of [copyValues['text/plain'], cutText, cutText]) {
      dest.canvas.selection.clear();
      f.plugin.graphSubtreeClipboard = null; systemClipboard.initialize(f.plugin).cache = null;
      f.events.get('paste')(event('paste', { 'text/plain': text }));
    }
    assert.equal(dest.canvas.nodes.size, 4);
    assert.equal(new Set([...dest.canvas.nodes.values()].map(node => node.id)).size, 4);
    assert.ok([...dest.canvas.nodes.values()].every(node => node.getData().text === row.text));
    assert.deepEqual(snapshot(f.db.data), dbBefore);
    assert.equal(await dest.canvas.undo(), undefined, 'ordinary native copies retain ordinary native undo');
    assert.equal(dest.canvas.nodes.size, 3);
  } finally { f.close(); }
});

test('native selected paste rollback restores attachment patches, ticket authority and both history stacks if the native boundary fails', async () => {
  const f = await fixture();
  try {
    bindSource(f);
    const row = { id: 'card', type: 'text', text: 'native' };
    const { canvas } = nativeCanvas(f, 'source.canvas', [row, { ...row, id: 'target' }]);
    registerNativeEntryClipboard(f.plugin, {}); canvas.selection.add(canvas.nodes.get('card'));
    f.events.get('cut')(event('cut'));
    const text = f.plugin.graphClipboardTransport.text;
    canvas.selection.add(canvas.nodes.get('target'));
    const before = snapshot(f.db.data), undo = history.historyFor(f.plugin).undo.slice(), nativeHistory = canvas.history.data.slice();
    const push = canvas.pushHistory; canvas.pushHistory = () => { throw new Error('native boundary save failure'); };
    f.events.get('paste')(event('paste', { 'text/plain': text }));
    canvas.pushHistory = push;
    assert.deepEqual(snapshot(f.db.data), before);
    assert.deepEqual(history.historyFor(f.plugin).undo, undo);
    assert.deepEqual(canvas.history.data, nativeHistory);
    assert.equal((await systemClipboard.read(f.plugin)).mode, 'cut');
    assert.ok(f.plugin.pendingSubtreeCut);
    f.events.get('paste')(event('paste', { 'text/plain': text }));
    assert.equal(f.plugin.pendingSubtreeCut, null);
  } finally { f.close(); }
});

test('native write failure leaves the selected card, data, history and cut registry unchanged', async () => {
  const f = await fixture();
  try {
    bindSource(f); const row = { id: 'card', type: 'text', text: 'native' };
    const { canvas } = nativeCanvas(f, 'source.canvas', [row]);
    registerNativeEntryClipboard(f.plugin, {}); canvas.selection.add(canvas.nodes.get('card'));
    const before = snapshot(f.db.data), count = history.historyFor(f.plugin).undo.length;
    const cut = event('cut'); cut.clipboardData.setData = () => { throw new Error('OS clipboard write failed'); };
    f.events.get('cut')(cut);
    assert.ok(canvas.nodes.has('card'));
    assert.deepEqual(snapshot(f.db.data), before);
    assert.equal(history.historyFor(f.plugin).undo.length, count);
    assert.equal(f.plugin.pendingSubtreeCut, null);
  } finally { f.close(); }
});

test('stable vault origin is saved once and reused on a new plugin session; failed settings persistence publishes nothing', async () => {
  const f = await fixture();
  try {
    delete f.plugin.clipboardVaultId;
    let saved, writes = 0;
    f.plugin.saveSettings = async () => { saved = f.plugin.clipboardVaultId; };
    f.plugin.graphClipboardTransport.writeText = async () => { writes++; };
    await systemClipboard.initialize(f.plugin).ready;
    assert.ok(saved);
    const firstSession = systemClipboard.initialize(f.plugin).sessionId;
    systemClipboard.shutdown(f.plugin); f.plugin._systemGraphClipboard = null;
    await systemClipboard.initialize(f.plugin).ready;
    assert.equal(f.plugin.clipboardVaultId, saved);
    assert.notEqual(systemClipboard.initialize(f.plugin).sessionId, firstSession);
    f.plugin._systemGraphClipboard = null; delete f.plugin.clipboardVaultId;
    f.plugin.saveSettings = async () => { throw new Error('settings denied'); };
    assert.equal(await clipboard.copyEntryAttachments(f.plugin, f.source), false);
    assert.equal(writes, 0);
  } finally { f.close(); }
});

test('unload preserves later Canvas wrappers and makes retained clipboard hooks inert', async () => {
  const f = await fixture();
  try {
    bindSource(f); const row = { id: 'card', type: 'text', text: 'native' };
    const { canvas } = nativeCanvas(f, 'source.canvas', [row]);
    const bridge = registerNativeEntryClipboard(f.plugin, {});
    canvas.selection.add(canvas.nodes.get('card')); f.events.get('cut')(event('cut'));
    const ourUndo = canvas.undo;
    let laterCalls = 0;
    const later = function(...args) { laterCalls++; return ourUndo.apply(this, args); };
    canvas.undo = later;
    const detached = snapshot(f.db.data), graphUndo = history.historyFor(f.plugin).undo.length;
    bridge.dispose();
    assert.equal(canvas.undo, later);
    assert.equal(await canvas.undo(), undefined, 'retained hook delegates to native undo without replaying plugin data');
    assert.equal(laterCalls, 1);
    assert.deepEqual(snapshot(f.db.data), detached);
    assert.equal(history.historyFor(f.plugin).undo.length, graphUndo);
    assert.equal(f.plugin.pendingSubtreeCut, null);
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) test(`${backend}: plain graph copies and branch cuts attach to native selected cards with paired undo`, async () => {
  const f = await fixture(backend);
  try {
    const renderer = branchRenderer(f, f.dad);
    assert.ok(await clipboard.copySubtree(f.plugin, renderer));
    const text = f.plugin.graphClipboardTransport.text;
    const { canvas } = nativeCanvas(f, 'dest.canvas', [{ id: 'target', type: 'text', text: 'keep target identity' }]);
    registerNativeEntryClipboard(f.plugin, {}); canvas.selection.add(canvas.nodes.get('target'));
    const beforeCopy = snapshot(f.db.data);
    const copied = event('paste', { 'text/plain': text }); f.events.get('paste')(copied);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(copied.stopped); assert.equal(canvas.nodes.size, 1);
    const destination = f.db.data.entries.find(entry => entry.node_id === 'target').id;
    assert.ok(attached(f.db.data, destination).size);
    assert.equal(await canvas.undo(), true);
    assert.deepEqual(snapshot(f.db.data), beforeCopy);
    assert.ok(await clipboard.cutSubtree(f.plugin, renderer, { branchOnly: true }));
    const cutText = f.plugin.graphClipboardTransport.text, detached = snapshot(f.db.data);
    f.events.get('paste')(event('paste', { 'text/plain': cutText }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.plugin.pendingSubtreeCut, null);
    assert.ok(f.db.data.tags.some(tag => tag.id === f.dad));
    assert.equal(await canvas.undo(), true);
    assert.deepEqual(snapshot(f.db.data), detached);
    assert.equal((await systemClipboard.read(f.plugin)).mode, 'cut');
    assert.equal(await canvas.redo(), true);
    assert.equal((await systemClipboard.read(f.plugin)).mode, 'copy');
    assert.equal(canvas.nodes.get('target').getData().text, 'keep target identity');
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) {
  for (const kind of ['tag', 'entry', 'branch']) test(`${backend}: ${kind} reference paste shares existing identities and preserves source data`, async () => {
    const f = await fixture(backend), { db, plugin } = f;
    try {
      const renderer = branchRenderer(f, kind === 'entry' ? f.source : f.dad, kind === 'entry' ? 'entry' : 'tag');
      assert.ok(await clipboard.copySubtree(plugin, renderer, { branchOnly: kind === 'branch' }));
      const clipboardText = plugin.graphClipboardTransport.text;
      db.updateTagProperties(f.mom, { editedAfterCopy: true });
      db.updateTagParentRecord(f.dad, f.mom, { properties: { weight: 99 } });
      const originalIds = db.data.tags.map(tag => tag.id), before = snapshot(db.data);
      renderer.selectedNode = { id: `entry:${f.target}`, rawId: f.target, entityType: 'entry' };
      const key = { ...event('keydown', {}, renderer.canvas), key: 'v', metaKey: true, shiftKey: true };
      assert.ok(clipboard.handleSubtreeCutPasteKey(plugin, key));
      await plugin._graphHistoryOperation?.done;
      assert.deepEqual(db.data.tags.map(tag => tag.id), originalIds);
      assert.ok(attached(db.data, f.target).has(kind === 'branch' ? f.mom : f.dad));
      assert.ok(attached(db.data, f.source).has(f.dad));
      assert.ok(records(db.data).some(row => row.source === f.dad && row.target === f.mom && row.row.properties?.weight === 99));
      assert.ok(!records(db.data).some(row => row.source === f.dad && row.target === f.mom && row.row.properties?.weight === 3), 'reference paste does not restore stale internal relations');
      assert.equal(db.data.tags.find(tag => tag.id === f.mom).properties.editedAfterCopy, true);
      assert.equal(plugin.graphClipboardTransport.text, clipboardText);
      const linked = snapshot(db.data);
      assert.ok(await history.replayGraphHistory(plugin));
      assert.deepEqual(snapshot(db.data), before);
      assert.ok(await history.replayGraphHistory(plugin, true));
      assert.deepEqual(snapshot(db.data), linked);
      renderer.selectedNode = { id: `entry:${f.other}`, rawId: f.other, entityType: 'entry' };
      assert.ok(await clipboard.pasteSubtree(plugin, renderer));
      assert.ok(db.data.tags.length > originalIds.length, 'ordinary paste still creates fresh instances');
    } finally { f.close(); }
  });

  test(`${backend}: gallery Shift+V shares nodes across targets without consuming the copy or overwriting node properties`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      const data = clone(db.data);
      for (const id of [f.target, f.other]) Object.assign(data.entries.find(row => row.id === id), { canvas_path: 'test.canvas', node_id: id, node_type: 'text' });
      db.applyGraphClipboardPatch(createScopedPatch(db.data, data));
      plugin.getNodeByCanvasPathNodeId = async (_, id) => ({ id, type: 'text' });
      assert.ok(await clipboard.copyEntryAttachments(plugin, f.source));
      plugin.getEntryDetails = (_, nodeId) => ({ entry: db.data.entries.find(row => row.id === nodeId) });
      const view = { plugin, isGalleryEditableKeyTarget: target => !!target.editable, isGalleryKeyboardContext: () => true,
        getSelectedTagTargets: () => [f.target, f.other].map(id => ({ canvasPath: 'test.canvas', nodeId: id })),
        stopGalleryEvent: e => { e.preventDefault(); e.stopImmediatePropagation(); } };
      plugin.app.workspace.activeLeaf.view = view;
      const count = db.data.tags.length;
      const pasted = { ...event('keydown'), metaKey: true, shiftKey: true, key: 'v' };
      assert.ok(handleGalleryClipboardKey(view, pasted));
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(pasted.stopped);
      assert.equal(db.data.tags.length, count);
      for (const id of [f.target, f.other]) assert.ok(attached(db.data, id).has(f.dad));
      assert.ok(attached(db.data, f.source).has(f.dad));
      assert.equal(handleGalleryClipboardKey(view, { ...pasted, defaultPrevented: false, target: { editable: true } }), false);
    } finally { f.close(); }
  });

  test(`${backend}: native Canvas Shift+V links attachments onto a selected card and retains paired native undo`, async () => {
    const f = await fixture(backend);
    try {
      assert.ok(await clipboard.copyEntryAttachments(f.plugin, f.source));
      const { canvas } = nativeCanvas(f, 'target.canvas', [{ id: 'target', type: 'text', text: 'keep' }]);
      registerNativeEntryClipboard(f.plugin, {}); canvas.selection.add(canvas.nodes.get('target'));
      const before = snapshot(f.db.data), count = f.db.data.tags.length;
      const pasted = { ...event('keydown'), metaKey: true, shiftKey: true, key: 'v' };
      f.events.get('keydown')(pasted);
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(pasted.stopped);
      assert.equal(f.db.data.tags.length, count);
      const entry = f.db.data.entries.find(row => row.canvas_path === 'target.canvas' && row.node_id === 'target');
      assert.ok(attached(f.db.data, entry.id).has(f.dad));
      assert.equal(canvas.nodes.size, 1); assert.equal(canvas.nodes.get('target').getData().text, 'keep');
      assert.ok(await canvas.undo()); assert.deepEqual(snapshot(f.db.data), before);
      assert.ok(await canvas.redo()); assert.ok(attached(f.db.data, entry.id).has(f.dad));
      const unchanged = snapshot(f.db.data);
      f.events.get('keydown')({ ...event('keydown', {}, { editable: true }), key: 'v', metaKey: true, shiftKey: true });
      await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(snapshot(f.db.data), unchanged);
    } finally { f.close(); }
  });
}

test('reference paste rejects missing identities without mutation and leaves cut move tickets under their existing rules', async () => {
  const f = await fixture();
  try {
    assert.ok(await clipboard.copyEntryAttachments(f.plugin, f.source));
    f.db.deleteTagDefinitionById(f.mom);
    const before = snapshot(f.db.data);
    assert.equal(await clipboard.pasteEntryAttachments(f.plugin, [f.target], { link: true }), false);
    assert.deepEqual(snapshot(f.db.data), before);
    assert.ok(await clipboard.cutEntryAttachments(f.plugin, f.source));
    assert.ok(await clipboard.pasteEntryAttachments(f.plugin, [f.target], { link: true }));
    assert.equal(f.plugin.pendingSubtreeCut, null);
    assert.ok(attached(f.db.data, f.target).has(f.dad));
    assert.equal(attached(f.db.data, f.source).size, 0);
  } finally { f.close(); }
});

test('reference paste does not reintroduce stale managed relations inside shared nodes', () => {
  const data = { entries: [{ id: 's' }, { id: 't' }], tags: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    tag_entries: [{ entry_id: 's', tag_id: 'a', relationType: 'owns' }], tag_parents: [{ parent_id: 'a', child_id: 'b', relationType: 'child' }],
    full_graph: { nodes: [], edges: [] }, _metaProperties: { __tagstudio_family_relations: {
      definitions: [{ sourceTagId: 'a', targetTagId: 'b', relationLabel: 'child' }], materializations: []
    } } };
  const snapshot = domain.captureEntryAttachments(data, 's');
  data._metaProperties.__tagstudio_family_relations = { definitions: [], materializations: [] };
  data.tag_parents = [];
  const result = domain.prepareEntryPaste(data, { mode: 'copy', snapshot }, ['t'], undefined, { link: true });
  assert.deepEqual(result.data._metaProperties, data._metaProperties);
  assert.deepEqual(result.data.tag_parents, []);
  assert.ok(result.data.tag_entries.some(row => row.entry_id === 't' && row.tag_id === 'a'));
  assert.deepEqual(result.data.tags, data.tags);
});

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: successive Entry cuts publish immediately and undo each transfer without a cut lock`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      const before = snapshot(db.data), transport = plugin.graphClipboardTransport;
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.source));
      const first = transport.text;
      assert.equal(attached(db.data, f.source).size, 0);
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.other));
      const second = transport.text;
      assert.notEqual(second, first);
      assert.equal(attached(db.data, f.other).size, 0);
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      assert.equal((await systemClipboard.read(plugin)).mode, 'cut');
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.target]));
      assert.ok(attached(db.data, f.target).has(f.mom));
      transport.text = first;
      assert.equal((await systemClipboard.read(plugin)).mode, 'cut');
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.source]));
      assert.ok(attached(db.data, f.source).has(f.dad));
      assert.ok(attached(db.data, f.source).has(f.preset));
      const moved = snapshot(db.data);
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      assert.ok(await history.replayGraphHistory(plugin));
      assert.ok(await history.replayGraphHistory(plugin));
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      assert.ok(await history.replayGraphHistory(plugin));
      assert.ok(await history.replayGraphHistory(plugin));
      assert.deepEqual(snapshot(db.data), before);
      for (let i = 0; i < 4; i++) assert.ok(await history.replayGraphHistory(plugin, true));
      assert.deepEqual(snapshot(db.data), moved);
      assert.equal(transport.text, first, 'history leaves the system clipboard alone');
    } finally { f.close(); }
  });

  for (const branchOnly of [false, true]) test(`${backend}: successive graph ${branchOnly ? 'branch' : 'Tag'} cuts never require finishing the earlier cut`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      const child = db.upsertTagDefinition('Second branch child', { forceNewInstance: true }).id;
      db.addTagParent(f.outside, child, { relationType: 'second-child', exactEndpoints: true });
      const renderer = branchRenderer(f, f.dad);
      history.historyFor(plugin).undo.length = 0;
      assert.ok(await clipboard.cutSubtree(plugin, renderer, { branchOnly }));
      const first = plugin.graphClipboardTransport.text;
      renderer.selectedNode = { id: `tag:${f.outside}`, rawId: f.outside, entityType: 'tag' };
      assert.ok(await clipboard.cutSubtree(plugin, renderer, { branchOnly }));
      const second = plugin.graphClipboardTransport.text;
      assert.notEqual(first, second);
      assert.equal(clipboard.handleSubtreeCutPasteKey(plugin, { ...event('keydown', {}, renderer.canvas), key: 'Escape' }), false);
      assert.equal(plugin.graphClipboardTransport.text, second);
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      const held = systemClipboard.protectedCuts(plugin).flatMap(cut => [...cut.componentIds].map(id => ({ id, rawId: id, entityType: 'tag' })));
      assert.equal(require('../src/domain/services/graph/graph-node-removal-service.js').finalizeDetachedGraphNodes(plugin, held).attempted, 0);
      renderer.selectedNode = { id: `entry:${f.target}`, rawId: f.target, entityType: 'entry' };
      plugin.graphClipboardTransport.text = first;
      assert.ok(await clipboard.pasteSubtree(plugin, renderer));
      assert.ok(attached(db.data, f.target).has(branchOnly ? f.mom : f.dad));
      renderer.selectedNode = { id: `entry:${f.source}`, rawId: f.source, entityType: 'entry' };
      plugin.graphClipboardTransport.text = second;
      assert.ok(await clipboard.pasteSubtree(plugin, renderer));
      assert.ok(attached(db.data, f.source).has(branchOnly ? child : f.outside));
      assert.ok(await history.replayGraphHistory(plugin));
      assert.ok(await history.replayGraphHistory(plugin));
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      assert.ok(await history.replayGraphHistory(plugin, true));
      assert.ok(await history.replayGraphHistory(plugin, true));
      assert.equal(systemClipboard.protectedCuts(plugin).length, 0);
    } finally { f.close(); }
  });

  test(`${backend}: consecutive native Canvas cuts publish both cards and retain paired move history`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      bindSource(f);
      const data = clone(db.data);
      Object.assign(data.entries.find(row => row.id === f.other), { canvas_path: 'source.canvas', node_id: 'other-card', node_type: 'text' });
      db.applyGraphClipboardPatch(createScopedPatch(db.data, data));
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data);
      const source = nativeCanvas(f, 'source.canvas', [{ id: 'card', type: 'text', text: 'first' }, { id: 'other-card', type: 'text', text: 'second' }]);
      const dest = nativeCanvas(f, 'dest.canvas', []);
      registerNativeEntryClipboard(plugin, {});
      plugin.app.workspace.activeLeaf = source.leaf;
      source.canvas.selection.add(source.canvas.nodes.get('card'));
      f.events.get('cut')(event('cut'));
      const first = plugin.graphClipboardTransport.text;
      assert.ok(!source.canvas.nodes.has('card'));
      source.canvas.selection.add(source.canvas.nodes.get('other-card'));
      f.events.get('cut')(event('cut'));
      const second = plugin.graphClipboardTransport.text;
      assert.notEqual(first, second);
      assert.equal(source.canvas.nodes.size, 0);
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      f.events.get('keydown')({ ...event('keydown'), key: 'Escape' });
      assert.equal(plugin.graphClipboardTransport.text, second);
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      plugin.app.workspace.activeLeaf = dest.leaf;
      f.events.get('paste')(event('paste', { 'text/plain': second }));
      dest.canvas.selection.clear();
      f.events.get('paste')(event('paste', { 'text/plain': first }));
      assert.ok(dest.canvas.nodes.has('card')); assert.ok(dest.canvas.nodes.has('other-card'));
      assert.equal(db.data.entries.find(row => row.id === f.source).canvas_path, 'dest.canvas');
      assert.equal(db.data.entries.find(row => row.id === f.other).canvas_path, 'dest.canvas');
      assert.ok(await dest.canvas.undo());
      assert.ok(await dest.canvas.undo());
      assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
      assert.ok(await source.canvas.undo());
      assert.ok(await source.canvas.undo());
      assert.deepEqual(snapshot(db.data), before);
      assert.equal(source.canvas.nodes.size, 2);
    } finally { f.close(); }
  });
}

for (const backend of ['json', 'ladybug']) test(`${backend}: Gallery Cmd+X can cut the next selected card immediately and Escape leaves both cuts usable`, async () => {
  const f = await fixture(backend), { plugin, db } = f;
  try {
    const data = clone(db.data);
    for (const id of [f.source, f.other]) Object.assign(data.entries.find(row => row.id === id), { canvas_path: 'cards.canvas', node_id: id, node_type: 'text' });
    db.applyGraphClipboardPatch(createScopedPatch(db.data, data));
    plugin.getNodeByCanvasPathNodeId = async (_, id) => ({ id, type: 'text' });
    plugin.getEntryDetails = (_, id) => ({ entry: db.data.entries.find(row => row.id === id) });
    let selected = f.source;
    const view = { plugin, isGalleryEditableKeyTarget: () => false, isGalleryKeyboardContext: () => true,
      getSelectedTagTargets: () => [{ canvasPath: 'cards.canvas', nodeId: selected }],
      stopGalleryEvent: e => { e.preventDefault(); e.stopImmediatePropagation(); } };
    plugin.app.workspace.activeLeaf.view = view;
    const texts = [];
    for (const id of [f.source, f.other]) {
      selected = id;
      const cut = { ...event('keydown'), key: 'x', metaKey: true };
      assert.ok(handleGalleryClipboardKey(view, cut));
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(cut.stopped);
      assert.equal(attached(db.data, id).size, 0);
      texts.push(plugin.graphClipboardTransport.text);
    }
    assert.notEqual(texts[0], texts[1]);
    assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
    const escape = { ...event('keydown'), key: 'Escape' };
    assert.equal(handleGalleryClipboardKey(view, escape), false);
    assert.ok(!escape.stopped);
    assert.equal(plugin.graphClipboardTransport.text, texts[1]);
    for (const text of texts) assert.equal(systemClipboard.decode(plugin, text).mode, 'cut');
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: clipboard previews list node names and retain legacy and CRLF payload support`, async () => {
    const f = await fixture(backend), { plugin } = f;
    try {
      const renderer = branchRenderer(f, f.dad);
      for (const kind of ['tag', 'entry', 'branch']) {
        assert.ok(kind === 'entry' ? await clipboard.copyEntryAttachments(plugin, f.source)
          : await clipboard.copySubtree(plugin, renderer, { branchOnly: kind === 'branch' }));
        const text = plugin.graphClipboardTransport.text, body = envelope(text);
        const names = body.snapshot.tags.map(tag => tag.name);
        if (kind === 'entry') names.unshift(body.snapshot.entry.name);
        assert.equal(text.split('\n')[0], names.join(' · '));
        assert.ok(text.includes('\n\n' + systemClipboard.HEADER + '\n'));
        if (kind === 'branch') assert.equal(text.split('\n')[0], 'Mom', 'the selected Dad root is omitted');
        for (const restored of [text, wireText(body), text.replace(/\n/g, '\r\n')]) {
          systemClipboard.initialize(plugin).cache = null; plugin.graphSubtreeClipboard = null;
          assert.ok(systemClipboard.isClipboardText(restored));
          assert.deepEqual(systemClipboard.decode(plugin, restored).snapshot, body.snapshot);
        }
      }
      renderer.selectedNode = { id: `entry:${f.source}`, rawId: f.source, entityType: 'entry' };
      assert.ok(await clipboard.copySubtree(plugin, renderer, { branchOnly: true }));
      assert.ok(!plugin.graphClipboardTransport.text.split('\n')[0].includes('Source'), 'Entry branch root is also omitted');
      assert.equal(systemClipboard.isClipboardText('ordinary text mentioning ' + systemClipboard.HEADER), false);
      assert.equal(systemClipboard.isClipboardText('Dad · Mom'), false);
    } finally { f.close(); }
  });

  test(`${backend}: changing a readable preview does not change a cut snapshot or replay authority`, async () => {
    const f = await fixture(backend), { plugin, db } = f;
    try {
      assert.ok(await clipboard.cutEntryAttachments(plugin, f.source));
      const original = plugin.graphClipboardTransport.text, body = envelope(original);
      const restored = 'Renamed preview only\r\n\r\n' + systemClipboard.HEADER + '\r\n' + JSON.stringify(body, null, 2).replace(/\n/g, '\r\n');
      plugin.graphClipboardTransport.text = restored;
      assert.equal((await systemClipboard.read(plugin)).mode, 'cut');
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.target]));
      assert.ok(attached(db.data, f.target).has(f.dad));
      assert.equal(db.data.tags.find(tag => tag.id === f.dad).name, 'Dad');
      plugin.graphClipboardTransport.text = original;
      assert.equal((await systemClipboard.read(plugin)).mode, 'copy');
      assert.ok(await clipboard.pasteEntryAttachments(plugin, [f.other]));
      assert.ok(!attached(db.data, f.other).has(f.dad), 'completed cut history still copies fresh instances');
    } finally { f.close(); }
  });
}

test('preview names cannot introduce extra marker lines, including a node literally named after the marker', async () => {
  const f = await fixture();
  try {
    const data = clone(f.db.data);
    data.tags.find(tag => tag.id === f.dad).name = 'Dád\nParent';
    data.tags.find(tag => tag.id === f.mom).name = systemClipboard.HEADER;
    f.db.applyGraphClipboardPatch(createScopedPatch(f.db.data, data));
    const renderer = branchRenderer(f, f.dad);
    assert.ok(await clipboard.copySubtree(f.plugin, renderer));
    const text = f.plugin.graphClipboardTransport.text;
    assert.ok(text.split('\n')[0].startsWith('Dád Parent · '));
    assert.equal(envelope(text).snapshot.tags.find(tag => tag.id === f.dad).name, 'Dád\nParent');
    assert.ok(await clipboard.copySubtree(f.plugin, renderer, { branchOnly: true }));
    const reserved = f.plugin.graphClipboardTransport.text;
    assert.ok(reserved.startsWith(systemClipboard.HEADER + '\n\n' + systemClipboard.HEADER + '\n'));
    assert.equal(systemClipboard.decode(f.plugin, reserved).snapshot.tags[0].name, systemClipboard.HEADER);
  } finally { f.close(); }
});

for (const backend of ['json', 'ladybug']) for (const mode of ['copy', 'cut']) for (const targetType of ['tag', 'entry']) {
  test(`${backend}: ${mode} a Tag branch with card-scoped children onto ${targetType}`, async () => {
    const f = await fixture(backend), { db, plugin } = f;
    try {
      const next = clone(db.data);
      const removeRootChild = row => row.source === f.dad && row.target === f.mom;
      for (const bucket of ['tag_parents', 'tag_compositions', 'instance_attr']) {
        const rows = new Set(domain.connectionRecords(next).filter(row => row.bucket === bucket && removeRootChild(row)).map(row => row.row));
        if (next[bucket]) next[bucket] = next[bucket].filter(row => !rows.has(row));
      }
      for (const bucket of ['full_graph', 'full_graph_state']) if (next[bucket]) {
        const rows = new Set(domain.connectionRecords(next).filter(row => row.bucket === bucket && removeRootChild(row)).map(row => row.row));
        next[bucket].edges = next[bucket].edges.filter(row => !rows.has(row));
      }
      next.tag_compositions.push(
        { entry_id: f.source, subject_id: f.dad, attribute_id: f.mom, rel_type: 'card-child', properties: { nested: { weight: [2, 3] } } },
        { entry_id: f.source, subject_id: f.mom, attribute_id: f.outside, rel_type: 'card-child', properties: { depth: 2 } },
        { entry_id: f.other, subject_id: f.dad, attribute_id: f.preset, rel_type: 'card-child', properties: { otherCard: true } }
      );
      assert.ok(db.applyGraphClipboardPatch(createScopedPatch(db.data, next)));
      const destinationId = targetType === 'tag' ? db.upsertTagDefinition('Scoped destination', { forceNewInstance: true }).id : f.target;
      const renderer = branchRenderer(f, f.dad);
      renderer.editorView.session.contextId = f.source;
      renderer.config.fixedRelationType = 'card-child';
      history.historyFor(plugin).undo.length = 0;
      const before = snapshot(db.data);
      assert.ok(await (mode === 'copy' ? clipboard.copySubtree(plugin, renderer, { branchOnly: true }) : clipboard.cutSubtree(plugin, renderer, { branchOnly: true })));
      const captured = plugin.graphSubtreeClipboard.snapshot;
      assert.equal(captured.sourceEntryId, f.source);
      assert.deepEqual(new Set(captured.ids), new Set([f.mom, f.outside]));
      assert.ok(!captured.ids.includes(f.dad)); assert.ok(!captured.ids.includes(f.preset));
      assert.ok(captured.records.every(record => !record.row.entry_id || record.row.entry_id === f.source));
      const text = plugin.graphClipboardTransport.text;
      plugin.graphSubtreeClipboard = null; systemClipboard.initialize(plugin).cache = null;
      renderer.selectedNode = { id: `${targetType}:${destinationId}`, rawId: destinationId, entityType: targetType };
      renderer.editorView.session.contextId = f.target;
      assert.ok(await clipboard.pasteSubtree(plugin, renderer));
      const rootEdge = records(db.data).find(record => record.source === destinationId && record.name === 'card-child');
      assert.ok(rootEdge);
      assert.deepEqual(rootEdge.row.properties.nested, { weight: [2, 3] });
      assert.equal(rootEdge.target === f.mom, mode === 'cut');
      assert.equal(rootEdge.row.entry_id, f.target);
      assert.ok(records(db.data).some(record => record.source === rootEdge.target && record.name === 'card-child' && record.row.properties.depth === 2));
      assert.ok(records(db.data).some(record => record.source === f.dad && record.target === f.preset && record.row.entry_id === f.other));
      assert.ok(db.data.tags.some(row => row.id === f.dad));
      assert.deepEqual(db.data.fields, before.fields);
      const after = snapshot(db.data);
      assert.ok(await history.replayGraphHistory(plugin));
      if (mode === 'cut') assert.ok(await history.replayGraphHistory(plugin));
      assert.deepEqual(snapshot(db.data), before);
      assert.ok(await history.replayGraphHistory(plugin, true));
      if (mode === 'cut') assert.ok(await history.replayGraphHistory(plugin, true));
      assert.deepEqual(snapshot(db.data), after);
      assert.equal(plugin.graphClipboardTransport.text, text);
    } finally { f.close(); }
  });
}

test('card-scoped branch capture handles both attribute buckets and preserves incoming and other-card links', () => {
  for (const bucket of ['tag_compositions', 'instance_attr']) {
    const data = { tags: ['root', 'child', 'grandchild', 'parent', 'other-child', 'destination'].map(id => ({ id, name: id })),
      entries: [{ id: 'card' }, { id: 'other-card' }, { id: 'target-card' }],
      [bucket]: [
        { entry_id: 'card', subject_id: 'root', attribute_id: 'child', rel_type: 'child', properties: { nested: [1, { x: 2 }] } },
        { entry_id: 'card', subject_id: 'child', attribute_id: 'grandchild', rel_type: 'child' },
        { entry_id: 'card', subject_id: 'parent', attribute_id: 'root', rel_type: 'child' },
        { entry_id: 'card', subject_id: 'child', attribute_id: 'root', rel_type: 'cycle' },
        { entry_id: 'other-card', subject_id: 'root', attribute_id: 'other-child', rel_type: 'child' }
      ] };
    const captured = domain.captureNodeBranch(data, 'root', { entryId: 'card' });
    assert.deepEqual(new Set(captured.ids), new Set(['child', 'grandchild']));
    const detached = domain.prepareBranchCut(data, captured);
    assert.equal(detached[bucket].length, 3);
    assert.ok(detached[bucket].some(row => row.subject_id === 'parent' && row.attribute_id === 'root'));
    assert.ok(detached[bucket].some(row => row.subject_id === 'child' && row.attribute_id === 'root'));
    assert.ok(detached[bucket].some(row => row.entry_id === 'other-card'));
    const moved = domain.prepareBranchPaste(detached, { mode: 'cut', snapshot: captured }, 'destination', undefined, null,
      { destinationEntryId: 'target-card' }).data;
    assert.ok(moved[bucket].some(row => row.entry_id === 'target-card' && row.subject_id === 'destination' && row.attribute_id === 'child'));
    assert.ok(moved[bucket].some(row => row.entry_id === 'target-card' && row.subject_id === 'child' && row.attribute_id === 'grandchild'));
  }
});

async function nativeBatchFixture(backend) {
  const f = await fixture(backend, true), { db, plugin } = f;
  const nodes = [deletionCard('a'), { ...deletionCard('b'), x: 240, y: 80 }, { ...deletionCard('empty'), x: -120 }];
  const entries = nodes.slice(0, 2).map(node => db.ensureEntryForNode('source.canvas', node));
  const exclusive = db.upsertTagDefinition('Exclusive', { forceNewInstance: true }).id;
  const shared = db.upsertTagDefinition('Shared', { forceNewInstance: true }).id;
  db.addTagToEntryById(entries[0], exclusive);
  for (const id of entries) db.addTagToEntryById(id, shared);
  db.updateTagProperties(exclusive, { nested: { preserved: ['value'] } });
  db.upsertField(entries[0], 'Status', 'keep');
  const source = nativeCanvas(f, 'source.canvas', nodes), dest = nativeCanvas(f, 'dest.canvas', [deletionCard('destination')]);
  source.canvas.importData({ edges: [{ id: 'inside', fromNode: 'a', toNode: 'b', label: 'keep', fromSide: 'right', toSide: 'left' }] }, false);
  source.canvas.pushHistory(clone(source.canvas.getData()));
  for (const { canvas } of [source, dest]) {
    canvas.getViewportBBox = () => ({ minX: 0, minY: 0, maxX: 800, maxY: 600 });
    canvas.deselectAll = () => canvas.selection.clear();
    canvas.select = node => canvas.selection.add(node);
  }
  const controller = registerNativeEntryClipboard(plugin, {});
  plugin.app.workspace.activeLeaf = source.leaf;
  nodes.forEach(node => source.canvas.select(source.canvas.nodes.get(node.id)));
  history.historyFor(plugin).undo.length = 0;
  return { ...f, source, dest, entries, exclusive, shared, nodes, controller };
}

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: card lookup and creation require an exact Canvas Entry path`, async () => {
    const f = await nativeBatchFixture(backend), { db, entries, nodes } = f;
    try {
      const legacyPaths = ['__tagstudio_vault_file__', ''];
      const next = clone(db.data);
      entries.forEach((id, index) => {
        next.entries.find(entry => entry.id === id).canvas_path = legacyPaths[index];
      });
      assert.equal(db.applyGraphClipboardPatch(createScopedPatch(db.data, next)), true);
      const before = snapshot(db.data);
      for (const [index, id] of entries.entries()) {
        const node = nodes[index];
        assert.equal(db.getEntryDetails('source.canvas', node.id), null);
        const boundId = db.ensureEntryForNode('source.canvas', node);
        assert.notEqual(boundId, id);
        assert.equal(db.getEntryDetails('source.canvas', node.id)?.entry.id, boundId);
        assert.deepEqual(db.data.entries.find(entry => entry.id === id), before.entries.find(entry => entry.id === id));
      }
      assert.deepEqual(db.data.tag_entries, before.tag_entries);
      assert.deepEqual(db.data.fields, before.fields);
    } finally { f.close(); }
  });

  for (const sameCanvas of [false, true]) test(`${backend}: batch Canvas cut preserves exclusive/shared identities and layout ${sameCanvas ? 'in place' : 'across canvases'}`, async () => {
    const f = await nativeBatchFixture(backend), { plugin, db, source, dest, entries, exclusive, shared } = f;
    try {
      const before = snapshot(db.data), nativeBefore = clone(source.canvas.getData());
      const cut = event('cut'); f.events.get('cut')(cut);
      assert.ok(cut.stopped); assert.equal(source.canvas.nodes.size, 0);
      assert.equal(source.canvas.edges.size, 0);
      assert.deepEqual(db.data.tags, before.tags, 'even the last attached instance survives');
      assert.equal(db.data.entries.length, 2, 'untagged cards need no Entries');
      assert.equal(attached(db.data, entries[0]).size, 0);
      assert.equal(systemClipboard.protectedCuts(plugin).length, 1);
      const held = [...plugin.pendingSubtreeCut.componentIds].map(id => ({ id, rawId: id, entityType: 'tag' }));
      assert.equal(require('../src/domain/services/graph/graph-node-removal-service.js').finalizeDetachedGraphNodes(plugin, held).attempted, 0);
      const text = plugin.graphClipboardTransport.text;
      const target = sameCanvas ? source : dest;
      plugin.app.workspace.activeLeaf = target.leaf;
      if (!sameCanvas) target.canvas.select(target.canvas.nodes.get('destination'));
      // Decode from plain text rather than relying on the runtime object cache.
      plugin._systemGraphClipboard.cache = null;
      f.events.get('paste')(event('paste', { 'text/plain': text }));
      for (const node of f.nodes) assert.ok(target.canvas.nodes.has(node.id));
      assert.equal(target.canvas.edges.get('inside').label, 'keep');
      const pasted = target.canvas.getData().nodes;
      assert.equal(pasted.find(n => n.id === 'b').x - pasted.find(n => n.id === 'a').x, 240);
      assert.equal(pasted.find(n => n.id === 'b').y - pasted.find(n => n.id === 'a').y, 80);
      assert.deepEqual(attached(db.data, entries[0]), new Set([exclusive, shared]));
      assert.deepEqual(attached(db.data, entries[1]), new Set([shared]));
      assert.deepEqual(db.data.tags, before.tags);
      assert.deepEqual(db.data.fields, before.fields);
      for (const id of entries) assert.equal(db.data.entries.find(e => e.id === id).canvas_path, sameCanvas ? 'source.canvas' : 'dest.canvas');
      assert.equal(systemClipboard.protectedCuts(plugin).length, 0);
      const moved = snapshot(db.data), nativeMoved = clone(target.canvas.getData());
      assert.ok(await target.canvas.undo());
      assert.equal(systemClipboard.protectedCuts(plugin).length, 1);
      assert.ok(!target.canvas.nodes.has('a'));
      assert.ok(await source.canvas.undo());
      assert.deepEqual(snapshot(db.data), before); assert.deepEqual(source.canvas.getData(), nativeBefore);
      assert.ok(await source.canvas.redo()); assert.ok(await target.canvas.redo());
      assert.deepEqual(snapshot(db.data), moved); assert.deepEqual(target.canvas.getData(), nativeMoved);
      assert.equal(plugin.graphClipboardTransport.text, text);
      await settledDeletion();
      assert.deepEqual(snapshot(db.data), moved, 'queued deletion cleanup cannot run after cut');
    } finally { f.close(); }
  });

  test(`${backend}: batch paste remaps IDs claimed by destination Entries with no native cards`, async () => {
    const f = await nativeBatchFixture(backend), { plugin, db, source, dest, entries, exclusive, shared } = f;
    try {
      const reserved = ['a', 'empty'].map(nodeId => db.ensureEntryForNode('dest.canvas', deletionCard(nodeId)));
      db.updateEntryProperties(reserved[0], { status: 'Keep the destination Entry' });
      const before = snapshot(db.data), nativeSource = clone(source.canvas.getData()), nativeDest = clone(dest.canvas.getData());
      f.events.get('cut')(event('cut'));
      const text = plugin.graphClipboardTransport.text;
      plugin.app.workspace.activeLeaf = dest.leaf;
      f.events.get('paste')(event('paste', { 'text/plain': text }));

      const moved = snapshot(db.data), nativeMoved = clone(dest.canvas.getData());
      const movedA = nativeMoved.nodes.find(node => node.text === 'a');
      const movedEmpty = nativeMoved.nodes.find(node => node.text === 'empty');
      assert.notEqual(movedA.id, 'a');
      assert.notEqual(movedEmpty.id, 'empty');
      assert.ok(dest.canvas.nodes.has('b'));
      assert.equal(dest.canvas.selection.size, 3);
      assert.deepEqual(dest.canvas.edges.get('inside'), { ...nativeSource.edges[0], fromNode: movedA.id });
      assert.equal(db.getEntryDetails('dest.canvas', movedA.id)?.entry.id, entries[0]);
      assert.equal(db.getEntryDetails('dest.canvas', 'b')?.entry.id, entries[1]);
      assert.equal(db.getEntryDetails('dest.canvas', movedEmpty.id), null);
      for (const id of reserved) assert.deepEqual(moved.entries.find(row => row.id === id), before.entries.find(row => row.id === id));
      assert.deepEqual(attached(db.data, entries[0]), new Set([exclusive, shared]));
      assert.deepEqual(moved.fields, before.fields);
      assert.equal(systemClipboard.protectedCuts(plugin).length, 0);

      assert.ok(await dest.canvas.undo());
      assert.deepEqual(dest.canvas.getData(), nativeDest);
      assert.equal(systemClipboard.decode(plugin, text).mode, 'cut');
      assert.ok(await source.canvas.undo());
      assert.deepEqual(source.canvas.getData(), nativeSource);
      assert.deepEqual(snapshot(db.data), before);
      assert.ok(await source.canvas.redo());
      assert.ok(await dest.canvas.redo());
      assert.deepEqual(dest.canvas.getData(), nativeMoved);
      assert.deepEqual(snapshot(db.data), moved);
    } finally { f.close(); }
  });

  for (const phase of ['cut', 'paste']) for (const failure of ['database', 'native']) test(`${backend}: batch ${phase} rolls back all cards and tags on ${failure} failure`, async () => {
    const f = await nativeBatchFixture(backend), { plugin, db, source, dest } = f;
    let restore;
    try {
      if (phase === 'paste') { f.events.get('cut')(event('cut')); plugin.app.workspace.activeLeaf = dest.leaf; }
      const target = phase === 'cut' ? source : dest;
      const before = snapshot(db.data), nativeBefore = clone(target.canvas.getData());
      const state = history.historyFor(plugin), undo = state.undo.slice(), redo = state.redo.slice();
      const tickets = systemClipboard.ticketStates(plugin), nativeHistory = target.canvas.history.data.slice();
      const record = f.controller.records.get(target.canvas);
      if (failure === 'database') {
        let failed = false;
        if (db._lbugConn) {
          const query = db._lbugConn.query;
          db._lbugConn.query = function(statement, ...args) {
            if (statement === 'COMMIT' && !failed) { failed = true; throw new Error('Injected batch commit failure'); }
            return query.call(this, statement, ...args);
          };
          restore = () => { db._lbugConn.query = query; db._refreshProjectionSync(); };
        } else {
          const save = db._save;
          db._save = function(...args) {
            if (!failed) { failed = true; throw new Error('Injected batch JSON save failure'); }
            return save.apply(this, args);
          };
          restore = () => { db._save = save; db._load(); };
        }
      } else {
        const save = record.saveOriginal;
        record.saveOriginal = () => { throw new Error('Injected batch native save failure'); };
        restore = () => { record.saveOriginal = save; };
      }
      f.events.get(phase)(event(phase, phase === 'paste' ? { 'text/plain': plugin.graphClipboardTransport.text } : {}));
      restore(); restore = null;
      assert.deepEqual(snapshot(db.data), before); assert.deepEqual(target.canvas.getData(), nativeBefore);
      assert.deepEqual(target.canvas.history.data, nativeHistory);
      assert.deepEqual(state.undo, undo); assert.deepEqual(state.redo, redo);
      for (const [id, status] of tickets) assert.equal(systemClipboard.ticketStates(plugin).get(id), status);
      if (phase === 'cut') assert.equal(target.canvas.selection.size, 3);
      else assert.equal(systemClipboard.decode(plugin, plugin.graphClipboardTransport.text).mode, 'cut');
      await settledDeletion(); assert.deepEqual(snapshot(db.data), before);
    } finally { restore?.(); f.close(); }
  });

  test(`${backend}: batch copies and completed/previous-session cuts create fresh native IDs without attachments`, async () => {
    const f = await nativeBatchFixture(backend), { plugin, db, source, dest } = f;
    try {
      f.events.get('copy')(event('copy'));
      const copyText = plugin.graphClipboardTransport.text;
      assert.equal(source.canvas.nodes.size, 3);
      f.events.get('cut')(event('cut'));
      const cutText = plugin.graphClipboardTransport.text;
      plugin.app.workspace.activeLeaf = dest.leaf;
      f.events.get('paste')(event('paste', { 'text/plain': cutText }));
      const before = snapshot(db.data);
      for (const text of [copyText, cutText]) {
        const ids = new Set(dest.canvas.nodes.keys());
        f.events.get('paste')(event('paste', { 'text/plain': text }));
        assert.equal(dest.canvas.nodes.size, ids.size + 3);
        assert.deepEqual(snapshot(db.data), before);
        const added = [...dest.canvas.nodes.keys()].filter(id => !ids.has(id));
        assert.ok(added.every(id => !['a', 'b', 'empty'].includes(id)));
        assert.ok([...dest.canvas.edges.values()].some(e => added.includes(e.fromNode) && added.includes(e.toNode)));
      }
      plugin._systemGraphClipboard.sessionId = 'new-session';
      f.events.get('paste')(event('paste', { 'text/plain': cutText }));
      assert.deepEqual(snapshot(db.data), before);
    } finally { f.close(); }
  });

  test(`${backend}: batch cut publication failures and paste collisions leave the move intact`, async () => {
    const f = await nativeBatchFixture(backend), { plugin, db, source, dest } = f;
    try {
      const before = snapshot(db.data), nativeBefore = clone(source.canvas.getData());
      const cut = event('cut'); cut.clipboardData.setData = () => { throw new Error('Clipboard write failed'); };
      f.events.get('cut')(cut);
      assert.deepEqual(snapshot(db.data), before); assert.deepEqual(source.canvas.getData(), nativeBefore);
      f.events.get('cut')(event('cut'));
      const text = plugin.graphClipboardTransport.text, detached = snapshot(db.data);
      plugin.app.workspace.activeLeaf = dest.leaf;
      dest.canvas.importData({ nodes: [deletionCard('a')], edges: [] }, false);
      const collision = clone(dest.canvas.getData());
      f.events.get('paste')(event('paste', { 'text/plain': text }));
      assert.deepEqual(dest.canvas.getData(), collision); assert.deepEqual(snapshot(db.data), detached);
      assert.equal(systemClipboard.decode(plugin, text).mode, 'cut');
    } finally { f.close(); }
  });
}

for (const backend of ['json', 'ladybug']) test(`${backend}: batch cuts remain protected after another batch cut and source tab closure`, async () => {
  const f = await nativeBatchFixture(backend), { plugin, db, source, dest } = f;
  try {
    f.events.get('cut')(event('cut'));
    const firstText = plugin.graphClipboardTransport.text;
    source.canvas.importData({ nodes: [deletionCard('next-a'), deletionCard('next-b')], edges: [] }, false);
    for (const id of ['next-a', 'next-b']) source.canvas.select(source.canvas.nodes.get(id));
    f.events.get('cut')(event('cut'));
    assert.equal(systemClipboard.protectedCuts(plugin).length, 2);
    const held = [{ id: f.exclusive, rawId: f.exclusive, entityType: 'tag' }];
    assert.equal(require('../src/domain/services/graph/graph-node-removal-service.js').finalizeDetachedGraphNodes(plugin, held).attempted, 0);
    f.leaves.splice(f.leaves.indexOf(source.leaf), 1); f.controller.reconcile();
    plugin.app.workspace.activeLeaf = dest.leaf;
    f.events.get('paste')(event('paste', { 'text/plain': firstText }));
    assert.deepEqual(attached(db.data, f.entries[0]), new Set([f.exclusive, f.shared]));
    assert.ok(dest.canvas.nodes.has('a'));
    assert.equal(systemClipboard.protectedCuts(plugin).length, 1);
  } finally { f.close(); }
});

test('batch clipboard capture owns DOM events ahead of document listeners and restores wrappers on disposal', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div id="board" tabindex="0"></div>'), f = await fixture('json', true);
  try {
    const cards = [deletionCard('a'), deletionCard('b')];
    const entry = f.db.ensureEntryForNode('source.canvas', cards[0]);
    const tag = f.db.upsertTagDefinition('Exclusive', { forceNewInstance: true }).id;
    f.db.addTagToEntryById(entry, tag);
    const source = nativeCanvas(f, 'source.canvas', cards);
    const originals = Object.fromEntries(['removeNode', 'requestSave', 'importData'].map(name => [name, source.canvas[name]]));
    f.plugin.registerDomEvent = (target, name, fn, capture) => {
      target.addEventListener(name, fn, capture); f.cleanups.push(() => target.removeEventListener(name, fn, capture));
    };
    const controller = registerNativeEntryClipboard(f.plugin, dom.window);
    cards.forEach(card => source.canvas.selection.add(source.canvas.nodes.get(card.id)));
    let documentCuts = 0; dom.window.document.addEventListener('cut', () => documentCuts++);
    const values = {};
    const dispatch = type => {
      const e = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'clipboardData', { value: event(type, values).clipboardData });
      dom.window.document.querySelector('#board').dispatchEvent(e);
      return e;
    };
    assert.ok(dispatch('cut').defaultPrevented);
    assert.equal(documentCuts, 0, 'document ID-preservation listeners cannot overwrite the batch envelope');
    assert.equal(source.canvas.nodes.size, 0);
    assert.ok(dispatch('paste').defaultPrevented);
    assert.equal(source.canvas.nodes.size, 2);
    assert.ok(attached(f.db.data, entry).has(tag));
    controller.dispose();
    for (const [name, fn] of Object.entries(originals)) assert.equal(source.canvas[name], fn);
  } finally { f.close(); dom.window.close(); }
});

test('batch paste clears detached source sidebar records and undo restores their protection', async () => {
  const f = await nativeBatchFixture('json'), { plugin, source, dest } = f;
  try {
    const renderer = branchRenderer(f, f.exclusive), session = renderer.editorView.session;
    f.events.get('cut')(event('cut'));
    session.retainDetachedNode(f.exclusive, { x: 1, y: 2 }, 'Exclusive', { rawId: f.exclusive, entityType: 'tag' });
    plugin.app.workspace.activeLeaf = dest.leaf;
    f.events.get('paste')(event('paste', { 'text/plain': plugin.graphClipboardTransport.text }));
    assert.equal(session.getDetachedNodes().length, 0);
    assert.ok(attached(f.db.data, f.entries[0]).has(f.exclusive));
    assert.ok(await dest.canvas.undo());
    assert.equal(session.getDetachedNodes().length, 1);
    assert.equal(systemClipboard.protectedCuts(plugin).length, 1);
    assert.ok(await source.canvas.undo());
  } finally { f.close(); }
});
