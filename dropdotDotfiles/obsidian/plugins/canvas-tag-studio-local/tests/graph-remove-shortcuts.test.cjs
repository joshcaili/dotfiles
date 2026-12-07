const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { JSDOM } = require('jsdom');
const originalLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Notice: class {}, Modal: class {}, FuzzySuggestModal: class {}, SuggestModal: class {}, TFolder: class {} };
  return originalLoad.call(this, name, ...args);
};
const bundle = require('esbuild').buildSync({ stdin: {
  contents: "module.exports = require('../src/graph/render/GraphRenderEngine.js');", resolveDir: __dirname
}, bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text;
const engineModule = new Module(path.join(__dirname, 'remove-shortcuts-bundled.cjs'), module);
engineModule.filename = path.join(__dirname, 'remove-shortcuts-bundled.cjs');
engineModule.paths = module.paths;
engineModule._compile(bundle, engineModule.filename);
const { GraphRenderEngine } = engineModule.exports;

function fixture(surfaceId, sidebar = false) {
  const dom = new JSDOM('<canvas tabindex="0"></canvas><div id="inspector"></div><input>');
  const renderer = Object.create(GraphRenderEngine.prototype);
  const canvas = dom.window.document.querySelector('canvas'), inspector = dom.window.document.querySelector('#inspector');
  const actions = [], refreshes = [];
  const show = (kind, selection) => {
    refreshes.push({ kind, selection });
    inspector.replaceChildren();
    const remove = dom.window.document.createElement('button');
    remove.dataset.graphRemoveAction = kind;
    remove.addEventListener('click', () => actions.push({ kind, selection }));
    inspector.append(remove);
  };
  Object.assign(renderer, { canvas, config: { surfaceId },
    editorView: sidebar ? { panelView: { _graphPropertiesWidget: { content: inspector } } } : { inspectorEl: inspector },
    _selectNode: n => show('node', n), _selectEdge: e => show('edge', e) });
  canvas.addEventListener('keydown', event => renderer._handleRemoveKey(event));
  const press = (key, options = {}, target = canvas) => {
    const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
  };
  return { dom, renderer, canvas, inspector, actions, refreshes, press };
}

for (const [surface, sidebar] of [['house-widget', true], ['hierarchy-widget', true], ['hierarchy-superset', false]]) {
  for (const key of ['Backspace', 'Delete']) {
    test(`${surface}: ${key} clicks the selected node and edge's existing Remove button`, () => {
      const f = fixture(surface, sidebar);
      try {
        const node = { id: 'selected-node' }, edge = { id: 'selected-edge' };
        f.renderer.selectedNode = node;
        assert.equal(f.press(key).defaultPrevented, true);
        assert.equal(f.actions.length, 1); assert.equal(f.actions[0].selection, node);
        f.renderer.selectedNode = null; f.renderer.selectedEdge = edge;
        assert.equal(f.press(key).defaultPrevented, true);
        assert.equal(f.actions.length, 2); assert.equal(f.actions[1].selection, edge);
        assert.equal(f.refreshes.length, 2);
      } finally { f.dom.window.close(); }
    });
  }
}

test('does not affect text editing, modifiers, composition, held keys, or unrelated graph surfaces', () => {
  const f = fixture('house-widget', true);
  try {
    f.renderer.selectedNode = { id: 'selected' };
    const input = f.dom.window.document.querySelector('input');
    assert.equal(f.press('Backspace', {}, input).defaultPrevented, false);
    for (const options of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { repeat: true }]) {
      assert.equal(f.press('Delete', options).defaultPrevented, false);
    }
    assert.equal(f.press('Escape').defaultPrevented, false);
    f.renderer.config.surfaceId = 'all-tag-graph';
    assert.equal(f.press('Backspace').defaultPrevented, false);
    assert.equal(f.actions.length, 0); assert.equal(f.refreshes.length, 0);
  } finally { f.dom.window.close(); }
});

test('no selection or missing/disabled Remove action performs no deletion', () => {
  const f = fixture('house-widget', true);
  try {
    assert.equal(f.press('Delete').defaultPrevented, false);
    f.renderer.selectedNode = { id: 'selected' };
    f.renderer._selectNode = () => f.inspector.replaceChildren();
    assert.equal(f.press('Backspace').defaultPrevented, false);
    f.renderer._selectNode = () => { f.inspector.innerHTML = '<button data-graph-remove-action="node" disabled>Remove</button>'; };
    assert.equal(f.press('Delete').defaultPrevented, false);
    assert.equal(f.actions.length, 0);
  } finally { f.dom.window.close(); }
});
