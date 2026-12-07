const { renderCanvasTagStatus, clearCanvasTagStatus } = require('../ui/canvas-tag-status.js');
const { buildCanvasTagStatusIndex } = require('../domain/canvas-tag-status.js');

class CanvasTagStatusController {
  constructor(plugin) {
    this.plugin = plugin;
    this.records = new Map();
    this.disposed = false;
    this.dataDirty = true;
  }

  reconcile(invalidate = true) {
    if (this.disposed || this.plugin._tagStudioUnloading) return;
    if (invalidate) this.dataDirty = true;
    const leaves = this.plugin.app.workspace.getLeavesOfType('canvas');
    const present = new Set();
    for (const leaf of leaves) {
      const canvas = leaf.view?.canvas, el = leaf.view?.containerEl;
      if (!canvas || !el) continue;
      present.add(canvas);
      let record = this.records.get(canvas);
      if (record && record.el !== el) { this.detach(record); record = null; }
      if (!record) {
        const win = el.ownerDocument.defaultView;
        record = { canvas, leaf, el, win, nodes: new Set(), states: new WeakMap(), frame: null };
        const observer = new win.MutationObserver(changes => {
          // Markdown, embeds, and our own icon children cannot change the set
          // of native card hosts. Only mounting/unmounting hosts needs a draw.
          if (changes.some(change => !change.target.closest?.('.canvas-node')
            && [...change.addedNodes, ...change.removedNodes].some(node =>
              node.matches?.('.canvas-node, .canvas') || node.querySelector?.('.canvas-node, .canvas')))) {
            this.schedule(record);
          }
        });
        observer.observe(el, { childList: true, subtree: true });
        record.observer = observer;
        record.zoomObserver = new win.MutationObserver(() => this.updateZoom(record));
        this.records.set(canvas, record);
      }
      record.leaf = leaf;
      this.updateZoom(record);
      this.schedule(record);
    }
    for (const [canvas, record] of this.records) {
      if (!present.has(canvas)) { this.detach(record); this.records.delete(canvas); }
    }
  }

  updateZoom(record) {
    let plane = record.plane;
    if (!plane || !record.el.contains(plane)) plane = record.el.querySelector('.canvas');
    if (!plane) return;
    if (record.plane !== plane) {
      record.zoomObserver.disconnect();
      record.zoomObserver.observe(plane, { attributes: true, attributeFilter: ['style'] });
      record.plane = plane;
      record.transform = undefined;
    }
    const transform = plane.style.transform;
    if (record.transform === transform) return;
    record.transform = transform;
    // Native Canvas uses translate(...) scale(...). Reading the inline scale
    // avoids a computed-style read and matrix allocation on every pan frame.
    const match = transform.match(/scale\(\s*([\d.eE+-]+)\s*\)/);
    let scale;
    if (match) scale = Math.abs(Number(match[1]));
    else {
      const matrix = new record.win.DOMMatrixReadOnly(!transform || transform === 'none' ? undefined : transform);
      scale = Math.hypot(matrix.a, matrix.b);
    }
    if (!Number.isFinite(scale) || scale <= 0) return;
    const inverse = String(1 / scale);
    if (record.el.style.getPropertyValue('--tagstudio-canvas-inverse-zoom') !== inverse) {
      record.el.style.setProperty('--tagstudio-canvas-inverse-zoom', inverse);
    }
  }

  schedule(record) {
    if (this.disposed || record.frame !== null) return;
    record.frame = record.win.requestAnimationFrame(() => {
      record.frame = null;
      if (!this.disposed && !this.plugin._tagStudioUnloading) this.draw(record);
    });
  }

  draw(record) {
    this.updateZoom(record);
    const path = record.leaf.view.file?.path || record.leaf.view.getFile?.()?.path;
    const hosts = new Set();
    const nodes = [...(record.canvas.nodes?.values() || [])]
      .filter(node => node.nodeEl?.isConnected && record.el.contains(node.nodeEl));
    if (path && this.plugin.db?.enabled) {
      const data = this.plugin.db.data;
      if (this.dataDirty || this.projection !== data) {
        this.statusFor = buildCanvasTagStatusIndex(data || {});
        this.projection = data;
        this.dataDirty = false;
      }
      for (const node of nodes) {
        const host = node.nodeEl;
        try {
          const status = this.statusFor(path, node.id);
          if (record.states.get(host) !== status) {
            renderCanvasTagStatus(host, status > 0, status === 2);
            record.states.set(host, status);
          }
          hosts.add(host);
        } catch (error) {
          // An unavailable tag read must not be displayed as "untagged".
          console.error('Canvas Tag Studio could not read canvas tag status:', error);
        }
      }
    }
    for (const host of record.nodes) {
      if (!hosts.has(host)) { clearCanvasTagStatus(host); record.states.delete(host); }
    }
    record.nodes = hosts;
  }

  detach(record) {
    record.observer.disconnect();
    record.zoomObserver.disconnect();
    if (record.frame !== null) record.win.cancelAnimationFrame(record.frame);
    for (const host of record.nodes) clearCanvasTagStatus(host);
    record.nodes.clear();
    record.el.style.removeProperty('--tagstudio-canvas-inverse-zoom');
  }

  dispose() {
    this.disposed = true;
    for (const record of this.records.values()) this.detach(record);
    this.records.clear();
    this.statusFor = this.projection = null;
    if (this.plugin.canvasTagStatus === this) this.plugin.canvasTagStatus = null;
  }
}

function registerCanvasTagStatus(plugin) {
  const controller = plugin.canvasTagStatus = new CanvasTagStatusController(plugin);
  const refresh = () => controller.reconcile(false);
  for (const event of ['layout-change', 'active-leaf-change', 'file-open']) {
    plugin.registerEvent(plugin.app.workspace.on(event, refresh));
  }
  plugin.registerEvent(plugin.app.vault.on('modify', file => {
    if (file.extension === 'canvas') refresh();
  }));
  plugin.register(() => controller.dispose());
  plugin.app.workspace.onLayoutReady(refresh);
  return controller;
}

module.exports = { CanvasTagStatusController, registerCanvasTagStatus };
