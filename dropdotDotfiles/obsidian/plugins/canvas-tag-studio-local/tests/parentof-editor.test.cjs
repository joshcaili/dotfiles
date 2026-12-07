const Module = require('node:module');
const originalLoad = Module._load;
const notices = [];
class ItemView { constructor(leaf) { this.leaf = leaf; this.app = leaf.app; } async setState() {} }
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { ItemView, Modal: class {}, SuggestModal: class {}, FuzzySuggestModal: class {}, Notice: class { constructor(text) { notices.push(text); } }, setIcon() {} };
  return originalLoad.call(this, name, ...args);
};
const test = require('node:test');
const assert = require('node:assert/strict');
const { parentOfGraph, matchParentOfRoots, parentOfComponent } = require('../src/domain/services/parentof-graph.js');
const { GraphEditingSession } = require('../src/domain/services/graph/graph-editing-session.js');
const { captureTagSubtree, prepareTagCut, prepareTagPaste } = require('../src/domain/services/graph/graph-clipboard-data.js');
const { FullGraphAdapter } = require('../src/graph/render/FullGraphAdapter.js');
const node = (id, name = id, properties = {}) => ({ id, name, properties });
const edge = (id, source_id, target_id, relation_type = 'parentof') => ({ id, source_id, target_id, relation_type, properties: {} });
function fixture() {
  const data = { tags: [node('a', 'Alpha', { preset: 'WarmColor' }), node('b', 'Beta'), { ...node('c', 'Alpha'), __preset: 'OldColor' }, node('z', 'Hidden'), node('solo', 'Alone')], entries: [node('e', 'Entry', { __preset: 'Legacy' })], tag_parents: [], tag_entries: [] };
  const state = { nodes: [{ ...node('g', 'Custom'), labels: ['Object'] }], edges: [edge('ab', 'a', 'b'), edge('cb', 'c', 'b', ' ParentOf '), edge('bc', 'b', 'c'), edge('ge', 'g', 'e'), edge('za', 'z', 'a', 'contains'), edge('ae', 'a', 'e', 'hasInstance')] };
  data.full_graph = state;
  return { data, state, graph: parentOfGraph(data, state) };
}

test('field completions include all projected entities and legacy presets as plain deduplicated values', () => {
  const { supersetSearchCompletions } = require('../src/ui/search/superset-search-completions.js');
  const { graph } = fixture();
  const names = supersetSearchCompletions(graph, 'name', '');
  assert.equal(names.filter(item => item.label === 'Alpha').length, 1);
  assert.ok(names.some(item => item.label === 'Entry'));
  assert.ok(names.some(item => item.label === 'Custom'));
  assert.deepEqual(supersetSearchCompletions(graph, 'preset', 'old').map(item => item.apply), ['OldColor']);
  assert.deepEqual(supersetSearchCompletions(graph, 'preset', 'lgcy').map(item => item.apply), ['Legacy']);
  assert.deepEqual(supersetSearchCompletions(graph, 'preset', 'warm').map(item => item.apply), ['WarmColor']);
  graph.nodes.push({ name: 'A "quoted" name', preset: 'Two words', labels: ['Custom'] });
  assert.equal(supersetSearchCompletions(graph, 'name', 'quoted')[0].apply, 'A "quoted" name');
  assert.equal(supersetSearchCompletions(graph, 'preset', 'two')[0].apply, 'Two words');
  assert.deepEqual(supersetSearchCompletions(graph, 'name', 'impossible'), []);
});

test('search matches exact Name and Preset, ignores empty fields and supports legacy properties', () => {
  const { graph } = fixture();
  assert.deepEqual(matchParentOfRoots(graph, '', ''), []);
  assert.deepEqual(matchParentOfRoots(graph, ' ALPHA ', ''), ['tag:a', 'tag:c']);
  assert.deepEqual(matchParentOfRoots(graph, 'alpha', 'WARMCOLOR'), ['tag:a']);
  assert.deepEqual(matchParentOfRoots(graph, 'alpha', 'legacy'), []);
  assert.deepEqual(matchParentOfRoots(graph, 'absent', 'WarmColor'), []);
  assert.deepEqual(matchParentOfRoots(graph, '', 'oldcolor'), ['tag:c']);
  assert.deepEqual(matchParentOfRoots(graph, '', ' LEGACY '), ['entry:e']);
  assert.deepEqual(matchParentOfRoots(graph, 'ALP', ''), []);
  assert.deepEqual(matchParentOfRoots(graph, '', 'warm'), []);
  assert.deepEqual(matchParentOfRoots(graph, ' ', ' '), []);
  assert.deepEqual(matchParentOfRoots(graph, 'absent', ''), []);
});
test('projection follows parentof in both directions across cycles, shared parents and entity types', () => {
  const { graph } = fixture();
  const result = parentOfComponent(graph, ['tag:b', 'tag:a', 'entry:e', 'tag:solo']);
  assert.deepEqual(result.nodes.map(n => n.id).sort(), ['tag:a', 'tag:b', 'tag:c', 'tag:solo', 'entry:e', 'graph:g'].sort());
  assert.deepEqual(result.edges.map(e => e.id), ['ab', 'cb', 'bc', 'ge']);
  assert.equal(result.edges[1].source.id, 'tag:c');
  assert.deepEqual(parentOfComponent(graph, []).nodes, []);
});
test('parentof traversal has no depth cap and remains iterative', () => {
  const data = { tags: Array.from({ length: 10000 }, (_, i) => node(String(i))), entries: [] };
  const state = { nodes: [], edges: Array.from({ length: 9999 }, (_, i) => edge(String(i), String(i), String(i + 1))) };
  assert.equal(parentOfComponent(parentOfGraph(data, state), ['tag:5000']).nodes.length, 10000);
});
test('legacy parentof projections are included without following native membership or other edges', () => {
  const data = { tags: [node('a'), node('b'), node('c')], entries: [node('e')], tag_parents: [{ parent_id: 'a', child_id: 'b', relationType: 'PARENTOF' }], tag_entries: [{ entry_id: 'e', tag_id: 'a', relationType: 'contains' }] };
  assert.deepEqual(parentOfComponent(parentOfGraph(data, { nodes: [], edges: [] }), ['tag:a']).nodes.map(n => n.id), ['tag:a', 'tag:b']);
});
function sessionFixture(roots = ['tag:a']) {
  const a = { id: 'tag:a', rawId: 'a', entityType: 'tag', x: 10, y: 20 }, b = { id: 'tag:b', rawId: 'b', entityType: 'tag', x: 20, y: 30 }, c = { id: 'entry:c', rawId: 'c', entityType: 'entry', _isEntry: true, x: 30, y: 40 };
  const renderer = { nodes: [a, b, c], edges: [{ id: 'ab', source: a, target: b }, { id: 'bc', source: b, target: c }] };
  let success = true, finalized = [];
  const session = new GraphEditingSession({ getRenderer: () => renderer, getContextRootIds: () => roots,
    adapter: { deleteEdgeRecord: () => success }, finalizeNodes: records => { finalized = records; return { ok: true, results: records.map(record => ({ ok: true, nodeId: record.rawId })) }; } });
  return { session, renderer, fail: () => { success = false; }, finalized: () => finalized };
}
test('explicit roots retain disconnected whole branches, including Entry nodes, until context changes', () => {
  const { session, renderer, finalized } = sessionFixture();
  assert.equal(session.deleteEdge(renderer.edges[0]), true);
  assert.deepEqual(session.getDetachedNodes().map(n => n.id), ['tag:b', 'entry:c']);
  session.changeContext('new');
  assert.equal(finalized().length, 2);
  assert.deepEqual(session.getDetachedNodes(), []);
});
test('multiple matched roots keep split components connected; failed writes retain no hypothetical branch', () => {
  const { session, renderer } = sessionFixture(['tag:a', 'entry:c']);
  session.deleteEdge(renderer.edges[0]);
  assert.deepEqual(session.getDetachedNodes(), []);
  const failed = sessionFixture(); failed.fail();
  assert.equal(failed.session.deleteEdge(failed.renderer.edges[0]), false);
  assert.deepEqual(failed.session.getDetachedNodes(), []);
});
test('reconnection ends orphan ownership and failed cleanup blocks context changes', () => {
  const { session, renderer } = sessionFixture();
  session.deleteEdge(renderer.edges[0]); session.reconcileConnectedNodes(['tag:b', 'entry:c']);
  assert.deepEqual(session.getDetachedNodes(), []);
  session.retainDetachedNode('tag:b', null, 'b', { rawId: 'b', entityType: 'tag' });
  session.finalizeNodes = () => ({ ok: false, results: [{ ok: false, nodeId: 'b' }] });
  assert.equal(session.changeContext('new'), false);
  assert.equal(session.isDetached('tag:b'), true);
});
test('default session roots preserve the existing Entry-based behavior', () => {
  const { renderer } = sessionFixture();
  const session = new GraphEditingSession({ getRenderer: () => renderer, adapter: { deleteEdgeRecord: () => true } });
  session.deleteEdge(renderer.edges[0]);
  assert.deepEqual(session.getDetachedNodes().map(n => n.id), ['tag:a']);
});
test('fixed-relation clipboard excludes hidden relations and cut preserves other connections', () => {
  const data = { tags: ['p', 'a', 'b', 'x'].map(id => node(id)), entries: [], tag_parents: [], tag_entries: [], full_graph: { nodes: [], edges: [edge('pa', 'p', 'a'), edge('ab', 'a', 'b'), edge('ax', 'a', 'x', 'contains'), edge('xa', 'x', 'a', 'related')] } };
  const snapshot = captureTagSubtree(data, 'a', { relationType: 'parentof', allowedIds: new Set(['p', 'a', 'b']) });
  assert.deepEqual(snapshot.ids, ['a', 'b']);
  assert.deepEqual(snapshot.records.map(r => r.row.id), ['ab']);
  const cut = prepareTagCut(data, snapshot);
  assert.deepEqual(cut.full_graph.edges.map(e => e.id), ['ab', 'ax', 'xa']);
  const pasted = prepareTagPaste(cut, { mode: 'cut', snapshot }, 'p', 'parentof');
  assert.ok(parentOfGraph(pasted.data, pasted.data.full_graph).edges.some(e => e.source.id === 'tag:p' && e.target.id === 'tag:a'));
  assert.ok(pasted.data.full_graph.edges.some(e => e.id === 'xa'));
});
test('FullGraphAdapter delegates fixed relation creation and persists exact deletion through graphState', () => {
  let state = { edges: [edge('ab', 'a', 'b'), edge('other', 'a', 'b', 'contains')] }, chosen;
  const view = { graphState: () => structuredClone(state), createFullGraphEdge: (a, b, type) => { chosen = type; } };
  const adapter = new FullGraphAdapter({ db: { setFullGraphState: next => { state = next; return true; } } }, view);
  adapter.createEdgeWithLabel({ config: { fixedRelationType: 'parentof' } }, {}, {}, 'contains');
  assert.equal(chosen, 'parentof');
  assert.equal(adapter.deleteEdgeRecord({ id: 'ab' }), true);
  assert.deepEqual(state.edges.map(e => e.id), ['other']);
});

// Bundle the actual editor and engine so tests exercise their integration without
// launching Obsidian. Only the host API is stubbed; graph services remain real.
const path = require('node:path');
const bundled = require('esbuild').buildSync({ stdin: { contents: `module.exports = { ...require('../src/graph/views/HierarchySupersetPage.js'), ...require('../src/graph/render/GraphRenderEngine.js'), history: require('../src/domain/services/graph/graph-history-service.js'), ...require('../src/domain/db/InlineTagStudioCompatDb.js') };`, resolveDir: __dirname }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text;
const editorModule = new Module(path.join(__dirname, 'superset-bundled.cjs'), module);
editorModule.filename = path.join(__dirname, 'superset-bundled.cjs');
editorModule.paths = module.paths;
editorModule._compile(bundled, editorModule.filename);
const { HierarchySupersetPage, GraphRenderEngine, history, InlineTagStudioCompatDb } = editorModule.exports;
function editorFixture() {
  const { data, state } = fixture();
  const plugin = { db: { enabled: true, data,
    getFullGraphState: () => state, setFullGraphState: next => { Object.assign(state, next); return true; } }, refreshSidebarViews() {}, refreshFullGraphPages() {} };
  const page = new HierarchySupersetPage({ app: { workspace: { requestSaveLayout() {} } } }, plugin);
  page.renderer = { nodes: [], edges: [], config: {}, _pendingPinPositions: new Map(), initData() { const graph = page.buildFullGraphData(); this.nodes = graph.nodes; this.edges = graph.edges; }, restartSim() {}, clearSelection() {}, centerView() {}, render() {} };
  return { page, plugin, state };
}
test('copy exports only displayed graph, preserves detached nodes and editing clipboard, and handles failed writes', async () => {
  const { page, plugin } = editorFixture();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const writes = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => writes.push(text) } } });
  try {
    plugin.graphClipboard = { mode: 'cut', snapshot: { ids: ['pending'] } };
    const clipboard = plugin.graphClipboard;
    assert.equal(await page.copyGraphAsText(), false);
    assert.equal(writes.length, 0);
    page.nameQuery = 'Alpha'; page.submitQuery();
    page.session.retainDetachedNode('tag:solo', null, 'Alone', page.sourceGraph().nodes.find(n => n.id === 'tag:solo'));
    page.refresh();
    assert.equal(await page.copyGraphAsText(), true);
    assert.match(writes[0], /Alone/);
    assert.match(writes[0], /▼/);
    assert.match(writes[0], /Arrows: parentof/);
    assert.ok(!writes[0].includes('Hidden') && !writes[0].includes('contains'));
    assert.equal(plugin.graphClipboard, clipboard);
    const before = JSON.stringify(plugin.db.data);
    navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    assert.equal(await page.copyGraphAsText(), false);
    assert.equal(JSON.stringify(plugin.db.data), before);
    assert.match(notices.at(-1), /Could not copy/);
  } finally {
    if (old) Object.defineProperty(globalThis, 'navigator', old);
    else delete globalThis.navigator;
  }
});
test('editor starts empty and submitted roots stay stable when names or presets change', () => {
  const { page, plugin } = editorFixture();
  assert.equal(page.buildFullGraphData().nodes.length, 0);
  page.nameQuery = 'Alpha'; page.submitQuery();
  assert.deepEqual([...page.rootIds], ['tag:a', 'tag:c']);
  plugin.db.data.tags[0].name = 'Renamed';
  page.refresh();
  assert.equal(page.renderer.nodes.length, 3);
  page.nameQuery = ''; page.submitQuery();
  assert.equal(page.renderer.nodes.length, 0);
});
test('editor retains detached components and only creates parentof edges, including Entry targets', () => {
  const { page, state } = editorFixture();
  page.nameQuery = 'Beta'; page.submitQuery();
  const edge = page.renderer.edges.find(e => e.id === 'ab');
  assert.equal(page.deleteEdge(edge), true);
  assert.equal(page.session.isDetached('tag:a'), true);
  assert.equal(page.renderer.nodes.length, 3);
  const source = page.renderer.nodes.find(n => n.id === 'tag:b');
  const target = page.sourceGraph().nodes.find(n => n.id === 'entry:e');
  assert.equal(page.createFullGraphEdge(source, target, 'contains'), true);
  assert.equal(state.edges.at(-1).relation_type, 'parentof');
  assert.ok(page.renderer.nodes.some(n => n.id === 'graph:g'));
});
test('routine database refresh retains roots and detached state', () => {
  const { page, plugin } = editorFixture();
  page.nameQuery = 'Alpha'; page.submitQuery();
  page.session.retainDetachedNode('tag:z', null, 'z', { rawId: 'z', entityType: 'tag' });
  const roots = [...page.rootIds];
  page.renderFromPluginState();
  assert.deepEqual([...page.rootIds], roots);
  assert.equal(page.session.getDetachedNodes().length, 1);
  assert.equal(plugin.db.data.tags.length, 5);
});
test('editor view state round-trips submitted roots, filters, preferences and camera', async () => {
  const { page } = editorFixture();
  page.nameQuery = 'Alpha'; page.submitQuery();
  page.renderer.transform = { x: 3, y: 4, scale: 2 };
  page.preferences.imageProperty = 'photo';
  const saved = page.getState();
  assert.equal(Object.hasOwn(saved, 'profileId'), false);
  const second = editorFixture().page;
  second.renderer.transform = {};
  await second.setState({ ...saved, profileId: 'legacy-ignored' }, {});
  assert.deepEqual([...second.rootIds], ['tag:a', 'tag:c']);
  assert.equal(second.preferences.imageProperty, 'photo');
  assert.deepEqual(second.renderer.transform, { x: 3, y: 4, scale: 2 });
});

test('shared renderer lays out a 10000-node hierarchy without recursion limits', () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => ({ id: String(i), _isNew: true }));
  const renderer = Object.create(GraphRenderEngine.prototype);
  Object.assign(renderer, { nodes, config: { nodeSpacing: 1, levelSpacing: 1 }, parentToChildren: new Map(), childToParents: new Map() });
  for (let i = 0; i < nodes.length - 1; i++) {
    renderer.parentToChildren.set(String(i), new Set([String(i + 1)]));
    renderer.childToParents.set(String(i + 1), new Set([String(i)]));
  }
  renderer.calculateLevels(); renderer.calculateLayout();
  assert.equal(renderer.maxLevel, 9999);
  assert.ok(nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y)));
  assert.ok(nodes.at(-1).y > nodes[0].y);
});
test('fixed-relation renderer skips the relation picker and permits an Entry destination', () => {
  const renderer = Object.create(GraphRenderEngine.prototype);
  let created;
  Object.assign(renderer, { config: { fixedRelationType: 'parentof', allowEntryConnections: true }, render() {},
    adapter: { createEdgeWithLabel(renderer, source, target, type) { created = { source, target, type }; } } });
  renderer._finishConnectDrag({ id: 'tag:a' }, { id: 'entry:e', entityType: 'entry' }, {});
  assert.equal(created.type, 'parentof');
  assert.equal(created.target.id, 'entry:e');
});
test('live editor removal, property changes and root visibility survive undo and redo', async () => {
  const fs = require('node:fs'), os = require('node:os');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'superset-history-'));
  try {
    const db = new InlineTagStudioCompatDb({}, 'test');
    db.enabled = true; db.jsonPath = path.join(directory, 'test.json'); db.data = db._defaultData(); db._save();
    const a = db.upsertTagDefinition('Parent', { preset: 'group' });
    const b = db.upsertTagDefinition('Child');
    const state = db.getFullGraphState();
    db.setFullGraphState({ ...state, edges: [edge('ab', a.id, b.id)] });
    const plugin = { db, saveSettings: async () => {}, refreshSidebarViews() {},
      refreshFullGraphPages() { page.refresh(); }, deleteTagDefinitionById: id => db.deleteTagDefinitionById(id),
      updateTagDefinitionById: (id, patch) => db.updateTagDefinitionById(id, patch) };
    db.plugin = plugin;
    const page = new HierarchySupersetPage({ app: { workspace: { requestSaveLayout() {} } } }, plugin);
    page.renderer = { plugin, editorView: page, adapter: page.session.adapter, nodes: [], edges: [], config: { fullGraph: true, fixedRelationType: 'parentof' }, _pendingPinPositions: new Map(), initData() { Object.assign(this, page.buildFullGraphData()); }, restartSim() {}, clearSelection() {}, centerView() {}, render() {} };
    plugin.subtreeCutPasteRenderers = new Set([page.renderer]);
    page.nameQuery = 'Child'; page.submitQuery();
    history.installGraphViewHistory(page.renderer);
    const child = page.renderer.nodes.find(n => n.rawId === b.id);
    const beforeRemovalIds = page.renderer.nodes.map(node => node.id).sort();
    assert.equal(page.deleteNode(child.id), true);
    assert.ok(!db.data.tags.some(n => n.id === b.id));
    assert.equal(page.rootIds.size, 0);
    assert.equal(await history.replayGraphHistory(plugin), true);
    assert.ok(db.data.tags.some(n => n.id === b.id));
    assert.ok(page.rootIds.has(child.id));
    assert.deepEqual(page.renderer.nodes.map(node => node.id).sort(), beforeRemovalIds);
    assert.equal(await history.replayGraphHistory(plugin, true), true);
    assert.ok(!db.data.tags.some(n => n.id === b.id));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('preset edits update canonical identity, search and completions without replacing submitted roots', () => {
  const fs = require('node:fs'), os = require('node:os');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'superset-preset-'));
  try {
    const db = new InlineTagStudioCompatDb({}, 'test');
    db.enabled = true; db.jsonPath = path.join(directory, 'test.json'); db.data = db._defaultData();
    const record = db.upsertTagDefinition('Parent', { preset: 'old' });
    record.__preset = 'legacy';
    const plugin = { db, updateTagDefinitionById: (id, patch) => db.updateTagDefinitionById(id, patch) };
    const page = new HierarchySupersetPage({ app: { workspace: { requestSaveLayout() {} } } }, plugin);
    page.renderer = { nodes: [], edges: [], config: {}, initData() { Object.assign(this, page.buildFullGraphData()); }, restartSim() {}, clearSelection() {}, centerView() {}, render() {} };
    page.presetQuery = 'old'; page.submitQuery();
    page.selectedNode = page.sourceGraph().nodes.find(node => node.rawId === String(record.id));
    assert.equal(page.saveNodeProperties(record.id, { preset: 'new' }), true);
    assert.equal(page.sourceGraph().nodes[0].preset, 'new');
    assert.deepEqual(matchParentOfRoots(page.sourceGraph(), '', 'old'), []);
    assert.deepEqual(matchParentOfRoots(page.sourceGraph(), '', 'new'), [...page.rootIds]);
    const { supersetSearchCompletions } = require('../src/ui/search/superset-search-completions.js');
    assert.equal(supersetSearchCompletions(page.sourceGraph(), 'preset', 'new')[0].label, 'new');
    assert.equal(page.saveNodeProperties(record.id, { preset: '' }), true);
    assert.equal(page.sourceGraph().nodes[0].preset, '');
    assert.equal(page.rootIds.size, 1);
    const before = page.selectedNode.properties;
    plugin.updateTagDefinitionById = () => null;
    assert.equal(page.saveNodeProperties(record.id, { preset: 'failed' }), false);
    assert.equal(page.selectedNode.properties, before);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('mounted editor renders shared canvas, search controls, empty state and resizable inspector', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="view"><div></div><div></div></div></body></html>', { pretendToBeVisual: true });
  const names = ['window', 'document', 'HTMLElement', 'HTMLCanvasElement', 'Node', 'Window', 'MutationObserver', 'getComputedStyle', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'];
  const old = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLCanvasElement', 'Node', 'Window', 'MutationObserver']) globalThis[name] = dom.window[name];
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.requestAnimationFrame = () => 0; globalThis.cancelAnimationFrame = () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  dom.window.Range.prototype.getClientRects = () => [];
  dom.window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  const proto = dom.window.HTMLElement.prototype;
  proto.empty = function() { this.replaceChildren(); };
  proto.createEl = function(tag, options = {}) {
    const element = this.ownerDocument.createElement(tag);
    if (options.cls) element.className = options.cls;
    if (options.text) element.textContent = options.text;
    for (const [key, value] of Object.entries(options.attr || {})) element.setAttribute(key, value);
    this.appendChild(element); return element;
  };
  proto.createDiv = function(options) { return this.createEl('div', options); };
  proto.createSpan = function(options) { return this.createEl('span', options); };
  proto.addClass = function(...classes) { this.classList.add(...classes); };
  proto.removeClass = function(...classes) { this.classList.remove(...classes); };
  proto.appendText = function(text) { this.appendChild(this.ownerDocument.createTextNode(text)); };
  dom.window.HTMLCanvasElement.prototype.getContext = () => new Proxy({ measureText: () => ({ width: 20 }) }, { get(target, key) { return target[key] || (() => {}); } });
  const { act } = require('react');
  const { page, plugin } = editorFixture();
  page.renderer = null;
  page.containerEl = document.getElementById('view');
  plugin.register = () => {}; plugin.registerDomEvent = () => {};
  try {
    await act(async () => page.onOpen());
    assert.equal(document.querySelectorAll('canvas').length, 1);
    assert.equal(page.searchFields.name.view.state.doc.toString(), '');
    assert.equal(page.searchFields.preset.view.state.doc.toString(), '');
    assert.match(document.querySelector('[role="status"]').textContent, /Search by Name or Preset/);
    assert.ok(!document.body.textContent.includes('Other relations'));
    const copyButton = () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Copy as text');
    assert.equal(copyButton().disabled, true);
    const fitButton = () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Fit all');
    assert.equal(fitButton().disabled, true);
    assert.match(document.body.textContent, /Tab \/ Shift\+Tab: switch fields/);
    const nameController = page.searchFields.name, presetController = page.searchFields.preset;
    assert.equal(document.activeElement, nameController.view.contentDOM);
    const autocomplete = require('@codemirror/autocomplete');
    const key = (key, extra = {}) => act(() => { document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })); });
    const complete = async controller => {
      autocomplete.startCompletion(controller.view);
      await new Promise(resolve => setTimeout(resolve, 80));
      assert.equal(autocomplete.completionStatus(controller.view.state), 'active');
    };
    await complete(nameController);
    key('ArrowDown');
    assert.equal(autocomplete.selectedCompletionIndex(nameController.view.state), 1);
    key('ArrowUp');
    assert.equal(autocomplete.selectedCompletionIndex(nameController.view.state), 0);
    key('Enter');
    assert.equal(page.nameQuery, 'Alone');
    assert.equal(page.rootIds.size, 0); // Accepting a suggestion does not submit.
    key('Enter');
    assert.deepEqual([...page.rootIds], ['tag:solo']);
    nameController.setValue('Al');
    await complete(nameController);
    key('Tab');
    assert.equal(document.activeElement, presetController.view.contentDOM);
    assert.equal(autocomplete.completionStatus(nameController.view.state), null);
    presetController.setValue('Old');
    await complete(presetController);
    key('1', { code: 'Digit1', ctrlKey: true });
    assert.equal(page.presetQuery, 'OldColor');
    key('Tab', { shiftKey: true });
    assert.equal(document.activeElement, nameController.view.contentDOM);
    await complete(nameController);
    key('Escape');
    assert.equal(autocomplete.completionStatus(nameController.view.state), null);
    await act(async () => page.refresh());
    assert.equal(page.searchFields.name, nameController);
    assert.equal(page.nameQuery, 'Al');
    assert.equal(document.activeElement, nameController.view.contentDOM);
    await act(async () => page.setState({ name: 'Alpha', preset: '', roots: [] }));
    assert.equal(nameController.view.state.doc.toString(), 'Alpha');
    assert.equal(presetController.view.state.doc.toString(), '');
    assert.equal(document.activeElement, nameController.view.contentDOM);
    page.nameQuery = 'Alpha';
    await act(async () => page.submitQuery());
    assert.equal(page.renderer.nodes.length, 3);
    assert.equal(copyButton().disabled, false);
    assert.equal(fitButton().disabled, false);
    assert.equal(page.renderer.config.staticLayout, true);
    let fits = 0;
    const fitAll = page.fitAll.bind(page);
    page.fitAll = () => { fits++; fitAll(); };
    fitButton().focus();
    assert.equal(document.activeElement, fitButton());
    fitButton().click();
    assert.equal(fits, 1);
    let copies = 0;
    page.copyGraphAsText = async () => { copies++; };
    copyButton().focus();
    assert.equal(document.activeElement, copyButton());
    copyButton().click(); // Native button activation is also used by Enter/Space in Obsidian.
    assert.equal(copies, 1);
    assert.equal(document.querySelector('[role="status"]'), null);
    await act(async () => page.setFullGraphNodeInspector(page.renderer.nodes[0]));
    const panel = document.querySelector('.tagstudio-graph-workspace-inspector');
    assert.equal(panel.style.display, 'flex');
    panel.getBoundingClientRect = () => ({ width: 300 });
    document.querySelector('.tagstudio-graph-workspace-body').getBoundingClientRect = () => ({ width: 800 });
    const handle = document.querySelector('.tagstudio-graph-workspace-resizer');
    handle.dispatchEvent(new dom.window.MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
    document.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 450 }));
    assert.equal(panel.style.width, '350px');
    document.dispatchEvent(new dom.window.MouseEvent('pointerup'));
    await act(async () => page.onClose());
    assert.deepEqual(page.searchFields, {});
  } finally {
    dom.window.close();
    for (const [name, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
