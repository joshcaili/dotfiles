const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');
class ItemView { constructor(leaf) { this.app = leaf.app; } async setState() {} }
const { HierarchySupersetPage } = loadSource('src/graph/views/HierarchySupersetPage.js', { obsidian: { ItemView } });
const { GraphRenderEngine } = loadSource('src/graph/render/GraphRenderEngine.js');
function fixture() {
  const tags = ['react', 'css', ...Array.from({ length: 12 }, (_, i) => `branch${i}`)].map(id => ({ id, name: id }));
  const state = { migrated_legacy_edges: true, nodes: [], edges: tags.slice(1).map((tag, i) => ({ id: String(i), source_id: 'react', target_id: tag.id, relation_type: 'parentof', properties: {} })) };
  const plugin = { db: { data: { tags, entries: [], full_graph: state }, getFullGraphState: () => structuredClone(state) } };
  const page = new HierarchySupersetPage({ app: { workspace: { requestSaveLayout() {} } } }, plugin);
  const renderer = new GraphRenderEngine(null, plugin, page, { fullGraph: true, staticLayout: true, defaultZoom: 1 });
  renderer.canvas = { width: 800, height: 600 };
  renderer.render = () => {};
  renderer._prepareNodeImages = () => {};
  renderer.restartSim = () => renderer.startSimulation();
  page.renderer = renderer;
  return { page, renderer, plugin };
}
function screen(renderer, node) {
  return [node.x * renderer.transform.scale + renderer.transform.x, node.y * renderer.transform.scale + renderer.transform.y];
}
test('successive searches center the matching node and leave a settled hierarchy', () => {
  const { page, renderer } = fixture();
  for (const name of ['css', 'react', 'css', 'react']) {
    page.nameQuery = name;
    assert.equal(page.submitQuery(), true);
    assert.deepEqual(screen(renderer, renderer.nodes.find(n => n.name === name)), [400, 300]);
    assert.equal(renderer.transform.scale, 1);
    assert.equal(renderer.animationFrameId, null);
    for (const node of renderer.nodes) {
      assert.equal(node.x, node.targetX);
      assert.equal(node.y, node.targetY);
      assert.equal(node.vx, 0);
      assert.equal(node.vy, 0);
    }
  }
});
test('Fit all frames the complete hierarchy despite default zoom and changes only the camera', () => {
  const { page, renderer } = fixture();
  page.nameQuery = 'css'; page.submitQuery();
  const positions = renderer.nodes.map(n => [n.x, n.y]);
  renderer.config.defaultZoom = 4;
  page.fitAll();
  assert.ok(renderer.transform.scale < 1);
  for (const node of renderer.nodes) {
    const [x, y] = screen(renderer, node);
    assert.ok(x >= 0 && x <= 800 && y >= 0 && y <= 600);
  }
  assert.deepEqual(renderer.nodes.map(n => [n.x, n.y]), positions);
});
test('refreshes preserve pan, zoom, positions and pins; an explicit search preserves pins', () => {
  const { page, renderer } = fixture();
  page.nameQuery = 'react'; page.submitQuery();
  renderer.nodes[0].pinned = true;
  renderer.nodes[0].x = 987; renderer.nodes[0].y = 654;
  renderer.nodes[1].x += 30;
  const positions = renderer.nodes.map(n => [n.x, n.y]);
  renderer.transform = { x: 123, y: 456, scale: 0.7 };
  page.refresh();
  assert.deepEqual(renderer.transform, { x: 123, y: 456, scale: 0.7 });
  assert.deepEqual(renderer.nodes.map(n => [n.x, n.y]), positions);
  page.submitQuery();
  assert.equal(renderer.nodes[0].pinned, true);
  assert.deepEqual([renderer.nodes[0].x, renderer.nodes[0].y], [987, 654]);
});
test('multiple matches frame only their bounds; empty targets leave a valid camera', () => {
  const { renderer } = fixture();
  renderer.nodes = [{ id: 'a', x: -1000, y: 0 }, { id: 'b', x: 1000, y: 0 }, { id: 'other', x: 99999, y: 99999 }];
  renderer.centerView({ nodeIds: ['a', 'b'] });
  assert.ok(renderer.transform.scale < 1);
  for (const node of renderer.nodes.slice(0, 2)) {
    const [x, y] = screen(renderer, node);
    assert.ok(x >= 0 && x <= 800 && y === 300);
  }
  const before = { ...renderer.transform };
  renderer.centerView({ nodeIds: [] });
  assert.deepEqual(renderer.transform, before);
  renderer.canvas.width = 0;
  renderer.centerView({ fit: true });
  assert.deepEqual(renderer.transform, before);
});
test('empty and unsuccessful searches stay empty with a finite camera', () => {
  const { page, renderer } = fixture();
  for (const name of ['react', 'missing', '']) {
    page.nameQuery = name; page.submitQuery();
    if (name !== 'react') assert.equal(renderer.nodes.length, 0);
    page.fitAll();
    assert.ok(Object.values(renderer.transform).every(Number.isFinite));
  }
});
test('default camera calls retain legacy zoom and restored tabs retain their camera', async () => {
  const { page, renderer } = fixture();
  renderer.nodes = [{ id: 'left', x: -2000, y: 0 }, { id: 'right', x: 2000, y: 0 }];
  renderer.centerView();
  assert.equal(renderer.transform.scale, 1);
  const state = { name: 'react', roots: ['tag:react'], preferences: {}, transform: { x: 91, y: 32, scale: 0.43 }, positions: [['tag:react', { x: 17, y: 22, pinned: true }]] };
  renderer.nodes = [];
  await page.setState(state, {});
  assert.deepEqual(renderer.transform, state.transform);
  const node = renderer.nodes.find(n => n.id === 'tag:react');
  assert.deepEqual([node.x, node.y, node.pinned], [17, 22, true]);
});
