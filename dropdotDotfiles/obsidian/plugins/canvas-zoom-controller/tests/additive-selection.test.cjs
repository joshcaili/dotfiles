const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers/plugin.cjs');

async function fixture(zoom = 0) {
  const h = await setup();
  const view = h.makeView(zoom), root = view.containerEl, canvas = view.canvas;
  view.file = { path: 'first.canvas' }; canvas.view = view;
  let capture = null;
  root.setPointerCapture = id => { capture = id; };
  root.hasPointerCapture = id => capture === id;
  root.releasePointerCapture = id => {
    if (capture !== id) return;
    capture = null;
    root.dispatchEvent(new h.window.PointerEvent('lostpointercapture', { pointerId: id, bubbles: true }));
  };
  root.getBoundingClientRect = () => ({ left: 100, top: 50, width: 800, height: 600, right: 900, bottom: 650 });
  canvas.x = canvas.y = 0;
  canvas.getViewportBBox = () => {
    const scale = 2 ** canvas.zoom;
    return { minX: canvas.x - 400 / scale, maxX: canvas.x + 400 / scale,
      minY: canvas.y - 300 / scale, maxY: canvas.y + 300 / scale };
  };
  canvas.nodes = new Map(); canvas.selection = new Set();
  canvas.select = node => { canvas.selection.add(node); node.nodeEl?.classList.add('is-selected'); };
  canvas.requestSave = () => { throw new Error('selection must never save'); };
  function add(id, x, y, width, height, mounted = true) {
    const data = { id, type: 'text', x, y, width, height };
    const nodeEl = mounted ? root.ownerDocument.createElement('div') : null;
    if (nodeEl) { nodeEl.className = 'canvas-node'; canvas.canvasEl.append(nodeEl); }
    const node = { id, nodeEl, getData: () => data };
    canvas.nodes.set(id, node); return node;
  }
  // Inputs use coordinates relative to the viewport, with a nonzero client offset.
  function pointer(type, x, y, options = {}, target = root) {
    const event = new h.window.PointerEvent(type, { bubbles: true, cancelable: true,
      pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0,
      buttons: type === 'pointerup' ? 0 : 1, shiftKey: true,
      clientX: x + 100, clientY: y + 50, ...options });
    target.dispatchEvent(event); return event;
  }
  function mouse(type, options = {}, target = root) {
    const event = new h.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...options });
    target.dispatchEvent(event); return event;
  }
  function drag(from, to) {
    pointer('pointerdown', ...from); mouse('mousedown');
    pointer('pointermove', ...to); h.step();
    pointer('pointerup', ...to); mouse('mouseup'); mouse('click');
  }
  function ids() { return [...canvas.selection].map(node => node.id).sort(); }
  h.activate(view);
  return { ...h, view, root, canvas, add, pointer, mouse, drag, ids, capture: () => capture };
}

test('repeated additive drags preserve prior nodes and edges; preview does not change selection', async () => {
  const h = await fixture();
  try {
    const previous = h.add('previous', 200, 200, 20, 20);
    const edge = { id: 'edge' }; h.canvas.selection.add(previous); h.canvas.selection.add(edge);
    const first = h.add('first', -250, -150, 50, 50);
    h.add('partial', -50, -60, 90, 90);
    h.add('second', 80, 80, 30, 30);
    h.pointer('pointerdown', 100, 100); h.mouse('mousedown');
    h.pointer('pointermove', 350, 300); h.step();
    assert.deepEqual(h.ids(), ['edge', 'previous']);
    assert.ok(first.nodeEl.classList.contains('canvas-additive-selection-preview'));
    assert.equal(h.root.querySelectorAll('.canvas-additive-selection-preview').length, 1);
    assert.equal(h.capture(), 1);
    h.pointer('pointerup', 350, 300); h.mouse('mouseup');
    assert.equal(h.mouse('click').defaultPrevented, true);
    assert.deepEqual(h.ids(), ['edge', 'first', 'previous']);
    assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
    assert.equal(h.capture(), null);
    h.drag([460, 360], [530, 430]);
    assert.deepEqual(h.ids(), ['edge', 'first', 'previous', 'second']);
    assert.equal(h.frames.size, 0);
  } finally { h.stop(); }
});

test('pan between drags, reverse directions, inclusive boundaries and empty matches', async () => {
  const h = await fixture();
  try {
    h.add('first', -300, -200, 100, 100);
    h.add('later', 1000, 1000, 100, 100, false);
    h.drag([100, 100], [200, 200]);
    assert.deepEqual(h.ids(), ['first']);
    h.canvas.setViewport(1000, 1000, 0); h.step();
    h.drag([500, 400], [400, 300]);
    assert.deepEqual(h.ids(), ['first', 'later']);
    h.drag([600, 450], [700, 500]);
    assert.deepEqual(h.ids(), ['first', 'later']);
  } finally { h.stop(); }
});

for (const zoom of [-2, 0, 2]) {
  test(`zoom ${zoom}: viewport offsets and native bounds determine fully enclosed nodes`, async () => {
    const h = await fixture(zoom);
    try {
      const scale = 2 ** zoom;
      h.add('inside', -250 / scale, -150 / scale, 50 / scale, 50 / scale, false);
      h.add('overlap', -110 / scale, -110 / scale, 100 / scale, 100 / scale);
      h.drag([100, 100], [300, 300]);
      assert.deepEqual(h.ids(), ['inside']);
    } finally { h.stop(); }
  });
}

test('preview shrinks with the marquee; deleted and replaced nodes are not committed from stale previews', async () => {
  const h = await fixture();
  try {
    const removed = h.add('removed', -250, -150, 30, 30);
    const outside = h.add('outside', -150, -50, 20, 20);
    h.pointer('pointerdown', 100, 100); h.pointer('pointermove', 350, 300); h.step();
    assert.equal(h.root.querySelectorAll('.canvas-additive-selection-preview').length, 2);
    h.canvas.nodes.delete(removed.id);
    h.pointer('pointermove', 180, 180); h.step();
    assert.equal(h.root.querySelectorAll('.canvas-additive-selection-preview').length, 0);
    h.pointer('pointerup', 180, 180);
    assert.deepEqual(h.ids(), []);
    assert.equal(outside.nodeEl.classList.contains('is-selected'), false);
  } finally { h.stop(); }
});

for (const zoom of [-1, 0, 1]) {
  test(`zoom ${zoom}: stationary edge drag pans in screen pixels and reaches offscreen nodes`, async () => {
    const h = await fixture(zoom);
    try {
      const scale = 2 ** zoom;
      h.add('offscreen', 410 / scale, 100 / scale, 30 / scale, 30 / scale, false);
      h.pointer('pointerdown', 100, 100); h.pointer('pointermove', 799, 590);
      h.step();
      for (let i = 0; i < 20; i++) h.step();
      const expectedX = 600 * (39 / 40) * (20 * 0.016) / scale;
      assert.ok(Math.abs(h.canvas.x - expectedX) < 0.001);
      assert.equal(h.canvas.zoom, zoom);
      assert.deepEqual(h.ids(), []);
      h.pointer('pointerup', 799, 590); h.mouse('mouseup'); h.mouse('click'); h.step();
      assert.deepEqual(h.ids(), ['offscreen']);
      const x = h.canvas.x; h.step(1000);
      assert.equal(h.canvas.x, x);
      assert.equal(h.frames.size, 0);
    } finally { h.stop(); }
  });
}

for (const [label, cancel] of [
  ['Escape', h => h.window.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))],
  ['window blur', h => h.window.dispatchEvent(new h.window.Event('blur'))],
  ['pointer cancellation', h => h.pointer('pointercancel', 200, 200)],
  ['lost pointer capture', h => h.root.releasePointerCapture(1)]
]) {
  test(`${label} preserves selection, removes resources and suppresses release after cancellation`, async () => {
    const h = await fixture();
    try {
      const previous = h.add('previous', 0, 0, 20, 20); h.canvas.selection.add(previous);
      h.add('candidate', -250, -150, 20, 20);
      h.pointer('pointerdown', 100, 100); h.pointer('pointermove', 200, 200); h.step();
      cancel(h);
      await new Promise(resolve => h.window.setTimeout(resolve, 5)); // Release need not occur in the same tick.
      h.pointer('pointerup', 200, 200); h.mouse('mouseup');
      assert.equal(h.mouse('click').defaultPrevented, true);
      assert.deepEqual(h.ids(), ['previous']);
      assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
      assert.equal(h.root.querySelector('.canvas-additive-selection-preview'), null);
      assert.equal(h.capture(), null);
      assert.equal(h.frames.size, 0);
    } finally { h.stop(); }
  });
}

test('drag threshold preserves native Shift+click; real drags suppress all native drag events and trailing click', async () => {
  const h = await fixture();
  try {
    const native = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      h.root.addEventListener(type, event => native.push(event.type));
    }
    h.pointer('pointerdown', 100, 100); h.mouse('mousedown');
    h.pointer('pointermove', 102, 102); h.pointer('pointerup', 102, 102);
    h.mouse('mouseup'); h.mouse('click');
    assert.deepEqual(native, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
    assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
    native.length = 0;
    h.drag([100, 100], [200, 200]);
    assert.deepEqual(native, []);
  } finally { h.stop(); }
});

test('other gestures, card editing, edge labels, controls and Space panning remain native', async () => {
  const h = await fixture();
  try {
    const node = h.add('card', 0, 0, 10, 10);
    const editor = node.nodeEl.appendChild(h.window.document.createElement('textarea'));
    const edge = h.root.appendChild(h.window.document.createElement('div')); edge.className = 'canvas-edge';
    const control = h.root.appendChild(h.window.document.createElement('button'));
    for (const target of [node.nodeEl, editor, edge, control]) {
      assert.equal(h.pointer('pointerdown', 100, 100, {}, target).cancelBubble, false);
      h.pointer('pointermove', 200, 200, {}, target); h.pointer('pointerup', 200, 200, {}, target);
      assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
    }
    let calls = 0; h.root.addEventListener('pointerdown', () => calls++);
    for (const options of [{ shiftKey: false }, { metaKey: true }, { ctrlKey: true }, { altKey: true },
      { button: 1 }, { button: 2 }, { pointerType: 'touch' }, { pointerType: 'pen' }, { isPrimary: false }]) {
      h.pointer('pointerdown', 100, 100, options); h.pointer('pointerup', 200, 200);
    }
    assert.equal(calls, 9);
    h.window.dispatchEvent(new h.window.KeyboardEvent('keydown', { code: 'Space' }));
    h.pointer('pointerdown', 100, 100); h.pointer('pointerup', 100, 100);
    assert.equal(calls, 10);
  } finally { h.stop(); }
});

test('switching tabs, replacing canvases and changing files cancel without leaking stale frames or handlers', async () => {
  const h = await fixture();
  try {
    h.add('candidate', -250, -150, 20, 20);
    h.pointer('pointerdown', 100, 100); h.pointer('pointermove', 200, 200); h.step();
    h.activate(null);
    assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
    assert.equal(h.frames.size, 0);
    assert.deepEqual(h.ids(), []);
    h.activate(h.view);
    h.pointer('pointerdown', 100, 100); h.pointer('pointermove', 200, 200); h.step();
    h.view.file = { path: 'second.canvas' };
    // Even before file-open reconciliation, a release cannot commit into the new file.
    h.pointer('pointerup', 200, 200); assert.deepEqual(h.ids(), []);
    h.workspace.emit('file-open');
    h.drag([100, 100], [200, 200]); assert.deepEqual(h.ids(), ['candidate']);
    h.canvas.selection.clear();
    h.pointer('pointerdown', 100, 100); h.pointer('pointermove', 200, 200); h.step();
    h.view.canvas = h.makeView().canvas;
    h.workspace.emit('layout-change');
    assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
    assert.deepEqual(h.ids(), []);
    h.stop(); h.pointer('pointerdown', 100, 100); h.pointer('pointermove', 200, 200);
    assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
  } finally { h.stop(); }
});

test('left and top edges pan toward negative coordinates; moving away from the edges stops panning', async () => {
  const h = await fixture();
  try {
    h.add('offscreen', -470, -370, 20, 20, false);
    h.pointer('pointerdown', 600, 450); h.pointer('pointermove', 1, 1); h.step();
    for (let i = 0; i < 15; i++) h.step();
    assert.ok(h.canvas.x < -100); assert.ok(h.canvas.y < -100);
    assert.equal(h.canvas.zoom, 0);
    h.pointer('pointermove', 300, 300); h.step();
    const { x, y } = h.canvas;
    for (let i = 0; i < 5; i++) h.step();
    assert.equal(h.canvas.x, x); assert.equal(h.canvas.y, y);
    h.pointer('pointermove', 1, 1); h.pointer('pointerup', 1, 1);
    assert.deepEqual(h.ids(), ['offscreen']);
  } finally { h.stop(); }
});

test('invalid viewport and unavailable selection API leave native gestures untouched', async () => {
  const h = await fixture();
  try {
    let calls = 0; h.root.addEventListener('pointerdown', () => calls++);
    const original = h.canvas.getViewportBBox;
    for (const bounds of [null, { minX: 0, maxX: 0, minY: 0, maxY: 10 },
      { minX: NaN, maxX: 10, minY: 0, maxY: 10 }]) {
      h.canvas.getViewportBBox = () => bounds;
      h.drag([100, 100], [300, 300]);
    }
    h.canvas.getViewportBBox = original; delete h.canvas.select;
    h.drag([100, 100], [300, 300]);
    assert.equal(calls, 4);
    assert.equal(h.root.querySelector('.canvas-additive-selection-overlay'), null);
    assert.equal(h.frames.size, 0);
  } finally { h.stop(); }
});
