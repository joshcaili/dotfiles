const { getSidebarUpdates } = require('./sidebar-updates.js');
const { CanvasSidebarContent } = require('./canvas-sidebar-content.js');

/** Instance-scoped hooks: never patch Obsidian prototypes or replace its selection Set. */
function observeCanvasSidebars(plugin, { syncCanvasOpenToSidebar, syncCanvasSelectionToSidebar }) {
  const updates = getSidebarUpdates(plugin);
  const canvases = new Map();
  const contentChanges = new CanvasSidebarContent(plugin, updates);
  const pathFor = leaf => leaf.view.file?.path || leaf.view.getFile?.()?.path || '';
  let disposed = false;
  const queueSelection = (leaf, force = false) => {
    if (leaf && plugin.app.workspace.activeLeaf !== leaf) return;
    updates.queueContext(forceSync => {
      if (disposed) return;
      const active = plugin.app.workspace.activeLeaf;
      if (!active?.view?.canvas || (leaf && active !== leaf)) return;
      syncCanvasSelectionToSidebar(plugin, active, { force: forceSync });
    }, force);
  };
  const relevant = leaf => {
    const path = leaf.view.file?.path || leaf.view.getFile?.()?.path;
    return plugin.app.workspace.activeLeaf === leaf || plugin.sidebarTarget?.canvasPath === path
      || plugin.getSidebarRefreshViews().some(view => view.lastContext?.file?.path === path);
  };
  const wrap = (record, name, notify) => {
    const canvas = record.canvas, original = canvas[name];
    if (typeof original !== 'function') return false;
    const own = Object.getOwnPropertyDescriptor(canvas, name);
    const wrapper = function(...args) {
      const result = original.apply(this, args);
      if (!disposed && this === canvas) {
        try { notify(record.leaf); }
        catch (error) { console.error("Canvas Tag Studio could not schedule a sidebar update:", error); }
      }
      return result;
    };
    try { canvas[name] = wrapper; } catch (_) { return false; }
    if (canvas[name] !== wrapper) return false;
    record.cleanups.push(() => {
      // Do not overwrite a later wrapper belonging to another plugin.
      if (canvas[name] !== wrapper) return;
      if (own) Object.defineProperty(canvas, name, own);
      else delete canvas[name];
    });
    return true;
  };

  const reconcile = () => {
    if (disposed) return;
    const leaves = plugin.app.workspace.getLeavesOfType('canvas');
    const present = new Set(leaves.map(leaf => leaf.view?.canvas).filter(Boolean));
    for (const [canvas, record] of canvases) {
      if (!present.has(canvas)) {
        record.cleanups.forEach(cleanup => cleanup());
        plugin.canvasSidebarOpenTabs?.delete(record.leaf);
        canvases.delete(canvas);
      }
    }
    for (const leaf of leaves) {
      const canvas = leaf.view?.canvas, el = leaf.view?.containerEl;
      if (!canvas || !el) continue;
      const existing = canvases.get(canvas);
      if (existing && existing.el === el) {
        existing.leaf = leaf;
        if (existing.path !== pathFor(leaf)) contentChanges.attach(existing, pathFor(leaf));
        continue;
      }
      existing?.cleanups.forEach(cleanup => cleanup());
      const record = { canvas, leaf, el, cleanups: [] };
      canvases.set(canvas, record);
      contentChanges.attach(record, pathFor(leaf));
      const hooked = wrap(record, 'updateSelection', selectedLeaf => queueSelection(selectedLeaf));
      const content = changedLeaf => {
        const path = pathFor(changedLeaf);
        if (record.path !== path) contentChanges.attach(record, path);
        contentChanges.compareLive(record,
          () => !disposed && canvases.get(canvas) === record && pathFor(record.leaf) === path,
          () => relevant(record.leaf));
        queueSelection(changedLeaf);
      };
      const savesHooked = wrap(record, 'requestSave', content);
      const importsHooked = wrap(record, 'importData', content);
      const doc = el.ownerDocument || document;
      const listen = (target, name, callback) => {
        target.addEventListener(name, callback, true);
        record.cleanups.push(() => target.removeEventListener(name, callback, true));
      };
      // Preserve the explicit same-node click behavior even when selection did not change.
      listen(doc, 'click', event => {
        const target = event.target?.closest ? event.target : event.target?.parentElement;
        if (el.contains(target) && target?.closest('.canvas-node')) queueSelection(record.leaf, true);
      });
      if (!hooked) {
        const interaction = event => {
          if (el.contains(event.target)) queueSelection(record.leaf);
        };
        listen(doc, 'pointerup', interaction);
        listen(doc, 'keyup', interaction);
        const Observer = doc.defaultView?.MutationObserver;
        if (Observer) {
          const observer = new Observer(records => {
            if (records.some(change => {
              const target = change.target;
              return target.matches?.('.canvas-node, .canvas-edge')
                && (target.classList?.contains('is-selected') || /\bis-selected\b/.test(change.oldValue || ''));
            })) queueSelection(record.leaf);
          });
          observer.observe(el, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
          record.cleanups.push(() => observer.disconnect());
        }
      }
      if (!savesHooked || !importsHooked) {
        listen(doc, 'input', event => { if (el.contains(event.target)) content(record.leaf); });
      }
    }
  };
  const navigation = () => {
    if (disposed || plugin._tagStudioUnloading) return;
    contentChanges.navigate();
    reconcile();
    const leaf = plugin.app.workspace.activeLeaf;
    syncCanvasOpenToSidebar(plugin, leaf);
    queueSelection(leaf);
    plugin.refreshSidebarViews(false, 'context');
    for (const [view, state] of updates.views) updates.checkVisibility(view, state);
  };
  for (const event of ['layout-change', 'active-leaf-change', 'file-open']) {
    plugin.registerEvent(plugin.app.workspace.on(event, navigation));
  }
  plugin.app.workspace.onLayoutReady(navigation);
  const dispose = () => {
    disposed = true;
    contentChanges.dispose();
    for (const record of canvases.values()) record.cleanups.forEach(cleanup => cleanup());
    canvases.clear();
    if (plugin.canvasSidebarMonitor === monitor) plugin.canvasSidebarMonitor = null;
  };
  const monitor = { reconcile, dispose,
    compareSaved: (file, isRelevant, invalidate) => contentChanges.compareSaved(file, isRelevant, invalidate) };
  plugin.canvasSidebarMonitor = monitor;
  plugin.register(dispose);
  return monitor;
}

module.exports = { observeCanvasSidebars };
