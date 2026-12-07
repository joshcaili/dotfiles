const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers/plugin.cjs');

test('visible idle canvas performs no recurring reads; bursts read once and deduplicate rounded percentage', async () => {
  const h = await setup();
  try {
    const view = h.makeView(); h.activate(view);
    assert.equal(h.status.textContent, '100%');
    const baseline = view.reads();
    await h.flush(); h.runTimers(); await h.flush();
    assert.equal(view.reads(), baseline);
    assert.equal(h.timers.size, 0);
    const count = h.writes.length;
    for (let i = 0; i < 20; i++) view.canvas.markViewportChanged();
    assert.equal(h.frames.size, 1);
    await h.flush();
    assert.equal(view.reads(), baseline + 1);
    assert.equal(h.writes.length, count);
    view.canvas.zoom = 0.001; view.canvas.markViewportChanged(); await h.flush();
    assert.equal(h.writes.length, count);
    view.canvas.setViewport(3, 4, 1); await h.flush();
    assert.equal(h.status.textContent, '200%');
  } finally { h.stop(); }
});

test('viewport wrappers preserve receiver, arguments, results, exceptions and descriptor restoration', async () => {
  const h = await setup();
  try {
    const view = h.makeView();
    const descriptor = Object.getOwnPropertyDescriptor(view.canvas, 'markViewportChanged');
    const original = view.canvas.markViewportChanged;
    h.activate(view);
    const token = {};
    const result = view.canvas.markViewportChanged(token, 42);
    assert.equal(result[0], token); assert.equal(result[1], 42);
    const error = new Error('native failure');
    assert.throws(() => view.canvas.markViewportChanged(error), caught => caught === error);
    assert.equal(view.canvas.setViewport(9, 10, 1), 'viewport result');
    assert.equal(view.canvas.x, 9); assert.equal(view.canvas.y, 10);
    h.activate(null);
    assert.equal(view.canvas.markViewportChanged, original);
    assert.deepEqual(Object.getOwnPropertyDescriptor(view.canvas, 'markViewportChanged'), descriptor);
    assert.equal(h.frames.size, 0);
    assert.equal(h.status.textContent, '');
    const proto = { markViewportChanged() { return this; } };
    const other = h.makeView(); delete other.canvas.markViewportChanged;
    Object.setPrototypeOf(other.canvas, proto);
    h.activate(other);
    assert.equal(other.canvas.markViewportChanged(), other.canvas);
    h.activate(null);
    assert.equal(Object.hasOwn(other.canvas, 'markViewportChanged'), false);
  } finally { h.stop(); }
});

test('switching same-zoom canvases and replacing a canvas reattach without stale callbacks', async () => {
  const h = await setup();
  try {
    const first = h.makeView(), second = h.makeView();
    const original = first.canvas.markViewportChanged;
    h.activate(first);
    first.canvas.zoom = 1; first.canvas.markViewportChanged();
    h.activate(second);
    await h.flush();
    assert.equal(h.status.textContent, '100%');
    assert.equal(second.reads(), 1);
    assert.equal(first.canvas.markViewportChanged, original);
    const writes = h.writes.length;
    h.workspace.emit('layout-change'); h.workspace.emit('file-open');
    assert.equal(second.reads(), 1);
    assert.equal(h.writes.length, writes);
    second.canvas = h.makeView(2).canvas;
    h.workspace.emit('layout-change');
    assert.equal(h.status.textContent, '400%');
  } finally { h.stop(); }
});

test('default zoom timer targets only its captured canvas and reset button uses actual viewport', async () => {
  const h = await setup({ defaultZoom: -1, enforceOnOpen: true });
  try {
    const first = h.makeView(1), second = h.makeView(2);
    h.activate(first);
    assert.equal(h.timers.size, 1);
    h.activate(second);
    assert.equal(h.timers.size, 1);
    h.runTimers(); await h.flush();
    assert.equal(first.canvas.zoom, 1);
    assert.equal(second.canvas.zoom, -1);
    assert.equal(h.status.textContent, '50%');
    second.canvas.setViewport(0, 0, 2); await h.flush();
    h.status.click(); await h.flush();
    assert.equal(second.canvas.zoom, -1);
    assert.equal(h.status.textContent, '50%');
    h.activate(first); h.plugin.onunload();
    assert.equal(h.timers.size, 0);
    h.runTimers(); assert.equal(first.canvas.zoom, 1);
  } finally { h.stop(); }
});

test('animated and programmatic viewport changes update each requested frame without recurring work', async () => {
  const h = await setup();
  try {
    const view = h.makeView(); h.activate(view);
    for (const zoom of [0.2, 0.5, 1]) {
      view.canvas.zoom = zoom; view.canvas.markViewportChanged(); await h.flush();
      assert.equal(h.status.textContent, `${Math.round(2 ** zoom * 100)}%`);
      assert.equal(h.frames.size, 0);
    }
  } finally { h.stop(); }
});

test('hookless fallback responds to wheel, keyboard, viewport styles and ignores unrelated style edits', async () => {
  const h = await setup();
  try {
    const view = h.makeView(0, false); delete view.canvas.setViewport;
    h.activate(view);
    const baseline = view.reads();
    let zoom = 0;
    for (const event of ['wheel', 'keydown', 'keyup', 'pointermove']) {
      zoom += 0.5; view.canvas.zoom = zoom;
      view.containerEl.dispatchEvent(new h.window.Event(event, { bubbles: true }));
      await h.flush();
    }
    assert.equal(h.status.textContent, '400%');
    assert.equal(view.reads(), baseline + 4);
    view.canvas.zoom = 3; view.canvas.canvasEl.style.transform = 'scale(8)'; await h.flush();
    assert.equal(h.status.textContent, '800%');
    const unrelated = h.window.document.createElement('span'); view.canvas.canvasEl.append(unrelated); await h.flush();
    const reads = view.reads();
    unrelated.style.color = 'red'; await h.flush();
    assert.equal(view.reads(), reads);
    h.activate(null);
    view.canvas.canvasEl.style.transform = 'scale(4)'; await h.flush();
    assert.equal(h.status.textContent, '');
    assert.equal(h.frames.size, 0);
  } finally { h.stop(); }
});

test('unload cancels animation frame zero, preserves later wrappers, and makes captured hooks inert', async () => {
  const h = await setup();
  try {
    const view = h.makeView(); h.activate(view);
    const ours = view.canvas.markViewportChanged;
    const later = function(...args) { return ours.apply(this, args); };
    view.canvas.markViewportChanged = later;
    view.canvas.markViewportChanged();
    assert.ok(h.frames.has(0));
    h.plugin.onunload();
    assert.equal(h.frames.size, 0);
    assert.equal(view.canvas.markViewportChanged, later);
    view.canvas.markViewportChanged();
    h.workspace.ready();
    assert.equal(h.frames.size, 0);
    assert.equal(h.plugin.activeCanvasView, null);
  } finally { h.stop(); }
});

test('late Canvas initialization attaches from a scoped DOM event without polling', async () => {
  const h = await setup();
  try {
    const prepared = h.makeView(1);
    const view = { containerEl: prepared.containerEl, getViewType: () => 'canvas' };
    h.activate(view);
    view.canvas = prepared.canvas;
    view.containerEl.append(h.window.document.createElement('div'));
    await h.flush();
    assert.equal(h.status.textContent, '200%');
    assert.equal(h.plugin.waitingForCanvas, null);
    assert.equal(h.timers.size, 0);
  } finally { h.stop(); }
});

test('existing relayed Escape behavior still sends Ctrl+[ inside editing canvas cards', async () => {
  const h = await setup();
  try {
    const view = h.makeView(); h.activate(view);
    view.containerEl.innerHTML = '<div class="canvas-node is-editing"><div class="cm-content"></div></div>';
    const editor = view.containerEl.querySelector('.cm-content');
    let received;
    editor.addEventListener('keydown', event => { if (event.key === '[') received = event; });
    const event = new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    event.isRelayed = true;
    editor.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(received.key, '[');
    assert.equal(received.ctrlKey, true);
  } finally { h.stop(); }
});
