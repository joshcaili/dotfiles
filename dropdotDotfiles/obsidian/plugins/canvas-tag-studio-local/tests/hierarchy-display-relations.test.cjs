const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');
class ItemView {
  constructor(leaf) { this.app = leaf.app; }
  async setState() {}
}
const { HierarchySupersetPage } = loadSource('src/graph/views/HierarchySupersetPage.js', { obsidian: { ItemView } });
function fixture() {
  const state = { migrated_legacy_edges: true, nodes: [], edges: [
    { id: 'ab', source_id: 'a', target_id: 'b', relation_type: 'parentof', properties: {} },
    { id: 'bc', source_id: 'b', target_id: 'c', relation_type: 'HAS Instance!', properties: {} },
    { id: 'cd', source_id: 'c', target_id: 'd', relation_type: 'contains', properties: {} }
  ] };
  const data = { tags: ['a', 'b', 'c', 'd'].map(id => ({ id, name: id })), entries: [], full_graph: state };
  let saves = 0;
  const plugin = { db: { data, getFullGraphState: () => structuredClone(state), setFullGraphState: next => { saves++; Object.assign(state, next); return true; } } };
  const leaf = { app: { workspace: { requestSaveLayout() {} } } };
  const page = new HierarchySupersetPage(leaf, plugin);
  page.refresh = () => {};
  page.rootIds.add('tag:a');
  return { page, state, plugin, leaf, saves: () => saves };
}
test('display relations expand the hierarchy without changing storage or creation type', async () => {
  const { page, state, saves } = fixture();
  const before = JSON.stringify(state);
  assert.deepEqual(page.buildFullGraphData().nodes.map(n => n.id), ['tag:a', 'tag:b']);
  page.setHierarchyRelations(' HAS Instance!, has instance!, PARENTOF, ');
  assert.deepEqual(page.relationTypes(), ['parentof', 'HAS Instance!']);
  assert.deepEqual(page.buildFullGraphData().nodes.map(n => n.id), ['tag:a', 'tag:b', 'tag:c']);
  assert.deepEqual(page.buildFullGraphData().edges.map(e => e.id), ['ab', 'bc']);
  assert.equal(JSON.stringify(state), before);
  assert.equal(saves(), 0);
  assert.equal(page.fixedRelationType, 'parentof');
  assert.equal(await page.setFullGraphEdgeType('HAS Instance!'), false);
  page.setHierarchyRelations('');
  assert.deepEqual(page.buildFullGraphData().edges.map(e => e.id), ['ab']);
});
test('display relation choices restore with the graph tab and old tabs keep parentof only', async () => {
  const { page, plugin, leaf } = fixture();
  page.setHierarchyRelations('contains');
  const restored = new HierarchySupersetPage(leaf, plugin);
  restored.refresh = () => {};
  await restored.setState(JSON.parse(JSON.stringify(page.getState())), {});
  assert.deepEqual(restored.relationTypes(), ['parentof', 'contains']);
  const old = new HierarchySupersetPage(leaf, plugin);
  old.refresh = () => {};
  await old.setState({ preferences: { useNodeImages: true } }, {});
  assert.deepEqual(old.relationTypes(), ['parentof']);
});
test('property edits preserve the displayed relation; new connections still use parentof', () => {
  const { page, state } = fixture();
  page.setHierarchyRelations('HAS Instance!');
  page.selectedEdge = page.sourceGraph().edges.find(edge => edge.id === 'bc');
  assert.equal(page.saveEdgeProperties('b', 'c', { note: 'kept' }), true);
  assert.equal(state.edges.find(edge => edge.id === 'bc').relation_type, 'HAS Instance!');
  const graph = page.sourceGraph();
  assert.equal(page.createFullGraphEdge(graph.nodes.find(n => n.rawId === 'b'), graph.nodes.find(n => n.rawId === 'c'), 'HAS Instance!'), true);
  assert.equal(state.edges.at(-1).relation_type, 'parentof');
});
test('graph settings exposes a display-only relation field', () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<body></body>');
  let options;
  const { HierarchySupersetPage: Page } = loadSource('src/graph/views/HierarchySupersetPage.js', {
    obsidian: { ItemView },
    mocks: { 'src/components/GraphAppearanceMenu.js': { mountGraphAppearanceMenu(el, plugin, value) { options = value; return () => {}; } } }
  });
  const proto = dom.window.HTMLElement.prototype;
  proto.createEl = function(tag, { text, attr = {} } = {}) {
    const el = this.ownerDocument.createElement(tag);
    if (text) el.textContent = text;
    for (const [key, value] of Object.entries(attr)) el.setAttribute(key, value);
    this.appendChild(el);
    return el;
  };
  proto.createDiv = function(options) { return this.createEl('div', options); };
  proto.appendText = function(text) { this.appendChild(this.ownerDocument.createTextNode(text)); };
  try {
    const { plugin, leaf } = fixture();
    const page = new Page(leaf, plugin);
    page.refresh = () => {};
    page.mountAppearance(dom.window.document.body);
    options.renderExtraSections(dom.window.document.body);
    const field = dom.window.document.querySelector('[aria-label="Additional hierarchy relations"]');
    assert.ok(field);
    field.value = 'contains, hasInstance';
    field.dispatchEvent(new dom.window.Event('change'));
    assert.deepEqual(page.relationTypes(), ['parentof', 'contains', 'hasInstance']);
    assert.equal(dom.window.document.querySelector('select'), null);
    assert.deepEqual(options.colorRelations(), page.relationTypes());
    assert.equal(page.fixedRelationType, 'parentof');
  } finally { dom.window.close(); }
});
