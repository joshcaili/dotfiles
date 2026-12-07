// Isolated native-host adapter: the host owns its marquee, matching rules and
// cleanup/end/cancel callbacks. The plugin only supplies pan and refresh.
function installNativeCanvas(canvas, root) {
  const win = root.ownerDocument.defaultView;
  const listeners = [], pointers = [];
  canvas.x = canvas.y = 0;
  canvas.isDragging = false;
  canvas.nodes = new Map();
  canvas.selection = new Set();
  canvas.nativeMoves = 0;
  canvas.nativeCalls = [];
  Object.defineProperty(canvas, 'scale', { configurable: true, get() { return 2 ** this.zoom; } });
  canvas.panBy = function(x, y) { this.x += x; this.y += y; this.markViewportChanged?.(); };
  canvas.select = function(node) { this.selection.add(node); };
  canvas.requestSave = () => { throw new Error('selection must not save'); };
  canvas.point = function(event) {
    const rect = root.getBoundingClientRect();
    return { x: this.x + (event.clientX - rect.left - rect.width / 2) / this.scale,
      y: this.y + (event.clientY - rect.top - rect.height / 2) / this.scale };
  };
  canvas.getViewportBBox = function() {
    const rect = root.getBoundingClientRect();
    return { minX: this.x - rect.width / 2 / this.scale, maxX: this.x + rect.width / 2 / this.scale,
      minY: this.y - rect.height / 2 / this.scale, maxY: this.y + rect.height / 2 / this.scale };
  };
  canvas.handleDragToSelect = function(down, shift, previous) {
    this.nativeCalls.push({ receiver: this, args: [...arguments] });
    const start = this.point(down);
    this.isDragging = true;
    const marquee = root.ownerDocument.createElement('div'); marquee.className = 'native-marquee';
    root.appendChild(marquee);
    this.nativeBox = null;
    return {
      marker: 'native-handlers',
      move: event => {
        const end = this.point(event);
        const box = { minX: Math.min(start.x, end.x), minY: Math.min(start.y, end.y),
          maxX: Math.max(start.x, end.x), maxY: Math.max(start.y, end.y) };
        this.nativeBox = box;
        this.nativeMoves++;
        const rect = root.getBoundingClientRect();
        Object.assign(marquee.style, { position: 'absolute', pointerEvents: 'none',
          left: `${rect.width / 2 + (box.minX - this.x) * this.scale}px`,
          top: `${rect.height / 2 + (box.minY - this.y) * this.scale}px`,
          width: `${(box.maxX - box.minX) * this.scale}px`, height: `${(box.maxY - box.minY) * this.scale}px` });
        const hits = [...this.nodes.values()].filter(node => {
          const data = node.getData();
          return data.x <= box.maxX && data.x + data.width >= box.minX
            && data.y <= box.maxY && data.y + data.height >= box.minY;
        });
        this.selection = new Set(shift ? [...previous, ...hits] : hits);
        return 'native move';
      },
      cleanup: () => { this.isDragging = false; return 'native cleanup'; },
      end: () => { marquee.remove(); return 'native end'; },
      cancel: () => { this.selection = new Set(previous); marquee.remove(); return 'native cancel'; }
    };
  };
  function listen(target, type, handler, list = listeners) {
    target.addEventListener(type, handler);
    list.push(() => target.removeEventListener(type, handler));
  }
  let pending = null;
  function finish(cancel, event) {
    const state = pending; pending = null;
    for (const off of pointers.splice(0)) off();
    if (state?.handlers) {
      state.handlers.cleanup(); // Native Canvas cleans up before end/cancel.
      if (cancel) state.handlers.cancel(); else state.handlers.end(event);
    }
  }
  listen(root, 'pointerdown', down => {
    if (down.target !== root || !down.isPrimary || down.button !== 0 || down.pointerType !== 'mouse') return;
    const previous = new Set(canvas.selection);
    if (!down.shiftKey) canvas.selection.clear();
    pending = { down, previous, handlers: null };
    listen(win, 'pointermove', event => {
      if (!pending || event.pointerId !== down.pointerId) return;
      if (!pending.handlers && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) >= 5) {
        pending.handlers = canvas.handleDragToSelect(down, down.shiftKey, previous);
      }
      pending.handlers?.move(event);
    }, pointers);
    listen(win, 'pointerup', event => { if (event.pointerId === down.pointerId) finish(false, event); }, pointers);
    listen(win, 'pointercancel', event => { if (event.pointerId === down.pointerId) finish(true, event); }, pointers);
    listen(win, 'keydown', event => { if (event.key === 'Escape') finish(true, event); }, pointers);
  });
  function add(id, x, y, width, height) {
    const data = { id, type: 'text', x, y, width, height };
    const node = { id, getData: () => data };
    canvas.nodes.set(id, node); return node;
  }
  return { add, dispose() { finish(true); for (const off of listeners.splice(0)) off(); } };
}
module.exports = { installNativeCanvas };
