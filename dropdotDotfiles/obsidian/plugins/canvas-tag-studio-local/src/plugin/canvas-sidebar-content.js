const { canvasSemanticFingerprint } = require('../domain/canvas-semantic-fingerprint.js');

/** Shared baseline for live Canvas notifications and subsequent disk saves. */
class CanvasSidebarContent {
  constructor(plugin, updates) {
    this.plugin = plugin;
    this.updates = updates;
    this.paths = new Map();
    this.epoch = 0;
    this.disposed = false;
  }

  state(path) {
    if (!this.paths.has(path)) this.paths.set(path, { fingerprint: null, revision: 0, read: 0 });
    return this.paths.get(path);
  }

  fingerprint(canvas) {
    try { return canvasSemanticFingerprint(canvas.getData()); }
    catch (_) { return null; }
  }

  attach(record, path) {
    record.path = path;
    record.fingerprint = this.fingerprint(record.canvas);
    const state = this.state(path);
    state.fingerprint = record.fingerprint;
    state.revision++;
  }

  compareLive(record, isCurrent, isRelevant) {
    const state = this.state(record.path);
    // A pending live edit makes any earlier asynchronous disk read obsolete.
    state.revision++;
    this.updates.queueContent(record, () => {
      if (this.disposed || !isCurrent()) return;
      const fingerprint = this.fingerprint(record.canvas);
      const changed = fingerprint === null || record.fingerprint === null || state.fingerprint === null
        || fingerprint !== record.fingerprint && fingerprint !== state.fingerprint;
      record.fingerprint = fingerprint;
      state.fingerprint = fingerprint;
      if (changed && isRelevant()) this.plugin.refreshSidebarViews(false, 'data');
    });
  }

  compareSaved(file, isRelevant, invalidate) {
    const path = file.path, state = this.state(path);
    const read = ++state.read, epoch = this.epoch;
    // Seed unopened Canvas baselines from an already resolved sidebar context.
    if (state.fingerprint === null) {
      const context = this.plugin.getSidebarRefreshViews().find(view => view.lastContext?.file?.path === path)?.lastContext;
      state.fingerprint = canvasSemanticFingerprint(context?.data);
    }
    this.updates.queueContent(state, () => {
      if (this.disposed || epoch !== this.epoch || !isRelevant()) return;
      const revision = state.revision;
      const current = () => !this.disposed && !this.plugin._tagStudioUnloading && epoch === this.epoch
        && read === state.read && revision === state.revision && isRelevant();
      const apply = fingerprint => {
        if (!current()) return;
        const changed = fingerprint === null || state.fingerprint === null || fingerprint !== state.fingerprint;
        state.fingerprint = fingerprint;
        if (changed) invalidate();
      };
      Promise.resolve().then(() => this.plugin.app.vault.cachedRead(file))
        .then(contents => {
          let fingerprint = null;
          try { fingerprint = canvasSemanticFingerprint(JSON.parse(contents)); } catch (_) {}
          apply(fingerprint);
        }, () => apply(null));
    });
  }

  navigate() { this.epoch++; }
  dispose() { this.disposed = true; this.epoch++; this.paths.clear(); }
}

module.exports = { CanvasSidebarContent };
