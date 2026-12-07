const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers/plugin.cjs');

test('Cmd+A selects all fully enclosed nodes of selected groups and preserves editor shortcuts', async () => {
  const h = await setup();
  try {
    const view = h.makeView(), c = view.canvas, root = view.containerEl;
    c.nodes = new Map(); c.selection = new Set(); c.selectAll = nodes => { c.selection = new Set(nodes); };
    const add = (id, type, x, y, width, height) => { const data = { id, type, x, y, width, height }; const node = { id, getData: () => data }; c.nodes.set(id, node); return node; };
    const group = add('group','group',0,0,100,100), nested = add('nested','group',10,10,50,50);
    const inner = add('inner','text',10,10,10,10), boundary = add('boundary','text',90,90,10,10);
    add('partial','text',95,95,10,10); const other = add('other','text',200,200,20,20);
    const group2 = add('group2','group',300,300,100,100), child2 = add('child2','text',310,310,10,10);
    const edge = { id: 'edge' }; c.selection = new Set([group, group2, other, edge]); h.activate(view);
    const key = target => { const e = new h.window.KeyboardEvent('keydown', { key:'a', metaKey:true, bubbles:true, cancelable:true }); target.dispatchEvent(e); return e; };
    assert.equal(key(root).defaultPrevented, true);
    assert.deepEqual([...c.selection].map(n => n.id).sort(), [group,nested,inner,boundary,group2,child2].map(n=>n.id).sort());
    assert.equal(key(root).defaultPrevented, true);
    const editor = root.appendChild(h.window.document.createElement('textarea'));
    assert.equal(key(editor).defaultPrevented, false);
    const command = h.commands.get('select-group-contents');
    assert.equal(command.checkCallback(true), true);
    c.selection = new Set([group, other]); assert.equal(command.checkCallback(false), true);
    assert.equal(c.selection.has(other), false); assert.equal(c.selection.has(inner), true);
    c.selection = new Set([other]); assert.equal(key(root).defaultPrevented, false);
    assert.equal(command.checkCallback(true), false);
    h.activate(null); c.selection = new Set([group]); assert.equal(key(root).defaultPrevented, false);
  } finally { h.stop(); }
});

test('Cmd+A uses the active Canvas selection from pane chrome or unfocused document', async () => {
  const h = await setup();
  try {
    const doc = h.window.document, view = h.makeView(), canvas = view.canvas;
    const pane = doc.body.appendChild(doc.createElement('div'));
    pane.append(canvas.wrapperEl);
    view.containerEl = pane;
    const controls = pane.appendChild(doc.createElement('button'));
    const otherPane = doc.body.appendChild(doc.createElement('button'));
    const editor = pane.appendChild(doc.createElement('input'));
    const group = { id: 'group', getData: () => ({ type: 'group', x: 0, y: 0, width: 100, height: 100 }) };
    const child = { id: 'child', getData: () => ({ type: 'text', x: 10, y: 10, width: 10, height: 10 }) };
    canvas.nodes = new Map([[group.id, group], [child.id, child]]);
    canvas.selectAll = nodes => { canvas.selection = new Set(nodes); };
    h.activate(view);
    const press = target => {
      canvas.selection = new Set([group]);
      const event = new h.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };

    controls.focus();
    assert.equal(press(controls), true);
    assert.deepEqual([...canvas.selection], [group, child]);
    controls.blur();
    assert.equal(press(doc.body), true);
    assert.deepEqual([...canvas.selection], [group, child]);

    editor.focus();
    assert.equal(press(editor), false);
    assert.equal(press(doc.body), false);
    otherPane.focus();
    assert.equal(press(otherPane), false);
    otherPane.blur();
    const modal = doc.body.appendChild(doc.createElement('div'));
    modal.className = 'modal-container';
    assert.equal(press(doc.body), false);
    assert.deepEqual([...canvas.selection], [group]);
  } finally { h.stop(); }
});

test('group selection runs before the native Canvas Select All binding', async () => {
  const h = await setup();
  try {
    const view = h.makeView(), c = view.canvas, root = view.containerEl;
    const group = { id: 'group', getData: () => ({ type: 'group', x: 0, y: 0, width: 100, height: 100 }) };
    const child = { id: 'child', getData: () => ({ type: 'text', x: 10, y: 10, width: 10, height: 10 }) };
    const outside = { id: 'outside', getData: () => ({ type: 'group', x: 200, y: 200, width: 50, height: 50 }) };
    c.nodes = new Map([group, child, outside].map(node => [node.id, node]));
    c.selectAll = nodes => { c.selection = new Set(nodes ?? c.nodes.values()); };
    let nativeCalls = 0;
    const native = event => { nativeCalls++; if (!event.target.closest('input')) c.selectAll(); };
    const binding = { key: 'A', modifiers: 'Meta', func: native };
    view.scope = { keys: [binding] };
    h.window.addEventListener('keydown', event => {
      if (binding.func(event, { key: 'a', vkey: 'KeyA', modifiers: 'Meta' }) === false) event.preventDefault();
    }, true);
    h.activate(view);
    const press = (target, selected) => {
      c.selection = new Set(selected);
      const event = new h.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };

    assert.equal(press(root, [group]), true);
    assert.deepEqual([...c.selection], [group, child]);
    assert.equal(nativeCalls, 0);
    assert.equal(press(root, []), false);
    assert.deepEqual([...c.selection], [group, child, outside]);
    const editor = root.appendChild(h.window.document.createElement('input'));
    assert.equal(press(editor, [group]), false);
    assert.deepEqual([...c.selection], [group]);
    assert.equal(nativeCalls, 2);

    h.activate(null);
    assert.equal(binding.func, native);
  } finally { h.stop(); }
});
