const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers/plugin.cjs');

function installNativeWheel(view, defaultWheelBehavior = 'pan') {
  const { canvas, containerEl: root } = view;
  const calls = [];
  canvas.domPosFromEvt = event => ({ x: event.clientX - 400, y: event.clientY - 300 });
  canvas.zoomBy = function (delta, anchor = { x: 0, y: 0 }) {
    calls.push({ delta, anchor, receiver: this, argumentCount: arguments.length });
    const oldScale = 2 ** this.zoom;
    this.zoom += delta;
    const adjustment = 1 / oldScale - 1 / (2 ** this.zoom);
    this.x += anchor.x * adjustment;
    this.y += anchor.y * adjustment;
    this.markViewportChanged?.();
    return this.zoom;
  };
  const wheel = (options = {}) => {
    const event = new root.ownerDocument.defaultView.WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: 620, clientY: 425, deltaY: 150, metaKey: true, ...options
    });
    canvas.canvasEl.dispatchEvent(event);
    return event;
  };
  root.addEventListener('wheel', event => {
    if (event.defaultPrevented || canvas.isDragging) return;
    event.preventDefault();
    if ((event.metaKey || event.ctrlKey) === (defaultWheelBehavior === 'zoom')) {
      canvas.y += event.deltaY;
      return;
    }
    canvas.zoomBy(-event.deltaY / 300, event.deltaY < 0 ? canvas.domPosFromEvt(event) : undefined);
  });
  const worldUnderCursor = () => [canvas.x + 220 / (2 ** canvas.zoom), canvas.y + 125 / (2 ** canvas.zoom)];
  return { canvas, calls, wheel, worldUnderCursor };
}

test('existing settings default to cursor zoom-out and keep the board point under an off-center wheel gesture', async () => {
  const h = await setup({ defaultZoom: -1 });
  try {
    const view = h.makeView();
    const { calls, canvas, wheel, worldUnderCursor } = installNativeWheel(view);
    h.activate(view);
    assert.equal(h.plugin.settings.zoomOutAroundCursor, true);
    const initialPoint = worldUnderCursor();
    for (const deltaY of [150, 150, -150, -150]) {
      assert.equal(wheel({ deltaY }).defaultPrevented, true);
      const point = worldUnderCursor();
      for (let axis = 0; axis < point.length; axis++) assert.ok(Math.abs(point[axis] - initialPoint[axis]) < 1e-9);
    }
    assert.deepEqual(calls.map(call => call.delta), [-0.5, -0.5, 0.5, 0.5]);
    assert.deepEqual(calls.map(call => call.anchor), Array(4).fill({ x: 220, y: 125 }));
    assert.ok(calls.every(call => call.receiver === canvas));
    assert.equal(canvas.zoom, 0);
    assert.equal(canvas.zoomBy(-0.5), -0.5);
    assert.deepEqual(calls.at(-1).anchor, { x: 0, y: 0 });
    assert.equal(calls.at(-1).argumentCount, 1);
    wheel({ metaKey: false });
    assert.equal(calls.length, 5);
    assert.equal(canvas.zoom, -0.5);
  } finally { h.stop(); }
});

test('saved false uses the viewport center and the preference can change while a Canvas is open', async () => {
  const h = await setup({ zoomOutAroundCursor: false });
  try {
    const view = h.makeView();
    const { calls, wheel } = installNativeWheel(view, 'zoom');
    h.activate(view);
    assert.equal(h.plugin.settings.zoomOutAroundCursor, false);
    wheel({ metaKey: false });
    assert.deepEqual(calls.at(-1).anchor, { x: 0, y: 0 });
    h.plugin.settings.zoomOutAroundCursor = true;
    await h.plugin.saveSettings();
    wheel({ metaKey: false });
    assert.deepEqual(calls.at(-1).anchor, { x: 220, y: 125 });
    h.plugin.settings.zoomOutAroundCursor = false;
    await h.plugin.saveSettings();
    wheel({ metaKey: false });
    assert.deepEqual(calls.at(-1).anchor, { x: 0, y: 0 });
    assert.deepEqual(h.savedSettings.map(settings => settings.zoomOutAroundCursor), [true, false]);
  } finally { h.stop(); }
});

test('wheel anchor hooks follow split and pop-out canvases and restore their native methods', async () => {
  const h = await setup();
  try {
    const frame = h.window.document.createElement('iframe');
    h.window.document.body.append(frame);
    const active = h.makeView(), split = h.makeView(), popout = h.makeView(0, true, frame.contentWindow);
    const splitHost = installNativeWheel(split), popoutHost = installNativeWheel(popout);
    const splitOriginal = split.canvas.zoomBy;
    h.workspace.openViews = [split];
    h.activate(active);
    splitHost.wheel();
    assert.deepEqual(splitHost.calls.at(-1).anchor, { x: 220, y: 125 });
    h.workspace.openViews = [split, popout];
    h.workspace.emit('window-open');
    const popoutHook = popout.canvas.zoomBy;
    popoutHost.wheel();
    assert.deepEqual(popoutHost.calls.at(-1).anchor, { x: 220, y: 125 });
    h.workspace.openViews = [popout];
    h.workspace.emit('layout-change');
    assert.equal(split.canvas.zoomBy, splitOriginal);
    splitHost.wheel();
    assert.deepEqual(splitHost.calls.at(-1).anchor, { x: 0, y: 0 });
    const laterHook = function (...args) { return popoutHook.apply(this, args); };
    popout.canvas.zoomBy = laterHook;
    h.plugin.onunload();
    assert.equal(popout.canvas.zoomBy, laterHook);
    popoutHost.wheel();
    assert.deepEqual(popoutHost.calls.at(-1).anchor, { x: 0, y: 0 });
  } finally { h.stop(); }
});

test('missing or invalid cursor conversion falls back to native Canvas behavior', async () => {
  const h = await setup();
  try {
    const view = h.makeView();
    const { canvas, calls, wheel } = installNativeWheel(view);
    canvas.domPosFromEvt = () => ({ x: NaN, y: 125 });
    h.activate(view);
    wheel();
    assert.deepEqual(calls.at(-1).anchor, { x: 0, y: 0 });
    canvas.domPosFromEvt = () => { throw new Error('native conversion failed'); };
    wheel();
    assert.deepEqual(calls.at(-1).anchor, { x: 0, y: 0 });
    canvas.isDragging = true;
    assert.equal(wheel().defaultPrevented, false);
    assert.equal(calls.length, 2);
  } finally { h.stop(); }
});
