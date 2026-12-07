const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerCanvasEmacsEditing } = require('../plugin/canvas-emacs-create');

function fixture() {
  const opened = [], native = [], cleanup = [], events = new Map();
  let enabled = true, leaves;
  class Node {
    constructor(canvas, id, data = { type: 'text' }) {
      Object.assign(this, { canvas, id, data, nodeEl: { querySelector: () => ({ isConnected: true }) } });
    }
    getData() { return this.data; }
    startEditing(...args) { native.push({ node: this, args }); return 'native'; }
  }
  const addNode = function(node) { this.nodes.set(node.id, node); return node; };
  const canvas = Object.assign(Object.create({ addNode }), {
    nodes: new Map(), selection: new Set(), selectOnly(node) { this.selection = new Set([node]); },
  });
  const first = canvas.addNode(new Node(canvas, 'first'));
  const second = canvas.addNode(new Node(canvas, 'second'));
  canvas.selectOnly(first);
  leaves = [{ view: { canvas } }];
  const plugin = { app: { workspace: { getLeavesOfType: () => leaves,
    on: (event, callback) => { events.set(event, callback); return {}; } } },
    registerEvent() {}, register: callback => cleanup.push(callback) };
  const original = Node.prototype.startEditing;
  registerCanvasEmacsEditing(plugin, { isEnabled: () => enabled, openEditor: target => opened.push(target) });
  return { canvas, first, second, Node, native, opened, original, addNode,
    enabled: value => { enabled = value; }, leave: () => { leaves = []; events.get('layout-change')(); },
    close: () => cleanup.forEach(callback => callback()) };
}

test('native edit opens the requested node while another node remains selected, without a DOM dblclick', t => {
  const f = fixture(); t.after(f.close);
  f.second.startEditing({ x: 10, y: 20 });
  assert.equal(f.opened.length, 1);
  assert.equal(f.opened[0].node, f.second);
  assert.equal(f.opened[0].canvas, f.canvas);
  assert.deepEqual([...f.canvas.selection], [f.second]);
  assert.equal(f.native.length, 0, 'The regular Canvas editor opened as well');
  f.canvas.selection.clear(); f.first.startEditing();
  assert.equal(f.opened[1].node, f.first);
});

test('unsupported nodes, readonly canvases, disabled embeds, and other canvases retain native editing', t => {
  const f = fixture(); t.after(f.close);
  for (const data of [{ type: 'group' }, { type: 'link' }, { type: 'file', file: 'document.pdf' },
    { type: 'file', file: 'Note.md', subpath: '#Heading' }]) {
    const node = f.canvas.addNode(new f.Node(f.canvas, 'unsupported', data));
    assert.equal(node.startEditing('argument'), 'native');
  }
  f.canvas.readonly = true; assert.equal(f.first.startEditing(), 'native');
  f.canvas.readonly = false; f.enabled(false); assert.equal(f.first.startEditing(), 'native');
  f.enabled(true);
  const other = new f.Node({ nodes: new Map() }, 'other');
  assert.equal(other.startEditing(), 'native');
  assert.equal(f.opened.length, 0);
  assert.deepEqual(f.native[0].args, ['argument']);
  const markdown = f.canvas.addNode(new f.Node(f.canvas, 'md', { type: 'file', file: 'Note.MD' }));
  markdown.startEditing(); assert.equal(f.opened[0].node, markdown);
});

test('new node classes are intercepted and original methods are restored on leave/unload', () => {
  const f = fixture();
  class NewNode extends f.Node { startEditing() { return 'new native'; } }
  const original = NewNode.prototype.startEditing;
  const node = f.canvas.addNode(new NewNode(f.canvas, 'new'));
  node.startEditing(); assert.equal(f.opened[0].node, node);
  f.leave();
  assert.equal(f.canvas.addNode, f.addNode);
  assert.equal(Object.hasOwn(f.canvas, 'addNode'), false);
  assert.equal(node.startEditing(), 'new native');
  f.close();
  assert.equal(NewNode.prototype.startEditing, original);
  assert.equal(f.Node.prototype.startEditing, f.original);
});

test('editing follows the clicked node through selection-driven node replacement', t => {
  const f = fixture(); t.after(f.close);
  const replacement = new f.Node(f.canvas, f.second.id);
  f.canvas.selectOnly = () => {
    f.canvas.nodes.set(replacement.id, replacement);
    f.canvas.selection = new Set([replacement]);
  };
  f.second.startEditing();
  assert.equal(f.opened.length, 1);
  assert.equal(f.opened[0].node, replacement);
  assert.equal(f.native.length, 0);
});
