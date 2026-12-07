const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers/plugin.cjs');
const { installNativeCanvas } = require('./helpers/native-canvas.cjs');

async function fixture(zoom = 0) {
  const h = await setup(), view = h.makeView(zoom), canvas = view.canvas, root = view.containerEl;
  view.file = { path: 'one.canvas' }; canvas.view = view;
  root.getBoundingClientRect = () => ({ left: 100, top: 50, width: 800, height: 600 });
  const native = installNativeCanvas(canvas, root);
  const original = canvas.handleDragToSelect;
  function pointer(type, x = 300, y = 300, options = {}, target = root) {
    const event = new h.window.PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse',
      pointerId: 1, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: x + 100, clientY: y + 50, ...options });
    target.dispatchEvent(event); return event;
  }
  function wheel(deltaX, deltaY, options = {}, target = root) {
    const event = new h.window.WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event;
  }
  function start() { pointer('pointerdown', 100, 100); pointer('pointermove', 600, 400); }
  const stop = () => { h.stop(); native.dispose(); };
  h.activate(view);
  return { ...h, stop, view, canvas, root, native, original, pointer, wheel, start,
    ids: () => [...canvas.selection].map(node => node.id).sort() };
}

for (const zoom of [-2, 0, 1]) {
  test(`zoom ${zoom}: both wheel axes extend the native box from a fixed anchor without pointer movement`, async () => {
    const h = await fixture(zoom);
    try {
      const scale = 2 ** zoom;
      h.native.add('visible', 100 / scale, 30 / scale, 20 / scale, 20 / scale);
      h.native.add('partial', 195 / scale, 95 / scale, 30 / scale, 30 / scale);
      h.native.add('offscreen', 450 / scale, 400 / scale, 20 / scale, 20 / scale);
      h.start();
      assert.deepEqual(h.ids(), ['partial', 'visible']); // Keep native overlap matching, not Shift-drag's enclosure rule.
      const moves = h.canvas.nativeMoves, initial = { ...h.canvas.nativeBox };
      assert.equal(h.wheel(400, 400).defaultPrevented, true);
      assert.equal(h.canvas.x, 372 / scale); assert.equal(h.canvas.y, 372 / scale);
      assert.equal(h.canvas.zoom, zoom); assert.equal(h.canvas.isDragging, true);
      assert.equal(h.canvas.nativeMoves, moves + 1);
      assert.equal(h.canvas.nativeBox.minX, initial.minX); assert.equal(h.canvas.nativeBox.minY, initial.minY);
      assert.equal(h.canvas.nativeBox.maxX, initial.maxX + 372 / scale);
      assert.deepEqual(h.ids(), ['offscreen', 'partial', 'visible']);
      h.wheel(-400, -400);
      assert.deepEqual(h.ids(), ['partial', 'visible']);
      h.pointer('pointerup', 600, 400);
      assert.equal(h.root.querySelector('.native-marquee'), null);
      assert.deepEqual(h.ids(), ['partial', 'visible']);
      assert.equal(h.wheel(400, 400).defaultPrevented, false);
      assert.equal(h.canvas.x, 0); assert.equal(h.canvas.y, 0);
    } finally { h.stop(); }
  });
}

test('line, page, fractional trackpad and Shift-horizontal deltas follow native pan units', async () => {
  const h = await fixture();
  try {
    h.start();
    h.wheel(0, 2, { deltaMode: 1 }); assert.equal(h.canvas.y, 80 * 0.93);
    h.wheel(-1, 1, { deltaMode: 2 }); assert.equal(h.canvas.x, -800 * 0.93);
    assert.ok(Math.abs(h.canvas.y - 880 * 0.93) < 1e-9);
    h.wheel(0.25, -0.5);
    assert.ok(Math.abs(h.canvas.x - (-799.75 * 0.93)) < 1e-9);
    const y = h.canvas.y;
    h.wheel(0, 10, { shiftKey: true }); assert.equal(h.canvas.y, y);
    assert.ok(Math.abs(h.canvas.x - (-789.75 * 0.93)) < 1e-9);
  } finally { h.stop(); }
});

test('wheel refresh preserves native callback receiver, arguments, results, end and cancel', async () => {
  const h = await setup();
  try {
    const view = h.makeView(), canvas = view.canvas, root = view.containerEl;
    const factoryCalls = [], moveCalls = [], cleanupCalls = [], token = {}, receiver = {};
    const error = new Error('native error');
    const end = () => 'native end', cancel = () => 'native cancel';
    canvas.panBy = () => {}; canvas.scale = 1; canvas.isDragging = true;
    canvas.handleDragToSelect = function(...args) {
      factoryCalls.push({ receiver: this, args });
      if (args[3] === error) throw error;
      return { marker: token, end, cancel,
        move(...args) { moveCalls.push({ receiver: this, args }); return token; },
        cleanup(...args) { cleanupCalls.push({ receiver: this, args }); return token; } };
    };
    const descriptor = Object.getOwnPropertyDescriptor(canvas, 'handleDragToSelect');
    h.activate(view);
    const down = new h.window.PointerEvent('pointerdown', { pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0 });
    const move = new h.window.PointerEvent('pointermove', { pointerType: 'mouse', pointerId: 1, clientX: 350, clientY: 300 });
    const previous = new Set();
    const handlers = canvas.handleDragToSelect(down, false, previous, token);
    assert.equal(factoryCalls[0].receiver, canvas);
    assert.deepEqual(factoryCalls[0].args, [down, false, previous, token]);
    assert.equal(handlers.marker, token); assert.equal(handlers.end, end); assert.equal(handlers.cancel, cancel);
    assert.equal(handlers.move.call(receiver, move, token), token);
    root.dispatchEvent(new h.window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }));
    assert.equal(moveCalls.length, 2);
    assert.equal(moveCalls[1].receiver, receiver); assert.deepEqual(moveCalls[1].args, [move, token]);
    assert.equal(handlers.cleanup.call(receiver, token), token);
    assert.equal(cleanupCalls[0].receiver, receiver); assert.deepEqual(cleanupCalls[0].args, [token]);
    const wheel = new h.window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }); root.dispatchEvent(wheel);
    assert.equal(wheel.defaultPrevented, false);
    assert.throws(() => canvas.handleDragToSelect(down, false, previous, error), caught => caught === error);
    h.activate(null);
    assert.deepEqual(Object.getOwnPropertyDescriptor(canvas, 'handleDragToSelect'), descriptor);
  } finally { h.stop(); }
});

for (const [name, end] of [
  ['Escape', h => h.window.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
  ['pointer cancellation', h => h.pointer('pointercancel')],
  ['blur', h => h.window.dispatchEvent(new h.window.Event('blur'))],
  ['capture loss', h => h.pointer('lostpointercapture')],
  ['tab switch', h => h.activate(null)],
  ['canvas replacement', h => { h.view.canvas = h.makeView().canvas; h.workspace.emit('layout-change'); }],
  ['file change', h => { h.view.file = { path: 'two.canvas' }; h.workspace.emit('file-open'); }],
  ['unload', h => h.plugin.onunload()]
]) {
  test(`${name} stops intercepting wheel input immediately`, async () => {
    const h = await fixture();
    try {
      const previous = h.native.add('previous', -1000, -1000, 20, 20); h.canvas.selection.add(previous);
      h.start(); h.wheel(200, 200); end(h);
      const x = h.canvas.x, y = h.canvas.y;
      assert.equal(h.wheel(200, 200).defaultPrevented, false);
      assert.equal(h.canvas.x, x); assert.equal(h.canvas.y, y);
      if (name === 'Escape' || name === 'pointer cancellation') assert.deepEqual(h.ids(), ['previous']);
      if (name === 'tab switch' || name === 'canvas replacement' || name === 'unload') {
        assert.equal(h.canvas.handleDragToSelect, h.original);
      }
    } finally { h.stop(); }
  });
}

test('wheel outside the canvas, zoom gestures, zero/invalid input and ordinary scrolling stay native', async () => {
  const h = await fixture();
  try {
    assert.equal(h.wheel(0, 100).defaultPrevented, false);
    h.pointer('pointerdown', 100, 100); // Below the native drag threshold.
    assert.equal(h.wheel(0, 100).defaultPrevented, false); h.pointer('pointerup');
    h.start();
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      assert.equal(h.wheel(0, 100, options).defaultPrevented, false);
    }
    assert.equal(h.wheel(0, 100, {}, h.window.document.body).defaultPrevented, false);
    assert.equal(h.wheel(0, 0).defaultPrevented, false);
    Object.defineProperty(h.canvas, 'scale', { configurable: true, value: 0 });
    assert.equal(h.wheel(0, 100).defaultPrevented, false);
    assert.equal(h.canvas.x, 0); assert.equal(h.canvas.y, 0);
  } finally { h.stop(); }
});

test('scrolling over a card pans only while a native marquee is active', async () => {
  const h = await fixture();
  try {
    const editor = h.root.appendChild(h.window.document.createElement('textarea'));
    let events = 0; editor.addEventListener('wheel', () => events++);
    h.wheel(0, 50, {}, editor); assert.equal(events, 1);
    h.start(); h.wheel(0, 50, {}, editor); assert.equal(events, 1); assert.equal(h.canvas.y, 46.5);
    h.pointer('pointerup'); h.wheel(0, 50, {}, editor); assert.equal(events, 2);
  } finally { h.stop(); }
});

test('Shift marquee, touch marquee and unrelated native drags do not activate wheel interception', async () => {
  const h = await fixture();
  try {
    for (const options of [{ shiftKey: true }, { pointerType: 'touch' }, { metaKey: true }, { ctrlKey: true }]) {
      const down = new h.window.PointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, ...options });
      const handlers = h.canvas.handleDragToSelect(down, !!options.shiftKey, new Set());
      assert.equal(h.wheel(0, 100).defaultPrevented, false);
      handlers.cleanup(); handlers.cancel();
    }
    h.canvas.isDragging = true; // Node move/resize never calls handleDragToSelect.
    assert.equal(h.wheel(0, 100).defaultPrevented, false);
    assert.equal(h.canvas.y, 0);
  } finally { h.stop(); }
});

test('unload preserves later method wrappers and leaves captured plugin hooks inert', async () => {
  const h = await fixture();
  try {
    const ours = h.canvas.handleDragToSelect;
    const later = function(...args) { return ours.apply(this, args); };
    h.canvas.handleDragToSelect = later;
    h.start(); h.plugin.onunload();
    assert.equal(h.canvas.handleDragToSelect, later);
    h.pointer('pointerup');
    h.start(); assert.equal(h.wheel(0, 100).defaultPrevented, false);
    assert.equal(h.canvas.y, 0);
  } finally { h.stop(); }
});
