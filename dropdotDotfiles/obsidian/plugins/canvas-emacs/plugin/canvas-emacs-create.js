// Canvas's focused creation path normally calls startEditing on its new card.
function registerCanvasEmacsCreation(plugin, { isEnabled, openEditor }) {
  const hooks = new Map(), timers = new Set();
  let disposed = false;
  const later = (callback, delay = 0) => {
    const timer = setTimeout(() => { timers.delete(timer); callback(); }, delay);
    timers.add(timer);
  };
  function restore(canvas, hook) {
    hook.active = false;
    if (canvas.createTextNode === hook.wrapper) {
      if (hook.own) canvas.createTextNode = hook.original;
      else delete canvas.createTextNode;
    }
  }
  function reconcile() {
    if (disposed) return;
    const canvases = new Set(plugin.app.workspace.getLeavesOfType('canvas').map(leaf => leaf.view.canvas).filter(Boolean));
    for (const [canvas, hook] of hooks) if (!canvases.has(canvas)) {
      restore(canvas, hook); hooks.delete(canvas);
    }
    for (const canvas of canvases) {
      if (hooks.has(canvas) || typeof canvas.createTextNode !== 'function') continue;
      const hook = { original: canvas.createTextNode, own: Object.hasOwn(canvas, 'createTextNode'), active: true };
      hook.wrapper = function(options = {}, ...args) {
        if (!hook.active || disposed || !isEnabled() || this.readonly || options.focus === false)
          return hook.original.call(this, options, ...args);
        // Preserve creation/save behavior, but replace the focused editor path.
        const node = hook.original.call(this, { ...options, focus: false }, ...args);
        if (!node || node.getData?.().type !== 'text') return node;
        node.attach?.();
        node.render?.();
        node.updateBreakpoint?.(true);
        this.selectOnly(node);
        const targetCanvas = this;
        const mount = (attempt = 0) => {
          if (disposed || !hook.active || !isEnabled() || targetCanvas.nodes.get(node.id) !== node ||
              !targetCanvas.selection?.has(node)) return;
          const content = node.nodeEl?.querySelector('.canvas-node-content');
          if (!content?.isConnected && attempt < 20) { later(() => mount(attempt + 1), 50); return; }
          // The bridge reports a useful notice if this Canvas version cannot mount.
          void openEditor({ node, canvas: targetCanvas });
        };
        later(mount);
        return node;
      };
      canvas.createTextNode = hook.wrapper;
      hooks.set(canvas, hook);
    }
  }
  for (const event of ['layout-change', 'active-leaf-change', 'file-open']) {
    if (plugin.app.workspace.on && plugin.registerEvent)
      plugin.registerEvent(plugin.app.workspace.on(event, reconcile));
  }
  plugin.app.workspace.onLayoutReady?.(reconcile);
  reconcile();
  plugin.register(() => {
    disposed = true;
    for (const timer of timers) clearTimeout(timer);
    for (const [canvas, hook] of hooks) restore(canvas, hook);
    timers.clear(); hooks.clear();
  });
}
// Canvas may start editing from its selection/pointer controller without a DOM
// dblclick reaching the node. Follow that native path as well as the DOM path.
function registerCanvasEmacsEditing(plugin, { isEnabled, openEditor }) {
  const prototypes = new Map(), additions = new Map();
  let canvases = new Set(), disposed = false;

  function install(node) {
    if (!node || typeof node.startEditing !== 'function') return;
    let prototype = node;
    while (prototype && !Object.hasOwn(prototype, 'startEditing'))
      prototype = Object.getPrototypeOf(prototype);
    if (!prototype || prototypes.has(prototype)) return;
    const original = prototype.startEditing;
    const wrapper = function(...args) {
      const canvas = this.canvas, data = this.getData?.();
      if (disposed || !isEnabled() || !canvases.has(canvas) || canvas.readonly ||
          canvas.nodes?.get(this.id) !== this ||
          !(data?.type === 'text' || (data?.type === 'file' && /\.md$/i.test(data.file || '') && !data.subpath)))
        return original.apply(this, args);
      // Use the node receiving the native edit request, never a previous
      // selection. Do not rerender an already mounted editor on repeated edits.
      if (!this.nodeEl?.querySelector('.canvas-node-content')?.isConnected) {
        this.attach?.(); this.render?.(); this.updateBreakpoint?.(true);
      }
      if (canvas.selection?.size !== 1 || !canvas.selection.has(this)) canvas.selectOnly?.(this);
      // Selection listeners may replace a node while updating the Canvas.
      const target = canvas.nodes.get(this.id);
      if (target) void openEditor({ node: target, canvas });
    };
    prototype.startEditing = wrapper;
    prototypes.set(prototype, { original, wrapper });
  }

  function restoreAddition(canvas, hook) {
    hook.active = false;
    if (canvas.addNode === hook.wrapper) {
      if (hook.own) canvas.addNode = hook.original; else delete canvas.addNode;
    }
  }
  function reconcile() {
    if (disposed) return;
    canvases = new Set(plugin.app.workspace.getLeavesOfType('canvas').map(leaf => leaf.view.canvas).filter(Boolean));
    for (const [canvas, hook] of additions) if (!canvases.has(canvas)) {
      restoreAddition(canvas, hook); additions.delete(canvas);
    }
    for (const canvas of canvases) {
      for (const node of canvas.nodes?.values() || []) install(node);
      if (additions.has(canvas) || typeof canvas.addNode !== 'function') continue;
      const hook = { original: canvas.addNode, own: Object.hasOwn(canvas, 'addNode'), active: true };
      hook.wrapper = function(node, ...args) {
        if (hook.active && !disposed) install(node);
        return hook.original.call(this, node, ...args);
      };
      canvas.addNode = hook.wrapper; additions.set(canvas, hook);
    }
  }
  for (const event of ['layout-change', 'active-leaf-change', 'file-open']) {
    if (plugin.app.workspace.on && plugin.registerEvent)
      plugin.registerEvent(plugin.app.workspace.on(event, reconcile));
  }
  plugin.app.workspace.onLayoutReady?.(reconcile);
  reconcile();
  plugin.register(() => {
    disposed = true; canvases.clear();
    for (const [canvas, hook] of additions) restoreAddition(canvas, hook);
    for (const [prototype, hook] of prototypes)
      if (prototype.startEditing === hook.wrapper) prototype.startEditing = hook.original;
    additions.clear(); prototypes.clear();
  });
}
module.exports = { registerCanvasEmacsCreation, registerCanvasEmacsEditing };
