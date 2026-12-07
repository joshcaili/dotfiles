const test = require('node:test');
const assert = require('node:assert/strict');
const { relationColorKey, edgeColorName, normalizeGraphEdgeColors, resolveEdgeColor } = require('../src/domain/utils/graph-edge-color.js');
const { relationSettingsPatch, deleteRelationSettingsPatch } = require('../src/domain/services/global-relation-rename-service.js');
const style = { getPropertyValue: key => ({ '--color-blue': '#0000ff', '--interactive-accent': '#ff00ff', '--graph-line': '#555555' })[key] || '' };

test('relation overrides work across edge kinds with exact case-insensitive names', () => {
  for (const edgeKind of ['is_a', 'global', 'tagged', 'entry', 'full_graph', 'instance_attr', 'permanent_attr']) {
    assert.equal(resolveEdgeColor({ edgeKind, relationType: ' Contains ' }, { contains: '#123456' }, style), '#123456');
  }
  assert.equal(resolveEdgeColor({ relationType: 'contains_more' }, { contains: '#123456' }, style), '#555555');
});
test('unlabeled names and legacy hierarchy defaults match rendered names', () => {
  assert.equal(relationColorKey('(Unlabeled)'), '()');
  assert.equal(relationColorKey(''), '()');
  assert.equal(edgeColorName({ edgeKind: 'tagged', relationType: 'tagged' }), '()');
  assert.equal(edgeColorName({ edgeKind: 'is_a' }), 'is_a');
  assert.equal(resolveEdgeColor({ edgeKind: 'entry', relationType: '' }, { '()': '#123456' }, style), '#123456');
});
test('missing or reset overrides retain theme defaults', () => {
  for (const edgeKind of ['global', 'is_a']) assert.equal(resolveEdgeColor({ edgeKind }, {}, style), '#0000ff');
  for (const edgeKind of ['entry', 'tagged']) assert.equal(resolveEdgeColor({ edgeKind }, {}, style), '#ff00ff');
  assert.equal(resolveEdgeColor({ edgeKind: 'full_graph' }, {}, style), '#555555');
});
test('saved settings normalize and survive JSON roundtrip, rejecting invalid values', () => {
  const colors = normalizeGraphEdgeColors(JSON.parse(JSON.stringify({ Contains: '#ABCDEF', '(unlabeled)': '#123456', bad: 'red', invalid: null })));
  assert.deepEqual(colors, { contains: '#abcdef', '()': '#123456' });
  assert.deepEqual(normalizeGraphEdgeColors(undefined), {});
  assert.deepEqual(normalizeGraphEdgeColors([]), {});
});
test('global rename and delete carry or remove colors without changing other relations', () => {
  const plugin = { graphEdgeColors: { contains: '#123456', other: '#abcdef' } };
  assert.deepEqual(relationSettingsPatch(plugin, 'CONTAINS', 'Holds').graphEdgeColors, { holds: '#123456', other: '#abcdef' });
  assert.deepEqual(relationSettingsPatch(plugin, 'Contains', 'CONTAINS').graphEdgeColors, plugin.graphEdgeColors);
  assert.deepEqual(deleteRelationSettingsPatch(plugin, 'CONTAINS').graphEdgeColors, { other: '#abcdef' });
  assert.deepEqual(plugin.graphEdgeColors, { contains: '#123456', other: '#abcdef' });
});

test('settings UI lists global and draft names, broadcasts updates, and keeps color resets separate', async () => {
  const { JSDOM } = require('jsdom');
  const Module = require('node:module');
  const dom = new JSDOM('<body><div id="host"></div></body>');
  const previous = { window: global.window, document: global.document, CustomEvent: global.CustomEvent };
  Object.assign(global, { window: dom.window, document: dom.window.document, CustomEvent: dom.window.CustomEvent });
  const proto = dom.window.HTMLElement.prototype;
  proto.empty = function () { this.replaceChildren(); };
  proto.createEl = function (tag, opts = {}) {
    const el = this.ownerDocument.createElement(tag);
    if (opts.cls) el.className = opts.cls;
    if (opts.text) el.textContent = opts.text;
    for (const [key, value] of Object.entries(opts.attr || {})) el.setAttribute(key, value);
    this.appendChild(el);
    return el;
  };
  proto.createDiv = function (opts) { return this.createEl('div', opts); };
  proto.createSpan = function (opts) { return this.createEl('span', opts); };
  proto.appendText = function (text) { this.append(text); };
  const originalLoad = Module._load;
  Module._load = function (name, ...args) {
    if (name === 'obsidian') return { setIcon() {}, Notice: class {} };
    return originalLoad.call(this, name, ...args);
  };
  let cleanup;
  try {
    const { mountGraphAppearanceMenu } = require('../src/components/GraphAppearanceMenu.js');
    const { EDGE_COLORS_CHANGED } = require('../src/domain/utils/graph-edge-color.js');
    let saves = 0, repaints = 0;
    const plugin = { graphEdgeColors: { unused: '#123456' }, db: { data: { tag_parents: [{ parent_id: 'a', child_id: 'b', relationType: 'Contains' }] } }, saveSettings: async () => { saves++; } };
    window.addEventListener(EDGE_COLORS_CHANGED, () => repaints++);
    const host = document.getElementById('host');
    cleanup = mountGraphAppearanceMenu(host, plugin, { surfaceId: 'test', edgeRelations: () => ['DraftOnly'] });
    host.querySelector('button').click();
    for (const name of ['()', 'Contains', 'DraftOnly', 'unused']) assert.ok(document.querySelector(`input[aria-label="Color for ${name}"]`));
    const input = document.querySelector('input[aria-label="Color for Contains"]');
    input.value = '#abcdef';
    input.dispatchEvent(new window.Event('change'));
    await Promise.resolve();
    assert.equal(plugin.graphEdgeColors.contains, '#abcdef');
    assert.equal(saves, 1);
    assert.equal(repaints, 1);
    document.querySelector('button[aria-label="Reset color for Contains"]').click();
    assert.equal(Object.hasOwn(plugin.graphEdgeColors, 'contains'), false);
    const byText = text => [...document.querySelectorAll('button')].find(el => el.textContent === text);
    byText('Reset appearance').click();
    assert.equal(plugin.graphEdgeColors.unused, '#123456');
    host.querySelector('button').click();
    byText('Reset edge colors').click();
    assert.deepEqual(plugin.graphEdgeColors, {});
  } finally {
    if (cleanup) cleanup();
    Module._load = originalLoad;
    dom.window.close();
    Object.assign(global, previous);
  }
});

test('renderer colors base lines, arrows, and overlays while preserving text and interaction highlights', () => {
  const Module = require('node:module');
  const esbuild = require('esbuild');
  const bundle = esbuild.buildSync({ entryPoints: [require.resolve('../src/graph/render/GraphRenderEngine.js')], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false, logLevel: 'silent' }).outputFiles[0].text;
  const originalLoad = Module._load;
  const previousStyle = global.getComputedStyle, previousDocument = global.document;
  Module._load = function (name, ...args) {
    if (name === 'obsidian') return new Proxy({}, { get: () => class {} });
    return originalLoad.call(this, name, ...args);
  };
  try {
    const compiled = new Module(__filename + '.renderer', module);
    compiled.filename = __filename + ".renderer";
    compiled.paths = module.paths;
    compiled._compile(bundle, compiled.filename);
    const { GraphRenderEngine } = compiled.exports;
    const records = [];
    const ctx = new Proxy({ globalAlpha: 1, stroke() { records.push(['stroke', this.strokeStyle, this.globalAlpha]); }, fill() { records.push(['fill', this.fillStyle]); }, fillText(text) { records.push(['text', this.fillStyle, text]); } }, { get: (target, key) => key in target ? target[key] : () => {} });
    global.getComputedStyle = () => ({ getPropertyValue: key => key === '--text-normal' ? '#eeeeee' : style.getPropertyValue(key) });
    global.document = { body: {} };
    const edge = { edgeKind: 'full_graph', relationType: 'Contains', source: { id: 'a', x: 0, y: 0 }, target: { id: 'b', x: 50, y: 50 } };
    const renderer = Object.assign(Object.create(GraphRenderEngine.prototype), {
      plugin: { graphEdgeColors: { contains: '#123456' } }, config: {}, edges: [edge], nodes: [], ctx, canvas: { width: 200, height: 200 },
      transform: { x: 0, y: 0, scale: 1 }, selectedNodeIds: new Set(), _isHouseGraph: () => false, _paintConnectHandles() {}
    });
    renderer.render();
    assert.equal(records.filter(row => row[0] === 'stroke' && row[1] === '#123456').length, 2);
    assert.ok(records.some(row => row[0] === 'fill' && row[1] === '#123456'));
    assert.ok(records.some(row => row[0] === 'text' && row[1] === '#eeeeee' && row[2] === 'Contains'));
    records.length = 0;
    renderer.hoveredNode = edge.source;
    renderer.render();
    assert.ok(records.some(row => row[0] === 'stroke' && row[1] === '#ff00ff'));
    assert.ok(!records.some(row => row[0] === 'stroke' && row[1] === '#123456'));
    records.length = 0;
    renderer.hoveredNode = null;
    renderer.selectedEdge = edge;
    renderer.render();
    assert.ok(records.some(row => row[0] === 'fill' && row[1] === '#ff00ff'));
    assert.equal(records.filter(row => row[0] === 'stroke').at(-1)[1], '#ff00ff');
  } finally {
    Module._load = originalLoad;
    global.getComputedStyle = previousStyle;
    global.document = previousDocument;
  }
});
