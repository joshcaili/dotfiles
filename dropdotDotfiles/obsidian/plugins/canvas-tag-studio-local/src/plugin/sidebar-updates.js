/** Event-driven sidebar invalidation. No timers run while the workspace is idle. */
class SidebarUpdates {
  constructor(plugin) {
    this.plugin = plugin;
    this.views = new Map();
    this.frame = null;
    this.disposed = false;
    this.contentTasks = new Map();
    this.contextTask = null;
    this.contextForce = false;
  }

  windowFor(view) {
    return view?.containerEl?.ownerDocument?.defaultView || globalThis;
  }

  observe(view) {
    if (view._sidebarClosed) return;
    if (this.disposed || this.views.has(view)) return this.views.get(view);
    const state = { dirty: true, force: false, intersecting: null, visible: null, cleanups: [] };
    this.views.set(view, state);
    const el = view.containerEl, win = this.windowFor(view);
    const check = () => this.checkVisibility(view, state);
    if (win.IntersectionObserver && el) {
      const observer = new win.IntersectionObserver(entries => {
        state.intersecting = entries[0]?.isIntersecting ?? false;
        check();
      });
      observer.observe(el);
      state.cleanups.push(() => observer.disconnect());
    }
    if (win.ResizeObserver && el) {
      const observer = new win.ResizeObserver(check);
      observer.observe(el);
      state.cleanups.push(() => observer.disconnect());
    }
    if (el?.addEventListener) {
      const focusout = () => { if (state.dirty) this.schedule(); };
      el.addEventListener('focusout', focusout);
      state.cleanups.push(() => el.removeEventListener('focusout', focusout));
    }
    check();
    return state;
  }

  isVisible(view, state = this.views.get(view)) {
    const el = view.containerEl;
    if (!el || el.isConnected === false || state?.intersecting === false) return false;
    if (el.closest?.('.is-sidedock-collapsed')) return false;
    if (typeof el.isShown === 'function' && !el.isShown()) return false;
    return typeof el.getClientRects !== 'function' || el.getClientRects().length > 0;
  }

  setGraphVisibility(view, visible) {
    for (const host of [view._hierarchyWidgetHost, view._houseHierarchyWidgetHost]) {
      host?.renderer?.setSuspended?.(!visible);
    }
  }

  checkVisibility(view, state = this.views.get(view)) {
    if (!state || this.disposed) return;
    const visible = this.isVisible(view, state);
    const changed = state.visible !== visible;
    state.visible = visible;
    this.setGraphVisibility(view, visible);
    if (changed && visible && state.dirty) this.schedule();
  }

  request(force = false, reason = 'data') {
    if (this.disposed || this.plugin._tagStudioUnloading) return;
    for (const view of this.plugin.getSidebarRefreshViews()) {
      const state = this.observe(view);
      if (!state) continue;
      state.dirty = true;
      state.force ||= force;
      view._sidebarReadGeneration = (view._sidebarReadGeneration || 0) + 1;
      view.resolvingAsyncCanvasPath = null;
      if (reason === 'data') view._sidebarDataRevision = (view._sidebarDataRevision || 0) + 1;
    }
    this.schedule();
  }

  queueContent(key, task) {
    if (this.disposed || this.plugin._tagStudioUnloading) return;
    this.contentTasks.set(key, task);
    this.schedule();
  }

  queueContext(task, force = false) {
    if (this.disposed) return;
    this.contextTask = task;
    this.contextForce ||= force;
    this.schedule();
  }

  schedule() {
    if (this.disposed || this.flushing || this.frame !== null) return;
    const win = this.windowFor(this.views.keys().next().value);
    this.frameWindow = win;
    this.frame = win.requestAnimationFrame(() => {
      this.frame = null;
      if (this.disposed || this.plugin._tagStudioUnloading) return;
      // Selection settles before rendering; requests raised by this task belong
      // to the same flush rather than scheduling another frame.
      this.flushing = true;
      try {
        const contentTasks = [...this.contentTasks.values()];
        this.contentTasks.clear();
        for (const compare of contentTasks) compare();
        const task = this.contextTask, force = this.contextForce;
        this.contextTask = null;
        this.contextForce = false;
        task?.(force);
        for (const [view, state] of this.views) {
          this.checkVisibility(view, state);
          if (!state.dirty || !state.visible) continue;
          if (view.shouldSkipAutoRefresh?.()) continue;
          const forceRender = state.force;
          view.renderFromPluginState(forceRender);
          this.setGraphVisibility(view, this.isVisible(view, state));
        }
      } finally {
        this.flushing = false;
        if (this.contentTasks.size || this.contextTask || [...this.views].some(([view, state]) =>
          state.dirty && this.isVisible(view, state) && !view.shouldSkipAutoRefresh?.())) this.schedule();
      }
    });
  }

  beginRender(view, force = false) {
    if (this.disposed || this.plugin._tagStudioUnloading || view._sidebarClosed) return false;
    const state = this.observe(view);
    if (!this.isVisible(view, state) || view.shouldSkipAutoRefresh?.()) {
      state.dirty = true;
      state.force ||= force;
      this.setGraphVisibility(view, this.isVisible(view, state));
      return false;
    }
    view._sidebarForceRender = state.force || force;
    state.dirty = false;
    state.force = false;
    return true;
  }

  forget(view) {
    const state = this.views.get(view);
    state?.cleanups.forEach(cleanup => cleanup());
    this.views.delete(view);
  }

  dispose() {
    this.disposed = true;
    if (this.frame !== null) this.frameWindow.cancelAnimationFrame(this.frame);
    this.frame = null;
    this.contentTasks.clear();
    this.contextTask = null;
    for (const view of this.views.keys()) this.forget(view);
  }
}

function getSidebarUpdates(plugin) {
  if (!plugin.sidebarUpdates) {
    plugin.sidebarUpdates = new SidebarUpdates(plugin);
    plugin.register(() => plugin.sidebarUpdates.dispose());
  }
  return plugin.sidebarUpdates;
}

module.exports = { SidebarUpdates, getSidebarUpdates };
