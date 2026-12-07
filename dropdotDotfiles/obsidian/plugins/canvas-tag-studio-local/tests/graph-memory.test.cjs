const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');

const images = [], cancelled = [];
class FakeImage {
  constructor() { this.src = ''; images.push(this); }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  load(width = 100, height = 100) {
    this.naturalWidth = width; this.naturalHeight = height;
    this.onload?.();
  }
}
const { GraphRenderEngine } = loadSource('src/graph/render/GraphRenderEngine.js', {
  globals: { Image: FakeImage, window: { removeEventListener() {} }, cancelAnimationFrame: id => cancelled.push(id) }
});
const { GraphPage } = loadSource('src/graph/views/GraphPage.js');
const { HouseGraphSidebarWidget } = loadSource('src/graph/views/HouseGraphSidebarWidget.js');
const { HierarchySupersetPage } = loadSource('src/graph/views/HierarchySupersetPage.js');

function node(id, x = 50, y = 50) {
  return { id, x, y, imageReference: `https://example.test/${id}.png` };
}
function fixture(nodes) {
  images.length = 0; cancelled.length = 0;
  const renderer = new GraphRenderEngine({ empty() {} }, {}, null, { fullGraph: true, useNodeImages: true });
  renderer.nodes = nodes;
  renderer.canvas = { width: 100, height: 100 };
  renderer.ctx = {};
  renderer.renders = 0;
  renderer.render = () => renderer.renders++;
  renderer.prepare = () => {
    renderer._prepareNodeImages();
    return renderer.nodes.map(item => renderer._getNodeImage(item));
  };
  return renderer;
}

test('graph images load within the viewport and one viewport of overscan only', () => {
  const nodes = [node('visible'), node('right', 200), node('left', -100), node('bottom', 50, 200), node('far', 1000)];
  const renderer = fixture(nodes);
  renderer.prepare();
  assert.equal(images.length, 4);
  assert.equal(renderer.nodeImageCache.has(nodes[4].imageReference), false);
  renderer.transform.x = -950;
  renderer.prepare();
  assert.equal(images.length, 5);
  assert.equal(renderer.nodeImageCache.get(nodes[4].imageReference).visible, true);
  renderer.nodes = [nodes[4]];
  renderer.prepare();
  assert.equal(renderer.nodeImageCache.size, 1);
  for (const image of images.slice(0, 4)) {
    assert.equal(image.src, ''); assert.equal(image.onload, null); assert.equal(image.onerror, null);
  }
});

test('graph cache reserves no more than 64 offscreen images while visible images stay available', () => {
  const visible = Array.from({ length: 70 }, (_, i) => node(`visible-${i}`));
  const offscreen = Array.from({ length: 80 }, (_, i) => node(`offscreen-${i}`, 140 + i / 2));
  const renderer = fixture([...visible, ...offscreen]);
  renderer.prepare();
  assert.equal(images.length, 134);
  assert.equal([...renderer.nodeImageCache.values()].filter(record => !record.visible).length, 64);
  const oldImages = images.slice();
  renderer.nodes = [...visible, ...offscreen, ...Array.from({ length: 80 }, (_, i) => node(`next-${i}`, 1140 + i / 2))];
  renderer.transform.x = -1000;
  renderer.prepare();
  assert.equal([...renderer.nodeImageCache.values()].filter(record => !record.visible).length, 64);
  assert.ok(oldImages.every(image => image.src === ''));
  const created = images.length;
  renderer.prepare();
  assert.equal(images.length, created, 'the same overscan candidates do not reload every frame');
});

test('offscreen decoded pixels stay within 32 MiB without repeatedly loading oversized images', () => {
  const nodes = [node('visible'), node('a', 140), node('b', 150), node('c', 160)];
  const renderer = fixture(nodes);
  renderer.prepare();
  images[0].load(4096, 4096); // Visible images are exempt from the offscreen budget.
  for (const image of images.slice(1)) image.load(2048, 2048);
  const offscreenBytes = () => [...renderer.nodeImageCache.values()].reduce((sum, record) =>
    sum + (!record.visible && record.image ? record.bytes : 0), 0);
  assert.equal(offscreenBytes(), 32 * 1024 * 1024);
  assert.ok(renderer.nodeImageCache.get(nodes[0].imageReference).image);
  assert.equal(images[1].src, '');
  const created = images.length;
  renderer.prepare(); renderer.prepare();
  assert.equal(images.length, created);
  renderer.transform.x = -100;
  renderer.prepare();
  assert.ok(renderer.nodeImageCache.get(nodes[1].imageReference).image, 'a released image reloads on entering the viewport');
  assert.ok(offscreenBytes() <= 32 * 1024 * 1024);
});

test('cached graph image lookups do not scan or sort the cache per node', () => {
  const renderer = fixture(Array.from({ length: 64 }, (_, i) => node(String(i), 140 + i / 2)));
  renderer.prepare();
  renderer.nodeImageCache[Symbol.iterator] = () => { throw new Error('per-node cache scan'); };
  renderer.nodeImageCache.values = () => { throw new Error('per-node cache scan'); };
  for (const item of renderer.nodes) renderer._getNodeImage(item);
});

test('image invalidation and teardown release handlers, backing pixels and scene references', () => {
  const renderer = fixture([node('a')]);
  renderer.prepare();
  const first = images[0], staleLoad = first.onload;
  renderer.invalidateNodeImage(renderer.nodes[0].imageReference);
  assert.equal(first.src, ''); assert.equal(first.onload, null); assert.equal(first.onerror, null);
  renderer._getNodeImage(renderer.nodes[0]);
  staleLoad();
  assert.equal(renderer.renders, 0, 'an invalidated image cannot update its replacement');
  const replacement = images[1], lateLoad = replacement.onload;
  const canvas = renderer.canvas;
  renderer.animationFrameId = 0;
  let disconnected = 0;
  renderer.resizeObserver = { disconnect() { disconnected++; } };
  renderer.destroy(); renderer.destroy();
  lateLoad();
  assert.equal(renderer.renders, 0);
  assert.deepEqual(cancelled, [0]); assert.equal(disconnected, 1);
  assert.equal(canvas.width, 0); assert.equal(canvas.height, 0);
  assert.equal(renderer.canvas, null); assert.equal(renderer.ctx, null);
  assert.equal(replacement.src, ''); assert.equal(replacement.onload, null);
  assert.equal(renderer.nodeImageCache.size, 0);
  assert.deepEqual(renderer.nodes, []); assert.deepEqual(renderer.edges, []);
  GraphRenderEngine.prototype.render.call(renderer);
});

test('delegated full graph construction skips unused native and compatibility projections', () => {
  const renderer = fixture([]);
  Object.defineProperty(renderer.plugin, 'db', { get() { throw new Error('unused database projection'); } });
  const a = { id: 'a' }, b = { id: 'b' }, edge = { source: a, target: b };
  renderer.editorView = { buildFullGraphData: () => ({ nodes: [a, b], edges: [edge] }) };
  let levels = 0, layouts = 0;
  renderer.calculateLevels = () => levels++;
  renderer.calculateLayout = () => layouts++;
  renderer.buildGraphData();
  assert.deepEqual(renderer.nodes, [a, b]); assert.deepEqual(renderer.edges, [edge]);
  assert.equal(renderer.parentToChildren.get('a').has('b'), true);
  assert.equal(levels, 1); assert.equal(layouts, 1);
});

function stateFixture(migrated = true) {
  const state = { labels: ['Tag', 'Entry'], nodes: [{ id: 'custom', labels: ['Object'], name: 'Custom', properties: {} }], edges: [], migrated_legacy_edges: migrated };
  const data = { tags: [{ id: 'tag', name: 'Tag', properties: {} }], entries: [{ id: 'entry', name: 'Entry', properties: {} }], tag_entries: [], tag_parents: [], full_graph: state };
  return { state, plugin: { db: { enabled: true, data, getFullGraphState: () => state }, getTagGraphIsARelationLabels: () => [] } };
}
function deepFreeze(value) {
  for (const item of Object.values(value)) if (item && typeof item === 'object') deepFreeze(item);
  return Object.freeze(value);
}

test('read-only graph builds use migrated frozen projections without JSON cloning', () => {
  const { state, plugin } = stateFixture();
  Object.defineProperty(state, 'toJSON', { value() { throw new Error('read projection was cloned'); } });
  deepFreeze(state);
  const session = { getDetachedNodes: () => [], getDetachedComponents: () => new Map(), reconcileConnectedNodes() {} };
  const page = Object.assign(Object.create(GraphPage.prototype), { plugin, session });
  assert.equal(page.readMigratedGraphState(), state);
  assert.deepEqual(page.nodeLabels(), ['Entry', 'Object', 'Tag']);
  assert.ok(page.buildFullGraphData().nodes.some(item => item.id === 'graph:custom'));
  const house = Object.assign(Object.create(HouseGraphSidebarWidget.prototype), { plugin, session, _entryId: 'entry' });
  assert.equal(house._readMigratedGraphState(), state);
  assert.ok(Array.isArray(house.buildFullGraphData().nodes));
  const superset = Object.assign(Object.create(HierarchySupersetPage.prototype), { plugin, preferences: {} });
  assert.ok(superset.sourceGraph().nodes.some(item => item.id === 'graph:custom'));
});

test('public editable graph snapshots and first-time migrations remain isolated from frozen storage', () => {
  for (const [View, readName, editName] of [
    [GraphPage, 'readMigratedGraphState', 'graphState'],
    [HouseGraphSidebarWidget, '_readMigratedGraphState', '_graphState']
  ]) {
    const { state, plugin } = stateFixture(false);
    deepFreeze(state);
    let saved;
    plugin.db.setFullGraphState = value => { saved = value; return true; };
    const view = Object.assign(Object.create(View.prototype), { plugin });
    const editable = view[editName]();
    editable.nodes[0].name = 'Edited';
    assert.equal(state.nodes[0].name, 'Custom');
    const migrated = view[readName]();
    assert.equal(migrated.migrated_legacy_edges, true);
    assert.equal(saved.migrated_legacy_edges, true);
    assert.equal(state.migrated_legacy_edges, false);
    assert.notEqual(migrated, state);
  }
});
