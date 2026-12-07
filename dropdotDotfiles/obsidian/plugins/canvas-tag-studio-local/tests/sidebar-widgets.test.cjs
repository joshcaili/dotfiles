const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

function normalizer(name) { return require('../src/domain/sidebar-widget-order.js')[name]; }
function loadView(file, name) {
  const bundle = esbuild.buildSync({
    stdin: { contents: `module.exports = require('../src/views/${file}');`, resolveDir: __dirname },
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false
  }).outputFiles[0].text;
  const compiled = new Module(path.join(__dirname, 'sidebar-bundled.cjs'), module);
  compiled.filename = path.join(__dirname, 'sidebar-bundled.cjs');
  compiled.paths = module.paths;
  const originalLoad = Module._load;
  Module._load = function(id, ...args) {
    if (id === 'obsidian') return { ItemView: class {}, Notice: class {}, Modal: class {}, FuzzySuggestModal: class {}, SuggestModal: class {}, TFolder: class {} };
    return originalLoad.call(this, id, ...args);
  };
  try { compiled._compile(bundle, compiled.filename); }
  finally { Module._load = originalLoad; }
  return compiled.exports[name];
}
function element() {
  return { isConnected: true, empty() {}, createDiv: element };
}

for (const house of [false, true]) {
  test(`${house ? 'House' : 'Hierarchy'}: dotted Canvas roots preserve position and selection through Entry changes`, t => {
    const dom = new JSDOM('<main></main>');
    t.after(() => dom.window.close());
    const { document, HTMLElement, HTMLCanvasElement } = dom.window;
    HTMLElement.prototype.createEl = function(tag, options = {}) {
      const el = this.appendChild(document.createElement(tag));
      el.className = options.cls || '';
      el.textContent = options.text || '';
      for (const [key, value] of Object.entries(options.attr || {})) el.setAttribute(key, value);
      return el;
    };
    HTMLElement.prototype.createDiv = function(options) { return this.createEl('div', options); };
    HTMLElement.prototype.empty = function() { this.replaceChildren(); };
    HTMLElement.prototype.getBoundingClientRect = () => ({ width: 480, height: 320 });
    const drawn = [], labels = [];
    let path = [], dash = [];
    HTMLCanvasElement.prototype.getContext = () => new Proxy({
      beginPath() { path = []; },
      moveTo(x, y) { path.push([x, y]); },
      lineTo(x, y) { path.push([x, y]); },
      closePath() { path.push('closed'); },
      save() {},
      restore() { dash = []; },
      setLineDash(value) { dash = value; },
      stroke() { drawn.push({ path, dash, cap: this.lineCap }); },
      fill() { drawn.push({ path, fill: true }); },
      fillText(label) { labels.push(label); }
    }, { get: (target, key) => key in target ? target[key] : () => {} });
    const name = house ? 'HouseGraphSidebarWidget' : 'GraphSidebarWidget';
    const widgets = loadSource(`src/graph/views/${name}.js`, {
      globals: { window: dom.window, document, getComputedStyle: dom.window.getComputedStyle,
        ResizeObserver: class { observe() {} disconnect() {} },
        requestAnimationFrame: () => 1, cancelAnimationFrame() {} },
      mocks: { 'src/components/GraphAppearanceMenu.js': { mountGraphAppearanceMenu: () => () => {} } }
    });
    const canvasPath = 'A.canvas', node = { id: 'card', type: 'text', text: 'Native text' };
    const db = { enabled: true, data: { entries: [], tags: [], full_graph: { nodes: [], edges: [], migrated_legacy_edges: true } },
      getFullGraphState() { return this.data.full_graph; } };
    const plugin = { db, sidebarTagGraphMode: 'is_a', sidebarTagGraphShowEntryNode: true, registerDomEvent() {}, register() {} };
    const view = { plugin, setHierarchyWidgetInspector(state) { this.inspector = state; } };
    const section = document.querySelector('main');
    const mount = house ? widgets.tagStudioRenderHouseHierarchyGraphWidget : widgets.tagStudioRenderHierarchyGraphWidget;
    const hostKey = house ? '_houseHierarchyWidgetHost' : '_hierarchyWidgetHost';
    const render = (id, path = canvasPath) => {
      const region = section.createDiv();
      mount(view, region, id, path, node.id, { canvasCard: { canvasPath: path, node, title: node.text, db } });
      return view[hostKey].renderer;
    };
    const temporary = render(null);
    const root = temporary.nodes[0];
    temporary._selectNode(root);
    Object.assign(root, { x: 27, y: -36 });
    const camera = { x: 216, y: 139, scale: 0.75 };
    temporary.transform = { ...camera };
    temporary.houseCameraManuallyMoved = true;
    drawn.length = 0;
    labels.length = 0;
    temporary.drawGraph();
    const diamond = drawn.find(mark => mark.path.length === 5 && mark.path.at(-1) === 'closed');
    assert.equal(diamond.cap, 'round');
    assert.deepEqual(diamond.dash, [0, 4]);
    assert.equal(drawn.some(mark => mark.fill && mark.path === diamond.path), false);
    assert.deepEqual(labels, []);
    temporary.connectionFocusId = root.id;
    temporary.drawGraph();
    assert.deepEqual(labels, []);
    temporary.connectionFocusId = null;
    assert.equal(view.inspector.entry.temporaryCanvasRoot, true);
    assert.deepEqual(db.data.entries, []);

    db.data.entries = [{ id: 'saved', canvas_path: canvasPath, node_id: node.id, node_type: node.type, name: 'Saved title' }];
    const persisted = render('saved');
    assert.equal(persisted.selectedNode.rawId, 'saved');
    assert.equal(view.inspector.entry.name, 'Saved title');
    assert.deepEqual([persisted.selectedNode.x, persisted.selectedNode.y], [27, -36]);
    persisted.render();
    assert.deepEqual(persisted.transform, camera);
    assert.equal(drawn.some(mark => mark.fill && mark.path.length === 5 && mark.path.at(-1) === 'closed'), true);
    labels.length = 0;
    persisted.drawGraph();
    assert.deepEqual(labels, house ? ['Saved title'] : []);

    db.data.entries = [];
    const emptied = render(null);
    assert.equal(emptied.selectedNode._temporaryCanvasRoot, true);
    assert.deepEqual([emptied.selectedNode.x, emptied.selectedNode.y], [27, -36]);
    const emptiedId = emptied.selectedNode.id;
    const other = render(null, 'B.canvas');
    assert.notEqual(other.nodes[0].id, emptiedId);
    assert.equal(other.selectedNode, null);
    view[hostKey].destroy();
  });
}

for (const [file, name, graphId, orderKey, normalizeName, renderName] of [
  ['CanvasAndGallerySidebarPanelView.js', 'TagStudioPanelView', 'hierarchy-graph', 'sidebarWidgetOrder', 'tagStudioNormalizeSidebarWidgetOrder', 'tagStudioRenderHierarchyGraphWidget'],
  ['TagStudioHouseSidebarView.js', 'TagStudioHouseSidebarView', 'house-graph', 'houseSidebarWidgetOrder', 'tagStudioNormalizeHouseSidebarWidgetOrder', 'tagStudioRenderHouseHierarchyGraphWidget']
]) {
  const normalize = normalizer(normalizeName);
  const View = loadView(file, name);
  test(`${name}: old layout removes Tags and keeps remaining order`, () => {
    assert.deepEqual(Array.from(normalize(['graph-properties', 'applied-tags', graphId, 'node-preview'])), ['graph-properties', graphId, 'node-preview']);
    assert.deepEqual(Array.from(normalize(null)), ['node-preview', graphId, 'graph-properties']);
  });
  for (const selected of [false, true]) {
    test(`${name}: ${selected ? 'selected' : 'empty'} sidebar retains preview, graph, and inspector`, () => {
      const view = Object.create(View.prototype);
      const widgets = [], graphCalls = [], inspectorCalls = [];
      const node = { id: 'node', type: 'text' };
      const context = { file: { path: 'example.canvas' }, nodeIndex: new Map([[node.id, node]]) };
      view.plugin = {
        [orderKey]: ['applied-tags', 'node-preview', graphId, 'graph-properties'],
        [normalizeName]: normalize,
        db: { enabled: true, data: { entries: [] } },
        ensureEntryForNode: () => assert.fail('Selecting a Canvas card must not create an Entry'),
        canvasNodeIndex: { getNodeTitle: () => 'Node' },
        [renderName]: (...args) => graphCalls.push(args),
        tagStudioRenderGraphEditorInspector: (...args) => inspectorCalls.push(args)
      };
      view.selectedNodeIds = selected ? [node.id] : [];
      view.detailsEl = element();
      view.renderDraggableWidget = (root, id, title, render) => {
        widgets.push(id);
        const content = element();
        render(content, element());
        return { section: element(), content };
      };
      view.renderNodePreviewWidget = () => {};
      view.renderSelectedNodeDetails(context);
      assert.deepEqual(widgets, ['node-preview', graphId]);
      assert.equal(graphCalls.length, selected ? 1 : 0);
      if (selected) {
        assert.equal(graphCalls[0][2], null);
        assert.equal(graphCalls[0][5].canvasCard.node, node);
      }
      view.setHierarchyWidgetInspector({ kind: 'node' }, {});
      assert.deepEqual(widgets, ['node-preview', graphId, 'graph-properties']);
      assert.equal(inspectorCalls.length, 1);
    });
  }

  function dragFixture(order = ['node-preview', graphId, 'graph-properties']) {
    const dom = new JSDOM('<main></main>');
    const { document } = dom.window;
    const frames = new Map();
    let frameId = 0, saves = 0, builds = 0, persisted = JSON.stringify(order), fail = false, release;
    dom.window.requestAnimationFrame = fn => { const id = frameId++; frames.set(id, fn); return id; };
    dom.window.cancelAnimationFrame = id => frames.delete(id);
    const root = document.querySelector('main');
    const create = (parent, tag, opts = {}) => {
      const child = document.createElement(tag);
      child.className = opts.cls || '';
      if (opts.text) child.textContent = opts.text;
      for (const [key, value] of Object.entries(opts.attr || {})) child.setAttribute(key, value);
      parent.appendChild(child);
      return child;
    };
    dom.window.HTMLElement.prototype.createDiv = function(opts) { return create(this, 'div', opts); };
    dom.window.HTMLElement.prototype.createEl = function(tag, opts) { return create(this, tag, opts); };
    dom.window.HTMLElement.prototype.setText = function(value) { this.textContent = value; };
    const view = Object.create(View.prototype);
    const setterName = name === 'TagStudioPanelView' ? 'setSidebarWidgetOrder' : 'setHouseSidebarWidgetOrder';
    const settings = pluginMethods([setterName]);
    view.plugin = { [orderKey]: order.slice(), [normalizeName]: normalize, [setterName]: settings[setterName],
      saveSettings: async function() {
        saves++;
        if (release) await new Promise(resolve => { release.resolve = resolve; });
        if (fail) throw new Error('disk failure');
        persisted = JSON.stringify(this[orderKey]);
      } };
    view.containerEl = root;
    view.renderFromPluginState = () => { builds++; };
    const previousFrame = global.requestAnimationFrame;
    global.requestAnimationFrame = dom.window.requestAnimationFrame;
    try {
      for (const id of order) view.renderDraggableWidget(root, id, id, content => content.createEl('canvas'));
    } finally {
      if (previousFrame === undefined) delete global.requestAnimationFrame;
      else global.requestAnimationFrame = previousFrame;
    }
    frames.clear();
    const sections = new Map([...root.children].map(section => [section.dataset.widgetId, section]));
    const canvases = new Map([...sections].map(([id, section]) => [id, section.querySelector('canvas')]));
    let measurements = 0;
    for (const section of sections.values()) section.getBoundingClientRect = () => { measurements++; return { top: 100, height: 100 }; };
    const payload = new Map();
    const transfer = { setData: (type, value) => payload.set(type, value), getData: type => payload.get(type), setDragImage() {} };
    const send = (type, target, y = 110, data = transfer, relatedTarget = null) => {
      const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { clientY: y, dataTransfer: data, relatedTarget });
      target.dispatchEvent(event);
      return event;
    };
    const start = id => send('dragstart', sections.get(id).querySelector('.tagstudio-drag-handle'));
    const drop = async (id, y) => { send('drop', sections.get(id), y); await new Promise(resolve => setImmediate(resolve)); };
    const assertIntact = () => {
      assert.equal(builds, 0);
      for (const [id, section] of sections) {
        assert.equal(section.parentElement, root);
        assert.equal(section.querySelector('canvas'), canvases.get(id));
        assert.equal(section.classList.contains('is-dragging'), false);
        assert.equal(section.classList.contains('drag-over'), false);
      }
    };
    return { dom, view, root, sections, frames, start, send, drop, assertIntact,
      order: () => [...root.children].map(section => section.dataset.widgetId), persisted: () => JSON.parse(persisted),
      saves: () => saves, measurements: () => measurements,
      fail: () => { fail = true; }, hold: () => { release = {}; }, release: () => { release.resolve(); release = null; },
      frame() { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(); } };
  }

  test(`${name}: dragging paints once per frame without resizing widgets or rebuilding graphs`, async () => {
    const f = dragFixture();
    try {
      f.start('node-preview');
      const graph = f.sections.get(graphId), nested = graph.querySelector('canvas');
      for (let index = 0; index < 30; index++) f.send('dragover', nested, 190);
      assert.equal(f.frames.size, 1);
      assert.equal(f.measurements(), 0);
      f.frame();
      assert.equal(f.measurements(), 1);
      assert.ok(graph.classList.contains('drag-over'));
      assert.ok(graph.classList.contains('drag-after'));
      assert.equal(f.send('dragleave', nested, 190, undefined, graph).defaultPrevented, false);
      assert.ok(graph.classList.contains('drag-over'), 'moving between nested controls must not flicker');
      assert.equal(graph.style.paddingTop, '');
      await f.drop(graphId, 190);
      assert.deepEqual(f.order(), [graphId, 'node-preview', 'graph-properties']);
      assert.deepEqual(f.persisted(), f.order());
      assert.equal(f.saves(), 1);
      f.assertIntact();
    } finally { f.dom.window.close(); }
  });

  test(`${name}: before/after drops persist the exact displayed order, including inspector moves`, async () => {
    const f = dragFixture();
    try {
      f.start('node-preview'); await f.drop('graph-properties', 190);
      assert.deepEqual(f.order(), [graphId, 'graph-properties', 'node-preview']);
      assert.deepEqual(f.persisted(), f.order());
      f.start('graph-properties'); await f.drop(graphId, 110);
      assert.deepEqual(f.order(), ['graph-properties', graphId, 'node-preview']);
      assert.deepEqual(f.persisted(), f.order());
      // Exercise the actual startup loading block from a fresh default state.
      const restarted = { sidebarWidgetOrder: ['node-preview', 'hierarchy-graph', 'graph-properties'],
        houseSidebarWidgetOrder: ['node-preview', 'house-graph', 'graph-properties'] };
      const { loadSettings } = loadSource('src/plugin/settings/load-settings.js');
      restarted.loadData = async () => ({ [orderKey]: f.persisted() });
      await loadSettings(restarted);
      assert.deepEqual(Array.from(restarted[orderKey]), f.order(), 'a fresh startup must keep the displayed order');
      f.assertIntact();
    } finally { f.dom.window.close(); }
  });

  test(`${name}: canceled, foreign and unchanged drops do not save; failed saves restore layout`, async () => {
    const f = dragFixture();
    try {
      const original = f.order();
      assert.equal(f.send('dragover', f.sections.get(graphId)).defaultPrevented, false);
      f.send('drop', f.sections.get(graphId), 190, { getData: () => 'foreign' });
      assert.equal(f.saves(), 0);
      f.start('node-preview');
      f.send('dragover', f.sections.get(graphId), 190);
      f.send('dragend', f.sections.get('node-preview'));
      assert.equal(f.frames.size, 0);
      assert.equal(f.saves(), 0);
      f.start('node-preview'); await f.drop(graphId, 110);
      assert.equal(f.saves(), 0, 'dropping before the next widget keeps the existing order');
      f.start('node-preview');
      f.fail(); await f.drop(graphId, 190);
      assert.equal(f.saves(), 1);
      assert.deepEqual(Array.from(f.view.plugin[orderKey]), original);
      assert.deepEqual(f.order(), original);
      assert.deepEqual(f.persisted(), original);
      f.assertIntact();
    } finally { f.dom.window.close(); }
  });

  test(`${name}: save completes after the immediate DOM move and rejects overlapping drags`, async () => {
    const f = dragFixture();
    try {
      f.hold(); f.start('node-preview');
      f.send('drop', f.sections.get(graphId), 190);
      assert.deepEqual(f.order(), [graphId, 'node-preview', 'graph-properties']);
      assert.equal(f.start('graph-properties').defaultPrevented, true);
      f.release();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(f.persisted(), f.order());
      f.assertIntact();
    } finally { f.dom.window.close(); }
  });

  test(`${name}: a hidden inspector retains its saved position when recreated after a drop`, async () => {
    const f = dragFixture(['graph-properties', 'node-preview', graphId]);
    try {
      f.sections.get('graph-properties').remove();
      f.start(graphId); await f.drop('node-preview', 110);
      assert.deepEqual(f.persisted(), ['graph-properties', graphId, 'node-preview']);
      const previousFrame = global.requestAnimationFrame;
      global.requestAnimationFrame = f.dom.window.requestAnimationFrame;
      try { f.view.renderDraggableWidget(f.root, 'graph-properties', 'Inspector', content => content.createEl('canvas')); }
      finally {
        if (previousFrame === undefined) delete global.requestAnimationFrame;
        else global.requestAnimationFrame = previousFrame;
      }
      assert.deepEqual(f.order(), f.persisted());
    } finally { f.dom.window.close(); }
  });
}

test('widget drag feedback never changes layout dimensions', () => {
  const styleSource = fs.readFileSync(require.resolve('../src/plugin/register-styles.js'), 'utf8');
  const rule = styleSource.match(/\.tagstudio-draggable-widget\.drag-over \{([^}]+)\}/)[1];
  assert.doesNotMatch(rule, /padding|border-width|height|width|margin/);
  assert.match(styleSource, /\.tagstudio-draggable-widget\.drag-over\.drag-after::before/);
});
