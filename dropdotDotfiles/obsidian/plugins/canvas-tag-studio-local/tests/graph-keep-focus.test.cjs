const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { JSDOM } = require('jsdom');
const interaction = require('../src/domain/services/graph/graph-interaction-state.js');
const originalLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class {}, Modal: class {}, FuzzySuggestModal: class {}, SuggestModal: class {}, TFolder: class {}, Menu: class {} };
  return originalLoad.call(this, name, ...args);
};
const output = require('esbuild').buildSync({ stdin: { contents: `module.exports = {
  ...require('../src/graph/render/GraphRenderEngine.js'),
  hierarchy: require('../src/graph/views/GraphSidebarWidget.js'),
  house: require('../src/graph/views/HouseGraphSidebarWidget.js')
};`, resolveDir: __dirname }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text;
const bundled = new Module(path.join(__dirname, 'focus-fixture.cjs'), module);
bundled.filename = path.join(__dirname, 'focus-fixture.cjs'); bundled.paths = module.paths;
bundled._compile(output, bundled.filename);
const { GraphRenderEngine, hierarchy, house } = bundled.exports;

function fixture(fullGraph = false) {
  const dom = new JSDOM('<canvas tabindex="0"></canvas><input>');
  const renderer = Object.create(GraphRenderEngine.prototype);
  const first = { id: 'first', name: 'First' }, second = { id: 'second', name: 'Second' };
  Object.assign(renderer, { plugin: { db: { _lbugConn: {} } }, config: { fullGraph, surfaceId: 'fixture' },
    canvas: dom.window.document.querySelector('canvas'), nodes: [first, second], edges: [], selectedNode: first,
    selectedNodeIds: new Set(['first', 'second']), selectedEdge: null, connectionFocusId: 'first', _pendingPinPositions: new Map(),
    editorView: { session: { contextId: 'entry', getDetachedNodes: () => [] } }, render() {}, _updateFocusedCameraContext() {},
    _selectNode(node) { this.selectedNode = node; this.selectedEdge = null; this.selectedNodeIds = new Set([node.id]); this.inspected = node.id; }
  });
  renderer.canvas.focus();
  return { dom, renderer, first, second, close: () => dom.window.close() };
}

test('data refresh retains the source, multi-selection, connection focus and canvas keyboard focus', () => {
  const f = fixture();
  try {
    f.renderer.adapter = { initData(renderer) {
      renderer.nodes = renderer.nodes.map(node => ({ ...node }));
      renderer.selectedNode = null; renderer.selectedNodeIds = new Set(); renderer.connectionFocusId = null;
    } };
    f.renderer.initData();
    assert.notEqual(f.renderer.selectedNode, f.first);
    assert.equal(f.renderer.selectedNode.id, 'first');
    assert.deepEqual([...f.renderer.selectedNodeIds], ['first', 'second']);
    assert.equal(f.renderer.connectionFocusId, 'first');
    assert.equal(f.dom.window.document.activeElement, f.renderer.canvas);
  } finally { f.close(); }
});

for (const [name, widget] of [['hierarchy', hierarchy], ['House', house]]) {
  test(`${name} scene stash preserves focus through renderer replacement and inspector restoration`, () => {
    const f = fixture(true);
    try {
      f.renderer.editorView._entryId = 'entry';
      const stash = widget.tagStudioStashHierarchyScene(f.renderer);
      assert.equal(stash.interactionState.selectedNodeId, 'first');
      assert.equal(stash.interactionState.keyboardFocused, true);
      f.renderer.canvas.remove();
      const canvas = f.dom.window.document.createElement('canvas'); canvas.tabIndex = 0;
      f.dom.window.document.body.append(canvas);
      const replacement = Object.assign(Object.create(GraphRenderEngine.prototype), {
        ...f.renderer, canvas, nodes: f.renderer.nodes.map(node => ({ ...node })),
        selectedNode: null, selectedNodeIds: new Set(), connectionFocusId: null
      });
      assert.equal(interaction.restoreGraphInteractionState(replacement, stash.interactionState, { inspector: true }), true);
      assert.equal(replacement.selectedNode.id, 'first');
      assert.equal(replacement.inspected, 'first');
      assert.deepEqual([...replacement.selectedNodeIds], ['first', 'second']);
      assert.equal(replacement.connectionFocusId, 'first');
      assert.equal(f.dom.window.document.activeElement, canvas);
    } finally { f.close(); }
  });
}

test('restoration drops deleted nodes and matches the exact selected edge among duplicate endpoints', () => {
  const f = fixture();
  try {
    f.renderer.selectedNode = null;
    f.renderer.selectedEdge = { id: 'chosen', source: f.first, target: f.second, relationType: 'contains', storageKind: 'native' };
    const saved = interaction.captureGraphInteractionState(f.renderer);
    const duplicate = { ...f.renderer.selectedEdge, id: 'other' }, chosen = { ...f.renderer.selectedEdge };
    f.renderer.edges = [duplicate, chosen];
    interaction.restoreGraphInteractionState(f.renderer, saved);
    assert.equal(f.renderer.selectedEdge, chosen);
    f.renderer.nodes = [f.second]; f.renderer.edges = [];
    interaction.restoreGraphInteractionState(f.renderer, saved);
    assert.deepEqual([...f.renderer.selectedNodeIds], ['second']);
    assert.equal(f.renderer.connectionFocusId, null);
    assert.equal(f.renderer.selectedEdge, null);
  } finally { f.close(); }
});

test('focus restoration does not steal focus from a newly focused editor or cross a database/connection/context boundary', () => {
  const f = fixture();
  try {
    const saved = interaction.captureGraphInteractionState(f.renderer);
    const input = f.dom.window.document.querySelector('input'); input.focus();
    interaction.restoreGraphInteractionState(f.renderer, saved);
    assert.equal(f.dom.window.document.activeElement, input);
    const db = f.renderer.plugin.db, connection = db._lbugConn;
    db._lbugConn = {};
    f.renderer.selectedNode = null;
    assert.equal(interaction.restoreGraphInteractionState(f.renderer, saved), false);
    assert.equal(f.renderer.selectedNode, null);
    db._lbugConn = connection;
    f.renderer.plugin.db = { ...db };
    assert.equal(interaction.restoreGraphInteractionState(f.renderer, saved), false);
    f.renderer.plugin.db = db;
    f.renderer.editorView.session.contextId = 'other-entry';
    assert.equal(interaction.restoreGraphInteractionState(f.renderer, saved), false);
  } finally { f.close(); }
});

for (const fullGraph of [false, true]) {
  test(`${fullGraph ? 'full graph' : 'sidebar'}: connecting nodes retains the selected source and bulk selection`, () => {
    const f = fixture(fullGraph);
    try {
      f.renderer.plugin.db.runGraphEditBatch = (_, callback) => callback({});
      f.renderer._persistEdgeWithLabel = () => true;
      f.renderer.initData = () => { f.renderer.nodes = f.renderer.nodes.map(node => ({ ...node })); };
      f.renderer.restartSim = () => {};
      f.renderer._selectEdge = () => assert.fail('Connection replaced node focus with edge focus');
      if (fullGraph) {
        delete f.renderer._persistEdgeWithLabel;
        f.renderer.editorView.createFullGraphEdge = () => true;
      }
      f.renderer._createEdgeWithLabel(f.first, f.second, 'contains', '');
      assert.equal(f.renderer.selectedNode.id, 'first');
      assert.deepEqual([...f.renderer.selectedNodeIds], ['first', 'second']);
      assert.equal(f.renderer.selectedEdge, null);
      assert.equal(f.renderer.connectionFocusId, 'first');
      assert.equal(f.dom.window.document.activeElement, f.renderer.canvas);
    } finally { f.close(); }
  });
}
