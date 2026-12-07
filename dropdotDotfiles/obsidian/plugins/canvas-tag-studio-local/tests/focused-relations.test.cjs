const test = require('node:test');
const assert = require('node:assert/strict');
const { focusedRelationPredicate } = require('../src/domain/focused-relation-filter.js');
const { buildSharedFullGraphData } = require('../src/domain/full-graph-data.js');
const { buildHouseGraphLayoutData } = require('../src/domain/house-graph-data.js');
const { relationSettingsPatch, deleteRelationSettingsPatch } = require('../src/domain/services/global-relation-rename-service.js');

const configured = ['()', 'contains', 'hasInstance'];
function fixture() {
  return {
    entries: [{ id: 'e1', name: 'First' }, { id: 'e2', name: 'Second' }],
    tags: [{ id: 'g', name: 'Preset', __preset: 'Template' }, ...['a', 'b', 'c', 'd', 'p'].map(id => ({ id, name: id }))],
    tag_entries: [{ entry_id: 'e1', tag_id: 'p' }, { entry_id: 'e1', tag_id: 'b' }, { entry_id: 'e2', tag_id: 'c' }],
    tag_parents: [],
    full_graph: { nodes: [], edges: [
      { id: 'ga', source_id: 'g', target_id: 'a', relation_type: 'hasInstance' },
      { id: 'bg', source_id: 'b', target_id: 'g', relation_type: ' HASINSTANCE ' },
      { id: 'gc', source_id: 'g', target_id: 'c', relation_type: 'hasInstance' },
      { id: 'pa', source_id: 'p', target_id: 'a', relation_type: 'contains' },
      { id: 'ap', source_id: 'a', target_id: 'p', relation_type: 'contains' },
      { id: 'cd', source_id: 'c', target_id: 'd', relation_type: 'contains' }
    ] }
  };
}
function graph(data = fixture()) { return buildSharedFullGraphData({ data, state: data.full_graph }); }
function predicate(full, focus = 'e1', unrestrictedRelations = []) {
  return focusedRelationPredicate({ graph: full, focusedNodeId: `entry:${focus}`, configuredRelationLabels: configured, unrestrictedRelations });
}
const ids = edges => edges.map(edge => edge.id).sort();

test('focus keeps all relevant instances, reversed arrows and indirect membership, without crossing other entries', () => {
  const full = graph(), snapshot = JSON.stringify(full);
  const visible = full.edges.filter(predicate(full));
  assert.ok(visible.some(edge => edge.id === 'ga'));
  assert.ok(visible.some(edge => edge.id === 'bg'));
  assert.ok(!visible.some(edge => ['gc', 'cd'].includes(edge.id)));
  const other = full.edges.filter(predicate(full, 'e2'));
  assert.ok(other.some(edge => edge.id === 'gc'));
  assert.ok(other.some(edge => edge.id === 'cd'));
  assert.ok(!other.some(edge => ['ga', 'bg', 'pa'].includes(edge.id)));
  assert.equal(JSON.stringify(full), snapshot);
  // A third instance remains; there is no count cap.
  const data = fixture();
  data.tags.push({ id: 'third', name: 'Third' });
  data.tag_entries.push({ entry_id: 'e1', tag_id: 'third' });
  data.full_graph.edges.push({ id: 'gthird', source_id: 'g', target_id: 'third', relation_type: 'hasInstance' });
  const three = graph(data);
  assert.equal(three.edges.filter(predicate(three)).filter(edge => edge.relationType.trim().toLowerCase() === 'hasinstance').length, 3);
});

test('ordinary relations require both relevant endpoints; ambiguous instance endpoints have no preset exception', () => {
  const full = graph(), matches = predicate(full);
  const node = id => full.nodes.find(n => n.id === `tag:${id}`);
  assert.equal(matches({ source: node('a'), target: node('g'), relationType: 'contains' }), false);
  assert.equal(matches({ source: node('a'), target: node('b'), relationType: 'contains' }), true);
  assert.equal(matches({ source: node('a'), target: node('c'), relationType: 'hasInstance' }), false);
  assert.equal(matches({ source: node('a'), target: node('b'), relationType: 'hasInstance' }), true);
  assert.equal(matches({ source: { ...node('a'), preset: 'A' }, target: node('g'), relationType: 'hasInstance' }), false);
  assert.equal(matches({ source: node('c'), target: node('d'), relationType: 'unconfigured' }), true);
  assert.equal(predicate(full, 'e1', [' HASINSTANCE '])(full.edges.find(e => e.id === 'gc')), true);
  assert.equal(predicate(full, 'missing')(full.edges.find(e => e.id === 'ga')), false);
});

test('hidden membership seeds the House projection while rejected instance branches stay absent', () => {
  const full = graph();
  const displayed = { nodes: full.nodes, edges: full.edges.filter(predicate(full)).filter(edge => edge.relationType !== '()') };
  const focused = buildHouseGraphLayoutData({ graph: displayed, membershipGraph: full, focusedSelectedCardId: 'e1', configuredRelationLabels: configured });
  assert.deepEqual(ids(focused.edges), ['ap', 'bg', 'ga', 'pa']);
  assert.ok(focused.nodes.some(node => node.id === 'tag:g'));
  assert.ok(!focused.nodes.some(node => ['tag:c', 'tag:d'].includes(node.id)));
});

test('relation rename/delete preserve mode selection and maintain exemptions across JSON persistence', () => {
  const plugin = { graphSurfaceContentFilters: { entry: { focusedConfiguredRelations: true, unrestrictedRelations: ['hasInstance', 'contains'], hiddenEdgeRelations: ['hasInstance'] }, house: { focusedConfiguredRelations: false } } };
  const renamed = JSON.parse(JSON.stringify(relationSettingsPatch(plugin, 'HASINSTANCE', 'Instances')));
  assert.deepEqual(renamed.graphSurfaceContentFilters.entry.unrestrictedRelations, ['Instances', 'contains']);
  assert.equal(renamed.graphSurfaceContentFilters.entry.focusedConfiguredRelations, true);
  assert.deepEqual(deleteRelationSettingsPatch(plugin, 'hasInstance').graphSurfaceContentFilters.entry.unrestrictedRelations, ['contains']);
  assert.deepEqual(plugin.graphSurfaceContentFilters.entry.unrestrictedRelations, ['hasInstance', 'contains']);
});

function bundledClasses() {
  const Module = require('node:module');
  const esbuild = require('esbuild');
  const source = esbuild.buildSync({ stdin: { contents: 'module.exports = { ...require("./src/graph/render/GraphRenderEngine.js"), ...require("./src/graph/render/LiveGraphAdapter.js"), ...require("./src/graph/views/GraphSidebarWidget.js"), ...require("./src/graph/views/HouseGraphSidebarWidget.js") };', resolveDir: require('node:path').resolve(__dirname, '..') }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false, logLevel: 'silent' }).outputFiles[0].text;
  const original = Module._load;
  Module._load = function(name, ...args) {
    if (name === 'obsidian') return new Proxy({}, { get: (_, key) => key === 'setIcon' ? () => {} : class {} });
    return original.call(this, name, ...args);
  };
  try {
    const compiled = new Module(__filename + '.bundle', module);
    compiled.filename = __filename + '.bundle'; compiled.paths = module.paths;
    compiled._compile(source, compiled.filename);
    return compiled.exports;
  } finally { Module._load = original; }
}
const { GraphRenderEngine, GraphSidebarWidget, HouseGraphSidebarWidget, LiveGraphAdapter } = bundledClasses();
const { GRAPH_SURFACE_HIERARCHY_WIDGET: entrySurface, GRAPH_SURFACE_HOUSE_WIDGET: houseSurface } = require('../src/components/graph-surface-ids.js');
function pluginFixture(surface) {
  const data = fixture();
  return { db: { enabled: true, data, getFullGraphState: () => data.full_graph }, sidebarTagGraphMode: 'is_a', graphSurfaceContentFilters: { [surface]: { focusedConfiguredRelations: true } }, getTagGraphIsARelationLabels: () => configured, saveSettings: async () => {} };
}
function renderer(plugin) {
  return Object.assign(Object.create(GraphRenderEngine.prototype), { plugin, config: { entryId: 'e1', surfaceId: entrySurface, graphMode: 'is_a', localTags: plugin.db.data.tags.filter(tag => ['p', 'b'].includes(tag.id)), highlightNodeIds: new Set() }, nodes: [], edges: [], calculateLevels() {}, calculateLayout() {} });
}
function houseWidget(plugin) {
  return Object.assign(Object.create(HouseGraphSidebarWidget.prototype), { plugin, _entryId: 'e1', _focusedSelectedCardId: 'e1', session: { reconcileConnectedNodes() {}, getDetachedComponents: () => new Map() }, migrateLegacyEdges: () => plugin.db.data.full_graph });
}

test('focused card graphs show the source folder path without sibling folders', () => {
  const data = {
    entries: [{ id: 'e1', name: 'Advanced antiderivative techniques' }],
    tags: [
      ['uni', 'Uni'], ['math', 'Uni/Math'], ['math124', 'Uni/Math/Math 124'],
      ['discrete', 'Uni/Math/Discrete Math'], ['cpp', 'Uni/03.CPP'], ['japanese', 'Uni/Japanese']
    ].map(([id, path]) => ({ id, name: path.split('/').at(-1), properties: { uniCanvasFolderPath: path } })),
    tag_entries: [{ entry_id: 'e1', tag_id: 'math124' }],
    tag_parents: [
      ['uni', 'math'], ['math', 'math124'], ['math', 'discrete'], ['uni', 'cpp'], ['uni', 'japanese']
    ].map(([parent_id, child_id]) => ({ parent_id, child_id, relationType: 'is_a' })),
    full_graph: { nodes: [], edges: [] }
  };
  const plugin = pluginFixture(entrySurface);
  plugin.db.data = data;
  plugin.db.getFullGraphState = () => data.full_graph;
  for (const mode of ['other_relations', 'is_a']) {
    plugin.sidebarTagGraphMode = mode;
    plugin.getTagGraphIsARelationLabels = () => mode === 'is_a' ? ['is_a'] : [];
    const hierarchy = renderer(plugin);
    hierarchy.config.graphMode = mode;
    hierarchy.buildGraphData();
    assert.deepEqual(hierarchy.nodes.filter(node => !node._isEntry).map(node => node.id).sort(), ['math', 'math124', 'uni']);
    const house = houseWidget(plugin).buildFullGraphData();
    assert.deepEqual(house.nodes.filter(node => node.entityType === 'tag').map(node => node.rawId).sort(), ['math', 'math124', 'uni']);
  }
});

test('Entry builder filters before traversal, hide-all wins, standard view and Other relations keep their behavior', () => {
  const plugin = pluginFixture(entrySurface), r = renderer(plugin);
  r.buildGraphData();
  assert.deepEqual(ids(r.edges), ['ap', 'bg', 'ga', 'pa']);
  assert.ok(!r.nodes.some(node => ['c', 'd'].includes(node.id)));
  plugin.graphSurfaceContentFilters[entrySurface].unrestrictedRelations = ['hasInstance'];
  r.buildGraphData();
  assert.ok(r.edges.some(edge => edge.id === 'gc'));
  plugin.graphSurfaceContentFilters[entrySurface].hiddenEdgeRelations = ['hasInstance'];
  r.buildGraphData();
  assert.ok(!r.edges.some(edge => edge.relationType.trim().toLowerCase() === 'hasinstance'));
  plugin.graphSurfaceContentFilters[entrySurface] = { focusedConfiguredRelations: false };
  r.buildGraphData();
  assert.ok(r.edges.some(edge => edge.id === 'cd'));
  r.config.graphMode = 'other_relations';
  r.buildGraphData(); const other = ids(r.edges);
  plugin.graphSurfaceContentFilters[entrySurface].focusedConfiguredRelations = true;
  r.buildGraphData(); assert.deepEqual(ids(r.edges), other);
});

test('House builder filters before traversal, uses hidden membership and refreshes when focus changes', () => {
  const plugin = pluginFixture(houseSurface), widget = houseWidget(plugin);
  let visible = widget.buildFullGraphData();
  assert.ok(visible.edges.some(e => e.id === 'ga'));
  assert.ok(!visible.nodes.some(n => ['tag:c', 'tag:d'].includes(n.id)));
  plugin.graphSurfaceContentFilters[houseSurface].hiddenEdgeRelations = ['()'];
  visible = widget.buildFullGraphData();
  assert.deepEqual(ids(visible.edges), ['ap', 'bg', 'ga', 'pa']);
  widget._focusedSelectedCardId = 'e2';
  visible = widget.buildFullGraphData();
  assert.deepEqual(ids(visible.edges), ['cd', 'gc']);
  plugin.graphSurfaceContentFilters[houseSurface].hiddenEdgeRelations = ['hasInstance'];
  assert.ok(!widget.buildFullGraphData().edges.some(edge => edge.id === 'gc'));
  widget._focusedSelectedCardId = 'e1';
  plugin.graphSurfaceContentFilters[houseSurface] = { focusedConfiguredRelations: false };
  assert.ok(widget.buildFullGraphData().nodes.some(node => node.id === 'tag:d'));
});

test('right-click cycles, prevents the native menu, persists independent variants and preserves exemptions', async () => {
  const { JSDOM } = require('jsdom');
  const { bindConfiguredRelationVariant, updateConfiguredRelationVariant } = require('../src/components/ConfiguredRelationVariant.js');
  const dom = new JSDOM('<button></button>');
  const button = dom.window.document.querySelector('button');
  const plugin = pluginFixture(entrySurface);
  plugin.graphSurfaceContentFilters[entrySurface] = { unrestrictedRelations: ['contains'], custom: 7 };
  plugin.graphSurfaceContentFilters[houseSurface] = { focusedConfiguredRelations: false };
  const widget = Object.assign(Object.create(GraphSidebarWidget.prototype), { plugin, _refreshGraph() {} });
  let persisted, refreshes = 0;
  plugin.saveSettings = async () => { persisted = JSON.parse(JSON.stringify(plugin.graphSurfaceContentFilters)); };
  bindConfiguredRelationVariant(button, widget, () => updateConfiguredRelationVariant(button, widget._contentFilters()), () => refreshes++);
  const event = new dom.window.MouseEvent('contextmenu', { cancelable: true });
  button.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(button.textContent, 'Configured relations · Focused');
  assert.equal(persisted[entrySurface].focusedConfiguredRelations, true);
  assert.equal(persisted[houseSurface].focusedConfiguredRelations, false);
  assert.deepEqual(persisted[entrySurface].unrestrictedRelations, ['contains']);
  assert.equal(persisted[entrySurface].custom, 7);
  assert.equal(refreshes, 1);
  await widget._toggleContentFilter('focused', ' CONTAINS ');
  assert.deepEqual(widget._contentFilters().unrestrictedRelations, []);
  button.dispatchEvent(new dom.window.MouseEvent('contextmenu', { cancelable: true }));
  assert.equal(button.textContent, 'Configured relations');
  assert.equal(persisted[entrySurface].focusedConfiguredRelations, false);
  dom.window.close();
});

test('isolated editing nodes remain available in focused sidebars, but hide-node controls still win', () => {
  const entryPlugin = pluginFixture(entrySurface);
  entryPlugin.db.data.tags.push({ id: 'loose', name: 'Editing node' });
  entryPlugin.getTagGraphStandaloneNodesForEntry = () => [{ id: 'loose' }];
  const r = renderer(entryPlugin);
  r.config.preserveStandaloneAppliedTags = true;
  r.buildGraphData();
  assert.ok(r.nodes.some(node => node.id === 'loose'));
  entryPlugin.graphSurfaceContentFilters[entrySurface].hiddenNodeLabels = ['Tag'];
  r.buildGraphData();
  assert.ok(!r.nodes.some(node => !node._isEntry));
  const housePlugin = pluginFixture(houseSurface), widget = houseWidget(housePlugin);
  housePlugin.db.data.full_graph.nodes.push({ id: 'loose', name: 'Editing node', labels: ['Custom'] });
  widget.session.getDetachedComponents = () => new Map([['graph:loose', { position: { x: 10, y: 20 } }]]);
  assert.ok(widget.buildFullGraphData().nodes.some(node => node.id === 'graph:loose'));
  housePlugin.graphSurfaceContentFilters[houseSurface].hiddenNodeLabels = ['Custom'];
  assert.ok(!widget.buildFullGraphData().nodes.some(node => node.id === 'graph:loose'));
});

test('focused settings checkboxes default new configured relations on and allow explicit exemptions', () => {
  const { JSDOM } = require('jsdom');
  const Module = require('node:module');
  const dom = new JSDOM('<body><div id="host"></div></body>');
  const previous = { window: global.window, document: global.document, CustomEvent: global.CustomEvent };
  Object.assign(global, { window: dom.window, document: dom.window.document, CustomEvent: dom.window.CustomEvent });
  const proto = dom.window.HTMLElement.prototype;
  proto.empty = function() { this.replaceChildren(); };
  proto.createEl = function(tag, opts = {}) {
    const element = this.ownerDocument.createElement(tag);
    if (opts.cls) element.className = opts.cls;
    if (opts.text) element.textContent = opts.text;
    for (const [key, value] of Object.entries(opts.attr || {})) element.setAttribute(key, value);
    this.appendChild(element); return element;
  };
  proto.createDiv = function(opts) { return this.createEl('div', opts); };
  proto.createSpan = function(opts) { return this.createEl('span', opts); };
  proto.appendText = function(text) { this.append(text); };
  const originalLoad = Module._load;
  Module._load = function(name, ...args) {
    if (name === 'obsidian') return { setIcon() {} };
    return originalLoad.call(this, name, ...args);
  };
  let cleanup;
  try {
    const { mountGraphAppearanceMenu } = require('../src/components/GraphAppearanceMenu.js');
    let toggled;
    const host = document.getElementById('host');
    cleanup = mountGraphAppearanceMenu(host, { db: { data: {} } }, {
      surfaceId: 'test', focusedRelationLabels: () => [...configured, 'NewRelation'],
      unrestrictedRelations: () => [' CONTAINS '], onToggleFocusedRelation: relation => { toggled = relation; }
    });
    host.querySelector('button').click();
    const input = relation => document.querySelector(`input[aria-label="Only relevant to focused entry: ${relation}"]`);
    assert.equal(input('hasInstance').checked, true);
    assert.equal(input('contains').checked, false);
    assert.equal(input('NewRelation').checked, true);
    input('hasInstance').click();
    assert.equal(toggled, 'hasInstance');
  } finally {
    if (cleanup) cleanup();
    Module._load = originalLoad;
    Object.assign(global, previous);
    dom.window.close();
  }
});

test('both mounted sidebar controls restore their remembered variant on left-click and remount', () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<body><div id="host"></div></body>');
  const previous = { window: global.window, document: global.document, requestAnimationFrame: global.requestAnimationFrame };
  Object.assign(global, { window: dom.window, document: dom.window.document, requestAnimationFrame: () => {} });
  const proto = dom.window.HTMLElement.prototype;
  proto.empty = function() { this.replaceChildren(); };
  proto.createEl = function(tag, opts = {}) {
    const element = this.ownerDocument.createElement(tag);
    if (opts.cls) element.className = opts.cls;
    if (opts.text) element.textContent = opts.text;
    for (const [key, value] of Object.entries(opts.attr || {})) element.setAttribute(key, value);
    this.appendChild(element); return element;
  };
  proto.createDiv = function(opts) { return this.createEl('div', opts); };
  proto.createSpan = function(opts) { return this.createEl('span', opts); };
  proto.appendText = function(text) { this.append(text); };
  const methods = ['init', 'initData', 'resizeCanvas', 'restartSim'];
  const savedMethods = new Map(methods.map(name => [name, GraphRenderEngine.prototype[name]]));
  for (const name of methods) GraphRenderEngine.prototype[name] = () => {};
  const widgets = [];
  try {
    for (const [Widget, surface] of [[GraphSidebarWidget, entrySurface], [HouseGraphSidebarWidget, houseSurface]]) {
      const plugin = pluginFixture(surface);
      plugin.graphSurfaceContentFilters[surface].focusedConfiguredRelations = false;
      const widget = new Widget(plugin, {}); widgets.push(widget);
      const root = document.getElementById('host').createDiv();
      widget.mount(root, 'e1');
      let rebuilds = 0;
      widget.renderer.initData = () => rebuilds++;
      widget.refresh();
      assert.equal(rebuilds, 0, 'mount seeds the refresh key');
      const byText = text => [...root.querySelectorAll('button')].find(button => button.textContent === text);
      const entryButton = byText(Widget === GraphSidebarWidget ? 'Entry' : 'Gallery entry');
      plugin.sidebarTagGraphShowEntryNode = true;
      const configuredButton = byText('Configured relations');
      configuredButton.dispatchEvent(new dom.window.MouseEvent('contextmenu', { cancelable: true }));
      assert.equal(configuredButton.textContent, 'Configured relations · Focused');
      assert.equal(entryButton.style.display, 'none');
      assert.equal(plugin.sidebarTagGraphShowEntryNode, true);
      byText('Other relations').click();
      assert.equal(plugin.sidebarTagGraphMode, 'other_relations');
      configuredButton.click();
      assert.equal(plugin.sidebarTagGraphMode, 'is_a');
      assert.equal(plugin.graphSurfaceContentFilters[surface].focusedConfiguredRelations, true);
      assert.equal(configuredButton.textContent, 'Configured relations · Focused');
      const remounted = new Widget(plugin, {}); widgets.push(remounted);
      const secondRoot = document.getElementById('host').createDiv();
      remounted.mount(secondRoot, 'e1');
      configuredButton.dispatchEvent(new dom.window.MouseEvent('contextmenu', { cancelable: true }));
      assert.equal(entryButton.style.display, '');
      assert.equal(entryButton.getAttribute('aria-pressed'), 'true');
      const afterControls = rebuilds;
      widget.refresh();
      assert.equal(rebuilds, afterControls, 'mode and filter controls seed the refresh key');
      assert.ok([...secondRoot.querySelectorAll('button')].some(button => button.textContent === 'Configured relations · Focused'));
    }
  } finally {
    for (const widget of widgets) widget._appearanceCleanup?.();
    for (const [name, implementation] of savedMethods) GraphRenderEngine.prototype[name] = implementation;
    Object.assign(global, previous);
    dom.window.close();
  }
});

test('focused builders exclude Entries and incident edges despite enabled toggles, ancestors and retained Entries', () => {
  const entryPlugin = pluginFixture(entrySurface), r = renderer(entryPlugin);
  r.config.showEntryNode = true;
  r.buildGraphData();
  assert.ok(r.nodes.every(node => node.entityType !== 'entry' && !node._isEntry));
  assert.ok(r.edges.every(edge => !edge.source._isEntry && !edge.target._isEntry));
  assert.ok(r.edges.some(edge => edge.id === 'ga'));
  entryPlugin.graphSurfaceContentFilters[entrySurface].focusedConfiguredRelations = false;
  r.buildGraphData();
  assert.ok(r.nodes.some(node => node._isEntry));

  const housePlugin = pluginFixture(houseSurface), widget = houseWidget(housePlugin);
  housePlugin.sidebarTagGraphShowEntryNode = true;
  housePlugin.graphSurfaceContentFilters[houseSurface].unrestrictedRelations = ['contains'];
  housePlugin.db.data.entries.push({ id: 'parent', name: 'Ancestor' }, { id: 'detached', name: 'Retained Entry' });
  housePlugin.db.data.full_graph.edges.push({ id: 'ancestor', source_id: 'parent', target_id: 'e1', relation_type: 'contains' });
  widget.session.getDetachedComponents = () => new Map([['entry:detached', { position: { x: 2, y: 3 } }]]);
  let visible = widget.buildFullGraphData();
  assert.ok(visible.nodes.every(node => node.entityType !== 'entry' && !node._layoutOnly));
  assert.ok(visible.edges.every(edge => edge.source.entityType !== 'entry' && edge.target.entityType !== 'entry'));
  assert.ok(visible.edges.some(edge => edge.id === 'ga'));
  housePlugin.graphSurfaceContentFilters[houseSurface].focusedConfiguredRelations = false;
  visible = widget.buildFullGraphData();
  assert.ok(visible.nodes.some(node => node.id === 'entry:e1'));
  assert.ok(visible.nodes.some(node => node.id === 'entry:parent'));
  assert.ok(visible.nodes.some(node => node.id === 'entry:detached'));
});

test('live adapter cannot restore retained Entry nodes or their edges into the focused layout', () => {
  const plugin = pluginFixture(entrySurface), r = renderer(plugin);
  r.config.showEntryNode = true;
  r.editorView = { session: { getDetachedNodes: () => [{ id: 'entry:e1', rawId: 'e1', entityType: 'entry' }, { id: 'tag:p', rawId: 'p', entityType: 'tag' }] } };
  new LiveGraphAdapter(plugin, r.editorView).initData(r);
  assert.ok(r.nodes.every(node => !node._isEntry && node.entityType !== 'entry'));
  assert.ok(r.edges.every(edge => !edge.source._isEntry && !edge.target._isEntry));
});

function cameraRenderer(surface = houseSurface) {
  const plugin = pluginFixture(surface);
  return Object.assign(Object.create(GraphRenderEngine.prototype), {
    plugin, config: { surfaceId: surface, graphMode: 'is_a', entryId: 'e1', defaultZoom: 1, highlightNodeIds: new Set(['left']) },
    editorView: { _focusedSelectedCardId: 'e1' }, canvas: { width: 600, height: 400 },
    transform: { x: 12, y: 34, scale: 0.5 }, initializedCenter: true,
    nodes: [{ id: 'left', x: -300, y: -100 }, { id: 'right', x: 900, y: 300 }, { id: 'entry:e1', entityType: 'entry', x: 10000, y: 10000 }],
    edges: [], drawGraph() {}
  });
}

test('focused camera fits all visible nodes, excludes entry anchors and honors viewport padding', () => {
  for (const surface of [entrySurface, houseSurface]) {
    const r = cameraRenderer(surface);
    r.centerView();
    assert.ok(r.transform.scale < r.config.defaultZoom);
    const screen = node => ({ x: node.x * r.transform.scale + r.transform.x, y: node.y * r.transform.scale + r.transform.y });
    const a = screen(r.nodes[0]), b = screen(r.nodes[1]);
    assert.ok(Math.abs((a.x + b.x) / 2 - 300) < 1e-9);
    assert.ok(Math.abs((a.y + b.y) / 2 - 200) < 1e-9);
    assert.ok(a.x > 0 && b.x < 600 && a.y > 0 && b.y < 400);
    r.nodes = [{ id: 'only', x: 10, y: 20 }];
    r.centerView();
    assert.equal(r.transform.x + 10 * r.transform.scale, 300);
    assert.equal(r.transform.y + 20 * r.transform.scale, 200);
    const saved = { ...r.transform };
    for (const nodes of [[], [{ id: 'entry:e1', entityType: 'entry', x: 5, y: 6 }]]) {
      r.nodes = nodes; r.centerView(); assert.deepEqual(r.transform, saved);
    }
  }
});

test('focused camera reframes on entry and focus changes, preserving manual pan/zoom on routine refresh and rendering', () => {
  for (const surface of [entrySurface, houseSurface]) {
    const r = cameraRenderer(surface);
    r.houseCameraManuallyMoved = true;
    r._updateFocusedCameraContext();
    assert.equal(r.houseCameraManuallyMoved, false);
    assert.notEqual(r.transform.x, 12);
    r.houseCameraManuallyMoved = true;
    r.transform = { x: 47, y: 63, scale: 0.3 };
    r.adapter = { initData() {} };
    r.initData();
    r.render();
    assert.deepEqual(r.transform, { x: 47, y: 63, scale: 0.3 });
    r.editorView._focusedSelectedCardId = 'e2';
    r.initData();
    assert.equal(r.houseCameraManuallyMoved, false);
    assert.notEqual(r.transform.x, 47);
    r.config.graphMode = 'other_relations'; r._updateFocusedCameraContext();
    r.transform.x = 25; r.houseCameraManuallyMoved = true;
    r.config.graphMode = 'is_a'; r._updateFocusedCameraContext();
    assert.equal(r.houseCameraManuallyMoved, false);
    assert.notEqual(r.transform.x, 25);
  }
});

test('standard House centering retains the focused Entry anchor and restored focused cameras remain stable', () => {
  const r = cameraRenderer();
  r.plugin.graphSurfaceContentFilters[houseSurface].focusedConfiguredRelations = false;
  r.centerView();
  const anchor = r.nodes.find(node => node.entityType === 'entry');
  assert.equal(anchor.x * r.transform.scale + r.transform.x, 300);
  assert.equal(anchor.y * r.transform.scale + r.transform.y, 60);
  r.plugin.graphSurfaceContentFilters[houseSurface].focusedConfiguredRelations = true;
  r.config.transform = { x: 5, y: 10, scale: 0.4 };
  r.transform = { ...r.config.transform }; r.houseCameraManuallyMoved = true;
  r._updateFocusedCameraContext();
  assert.deepEqual(r.transform, r.config.transform);
  assert.equal(r.houseCameraManuallyMoved, true);
});

test('focused House tags remain visible when the Entry label itself is hidden', () => {
  const plugin = pluginFixture(houseSurface), widget = houseWidget(plugin);
  plugin.graphSurfaceContentFilters[houseSurface].hiddenNodeLabels = ['Entry'];
  const visible = widget.buildFullGraphData();
  assert.ok(visible.edges.some(edge => edge.id === 'ga'));
  assert.ok(visible.nodes.every(node => node.entityType !== 'entry'));
});

test('focused viewport resizing fits the visible group until manually panned', () => {
  for (const surface of [entrySurface, houseSurface]) {
    const r = cameraRenderer(surface);
    r.graphContainer = { getBoundingClientRect: () => ({ width: 700, height: 500 }) };
    r.calculateLayout = () => {};
    r.restartSim = () => {};
    r.resizeCanvas();
    assert.equal(r.canvas.width, 700);
    assert.equal(r.canvas.height, 500);
    const a = r.nodes[0], b = r.nodes[1];
    assert.ok(Math.abs((a.x + b.x) / 2 * r.transform.scale + r.transform.x - 350) < 1e-9);
    r.houseCameraManuallyMoved = true;
    r.transform = { x: 1, y: 2, scale: 0.4 };
    r.graphContainer.getBoundingClientRect = () => ({ width: 800, height: 600 });
    r.resizeCanvas();
    assert.deepEqual(r.transform, { x: 1, y: 2, scale: 0.4 });
  }
});

function ancestorFixture() {
  const data = fixture();
  data.tags.push(...['parent', 'grandparent', 'sibling', 'uncle', 'cousin', 'child', 'secondParent'].map(id => ({ id, name: id })));
  data.full_graph.edges.push(...[
    ['parent-g', 'parent', 'g'], ['grandparent-parent', 'grandparent', 'parent'],
    ['parent-sibling', 'parent', 'sibling'], ['grandparent-uncle', 'grandparent', 'uncle'],
    ['uncle-cousin', 'uncle', 'cousin'], ['g-child', 'g', 'child'],
    ['secondParent-g', 'secondParent', 'g']
  ].map(([id, source_id, target_id]) => ({ id, source_id, target_id, relation_type: ' ParentOf ' })));
  return data;
}

test('restricted parentof follows complete preset ancestry without children, siblings or other instances', () => {
  const full = graph(ancestorFixture());
  const matches = focusedRelationPredicate({ graph: full, focusedNodeId: 'entry:e1', configuredRelationLabels: [...configured, 'parentof'] });
  const visible = full.edges.filter(matches);
  assert.deepEqual(ids(visible.filter(edge => edge.relationType.trim().toLowerCase() === 'parentof')),
    ['grandparent-parent', 'parent-g', 'secondParent-g']);
  assert.ok(visible.some(edge => edge.id === 'ga'));
  assert.ok(visible.some(edge => edge.id === 'bg'));
  assert.ok(!visible.some(edge => edge.id === 'gc'));
  const exempt = focusedRelationPredicate({ graph: full, focusedNodeId: 'entry:e1', configuredRelationLabels: [...configured, 'parentof'], unrestrictedRelations: ['PARENTOF'] });
  assert.ok(exempt(full.edges.find(edge => edge.id === 'parent-sibling')));
});

test('restricted parentof follows ancestry of directly applied tags, terminates cycles and has no depth cap', () => {
  const data = fixture();
  data.tags.push({ id: 'sibling', name: 'Sibling' });
  data.full_graph.edges.push({ id: 'sibling-edge', source_id: 'p', target_id: 'sibling', relation_type: 'parentof' });
  let child = 'p';
  for (let index = 0; index < 1200; index++) {
    const parent = `ancestor-${index}`;
    data.tags.push({ id: parent, name: parent });
    data.full_graph.edges.push({ id: `up-${index}`, source_id: parent, target_id: child, relation_type: 'parentof' });
    child = parent;
  }
  data.full_graph.edges.push({ id: 'cycle', source_id: 'p', target_id: child, relation_type: 'parentof' });
  const full = graph(data);
  const visible = full.edges.filter(focusedRelationPredicate({ graph: full, focusedNodeId: 'entry:e1', configuredRelationLabels: [...configured, 'parentof'] }));
  assert.equal(visible.filter(edge => edge.relationType === 'parentof').length, 1201);
  assert.ok(!visible.some(edge => edge.id === 'sibling-edge'));
});

test('both focused sidebar builders show all ancestors and exclude sibling branches even with hidden membership', () => {
  const expected = ['grandparent-parent', 'parent-g', 'secondParent-g'];
  for (const surface of [entrySurface, houseSurface]) {
    const plugin = pluginFixture(surface);
    plugin.db.data = ancestorFixture();
    plugin.db.getFullGraphState = () => plugin.db.data.full_graph;
    plugin.getTagGraphIsARelationLabels = () => [...configured, 'parentof'];
    plugin.graphSurfaceContentFilters[surface].hiddenEdgeRelations = ['()'];
    let visible;
    if (surface === entrySurface) {
      visible = renderer(plugin); visible.buildGraphData();
    } else visible = houseWidget(plugin).buildFullGraphData();
    assert.deepEqual(ids(visible.edges.filter(edge => edge.relationType.trim().toLowerCase() === 'parentof')), expected);
    assert.ok(!visible.nodes.some(node => ['sibling', 'uncle', 'cousin', 'child', 'c'].includes(String(node.id).replace(/^tag:/, ''))));
  }
});

function refreshWidget(Widget, surface) {
  const plugin = pluginFixture(surface);
  const widget = new Widget(plugin, { _sidebarDataRevision: 0 });
  widget._entryId = 'e1';
  if (Widget === HouseGraphSidebarWidget) widget._focusedSelectedCardId = 'e1';
  const calls = { reconcile: 0, init: 0, restart: 0 };
  widget._reconcileDetachedNodes = () => calls.reconcile++;
  const camera = { x: 10, y: 20, scale: 2 };
  widget.renderer = { config: {}, transform: camera, initData: () => calls.init++, restartSim: () => calls.restart++ };
  return { widget, plugin, calls, camera };
}

for (const [Widget, surface] of [[GraphSidebarWidget, entrySurface], [HouseGraphSidebarWidget, houseSurface]]) {
  test(`${Widget.name}: unchanged focused and ordinary refreshes preserve graph, camera and session`, () => {
    const { widget, plugin, calls, camera } = refreshWidget(Widget, surface);
    const session = widget.session;
    widget.refresh();
    for (let i = 0; i < 20; i++) widget.refresh();
    assert.deepEqual(calls, { reconcile: 1, init: 1, restart: 1 });
    assert.equal(widget.renderer.transform, camera);
    assert.equal(widget.session, session);
    plugin.graphSurfaceContentFilters[surface].focusedConfiguredRelations = false;
    widget.refresh(); widget.refresh();
    assert.equal(calls.init, 2);
    widget.refresh(true); widget.refresh();
    assert.equal(calls.init, 3);
  });

  test(`${Widget.name}: graph dependencies invalidate once and filter ordering does not invalidate`, () => {
    const { widget, plugin, calls } = refreshWidget(Widget, surface);
    widget.refresh();
    const filters = plugin.graphSurfaceContentFilters[surface];
    const changes = [
      () => { widget._entryId = 'e2'; },
      () => { filters.unrestrictedRelations = ['contains', 'hasInstance']; },
      () => { filters.hiddenNodeLabels = ['Entry']; },
      () => { filters.hiddenEdgeRelations = ['contains']; },
      () => { plugin.getTagGraphIsARelationLabels = () => ['new relation']; },
      () => { plugin.sidebarTagGraphMode = 'other_relations'; },
      () => { plugin.sidebarTagGraphShowEntryNode = true; },
      () => { plugin.fullGraphImageProperty = 'cover'; },
      () => { widget.panelView._sidebarDataRevision++; },
      () => { plugin.db.data = structuredClone(plugin.db.data); },
      () => { plugin.db = { ...plugin.db }; },
      () => { plugin.db.data.tags.find(tag => tag.id === 'c').name = 'Renamed'; },
      () => { plugin.db.data.entries.find(entry => entry.id === (widget._focusedSelectedCardId || widget._entryId)).avatar = { imagePath: 'picture.png' }; },
      () => { plugin.db.data.tag_entries.push({ entry_id: 'e2', tag_id: 'd' }); }
    ];
    for (const change of changes) {
      const previous = calls.init;
      change(); widget.refresh(); widget.refresh();
      assert.equal(calls.init, previous + 1);
    }
    filters.unrestrictedRelations.reverse();
    filters.unrestrictedRelations.push('contains');
    const previous = calls.init;
    widget.refresh();
    assert.equal(calls.init, previous);
    widget._refreshGraph(); widget.refresh();
    assert.equal(calls.init, previous + 1, 'direct edits seed the same refresh key');
  });

  test(`${Widget.name}: failed rebuilds retry and renderer replacement invalidates`, () => {
    const { widget, calls } = refreshWidget(Widget, surface);
    widget.refresh();
    const initialize = widget.renderer.initData;
    widget.renderer.initData = () => { throw new Error('projection failed'); };
    assert.throws(() => widget.refresh(true), /projection failed/);
    widget.renderer.initData = initialize;
    widget.refresh(); widget.refresh();
    assert.equal(calls.init, 2);
    widget.renderer = { ...widget.renderer };
    widget.refresh(); widget.refresh();
    assert.equal(calls.init, 3);
    widget.renderer.destroy = () => {};
    widget.session.dispose = () => {};
    widget.destroy({ cleanupGenerated: false, preserveDetached: true });
    assert.equal(widget._lastRefreshState, null);
    assert.equal(widget.renderer, null);
    widget.refresh();
    assert.equal(calls.init, 3);
  });

  test(`${Widget.name}: hidden changes wait until reveal and forced refresh remains explicit`, () => {
    const { widget, plugin, calls } = refreshWidget(Widget, surface);
    const deferred = [];
    plugin.refreshSidebarViews = force => deferred.push(force);
    widget.refresh();
    widget.renderer._suspended = true;
    widget.panelView._sidebarDataRevision++;
    widget.refresh(true);
    assert.deepEqual(deferred, [true]);
    assert.equal(calls.init, 1);
    widget.renderer._suspended = false;
    widget.refresh(); widget.refresh();
    assert.equal(calls.init, 2);
  });
}

test('House refresh detects focused cards with identical avatar signatures', () => {
  const { widget, calls } = refreshWidget(HouseGraphSidebarWidget, houseSurface);
  widget.refresh();
  widget._focusedSelectedCardId = 'e2';
  widget.refresh(); widget.refresh();
  assert.equal(calls.init, 2);
});
