const { META_KEY, nodeDates, withNodeDates, newCardDates, normalizeModifiedDate, modifiedDateTimestamp, sortedModifiedDates } = require("../domain/canvas-node-dates.js");
const { createCanvasForkControl } = require("../ui/canvas-fork-card.js");

function parseTimestamp(date) {
  const normalized = normalizeModifiedDate(date);
  const value = normalized === null ? NaN : modifiedDateTimestamp(normalized);
  if (!Number.isFinite(value) || value < 0) throw new Error("Enter a valid date or date and time on or after 1970-01-01.");
  return value;
}

class CanvasNodeDates {
  constructor(plugin, enabled, now = Date.now) {
    this.plugin = plugin;
    this.enabled = enabled;
    this.now = now;
    this.records = new Map();
    this.opened = new Map();
    this.moves = new Map();
    this.pending = new Map();
    this.writes = new Map();
    this.listeners = new Set();
    this.openHooks = { cleanups: [] };
    this.leafHooks = new Map();
    this.openHooksInstalled = false;
    this.openSource = null;
    this.disposed = false;
  }

  key(path, id) { return JSON.stringify([path, String(id)]); }
  path(canvas) { return canvas.view?.file?.path || canvas.view?.getFile?.()?.path || ""; }
  liveCanvases(path) {
    return this.plugin.app.workspace.getLeavesOfType("canvas")
      .map(leaf => leaf.view?.canvas).filter(canvas => canvas && this.path(canvas) === path);
  }
  canWrite(path) {
    return this.enabled && !this.disposed && !this.liveCanvases(path).some(canvas => canvas.readonly);
  }

  moveHistoryCards(keys) {
    const cards = [];
    for (const key of keys) {
      const [path, id] = JSON.parse(key);
      for (const record of this.records.values()) {
        if (record.path === path) cards.push({ canvas: record.canvas, id });
      }
    }
    return cards;
  }

  rememberOpened(path, id, value) {
    const key = this.key(path, id);
    const keys = this.moves.get(key) || new Set([key]);
    for (const member of keys) this.opened.set(member, Math.max(value, this.opened.get(member) || 0));
    for (const card of this.moveHistoryCards(keys)) this.updateHistory(card.canvas, card.id, value);
  }

  linkMove(source, destination, sourceId, destinationId = sourceId) {
    const from = this.key(source, sourceId), to = this.key(destination, destinationId);
    const keys = new Set([...(this.moves.get(from) || [from]), ...(this.moves.get(to) || [to])]);
    for (const key of keys) this.moves.set(key, keys);
    const values = [...keys].map(key => this.opened.get(key)).filter(value => value != null);
    if (values.length) this.rememberOpened(destination, destinationId, Math.max(...values));
  }

  retainOpened(path, data) {
    const nodes = (data.nodes || []).map(node => {
      const key = this.key(path, node.id);
      const previous = this.opened.get(key);
      const value = nodeDates(node).lastOpenedAt;
      if (value != null && (previous == null || value > previous)) this.rememberOpened(path, node.id, value);
      const latest = this.opened.get(key);
      return latest == null || latest === value ? node : withNodeDates(node, { lastOpenedAt: latest });
    });
    return { ...data, nodes };
  }

  // Keep native history identities, which the clipboard journal uses, while
  // access timestamps flow through every snapshot without a new undo step.
  updateHistory(canvas, id, openedAt, replace = false) {
    for (const state of canvas.history?.data || []) {
      state.nodes = state.nodes?.map(node => String(node.id) === String(id)
        ? withNodeDates(node, { lastOpenedAt: replace ? openedAt : Math.max(openedAt, nodeDates(node).lastOpenedAt || 0) }) : node);
    }
  }

  notify(path, id, node) {
    for (const listener of this.listeners) listener(path, String(id), node);
  }

  update(path, id, change, automatic = false, field = automatic ? "lastOpenedAt" : "modifiedDates", origin = null) {
    return this.updateNodes(path, [String(id)], change, field, automatic, origin).then(([node]) => node);
  }

  updateNodes(path, ids, change, field, automatic = false, origin = null) {
    const prior = this.writes.get(path) || Promise.resolve();
    const next = prior.catch(() => {}).then(() => this.applyUpdate(path, ids, change, field, automatic, origin));
    this.writes.set(path, next);
    const cleanup = () => { if (this.writes.get(path) === next) this.writes.delete(path); };
    next.then(cleanup, cleanup);
    return next;
  }

  async applyUpdate(path, ids, change, field, automatic, origin) {
    if (!this.canWrite(path)) throw new Error("Card dates are read-only here.");
    const missingCardMessage = ids.length === 1 ? "This card no longer exists." : "Some selected cards no longer exist in this canvas.";
    const canvases = this.liveCanvases(path);
    // Access-time edits update one card, including its history and move links.
    const [id] = ids;
    const correction = field === "lastOpenedAt" && !automatic;
    const key = this.key(path, id);
    const keys = this.moves.get(key) || new Set([key]);
    const linkedCards = correction ? this.moveHistoryCards(keys) : [];
    const targets = new Map(canvases.map(canvas => [canvas, new Map(ids.map(id => [id, id]))]));
    for (const card of linkedCards) {
      if (!targets.has(card.canvas)) targets.set(card.canvas, new Map());
      const cardIds = targets.get(card.canvas);
      if (!cardIds.has(card.id)) cardIds.set(card.id, id);
    }
    for (const [canvas, cardIds] of targets) {
      if (canvas.readonly && [...cardIds.keys()].some(cardId => canvas.nodes?.has(cardId))) {
        throw new Error("Card dates are read-only here.");
      }
    }
    const correctOpened = value => {
      for (const member of keys) this.opened.set(member, value);
      for (const card of linkedCards) this.updateHistory(card.canvas, card.id, value, true);
    };
    if (targets.size) {
      const preferred = automatic && (origin ?? this.plugin.app.workspace.activeLeaf?.view?.canvas);
      const hasCards = canvas => ids.every(id => canvas.nodes?.has(id));
      const source = canvases.includes(preferred) && hasCards(preferred) ? preferred : canvases.find(hasCards);
      if (!source) throw new Error(missingCardMessage);
      const results = ids.map(id => {
        const before = source.nodes.get(id).getData();
        const updated = change(before);
        return { id, updated, changed: updated !== before };
      });
      const updates = results.map(({ updated }) => updated);
      const changes = results.filter(({ changed }) => changed);
      if (!changes.length) return updates;
      const updatesById = new Map(changes.map(({ id, updated }) => [id, updated]));
      const snapshots = [];
      const changedCanvases = new Set();
      const cached = correction ? new Map([...keys].map(member => [member, this.opened.get(member)])) : null;
      const histories = [...new Set(linkedCards.map(card => card.canvas))]
        .flatMap(canvas => (canvas.history?.data || []).map(state => [state, state.nodes]));
      try {
        if (correction) correctOpened(nodeDates(updates[0]).lastOpenedAt);
        for (const [canvas, cardIds] of targets) {
          // Updating another tab can schedule a save with its stale layout.
          if (automatic && canvas !== source) continue;
          for (const [id, originalId] of cardIds) {
            const updated = updatesById.get(originalId);
            if (!updated) continue;
            const target = canvas.nodes?.get(id);
            if (!target) continue;
            const before = target.getData();
            snapshots.push({ canvas, id, target, before });
            changedCanvases.add(canvas);
            target.setData(withNodeDates(before, { [field]: updated[META_KEY][field] }));
          }
          if (!changedCanvases.has(canvas)) continue;
          canvas.data = canvas.getData();
          // Access time saves bypass requestSave's history scheduling.
          if (automatic) canvas.view.requestSave();
        }
        if (!automatic) await source.view.save();
      } catch (error) {
        if (cached) for (const [member, value] of cached) {
          if (value === undefined) this.opened.delete(member); else this.opened.set(member, value);
        }
        for (const [state, nodes] of histories) state.nodes = nodes;
        for (const { canvas, id, target, before } of snapshots) {
          if (canvas.nodes.get(id) !== target) continue;
          // Restore just our metadata so any edit made during save survives.
          const data = withNodeDates(target.getData(), {});
          if (Object.hasOwn(before[META_KEY] || {}, field)) data[META_KEY][field] = before[META_KEY][field];
          else delete data[META_KEY][field];
          if (!Object.keys(data[META_KEY]).length && !Object.hasOwn(before, META_KEY)) delete data[META_KEY];
          target.setData(data);
        }
        for (const canvas of changedCanvases) canvas.data = canvas.getData();
        throw error;
      }
      if (automatic) for (const canvas of canvases) this.updateHistory(canvas, id, nodeDates(updates[0]).lastOpenedAt);
      else for (const canvas of changedCanvases) {
        canvas.requestSave();
        const record = this.records.get(canvas);
        if (field === "createdAt" && record) this.syncForkControl(record);
      }
      for (const { id, updated } of changes) this.notify(path, id, updated);
      return updates;
    }
    const vault = this.plugin.app.vault;
    const file = vault.getAbstractFileByPath(path);
    if (!file || file.extension !== "canvas") throw new Error("Canvas not found in the vault.");
    let updates;
    await vault.process(file, raw => {
      if (!this.canWrite(path) || this.liveCanvases(path).length) throw new Error("The canvas opened while the date was saving. Try again.");
      const data = JSON.parse(raw);
      const indices = new Map((data.nodes || []).map((node, index) => [String(node.id), index]));
      updates = ids.map(id => {
        const index = indices.get(id);
        if (index == null) throw new Error(missingCardMessage);
        const updated = change(data.nodes[index]);
        data.nodes[index] = updated;
        return updated;
      });
      return JSON.stringify(data, null, 2);
    });
    if (correction) correctOpened(nodeDates(updates[0]).lastOpenedAt);
    for (const view of this.plugin.getSidebarRefreshViews?.() || []) {
      if (view.lastContext?.file?.path === path) view.lastContext = null;
    }
    for (const [index, id] of ids.entries()) this.notify(path, id, updates[index]);
    return updates;
  }

  async recordDate(path, ids, field, date) {
    if (field === "modifiedDates") return this.changeModifiedDates(path, ids, date);
    if (field !== "createdAt") throw new Error("Unknown date field.");
    const value = parseTimestamp(date);
    return this.updateNodes(path, ids, node => nodeDates(node).createdAt === value ? node
      : withNodeDates(node, { createdAt: value }), field);
  }

  async changeModifiedDate(path, id, date, remove = false) {
    const [node] = await this.changeModifiedDates(path, [String(id)], date, remove);
    return node;
  }

  async changeModifiedDates(path, ids, date, remove = false) {
    const value = normalizeModifiedDate(date);
    if (value === null) throw new Error("Enter a valid date or date and time, such as 2026-11-10_00-59-38, 11/10/2026, 25/12/2026, or 2026-11-10T14:30:00-05:00. Ambiguous dates use month/day/year.");
    return this.updateNodes(path, ids, node => {
      const values = new Set(nodeDates(node).modifiedDates);
      if (remove) values.delete(value);
      else {
        if (values.has(value)) return node;
        values.add(value);
      }
      return withNodeDates(node, { modifiedDates: sortedModifiedDates([...values]) });
    }, "modifiedDates");
  }

  async replaceModifiedDate(path, id, original, date) {
    const value = normalizeModifiedDate(date);
    if (value === null) throw new Error("Enter a valid date or date and time.");
    return this.update(path, id, node => {
      const values = new Set(nodeDates(node).modifiedDates);
      if (!values.has(original)) {
        const failure = new Error("This date changed in another view. Save your draft as a new date instead.");
        failure.code = "DATE_CONFLICT";
        throw failure;
      }
      if (value === original) return node;
      values.delete(original);
      values.add(value);
      return withNodeDates(node, { modifiedDates: sortedModifiedDates([...values]) });
    });
  }

  async setTimestamp(path, id, field, original, date) {
    if (field !== "createdAt" && field !== "lastOpenedAt") throw new Error("Unknown date field.");
    const value = parseTimestamp(date);
    return this.update(path, id, node => {
      if (nodeDates(node)[field] !== original) {
        const failure = new Error("This date changed in another view. You can replace its latest value with your draft.");
        failure.code = "DATE_CONFLICT";
        failure.latestValue = nodeDates(node)[field];
        throw failure;
      }
      return value === original ? node : withNodeDates(node, { [field]: value });
    }, false, field);
  }

  markOpened(path, id, origin = null) {
    if (!path?.endsWith(".canvas") || id == null || !this.canWrite(path)) return Promise.resolve();
    const key = this.key(path, id);
    if (this.pending.has(key)) return this.pending.get(key);
    const openedAt = this.now();
    const pending = Promise.resolve().then(() => this.update(path, id, node => {
      const value = Math.max(openedAt, nodeDates(node).lastOpenedAt || 0, this.opened.get(key) || 0);
      return withNodeDates(node, { lastOpenedAt: value });
    }, true, "lastOpenedAt", origin)).then(node => {
      this.rememberOpened(path, id, nodeDates(node).lastOpenedAt);
      return node;
    }).catch(error => {
      console.error("Canvas Tag Studio could not record the card's last opened date", error);
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, pending);
    return pending;
  }

  bind(record, target, name, factory) {
    const original = target[name];
    if (typeof original !== "function") return;
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    let underlying = original, implementation = factory(original);
    const service = this;
    const wrapper = function(...args) {
      // Canvas Emacs can replace an inherited editing method after this
      // instance was observed. Follow the current prototype in that case.
      const inherited = !descriptor && Object.getPrototypeOf(target)?.[name];
      const current = typeof inherited === "function" ? inherited : original;
      if (underlying !== current) { underlying = current; implementation = factory(current); }
      return (service.disposed || record.closed ? current : implementation).apply(this, args);
    };
    target[name] = wrapper;
    record.cleanups.push(() => {
      if (target[name] !== wrapper) return;
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else delete target[name];
    });
  }

  installNode(record, node) {
    if (record.nodes.has(node)) return;
    const { width, height } = node.getData();
    const hooks = { cleanups: [], closed: false, width, height };
    record.nodes.set(node, hooks);
    const service = this, canvas = record.canvas;
    this.bind(hooks, node, "startEditing", original => function(...args) {
      const result = original.apply(this, args);
      const recordOpen = value => {
        const data = this.getData();
        const existing = data.type !== "file" || service.plugin.app.vault.getAbstractFileByPath(data.file);
        if (value !== false && existing && !record.importing && !canvas.readonly && canvas.nodes.get(String(this.id)) === this) {
          void service.markOpened(service.path(canvas), this.id, canvas);
        }
        return value;
      };
      if (result?.then) return result.then(recordOpen);
      recordOpen(result);
      return result;
    });
    // Existing label handlers may already be bound to the node. Capture on
    // the node element as well as wrapping methods for future native renders.
    const labelOpen = event => {
      const label = event.target?.closest?.(".canvas-node-label");
      const data = node.getData();
      if (!label || !node.nodeEl.contains(label)) return;
      if (event.type !== "dblclick" && !event.metaKey && !event.ctrlKey) return;
      const previous = service.openSource;
      const source = { path: service.path(canvas), id: node.id, file: data.file, url: data.url, canvas };
      service.openSource = source;
      queueMicrotask(() => { if (service.openSource === source) service.openSource = previous; });
    };
    if (node.nodeEl) {
      for (const event of ["click", "dblclick"]) {
        node.nodeEl.addEventListener(event, labelOpen, true);
        hooks.cleanups.push(() => node.nodeEl.removeEventListener(event, labelOpen, true));
      }
    }
    this.bind(hooks, node, "showMenu", original => function(menu, ...args) {
      const source = { path: service.path(canvas), id: this.id, file: this.getData().file, canvas };
      const addItem = menu.addItem;
      menu.addItem = function(build) {
        return addItem.call(this, item => {
          const onClick = item.onClick;
          item.onClick = function(callback) {
            return onClick.call(this, function(...values) {
              const previous = service.openSource;
              service.openSource = source;
              try { return callback.apply(this, values); }
              finally { service.openSource = previous; }
            });
          };
          try { return build(item); }
          finally { item.onClick = onClick; }
        });
      };
      try { return original.call(this, menu, ...args); }
      finally { menu.addItem = addItem; }
    });
    this.bind(hooks, node, "destroy", original => function(...args) {
      try { return original.apply(this, args); }
      finally {
        hooks.closed = true;
        hooks.cleanups.reverse().forEach(cleanup => cleanup());
        record.nodes.delete(node);
        record.resized.delete(node);
      }
    });
  }

  forkSource(record) {
    const { canvas } = record;
    if (this.disposed || this.disposingEditor || this.plugin._tagStudioUnloading || record.closed || record.importing
      || !record.path || record.path !== this.path(canvas) || canvas.readonly || canvas.selection?.size !== 1) return null;
    const source = canvas.selection.values().next().value;
    if (!source || canvas.nodes?.get(source.id) !== source) return null;
    const data = source.getData();
    const { x, y, width } = data;
    const { createdAt } = nodeDates(data);
    if (createdAt === null || ![x, y, width].every(Number.isFinite)) return null;
    return { createdAt, pos: { x: x + width + 48, y } };
  }

  forkSelectedCard(record) {
    const source = this.forkSource(record);
    if (!source) return;
    const { canvas } = record;
    canvas.requestPushHistory?.run?.();
    // Put the inherited timestamp into the first save and history snapshot.
    const card = canvas.createTextNode({ pos: source.pos, save: false, focus: false });
    card.setData(withNodeDates(card.getData(), { createdAt: source.createdAt }));
    canvas.requestSave();
    canvas.requestPushHistory?.run?.();
    canvas.selectOnly(card);
    canvas.wrapperEl?.focus({ preventScroll: true });
  }

  syncForkControl(record) {
    const { canvas } = record;
    const toolbar = canvas.canvasControlsEl || canvas.wrapperEl?.querySelector(".canvas-controls");
    if (this.disposingEditor || this.plugin._tagStudioUnloading || !toolbar || typeof canvas.createTextNode !== "function"
      || typeof canvas.requestSave !== "function" || typeof canvas.selectOnly !== "function") return;
    if (!record.forkControl) {
      const control = record.forkControl = createCanvasForkControl(toolbar.ownerDocument, () => {
        try { this.forkSelectedCard(record); }
        catch (error) {
          console.error("Canvas Tag Studio could not fork the card:", error);
          const { Notice } = require("obsidian");
          new Notice("Could not fork the Canvas card.");
        }
      });
      record.cleanups.push(() => control.dispose());
    }
    const control = record.forkControl;
    if (control.element.parentElement !== toolbar) toolbar.appendChild(control.element);
    control.setEnabled(this.forkSource(record) !== null);
  }

  attach(canvas) {
    const service = this;
    const record = { canvas, path: this.path(canvas), cleanups: [], nodes: new Map(), resized: new Set(), importing: 0, closed: false };
    record.cleanups.push(() => {
      for (const hooks of record.nodes.values()) {
        hooks.closed = true;
        hooks.cleanups.reverse().forEach(cleanup => cleanup());
      }
      record.nodes.clear();
      record.resized.clear();
    });
    this.records.set(canvas, record);
    this.retainOpened(record.path, canvas.getData());
    for (const node of canvas.nodes?.values() || []) this.installNode(record, node);
    for (const name of ["updateSelection", "setReadonly"]) {
      this.bind(record, canvas, name, original => function(...args) {
        const result = original.apply(this, args);
        service.syncForkControl(record);
        return result;
      });
    }
    this.bind(record, canvas, "markMoved", original => function(node, ...args) {
      const result = original.call(this, node, ...args);
      const hooks = record.nodes.get(node);
      if (!hooks) return result;
      const { width, height } = node.getData();
      const resized = Number.isFinite(hooks.width) && Number.isFinite(hooks.height)
        && (width !== hooks.width || height !== hooks.height);
      hooks.width = width;
      hooks.height = height;
      if (resized && !record.importing && !this.readonly && this.nodes.get(String(node.id)) === node) {
        if (this.isDragging && typeof this.setDragging === "function") record.resized.add(node);
        else void service.markOpened(service.path(this), node.id, this);
      }
      return result;
    });
    this.bind(record, canvas, "setDragging", original => function(dragging, ...args) {
      const result = original.call(this, dragging, ...args);
      if (!dragging) {
        for (const node of record.resized) {
          if (!record.importing && !this.readonly && this.nodes.get(String(node.id)) === node) {
            void service.markOpened(service.path(this), node.id, this);
          }
        }
        record.resized.clear();
      }
      return result;
    });
    this.bind(record, canvas, "addNode", original => function(node, ...args) {
      if (!record.importing && !this.readonly) node.setData(newCardDates(node.getData(), service.now()));
      service.installNode(record, node);
      return original.call(this, node, ...args);
    });
    this.bind(record, canvas, "cloneData", original => function(...args) {
      const result = original.apply(this, args);
      if (result?.nodes) result.nodes = result.nodes.map(node => newCardDates(node, service.now()));
      return result;
    });
    this.bind(record, canvas, "importData", original => function(data, clear, ...args) {
      record.resized.clear();
      const path = service.path(this);
      const next = service.retainOpened(path, data);
      record.importing++;
      try { return original.call(this, next, clear, ...args); }
      finally {
        record.importing--;
        for (const node of this.nodes?.values() || []) service.installNode(record, node);
        service.syncForkControl(record);
      }
    });
    this.bind(record, canvas, "pushHistory", original => function(data, ...args) {
      return original.call(this, service.retainOpened(service.path(this), data), ...args);
    });
  }

  reconcile() {
    if (!this.enabled || this.disposed) return;
    if (this.openHooksInstalled) this.reconcileLeafHooks();
    const canvases = new Set(this.plugin.app.workspace.getLeavesOfType("canvas").map(leaf => leaf.view?.canvas).filter(Boolean));
    for (const [canvas, record] of this.records) {
      if (!canvases.has(canvas) || record.path !== this.path(canvas)) {
        record.closed = true;
        record.cleanups.reverse().forEach(cleanup => cleanup());
        this.records.delete(canvas);
      }
    }
    for (const canvas of canvases) {
      if (!this.records.has(canvas)) this.attach(canvas);
      this.syncForkControl(this.records.get(canvas));
    }
  }

  installLeafHook(leaf) {
    if (!leaf || this.disposed || this.leafHooks.has(leaf)) return leaf;
    const service = this, hooks = { cleanups: [], closed: false };
    this.leafHooks.set(leaf, hooks);
    this.bind(hooks, leaf, "openFile", original => function(file, ...args) {
      const source = service.openSource;
      const result = original.call(this, file, ...args);
      if (!source || file?.path !== source.file) return result;
      return Promise.resolve(result).then(value => {
        if (value !== false) void service.markOpened(source.path, source.id, source.canvas);
        return value;
      });
    });
    return leaf;
  }

  releaseHooks(hooks) {
    hooks.closed = true;
    hooks.cleanups.splice(0).reverse().forEach(cleanup => cleanup());
  }

  reconcileLeafHooks() {
    const workspace = this.plugin.app.workspace;
    if (typeof workspace.iterateAllLeaves !== "function") return;
    const present = new Set();
    workspace.iterateAllLeaves(leaf => { present.add(leaf); });
    for (const [leaf, hooks] of this.leafHooks) {
      if (present.has(leaf)) continue;
      this.releaseHooks(hooks);
      this.leafHooks.delete(leaf);
    }
    for (const leaf of present) this.installLeafHook(leaf);
  }

  installOpenHooks() {
    if (this.disposed || this.openHooksInstalled) return;
    this.openHooksInstalled = true;
    const service = this, workspace = this.plugin.app.workspace;
    this.bind(this.openHooks, workspace, "getLeaf", original => function(...args) {
      return service.installLeafHook(original.apply(this, args));
    });
    this.bind(this.openHooks, this.plugin.app, "openWithDefaultApp", original => function(path, ...args) {
      const source = service.openSource;
      const result = original.call(this, path, ...args);
      if (!source || path !== source.file) return result;
      return Promise.resolve(result).then(value => {
        if (value !== false) void service.markOpened(source.path, source.id, source.canvas);
        return value;
      });
    });
    const win = this.plugin.app.workspace.containerEl?.ownerDocument?.defaultView || globalThis.window;
    if (win) this.bind(this.openHooks, win, "open", original => function(url, ...args) {
      const source = service.openSource;
      const result = original.call(this, url, ...args);
      if (result && source?.url === url) void service.markOpened(source.path, source.id, source.canvas);
      return result;
    });
    this.reconcileLeafHooks();
  }

  dispose() {
    if (this.dateEditor) {
      if (!this.disposingEditor) {
        for (const record of this.records.values()) record.forkControl?.dispose();
        this.disposingEditor = this.dateEditor.finish().then(closed => {
          this.disposingEditor = null;
          if (closed) this.dispose();
          else {
            // A failed/invalid draft remains visible; finish cleanup after it saves.
            const editor = this.dateEditor;
            const onClose = editor.options.onClose;
            editor.options.onClose = () => { onClose?.(); this.dispose(); };
          }
        });
      }
      return this.disposingEditor;
    }
    if (this.disposed) return;
    this.disposed = true;
    for (const record of this.records.values()) record.cleanups.reverse().forEach(cleanup => cleanup());
    for (const hooks of this.leafHooks.values()) this.releaseHooks(hooks);
    this.leafHooks.clear();
    this.releaseHooks(this.openHooks);
    this.records.clear();
    this.listeners.clear();
    this.opened.clear();
    this.moves.clear();
  }
}

function registerCanvasNodeDates(plugin, enabled) {
  const service = plugin.canvasNodeDates = new CanvasNodeDates(plugin, enabled);
  if (enabled) service.installOpenHooks();
  for (const name of ["layout-change", "active-leaf-change", "file-open"]) {
    plugin.registerEvent(plugin.app.workspace.on(name, () => service.reconcile()));
  }
  plugin.app.workspace.onLayoutReady(() => service.reconcile());
  plugin.register(() => { service.dispose(); if (plugin.canvasNodeDates === service) plugin.canvasNodeDates = null; });
  return service;
}

module.exports = { CanvasNodeDates, registerCanvasNodeDates };
