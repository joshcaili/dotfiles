const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { SidebarUpdates } = require('../src/plugin/sidebar-updates.js');
const { observeCanvasSidebars } = require('../src/plugin/canvas-sidebar-monitor.js');
const { syncCanvasSelectionToSidebar, syncCanvasOpenToSidebar, registerTagStudioEvents } = require('../src/plugin/register-events.js');
const { loadSource, pluginMethods } = require('./helpers/load-source.cjs');

function fixture() {
  const frames = new Map(), cleanups = [], events = new Map(), observers = [];
  let next = 0;
  class Observer {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(el) { this.el = el; }
    disconnect() { this.disconnected = true; }
  }
  class Element {
    constructor() { this.events = new Map(); this.visible = true; this.isConnected = true; this.ownerDocument = doc; }
    isShown() { return this.visible; }
    getClientRects() { return this.visible ? [{}] : []; }
    closest() { return null; }
    contains(target) { return target === this || target?.parent === this; }
    addEventListener(name, cb) { if (!this.events.has(name)) this.events.set(name, new Set()); this.events.get(name).add(cb); }
    removeEventListener(name, cb) { this.events.get(name)?.delete(cb); }
    emit(name, event) { for (const cb of this.events.get(name) || []) cb(event); }
  }
  const win = {
    requestAnimationFrame(cb) { const id = next++; frames.set(id, cb); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    IntersectionObserver: Observer, ResizeObserver: Observer, MutationObserver: Observer,
  };
  const doc = { defaultView: win, activeElement: null, events: new Map(),
    addEventListener: Element.prototype.addEventListener, removeEventListener: Element.prototype.removeEventListener, emit: Element.prototype.emit };
  const views = [], leaves = [];
  const workspace = {
    activeLeaf: null,
    getLeavesOfType: type => type === 'canvas' ? leaves : [],
    on(name, callback) { if (!events.has(name)) events.set(name, []); events.get(name).push(callback); return { name, callback }; },
    onLayoutReady(callback) { callback(); },
  };
  const plugin = {
    app: { workspace, vault: { on: workspace.on.bind(workspace) } },
    register(cleanup) { cleanups.push(cleanup); }, registerEvent() {},
    getSidebarRefreshViews: () => views,
    refreshSidebarViews(force = false, reason = 'data') { plugin.sidebarUpdates.request(force, reason); },
    addToCanvasJumplist(path, id) { plugin.jumps.push([path, id]); }, jumps: [], activations: 0,
    isTagStudioSidebarVisible: () => views.some(view => view.containerEl.visible),
    activateCanvasSidebarView() { plugin.activations++; plugin.refreshSidebarViews(false, 'context'); },
    normalizeVaultPath: value => value || '', registerDomEvent() {}, addRibbonIcon() {},
  };
  const updates = plugin.sidebarUpdates = new SidebarUpdates(plugin);
  // Context work may be queued with no sidebar open; emulate the renderer global.
  const oldRAF = globalThis.requestAnimationFrame, oldCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = win.requestAnimationFrame;
  globalThis.cancelAnimationFrame = win.cancelAnimationFrame;
  return {
    plugin, workspace, views, leaves, frames, win, doc, observers, updates,
    view(visible = true) {
      const view = { containerEl: new Element(), calls: [], editing: false,
        shouldSkipAutoRefresh() { return this.editing; },
        renderFromPluginState(force) { if (updates.beginRender(this, force)) this.calls.push(force); },
      };
      view.containerEl.visible = visible; views.push(view); return view;
    },
    canvas(filePath = 'one.canvas', hooked = true) {
      const canvas = { selection: new Set(), data: { nodes: [], edges: [] }, getData() { return this.data; }, requestSave: () => 'saved', importData: () => 'imported' };
      if (hooked) canvas.updateSelection = function(callback, result) { callback(); return result; };
      const leaf = { view: { canvas, containerEl: new Element(), file: { path: filePath, extension: 'canvas' } } };
      leaves.push(leaf); workspace.activeLeaf = leaf; return leaf;
    },
    frame() { const callbacks = [...frames.values()]; frames.clear(); for (const cb of callbacks) cb(); },
    emit(name, ...args) { for (const cb of events.get(name) || []) cb(...args); },
    monitor() { return observeCanvasSidebars(plugin, { syncCanvasOpenToSidebar, syncCanvasSelectionToSidebar }); },
    dispose() {
      for (const cleanup of cleanups.reverse()) cleanup(); updates.dispose();
      globalThis.requestAnimationFrame = oldRAF; globalThis.cancelAnimationFrame = oldCancel;
    },
  };
}

test('refresh bursts coalesce, retain force, and leave no idle work', () => {
  const f = fixture();
  try {
    const view = f.view();
    f.plugin.refreshSidebarViews(); f.plugin.refreshSidebarViews(true); f.plugin.refreshSidebarViews();
    assert.equal(f.frames.size, 1); f.frame();
    assert.deepEqual(view.calls, [true]);
    assert.equal(f.frames.size, 0);
    for (let i = 0; i < 20; i++) f.frame();
    assert.equal(view.calls.length, 1);
    const revision = view._sidebarDataRevision;
    f.plugin.refreshSidebarViews(false, 'context'); f.frame();
    assert.equal(view._sidebarDataRevision, revision);
  } finally { f.dispose(); }
});

test('all hidden tabs defer reads/rendering and catch up once on reveal', () => {
  const f = fixture();
  try {
    for (let i = 0; i < 4; i++) f.view(false);
    f.plugin.refreshSidebarViews(true); f.frame();
    for (const view of f.views) assert.equal(view.calls.length, 0);
    assert.equal(f.frames.size, 0);
    const view = f.views[0], state = f.updates.views.get(view);
    view.containerEl.visible = true;
    f.updates.checkVisibility(view, state); f.frame();
    assert.deepEqual(view.calls, [true]);
    assert.ok(f.views.slice(1).every(view => view.calls.length === 0));
    f.updates.checkVisibility(view, state); assert.equal(f.frames.size, 0);
  } finally { f.dispose(); }
});

test('forced refresh waits for input focusout and survives hidden/visible transitions', () => {
  const f = fixture();
  try {
    const view = f.view(); view.editing = true;
    f.plugin.refreshSidebarViews(true); f.frame(); assert.equal(view.calls.length, 0);
    view.containerEl.visible = false; f.updates.checkVisibility(view);
    view.editing = false; view.containerEl.emit('focusout'); f.frame();
    assert.equal(view.calls.length, 0);
    view.containerEl.visible = true; f.updates.checkVisibility(view); f.frame();
    assert.deepEqual(view.calls, [true]); assert.equal(f.frames.size, 0);
  } finally { f.dispose(); }
});

test('visibility suspends graph hosts without destroying sessions; disposal cancels queued work', () => {
  const f = fixture();
  try {
    const view = f.view(), suspended = [];
    view._hierarchyWidgetHost = { renderer: { setSuspended(value) { suspended.push(value); } }, session: {} };
    const session = view._hierarchyWidgetHost.session;
    f.plugin.refreshSidebarViews(); f.frame();
    view.containerEl.visible = false; f.updates.checkVisibility(view);
    assert.equal(suspended.at(-1), true);
    view.containerEl.visible = true; f.updates.checkVisibility(view);
    assert.equal(suspended.at(-1), false); assert.equal(view._hierarchyWidgetHost.session, session);
    f.plugin.refreshSidebarViews(); f.updates.dispose();
    assert.equal(f.frames.size, 0); assert.equal(f.updates.views.size, 0);
    assert.ok(f.observers.every(observer => observer.disconnected));
  } finally { f.dispose(); }
});

test('canvas selection hooks preserve return values, exceptions, selection signature and jumplist', () => {
  const f = fixture();
  try {
    f.view(); const leaf = f.canvas(); const canvas = leaf.view.canvas;
    const original = canvas.updateSelection, monitor = f.monitor(); f.frame();
    const initialActivations = f.plugin.activations;
    const node = { id: 'same-id' };
    assert.equal(canvas.updateSelection(() => canvas.selection.add(node), 'result'), 'result');
    canvas.updateSelection(() => {});
    assert.equal(f.frames.size, 1); f.frame();
    assert.equal(f.plugin.activations, initialActivations + 1);
    assert.deepEqual(f.plugin.jumps.at(-1), ['one.canvas', 'same-id']);
    assert.equal(f.plugin.sidebarTargetActive, false);
    const error = new Error('original error');
    assert.throws(() => canvas.updateSelection(() => { throw error; }), actual => actual === error);
    assert.equal(f.frames.size, 0);
    canvas.updateSelection(() => canvas.selection.clear()); f.frame();
    assert.ok(f.plugin.lastSelectionSignature.endsWith('\u0000'));
    monitor.dispose(); assert.equal(canvas.updateSelection, original);
  } finally { f.dispose(); }
});

test('same-node clicks force sync, while keyboard/marquee/programmatic changes coalesce', () => {
  const f = fixture();
  try {
    f.view(); const leaf = f.canvas(), canvas = leaf.view.canvas;
    f.monitor(); f.frame();
    const node = { id: 'node' };
    canvas.updateSelection(() => canvas.selection.add(node)); f.frame();
    const activations = f.plugin.activations;
    const target = { parent: leaf.view.containerEl, closest: () => ({}) };
    f.doc.emit('click', { target }); f.frame();
    assert.equal(f.plugin.activations, activations + 1);
    for (let i = 0; i < 3; i++) canvas.updateSelection(() => canvas.selection.add({ id: `node${i}` }));
    f.frame(); assert.ok(f.plugin.lastSelectionSignature.includes('node2'));
    assert.equal(f.frames.size, 0);
  } finally { f.dispose(); }
});

test('navigation catches same-ID selections in different canvases; closing restores hooks', () => {
  const f = fixture();
  try {
    f.view(); const first = f.canvas(), original = first.view.canvas.updateSelection;
    const monitor = f.monitor(); f.frame();
    first.view.canvas.updateSelection(() => first.view.canvas.selection.add({ id: 'id' })); f.frame();
    const second = f.canvas('two.canvas'); second.view.canvas.selection.add({ id: 'id' });
    f.emit('active-leaf-change', second); f.frame();
    assert.deepEqual(f.plugin.sidebarTarget, { canvasPath: 'two.canvas', nodeId: 'id' });
    f.leaves.splice(0, 1); monitor.reconcile();
    assert.equal(first.view.canvas.updateSelection, original);
    const laterWrapper = function() {};
    second.view.canvas.updateSelection = laterWrapper;
    monitor.dispose(); assert.equal(second.view.canvas.updateSelection, laterWrapper);
  } finally { f.dispose(); }
});

test('canvas semantic saves/imports invalidate data without polling or lost forced selection', () => {
  const f = fixture();
  try {
    const view = f.view(), leaf = f.canvas(); f.monitor(); f.frame();
    const baseline = view.calls.length;
    leaf.view.canvas.data.nodes.push({ id: 'new', type: 'text', text: 'New content' });
    assert.equal(leaf.view.canvas.requestSave(), 'saved');
    assert.equal(leaf.view.canvas.importData(), 'imported');
    assert.equal(f.frames.size, 1); f.frame();
    assert.equal(view.calls.length, baseline + 1); assert.ok(view._sidebarDataRevision > 0);
    assert.equal(f.frames.size, 0);
  } finally { f.dispose(); }
});

test('fallback pointer, keyboard and selected-class observations are scoped to the canvas', () => {
  const f = fixture();
  try {
    f.view(); const leaf = f.canvas('fallback.canvas', false); f.monitor(); f.frame();
    leaf.view.canvas.selection.add({ id: 'keyboard' });
    f.doc.emit('keyup', { target: {} }); assert.equal(f.frames.size, 0);
    f.doc.emit('keyup', { target: leaf.view.containerEl }); f.frame();
    assert.equal(f.plugin.sidebarTarget.nodeId, 'keyboard');
    leaf.view.canvas.selection.clear();
    f.doc.emit('pointerup', { target: leaf.view.containerEl }); f.frame();
    assert.ok(f.plugin.lastSelectionSignature.endsWith('\u0000'));
    leaf.view.canvas.selection.add({ id: 'script' });
    const observer = f.observers.find(observer => observer.el === leaf.view.containerEl);
    observer.callback([{ target: { matches: () => true, classList: { contains: () => true } }, oldValue: '' }]); f.frame();
    assert.equal(f.plugin.sidebarTarget.nodeId, 'script');
  } finally { f.dispose(); }
});

test('always/onSelect/manual behavior remains intact without repeating idle activations', () => {
  const f = fixture();
  try {
    const view = f.view(false), leaf = f.canvas();
    f.plugin.canvasSidebarBehavior = 'always'; f.monitor(); f.frame();
    const activations = f.plugin.activations;
    for (let i = 0; i < 5; i++) f.frame();
    f.emit('layout-change'); f.frame(); assert.equal(f.plugin.activations, activations);
    f.plugin.canvasSidebarBehavior = 'never';
    leaf.view.canvas.updateSelection(() => leaf.view.canvas.selection.add({ id: 'hidden' })); f.frame();
    assert.equal(f.plugin.activations, activations); assert.equal(view.calls.length, 0);
    view.containerEl.visible = true;
    leaf.view.canvas.updateSelection(() => { leaf.view.canvas.selection.clear(); leaf.view.canvas.selection.add({ id: 'visible' }); }); f.frame();
    assert.equal(f.plugin.activations, activations);
    assert.equal(f.plugin.sidebarTarget.nodeId, 'visible');
    assert.equal(view.calls.length, 1);
    f.plugin.canvasSidebarBehavior = 'onSelect';
    leaf.view.canvas.updateSelection(() => { leaf.view.canvas.selection.clear(); leaf.view.canvas.selection.add({ id: 'new' }); }); f.frame();
    assert.equal(f.plugin.activations, activations + 1);
  } finally { f.dispose(); }
});

test('canvas auto-open runs once per open tab and again after closing or replacing it', () => {
  const f = fixture();
  try {
    const first = f.canvas();
    f.plugin.canvasSidebarBehavior = 'always'; f.monitor(); f.frame();
    assert.equal(f.plugin.activations, 1);
    f.workspace.activeLeaf = { view: {} };
    f.emit('active-leaf-change'); f.frame();
    f.workspace.activeLeaf = first;
    f.emit('active-leaf-change'); f.frame();
    assert.equal(f.plugin.activations, 1, 'returning from another tab keeps the sidebar closed');
    const second = f.canvas('two.canvas');
    f.emit('file-open'); f.frame();
    assert.equal(f.plugin.activations, 2);
    f.workspace.activeLeaf = first;
    f.emit('active-leaf-change'); f.frame();
    f.workspace.activeLeaf = second;
    f.emit('active-leaf-change'); f.frame();
    assert.equal(f.plugin.activations, 2, 'switching between canvases does not reopen');
    second.view.file = { path: 'three.canvas', extension: 'canvas' };
    f.emit('file-open'); f.frame();
    assert.equal(f.plugin.activations, 3, 'a different file in a reused tab opens once');
    f.leaves.splice(f.leaves.indexOf(second), 1);
    f.workspace.activeLeaf = first;
    f.emit('layout-change'); f.frame();
    f.canvas('three.canvas');
    f.emit('file-open'); f.frame();
    assert.equal(f.plugin.activations, 4, 'closing and reopening a canvas opens again');
  } finally { f.dispose(); }
});

test('manual modes share one background sidebar tab across canvas switches and gallery opens', async () => {
  const f = fixture();
  try {
    const { plugin, workspace } = f;
    const sidebarType = 'tagstudio-canvas-sidebar';
    const sidebarLeaves = [], created = [], revealed = [], focused = [];
    let expansions = 0;
    Object.assign(plugin, pluginMethods(['activateSidebarView', 'activateCanvasSidebarView', 'registerManualSidebarTab']));
    const getLeavesOfType = workspace.getLeavesOfType;
    workspace.getLeavesOfType = type => type === sidebarType ? sidebarLeaves : getLeavesOfType(type);
    workspace.getRightLeaf = () => {
      const leaf = { async setViewState(state) { created.push(state); sidebarLeaves.push(leaf); } };
      return leaf;
    };
    workspace.revealLeaf = leaf => revealed.push(leaf);
    workspace.setActiveLeaf = leaf => focused.push(leaf);
    workspace.rightSplit = { expand() { expansions++; } };
    plugin.canvasSidebarBehavior = plugin.gallerySidebarBehavior = 'never';
    const first = f.canvas('first.canvas');
    f.monitor();
    await Promise.all([plugin.registerManualSidebarTab(), plugin.registerManualSidebarTab()]);
    assert.deepEqual(created, [{ type: sidebarType, active: false }]);
    assert.deepEqual(revealed, []);
    assert.deepEqual(focused, []);
    assert.equal(expansions, 0);
    assert.equal(workspace.activeLeaf, first);

    sidebarLeaves.pop();
    f.canvas('second.canvas');
    f.emit('active-leaf-change'); f.frame();
    workspace.activeLeaf = { view: { getViewType: () => 'tagstudio-preview-gallery-view' } };
    f.emit('layout-change'); f.frame();
    workspace.activeLeaf = first;
    f.emit('active-leaf-change'); f.frame();
    await plugin.registerManualSidebarTab();
    assert.equal(created.length, 1);
    assert.deepEqual(revealed, []);
    assert.equal(expansions, 0);

    await plugin.activateCanvasSidebarView();
    assert.deepEqual(created[1], { type: sidebarType, active: true });
    assert.deepEqual(revealed, sidebarLeaves);
    assert.deepEqual(focused, sidebarLeaves);
    assert.equal(expansions, 1);
  } finally { f.dispose(); }
});

test('manual gallery card actions track targets without activating a visible sidebar', async () => {
  const { CardGalleryView } = loadSource('src/views/CardGalleryView.js');
  const pins = [], refreshes = [];
  const gallery = new CardGalleryView(null, {
    gallerySidebarBehavior: 'never',
    addToCanvasJumplist() {},
    pinSidebarToCanvasNode: (...target) => pins.push(target),
    refreshSidebarViews: (...options) => refreshes.push(options),
    activateSidebarView: () => assert.fail('Manual gallery actions cannot reveal a sidebar'),
  });
  gallery.isGallerySidebarVisible = () => true;
  await gallery.activateGalleryCardNormally({ canvasPath: 'cards.canvas', nodeId: 'one' });
  await gallery.syncGallerySelectionSidebar({ target: { canvasPath: 'cards.canvas', nodeId: 'two' } });
  assert.deepEqual(pins, [['cards.canvas', 'one'], ['cards.canvas', 'two']]);
  assert.deepEqual(refreshes, [[false, 'context'], [false, 'context']]);
});

test('event registration creates no sidebar polling intervals', () => {
  const f = fixture(); const originalDocument = globalThis.document;
  globalThis.document = f.doc;
  const originalInterval = globalThis.setInterval;
  globalThis.setInterval = () => { throw new Error('Recurring sidebar timer'); };
  try {
    registerTagStudioEvents(f.plugin, { import_obsidian: {}, TAGSTUDIO_NODE_PREVIEW_VIEW_TYPE: 'gallery', TAGSTUDIO_VAULT_FILE_SENTINEL: 'vault-file' });
    f.monitor(); f.frame(); assert.equal(f.frames.size, 0);
  } finally { globalThis.setInterval = originalInterval; globalThis.document = originalDocument; f.dispose(); }
});

function loadSidebar(file, exportedName) {
  const Module = require('node:module');
  const bundle = require('esbuild').buildSync({
    entryPoints: [path.join(__dirname, '../src/views', file)],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false,
  }).outputFiles[0].text;
  const compiled = new Module(path.join(__dirname, 'sidebar-test-bundle.cjs'), module);
  compiled.filename = path.join(__dirname, 'sidebar-test-bundle.cjs'); compiled.paths = module.paths;
  const original = Module._load;
  Module._load = function(id, ...args) {
    if (id === 'obsidian') return { ItemView: class {}, Notice: class {}, Modal: class {}, FuzzySuggestModal: class {}, SuggestModal: class {}, TFolder: class {} };
    return original.call(this, id, ...args);
  };
  try { compiled._compile(bundle, compiled.filename); }
  finally { Module._load = original; }
  return compiled.exports[exportedName];
}

for (const [file, exportedName] of [
  ['CanvasAndGallerySidebarPanelView.js', 'TagStudioPanelView'],
  ['TagStudioHouseSidebarView.js', 'TagStudioHouseSidebarView'],
]) {
  const View = loadSidebar(file, exportedName);
  function actualView(f, visible = true) {
    const view = f.view(visible);
    Object.setPrototypeOf(view, View.prototype);
    delete view.renderFromPluginState;
    let reads = 0, details = 0, renders = 0, graphRefreshes = 0;
    let context = { file: { path: 'one.canvas' }, canvas: { selection: new Set([{ id: 'node' }]) }, nodeIndex: new Map() };
    const plugin = f.plugin;
    Object.assign(plugin, {
      getActiveCanvasContext() { reads++; return context; },
      getSelectedNodeIds: canvas => [...canvas.selection].map(node => node.id),
      getEntryDetails() { details++; return { entry: { id: 1, name: 'name' }, tags: [{ id: 2 }] }; },
      getSidebarPdfTagPath: () => null,
      canRenderSidebarView: (view, force) => f.updates.beginRender(view, force),
      tagStudioDestroyHierarchyWidgetOnView() {}, tagStudioDestroyHouseHierarchyWidgetOnView() {},
      scheduleTagGraphStandaloneCleanup() {},
    });
    view.plugin = plugin; view.app = plugin.app; view.selectedNodeIds = [];
    view.detailsEl = { empty() {}, createDiv() {} };
    view.renderSelectedNodeDetails = () => renders++;
    view._hierarchyWidgetHost = { refresh() { graphRefreshes++; } };
    return { view, context: value => context = value, counts: () => ({ reads, details, renders, graphRefreshes }) };
  }

  test(`${exportedName}: hidden views avoid context/details reads; unchanged context does not refresh graphs`, () => {
    const f = fixture();
    try {
      const actual = actualView(f, false), view = actual.view;
      view.renderFromPluginState(true);
      assert.deepEqual(actual.counts(), { reads: 0, details: 0, renders: 0, graphRefreshes: 0 });
      view.containerEl.visible = true; f.updates.checkVisibility(view); f.frame();
      assert.equal(actual.counts().renders, 1);
      f.plugin.refreshSidebarViews(false, 'context'); f.frame();
      assert.equal(actual.counts().renders, 1); assert.equal(actual.counts().graphRefreshes, 0);
      // Data invalidation includes renamed properties/relations even with the same tag IDs.
      f.plugin.refreshSidebarViews(); f.frame();
      assert.equal(actual.counts().renders, 2);
      const counts = actual.counts();
      for (let i = 0; i < 10; i++) f.frame();
      assert.deepEqual(actual.counts(), counts);
    } finally { f.dispose(); }
  });

  test(`${exportedName}: canvas read completing hidden caches state and defers rendering until reveal`, async () => {
    const f = fixture();
    try {
      const actual = actualView(f), view = actual.view;
      actual.context(null);
      f.plugin.sidebarTargetActive = true;
      f.plugin.sidebarTarget = { canvasPath: 'closed.canvas', nodeId: 'node' };
      let resolve;
      f.plugin.app.vault.getAbstractFileByPath = path => ({ path, extension: 'canvas' });
      f.plugin.app.vault.cachedRead = () => new Promise(r => resolve = r);
      view.renderFromPluginState();
      view.containerEl.visible = false; f.updates.checkVisibility(view);
      resolve(JSON.stringify({ nodes: [{ id: 'node', text: 'Latest' }] })); await Promise.resolve();
      assert.equal(actual.counts().renders, 0);
      assert.equal(view.lastContext.nodeIndex.get('node').text, 'Latest');
      view.containerEl.visible = true; f.updates.checkVisibility(view); f.frame();
      assert.equal(actual.counts().renders, 1);
    } finally { f.dispose(); }
  });

  test(`${exportedName}: async reads for replaced targets and closed views are discarded`, async () => {
    const f = fixture();
    try {
      const actual = actualView(f), view = actual.view;
      actual.context(null);
      f.plugin.sidebarTargetActive = true;
      f.plugin.sidebarTarget = { canvasPath: 'old.canvas', nodeId: 'node' };
      const resolvers = new Map();
      f.plugin.app.vault.getAbstractFileByPath = path => ({ path, extension: 'canvas' });
      f.plugin.app.vault.cachedRead = file => new Promise(resolve => resolvers.set(file.path, resolve));
      view.renderFromPluginState();
      f.plugin.sidebarTarget = { canvasPath: 'new.canvas', nodeId: 'node' };
      f.plugin.refreshSidebarViews(false, 'context'); f.frame();
      resolvers.get('old.canvas')(JSON.stringify({ nodes: [{ id: 'node' }] })); await Promise.resolve();
      assert.equal(view.lastContext, undefined);
      await view.onClose();
      resolvers.get('new.canvas')(JSON.stringify({ nodes: [{ id: 'node' }] })); await Promise.resolve();
      assert.equal(view.lastContext, undefined); assert.equal(actual.counts().renders, 0);
      assert.ok(!f.updates.views.has(view));
    } finally { f.dispose(); }
  });
}

test('renderer suspension cancels animation ID zero and suppresses layout/render work', () => {
  const f = fixture();
  try {
    const Graph = loadSidebar('../graph/render/GraphRenderEngine.js', 'GraphRenderEngine');
    let resized = 0, rendered = 0, simulated = 0;
    const renderer = Object.assign(Object.create(Graph.prototype), {
      animationFrameId: 0, transform: { x: 10 }, nodes: [{ id: 1 }],
      resizeCanvas() { resized++; }, render() { rendered++; }, startSimulation() { simulated++; },
    });
    const nodes = renderer.nodes, transform = renderer.transform;
    let cancelled = false;
    f.frames.set(0, () => { cancelled = true; });
    renderer.setSuspended(true); renderer.setSuspended(true);
    assert.equal(f.frames.size, 0); assert.equal(renderer.animationFrameId, null);
    // Invoke the real entry points: none may reach rendering/layout while hidden.
    Graph.prototype.render.call(renderer);
    Graph.prototype.resizeCanvas.call(renderer);
    Graph.prototype.startSimulation.call(renderer);
    assert.equal(f.frames.size, 0);
    renderer.setSuspended(false);
    assert.equal(resized, 1); assert.equal(rendered, 1); assert.equal(simulated, 1);
    assert.equal(renderer.nodes, nodes); assert.equal(renderer.transform, transform);
    assert.equal(cancelled, false);
  } finally { f.dispose(); }
});

for (const [file, name] of [
  ['GraphSidebarWidget.js', 'GraphSidebarWidget'],
  ['HouseGraphSidebarWidget.js', 'HouseGraphSidebarWidget'],
]) {
  test(`${name}: hidden refresh avoids tag queries and graph projection work`, () => {
    const Widget = loadSidebar('../graph/views/' + file, name);
    const widget = Object.create(Widget.prototype);
    const invalidations = [];
    widget.plugin = { refreshSidebarViews(force) { invalidations.push(force); } };
    widget.renderer = { _suspended: true, initData() { throw new Error('Hidden graph projection'); } };
    widget.refresh(true); widget._refreshGraph();
    assert.deepEqual(invalidations, [true, undefined]);
  });
}

test('closed views cannot be re-observed by a late refresh; render-time invalidations are retained', () => {
  const f = fixture();
  try {
    const view = f.view();
    const render = view.renderFromPluginState;
    let invalidateDuringRender = true;
    view.renderFromPluginState = function(force) {
      render.call(this, force);
      if (invalidateDuringRender) { invalidateDuringRender = false; f.plugin.refreshSidebarViews(true); }
    };
    f.plugin.refreshSidebarViews(); f.frame();
    assert.equal(f.frames.size, 1); f.frame();
    assert.deepEqual(view.calls, [false, true]); assert.equal(f.frames.size, 0);
    view._sidebarClosed = true; f.updates.forget(view);
    f.plugin.refreshSidebarViews(); f.frame();
    assert.equal(f.updates.views.size, 0); assert.equal(f.frames.size, 0);
  } finally { f.dispose(); }
});

test('zero repulsion skips pairwise position reads on large graphs', () => {
  const f = fixture();
  try {
    const Graph = loadSidebar('../graph/render/GraphRenderEngine.js', 'GraphRenderEngine');
    let positionReads = 0, renders = 0;
    const nodes = Array.from({ length: 1000 }, () => ({ pinned: true,
      get x() { positionReads++; return 0; }, get y() { positionReads++; return 0; },
    }));
    const renderer = Object.assign(Object.create(Graph.prototype), {
      config: { repelForce: 0 }, nodes, edges: [], render() { renders++; },
    });
    renderer.startSimulation(); f.frame();
    assert.equal(positionReads, 0);
    assert.equal(renders, 1);
    assert.equal(f.frames.size, 0);
  } finally { f.dispose(); }
});

test('zero repulsion retains centering, links, damping, and pinned nodes; nonzero/default repulsion still runs', () => {
  const f = fixture();
  try {
    const Graph = loadSidebar('../graph/render/GraphRenderEngine.js', 'GraphRenderEngine');
    const run = config => {
      const a = { x: 0, y: 0, vx: 0, vy: 0, targetX: 10, targetY: 0 };
      const b = { x: 20, y: 0, vx: 0, vy: 0, pinned: true };
      const renderer = Object.assign(Object.create(Graph.prototype), {
        config, nodes: [a, b], edges: [{ source: a, target: b }], render() {},
      });
      renderer.startSimulation(); f.frame(); f.frames.clear();
      assert.equal(b.x, 20); assert.equal(b.vx, 0);
      return a;
    };
    const centered = run({ repelForce: 0, centerForce: 0.1 });
    assert.equal(centered.vx, 0.7); assert.equal(centered.x, 0.7);
    const linked = run({ repelForce: 0, centerForce: 0, linkForce: 0.1 });
    assert.equal(linked.vx, 1.4); assert.equal(linked.x, 1.4);
    assert.ok(run({ repelForce: 100, centerForce: 0 }).x < 0);
    assert.ok(run({ centerForce: 0 }).x < 0);
  } finally { f.dispose(); }
});

const { canvasSemanticFingerprint } = require('../src/domain/canvas-semantic-fingerprint.js');
const semanticCanvas = () => ({ nodes: [{ id: 'a', type: 'text', text: 'Hello', x: 0, y: 0, width: 100, height: 100,
  custom: { x: 1, values: ['a', 'b'] } }, { id: 'b', type: 'file', file: 'note.md', color: '1' }],
  edges: [{ id: 'ab', fromNode: 'a', toNode: 'b', fromSide: 'right', label: 'contains' }], viewport: { x: 1, y: 2, zoom: 1 } });
test('Canvas fingerprints ignore only geometry/viewport and canonicalize record/key ordering', () => {
  const data = semanticCanvas(), original = canvasSemanticFingerprint(data);
  const moved = structuredClone(data);
  Object.assign(moved.nodes[0], { x: 123, y: 456, width: 400, height: 200 });
  moved.viewport = { x: 1000, zoom: 4 }; moved.nodes.reverse(); moved.edges.reverse();
  moved.nodes = moved.nodes.map(row => Object.fromEntries(Object.entries(row).reverse()));
  assert.equal(canvasSemanticFingerprint(moved), original);
  const edits = [
    d => { d.nodes[0].text = 'Edited'; }, d => { d.nodes[1].file = 'another.md'; },
    d => { d.nodes[1].color = '2'; }, d => { d.nodes[0].custom.x = 2; },
    d => { d.nodes[0].custom.values.reverse(); }, d => { d.nodes.push({ id: 'c', type: 'group', label: 'Group' }); },
    d => { d.nodes.pop(); }, d => { d.edges[0].fromSide = 'left'; }, d => { d.edges[0].label = 'different'; },
    d => { d.edges[0].toNode = 'a'; }, d => { d.edges = []; }, d => { d.customMetadata = 'new'; },
  ];
  for (const edit of edits) { const changed = structuredClone(data); edit(changed); assert.notEqual(canvasSemanticFingerprint(changed), original); }
  for (const data of [null, {}, { nodes: [], edges: [null] }, { nodes: [{}], edges: [] }]) assert.equal(canvasSemanticFingerprint(data), null);
});

function contentFixture() {
  const f = fixture(), originalDocument = globalThis.document;
  globalThis.document = f.doc;
  registerTagStudioEvents(f.plugin, { import_obsidian: {}, TAGSTUDIO_NODE_PREVIEW_VIEW_TYPE: 'gallery', TAGSTUDIO_VAULT_FILE_SENTINEL: 'vault-file' });
  const view = f.view(), leaf = f.canvas(); leaf.view.canvas.data = semanticCanvas();
  view.lastContext = { file: leaf.view.file, canvas: leaf.view.canvas, data: leaf.view.canvas.data };
  f.plugin.sidebarTarget = { canvasPath: leaf.view.file.path, nodeId: 'a' };
  const canvas = leaf.view.canvas;
  let reads = 0;
  canvas.getData = function() { reads++; return this.data; };
  const monitor = f.monitor(); f.frame();
  const dispose = f.dispose;
  f.dispose = () => { dispose(); globalThis.document = originalDocument; };
  return { ...f, view, leaf, canvas, monitor, reads: () => reads };
}
const settleReads = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
test('drag saves coalesce to one getData per frame without revisions or rebuilds, including disk modify', async () => {
  const f = contentFixture();
  try {
    let disk = structuredClone(f.canvas.data), diskReads = 0;
    f.plugin.app.vault.cachedRead = async () => { diskReads++; return JSON.stringify(disk); };
    const renders = f.view.calls.length, revision = f.view._sidebarDataRevision, reads = f.reads();
    for (let frame = 0; frame < 5; frame++) {
      for (let i = 0; i < 50; i++) {
        Object.assign(f.canvas.data.nodes[0], { x: i + frame * 50, y: i, width: i + 100 });
        f.canvas.data.viewport.zoom = frame + 2;
        f.canvas.requestSave(); f.canvas.importData();
      }
      disk = structuredClone(f.canvas.data);
      f.emit('modify', f.leaf.view.file); f.emit('modify', f.leaf.view.file);
      assert.equal(f.frames.size, 1); f.frame(); await settleReads();
      assert.equal(f.frames.size, 0);
    }
    assert.equal(f.reads() - reads, 5); assert.equal(diskReads, 5);
    assert.equal(f.view.calls.length, renders); assert.equal(f.view._sidebarDataRevision, revision);
  } finally { f.dispose(); }
});
test('semantic saves refresh once and their disk event and unchanged import do not refresh again', async () => {
  const f = contentFixture();
  try {
    f.plugin.app.vault.cachedRead = async () => JSON.stringify(f.canvas.data);
    const renders = f.view.calls.length;
    f.canvas.data.nodes[0].text = 'New text'; f.canvas.requestSave(); f.canvas.requestSave(); f.frame();
    assert.equal(f.view.calls.length, renders + 1);
    const revision = f.view._sidebarDataRevision;
    f.emit('modify', f.leaf.view.file); f.canvas.importData(); f.frame(); await settleReads();
    assert.equal(f.view._sidebarDataRevision, revision); assert.equal(f.view.calls.length, renders + 1);
  } finally { f.dispose(); }
});
test('external Canvas edits refresh and clear unopened context; geometry and PDF behavior stay correct', async () => {
  const f = contentFixture();
  try {
    f.leaves.length = 0; f.monitor.reconcile();
    f.view.lastContext = { file: f.leaf.view.file, data: structuredClone(f.canvas.data) };
    let disk = structuredClone(f.canvas.data);
    f.plugin.app.vault.cachedRead = async () => JSON.stringify(disk);
    const renders = f.view.calls.length;
    disk.nodes[0].x = 40; f.emit('modify', f.leaf.view.file); f.frame(); await settleReads();
    assert.equal(f.view.calls.length, renders); assert.ok(f.view.lastContext);
    disk.nodes[0].text = 'Externally edited'; f.emit('modify', f.leaf.view.file); f.frame(); await settleReads(); f.frame();
    assert.equal(f.view.calls.length, renders + 1); assert.equal(f.view.lastContext, null);
    const pdf = { path: 'image.pdf', extension: 'pdf' };
    f.view.lastContext = { file: pdf }; f.emit('modify', pdf); f.frame();
    assert.equal(f.view.calls.length, renders + 2); assert.equal(f.view.lastContext, null);
  } finally { f.dispose(); }
});
test('selection during geometry saves and forced same-node clicks still update', () => {
  const f = contentFixture();
  try {
    f.canvas.data.nodes[0].x = 10; f.canvas.requestSave();
    f.canvas.updateSelection(() => f.canvas.selection.add({ id: 'a' })); f.frame();
    assert.equal(f.plugin.sidebarTarget.nodeId, 'a');
    const activations = f.plugin.activations, revision = f.view._sidebarDataRevision;
    const target = { parent: f.leaf.view.containerEl, closest: selector => selector === '.canvas-node' ? target : null };
    f.doc.emit('click', { target }); f.frame();
    assert.equal(f.plugin.activations, activations + 1); assert.equal(f.view._sidebarDataRevision, revision);
  } finally { f.dispose(); }
});
test('malformed/unavailable live or saved data invalidates conservatively', async () => {
  const f = contentFixture();
  try {
    const baseline = f.view.calls.length;
    f.canvas.getData = () => { throw new Error('unavailable'); }; f.canvas.requestSave(); f.frame();
    assert.equal(f.view.calls.length, baseline + 1);
    f.plugin.app.vault.cachedRead = async () => '{invalid'; f.emit('modify', f.leaf.view.file); f.frame(); await settleReads(); f.frame();
    assert.equal(f.view.calls.length, baseline + 2);
    f.plugin.app.vault.cachedRead = async () => { throw new Error('unreadable'); };
    f.emit('modify', f.leaf.view.file); f.frame(); await settleReads(); f.frame();
    assert.equal(f.view.calls.length, baseline + 3);
  } finally { f.dispose(); }
});
for (const change of ['navigation', 'newer event', 'live edit', 'dispose', 'unload']) {
  test(`outdated disk read is ignored after ${change}`, async () => {
    const f = contentFixture();
    try {
      const resolvers = [];
      f.plugin.app.vault.cachedRead = () => new Promise(resolve => resolvers.push(resolve));
      f.emit('modify', f.leaf.view.file); f.frame(); await settleReads();
      if (change === 'navigation') f.emit('active-leaf-change', f.leaf);
      if (change === 'newer event') f.emit('modify', f.leaf.view.file);
      if (change === 'live edit') { f.canvas.data.nodes[0].text = 'Live change'; f.canvas.requestSave(); }
      if (change === 'dispose') f.monitor.dispose();
      if (change === 'unload') f.plugin._tagStudioUnloading = true;
      const revision = f.view._sidebarDataRevision;
      const oldDisk = semanticCanvas(); oldDisk.nodes[0].text = 'Old async edit';
      resolvers[0](JSON.stringify(oldDisk)); await settleReads();
      assert.equal(f.view._sidebarDataRevision, revision);
    } finally { f.dispose(); }
  });
}
test('switching files resets live baseline, and hidden semantic edits refresh once when shown', () => {
  const f = contentFixture();
  try {
    f.view.containerEl.visible = false; f.view.calls.length = 0;
    f.canvas.data.nodes[0].text = 'Hidden change'; f.canvas.requestSave(); f.frame();
    assert.equal(f.view.calls.length, 0); assert.equal(f.frames.size, 0);
    f.view.containerEl.visible = true; f.updates.checkVisibility(f.view); f.frame(); assert.equal(f.view.calls.length, 1);
    f.leaf.view.file = { path: 'other.canvas', extension: 'canvas' }; f.canvas.data = semanticCanvas();
    f.emit('file-open', f.leaf.view.file); f.frame();
    const revision = f.view._sidebarDataRevision;
    f.canvas.data.nodes[0].x = 50; f.canvas.requestSave(); f.frame(); assert.equal(f.view._sidebarDataRevision, revision);
    f.canvas.data.nodes[0].text = 'Other canvas edit'; f.canvas.requestSave(); f.frame(); assert.equal(f.view._sidebarDataRevision, revision + 1);
  } finally { f.dispose(); }
});

test('external edit followed by live import is invalidated only once', async () => {
  const f = contentFixture();
  try {
    const edited = semanticCanvas(); edited.nodes[0].text = 'Imported external edit';
    f.plugin.app.vault.cachedRead = async () => JSON.stringify(edited);
    const renders = f.view.calls.length;
    f.emit('modify', f.leaf.view.file); f.frame(); await settleReads(); f.frame();
    assert.equal(f.view.calls.length, renders + 1);
    const revision = f.view._sidebarDataRevision;
    f.canvas.data = edited; f.canvas.importData(); f.frame();
    assert.equal(f.view._sidebarDataRevision, revision); assert.equal(f.view.calls.length, renders + 1);
  } finally { f.dispose(); }
});
test('fallback content input is semantic, scoped, and preserves wrapped save arguments/receiver/result', () => {
  const f = fixture();
  try {
    const view = f.view(), leaf = f.canvas(), canvas = leaf.view.canvas;
    canvas.data = semanticCanvas(); delete canvas.importData;
    const result = Promise.resolve('saved'); let args, receiver;
    canvas.requestSave = function(...values) { args = values; receiver = this; return result; };
    const original = canvas.requestSave, monitor = f.monitor(); f.frame();
    const revision = view._sidebarDataRevision;
    assert.equal(canvas.requestSave('argument', 123), result); assert.deepEqual(args, ['argument', 123]); assert.equal(receiver, canvas);
    canvas.data.nodes[0].x = 300; f.doc.emit('input', { target: leaf.view.containerEl }); f.frame();
    assert.equal(view._sidebarDataRevision, revision);
    canvas.data.nodes[0].text = 'fallback edit'; f.doc.emit('input', { target: {} }); assert.equal(f.frames.size, 0);
    f.doc.emit('input', { target: leaf.view.containerEl }); f.frame(); assert.equal(view._sidebarDataRevision, (revision || 0) + 1);
    monitor.dispose(); assert.equal(canvas.requestSave, original);
  } finally { f.dispose(); }
});
