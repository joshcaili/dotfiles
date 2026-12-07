const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerCanvasEmacsCreation } = require('../plugin/canvas-emacs-create');

test('creation hook skips imports, follows new leaves, and restores methods on unload', async () => {
  const cleanups = [], listeners = new Map(), opened = [];
  let enabled = true;
  function makeCanvas() {
    const calls = [];
    const node = { id: 'new', getData: () => ({ type: 'text' }),
      nodeEl: { querySelector: () => ({ isConnected: true }) } };
    const original = function(options) { calls.push(options); return node; };
    const canvas = Object.create({ createTextNode: original });
    Object.assign(canvas, { nodes: new Map([['new', node]]), selection: new Set(),
      selectOnly: n => { canvas.selection = new Set([n]); } });
    return { canvas, original, calls };
  }
  const first = makeCanvas(), second = makeCanvas();
  let leaves = [{ view: { canvas: first.canvas } }];
  const plugin = { app: { workspace: {
    getLeavesOfType: () => leaves,
    on: (event, callback) => { listeners.set(event, callback); return {}; },
  } }, registerEvent: () => {}, register: callback => cleanups.push(callback) };
  registerCanvasEmacsCreation(plugin, { isEnabled: () => enabled, openEditor: s => opened.push(s) });
  first.canvas.createTextNode({ focus: false, text: 'Imported' });
  enabled = false;
  first.canvas.createTextNode({ text: 'Disabled' });
  enabled = true;
  leaves.push({ view: { canvas: second.canvas } });
  listeners.get('layout-change')();
  second.canvas.createTextNode({ text: '' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(opened.length, 1);
  assert.equal(opened[0].canvas, second.canvas);
  assert.equal(first.calls[1].focus, undefined);
  assert.equal(second.calls[0].focus, false);
  leaves = leaves.slice(1);
  listeners.get('layout-change')();
  assert.equal(first.canvas.createTextNode, first.original);
  cleanups.forEach(callback => callback());
  assert.equal(second.canvas.createTextNode, second.original);
  assert.equal(Object.hasOwn(second.canvas, 'createTextNode'), false);
});
