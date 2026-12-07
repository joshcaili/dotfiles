const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const viewPath = view => view?.file?.path || view?.getFile?.()?.path || '';
function selectedTarget(workspace) {
  const view = workspace.activeLeaf?.view;
  const selection = [...(view?.canvas?.selection || [])];
  const canvasPath = viewPath(view);
  if (!canvasPath.endsWith('.canvas') || selection.length !== 1 || !selection[0]?.id) return null;
  return { canvasPath, nodeId: String(selection[0].id) };
}
async function readNode(app, target) {
  const leaf = app.workspace.getLeavesOfType('canvas').find(leaf => viewPath(leaf.view) === target.canvasPath);
  if (leaf?.view?.canvas) {
    const node = leaf.view.canvas.nodes?.get(target.nodeId);
    return node ? node.getData?.() || node : null;
  }
  const file = app.vault.getAbstractFileByPath(target.canvasPath);
  if (!file || file.extension !== 'canvas') return null;
  const data = JSON.parse(await app.vault.cachedRead(file));
  return data.nodes?.find(node => String(node.id) === target.nodeId) || null;
}
async function focusTarget(app, target, isActive = () => true) {
  const workspace = app.workspace;
  let leaf = workspace.getLeavesOfType('canvas').find(leaf => viewPath(leaf.view) === target.canvasPath);
  if (!leaf) {
    const file = app.vault.getAbstractFileByPath(target.canvasPath);
    if (!file || file.extension !== 'canvas' || !isActive()) return false;
    leaf = workspace.getLeaf('tab');
    await leaf.openFile(file);
  }
  if (!isActive()) return false;
  workspace.revealLeaf(leaf);
  workspace.setActiveLeaf?.(leaf, { focus: true });
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!isActive() || viewPath(leaf.view) !== target.canvasPath) return false;
    const canvas = leaf.view?.canvas, node = canvas?.nodes?.get(target.nodeId);
    if (node) {
      if (typeof canvas.deselectAll === 'function') canvas.deselectAll();
      else canvas.selection?.clear();
      if (typeof canvas.selectOnly === 'function') canvas.selectOnly(node);
      else {
        node.setSelected?.(true);
        canvas.selection?.add(node);
      }
      canvas.zoomToSelection?.();
      return true;
    }
    await delay(60);
  }
  return false;
}

// Observe instance methods, not Canvas prototypes or selection Sets. Later
// wrappers from other plugins are left intact when this plugin is unloaded.
function observeSelections(plugin) {
  const workspace = plugin.app.workspace, records = new Map();
  let disposed = false, queued = null;
  const queue = () => {
    if (disposed || queued != null) return;
    queued = setTimeout(() => { queued = null; if (!disposed) plugin.observeSelection(); }, 0);
  };
  const reconcile = () => {
    if (disposed) return;
    const leaves = workspace.getLeavesOfType('canvas');
    const present = new Set(leaves.map(leaf => leaf.view?.canvas));
    for (const [canvas, cleanup] of records) if (!present.has(canvas)) { cleanup(); records.delete(canvas); }
    for (const leaf of leaves) {
      const canvas = leaf.view?.canvas;
      if (!canvas || records.has(canvas)) continue;
      const cleanups = [], original = canvas.updateSelection;
      if (typeof original === 'function') {
        const descriptor = Object.getOwnPropertyDescriptor(canvas, 'updateSelection');
        const wrapper = function(...args) {
          const result = original.apply(this, args);
          if (!disposed && workspace.activeLeaf?.view?.canvas === canvas) queue();
          return result;
        };
        try {
          canvas.updateSelection = wrapper;
          if (canvas.updateSelection === wrapper) cleanups.push(() => {
            if (canvas.updateSelection !== wrapper) return;
            if (descriptor) Object.defineProperty(canvas, 'updateSelection', descriptor);
            else delete canvas.updateSelection;
          });
        } catch (_) { /* DOM listeners below also observe user selections. */ }
      }
      const el = leaf.view.containerEl;
      const doc = el?.ownerDocument;
      const interaction = event => { if (el.contains(event.target)) queue(); };
      for (const name of ['pointerup', 'keyup']) if (doc) {
        doc.addEventListener(name, interaction, true);
        cleanups.push(() => doc.removeEventListener(name, interaction, true));
      }
      const Observer = doc?.defaultView?.MutationObserver;
      if (Observer && el) {
        const observer = new Observer(changes => {
          if (changes.some(change => change.target.matches?.('.canvas-node')
            && (change.target.classList.contains('is-selected') || /\bis-selected\b/.test(change.oldValue || '')))) queue();
        });
        observer.observe(el, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
        cleanups.push(() => observer.disconnect());
      }
      records.set(canvas, () => cleanups.forEach(cleanup => cleanup()));
    }
    queue();
  };
  for (const event of ['layout-change', 'active-leaf-change', 'file-open']) {
    plugin.registerEvent(workspace.on(event, reconcile));
  }
  workspace.onLayoutReady(reconcile);
  plugin.register(() => {
    disposed = true;
    if (queued != null) clearTimeout(queued);
    for (const cleanup of records.values()) cleanup();
    records.clear();
  });
}
module.exports = { viewPath, selectedTarget, readNode, focusTarget, observeSelections };
