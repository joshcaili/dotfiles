var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// ../../../../../../../private/tmp/canvas-jumplist-extraction/plugin/src/history.js
var require_history = __commonJS({
  "../../../../../../../private/tmp/canvas-jumplist-extraction/plugin/src/history.js"(exports2, module2) {
    var sameTarget = (a, b) => a && b && a.canvasPath === b.canvasPath && a.nodeId === b.nodeId;
    var within = (path, folder) => path === folder || path.startsWith(folder + "/");
    var CanvasJumpHistory2 = class {
      constructor(limit = 50) {
        this.limit = limit;
        this.entries = [];
        this.index = -1;
      }
      record(canvasPath, nodeId) {
        if (typeof canvasPath !== "string" || !canvasPath.endsWith(".canvas") || !nodeId) return false;
        const target = { canvasPath, nodeId: String(nodeId) };
        if (sameTarget(this.entries[this.index], target)) return false;
        this.entries.splice(this.index + 1);
        this.entries.push(target);
        if (this.entries.length > this.limit) this.entries.shift();
        this.index = this.entries.length - 1;
        return true;
      }
      rename(oldPath, newPath) {
        let changed = false;
        for (const entry of this.entries) if (within(entry.canvasPath, oldPath)) {
          entry.canvasPath = newPath + entry.canvasPath.slice(oldPath.length);
          changed = true;
        }
        return changed;
      }
      remove(path) {
        const current = this.entries[this.index];
        const before = this.entries.length;
        const preceding = this.entries.slice(0, this.index + 1).filter((entry) => !within(entry.canvasPath, path));
        this.entries = this.entries.filter((entry) => !within(entry.canvasPath, path));
        this.index = this.entries.includes(current) ? this.entries.indexOf(current) : preceding.length - 1;
        return before !== this.entries.length;
      }
    };
    module2.exports = { CanvasJumpHistory: CanvasJumpHistory2 };
  }
});

// ../../../../../../../private/tmp/canvas-jumplist-extraction/plugin/src/canvas.js
var require_canvas = __commonJS({
  "../../../../../../../private/tmp/canvas-jumplist-extraction/plugin/src/canvas.js"(exports2, module2) {
    var delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    var viewPath = (view) => view?.file?.path || view?.getFile?.()?.path || "";
    function selectedTarget2(workspace) {
      const view = workspace.activeLeaf?.view;
      const selection = [...view?.canvas?.selection || []];
      const canvasPath = viewPath(view);
      if (!canvasPath.endsWith(".canvas") || selection.length !== 1 || !selection[0]?.id) return null;
      return { canvasPath, nodeId: String(selection[0].id) };
    }
    async function readNode2(app, target) {
      const leaf = app.workspace.getLeavesOfType("canvas").find((leaf2) => viewPath(leaf2.view) === target.canvasPath);
      if (leaf?.view?.canvas) {
        const node = leaf.view.canvas.nodes?.get(target.nodeId);
        return node ? node.getData?.() || node : null;
      }
      const file = app.vault.getAbstractFileByPath(target.canvasPath);
      if (!file || file.extension !== "canvas") return null;
      const data = JSON.parse(await app.vault.cachedRead(file));
      return data.nodes?.find((node) => String(node.id) === target.nodeId) || null;
    }
    async function focusTarget2(app, target, isActive = () => true) {
      const workspace = app.workspace;
      let leaf = workspace.getLeavesOfType("canvas").find((leaf2) => viewPath(leaf2.view) === target.canvasPath);
      if (!leaf) {
        const file = app.vault.getAbstractFileByPath(target.canvasPath);
        if (!file || file.extension !== "canvas" || !isActive()) return false;
        leaf = workspace.getLeaf("tab");
        await leaf.openFile(file);
      }
      if (!isActive()) return false;
      workspace.revealLeaf(leaf);
      workspace.setActiveLeaf?.(leaf, { focus: true });
      for (let attempt = 0; attempt < 20; attempt++) {
        if (!isActive() || viewPath(leaf.view) !== target.canvasPath) return false;
        const canvas = leaf.view?.canvas, node = canvas?.nodes?.get(target.nodeId);
        if (node) {
          if (typeof canvas.deselectAll === "function") canvas.deselectAll();
          else canvas.selection?.clear();
          if (typeof canvas.selectOnly === "function") canvas.selectOnly(node);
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
    function observeSelections2(plugin) {
      const workspace = plugin.app.workspace, records = /* @__PURE__ */ new Map();
      let disposed = false, queued = null;
      const queue = () => {
        if (disposed || queued != null) return;
        queued = setTimeout(() => {
          queued = null;
          if (!disposed) plugin.observeSelection();
        }, 0);
      };
      const reconcile = () => {
        if (disposed) return;
        const leaves = workspace.getLeavesOfType("canvas");
        const present = new Set(leaves.map((leaf) => leaf.view?.canvas));
        for (const [canvas, cleanup] of records) if (!present.has(canvas)) {
          cleanup();
          records.delete(canvas);
        }
        for (const leaf of leaves) {
          const canvas = leaf.view?.canvas;
          if (!canvas || records.has(canvas)) continue;
          const cleanups = [], original = canvas.updateSelection;
          if (typeof original === "function") {
            const descriptor = Object.getOwnPropertyDescriptor(canvas, "updateSelection");
            const wrapper = function(...args) {
              const result = original.apply(this, args);
              if (!disposed && workspace.activeLeaf?.view?.canvas === canvas) queue();
              return result;
            };
            try {
              canvas.updateSelection = wrapper;
              if (canvas.updateSelection === wrapper) cleanups.push(() => {
                if (canvas.updateSelection !== wrapper) return;
                if (descriptor) Object.defineProperty(canvas, "updateSelection", descriptor);
                else delete canvas.updateSelection;
              });
            } catch (_) {
            }
          }
          const el = leaf.view.containerEl;
          const doc = el?.ownerDocument;
          const interaction = (event) => {
            if (el.contains(event.target)) queue();
          };
          for (const name of ["pointerup", "keyup"]) if (doc) {
            doc.addEventListener(name, interaction, true);
            cleanups.push(() => doc.removeEventListener(name, interaction, true));
          }
          const Observer = doc?.defaultView?.MutationObserver;
          if (Observer && el) {
            const observer = new Observer((changes) => {
              if (changes.some((change) => change.target.matches?.(".canvas-node") && (change.target.classList.contains("is-selected") || /\bis-selected\b/.test(change.oldValue || "")))) queue();
            });
            observer.observe(el, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
            cleanups.push(() => observer.disconnect());
          }
          records.set(canvas, () => cleanups.forEach((cleanup) => cleanup()));
        }
        queue();
      };
      for (const event of ["layout-change", "active-leaf-change", "file-open"]) {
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
    module2.exports = { viewPath, selectedTarget: selectedTarget2, readNode: readNode2, focusTarget: focusTarget2, observeSelections: observeSelections2 };
  }
});

// ../../../../../../../private/tmp/canvas-jumplist-extraction/plugin/src/main.js
var { Plugin, ItemView, Notice } = require("obsidian");
var { CanvasJumpHistory } = require_history();
var { selectedTarget, readNode, focusTarget, observeSelections } = require_canvas();
var VIEW_TYPE = "canvas-jumplist-view";
var CanvasJumplistView = class extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() {
    return VIEW_TYPE;
  }
  getDisplayText() {
    return "Canvas Jumplist";
  }
  getIcon() {
    return "history";
  }
  async onOpen() {
    await this.render();
  }
  onClose() {
    this.generation = (this.generation || 0) + 1;
  }
  async render() {
    const generation = this.generation = (this.generation || 0) + 1;
    const root = this.contentEl;
    root.empty();
    root.addClass("canvas-jumplist");
    root.createEl("h4", { text: "Canvas Jumplist" });
    const controls = root.createDiv({ cls: "canvas-jumplist-actions" });
    for (const [text, action] of [["Back", () => this.plugin.back()], ["Forward", () => this.plugin.forward()]]) {
      controls.createEl("button", { text }).addEventListener("click", action);
    }
    const { entries, index } = this.plugin.history;
    if (!entries.length) root.createDiv({ text: "Select a Canvas node to start its history.", cls: "canvas-jumplist-empty" });
    for (let i = entries.length - 1; i >= 0; i--) {
      const target = entries[i];
      const card = root.createDiv({ cls: "canvas-jumplist-item" + (i === index ? " is-current" : "") });
      const jump = card.createEl("button", { text: `[${i + 1}] ${target.canvasPath.split("/").pop()}` });
      jump.title = target.canvasPath;
      jump.addEventListener("click", () => this.plugin.goTo(i));
      let node;
      try {
        node = await readNode(this.app, target);
      } catch (_) {
        node = null;
      }
      if (generation !== this.generation) return;
      const title = node?.text || node?.label || node?.file || node?.url || (node ? node.type : "Node unavailable");
      card.createDiv({ text: String(title).slice(0, 100), cls: "canvas-jumplist-preview" });
      if (node?.file && /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(node.file)) {
        const file = this.app.vault.getAbstractFileByPath(node.file);
        if (file) card.createEl("img", { attr: { src: this.app.vault.getResourcePath(file), alt: title } });
      }
    }
  }
};
var CanvasJumplistPlugin = class extends Plugin {
  onload() {
    this.history = new CanvasJumpHistory(50);
    this.navigating = false;
    this.stopped = false;
    this.selectionSignature = "";
    this.registerView(VIEW_TYPE, (leaf) => new CanvasJumplistView(leaf, this));
    for (const [id, name, callback] of [
      ["jump-back", "Canvas Jump Back (Jumplist)", () => this.back()],
      ["jump-forward", "Canvas Jump Forward (Jumplist)", () => this.forward()],
      ["zoom-and-record", "Zoom to selection and record in jumplist", () => this.zoomAndRecord()],
      ["open-panel", "Open Canvas Jumplist", () => this.openPanel()]
    ]) this.addCommand({ id, name, callback });
    observeSelections(this);
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (this.history.rename(oldPath, file.path)) this.changed();
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (this.history.remove(file.path)) this.changed();
    }));
  }
  onunload() {
    this.stopped = true;
  }
  record(canvasPath, nodeId) {
    if (this.stopped || this.navigating) return false;
    const changed = this.history.record(canvasPath, nodeId);
    if (changed) this.changed();
    return changed;
  }
  recordCurrentSelection() {
    const target = selectedTarget(this.app.workspace);
    return target ? this.record(target.canvasPath, target.nodeId) : false;
  }
  observeSelection() {
    const target = selectedTarget(this.app.workspace);
    const signature = target ? JSON.stringify(target) : "";
    if (signature === this.selectionSignature) return;
    this.selectionSignature = signature;
    if (target) this.record(target.canvasPath, target.nodeId);
  }
  changed() {
    if (this.stopped) return;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      void leaf.view.render().catch((error) => console.error("Canvas Jumplist render failed:", error));
    }
  }
  async visit(target) {
    try {
      const node = await readNode(this.app, target);
      if (!node || this.stopped) return false;
      const filter = this.app.plugins?.getPlugin?.("canvas-filter");
      if (filter?.isIgnoredCanvasNode?.(target.canvasPath, node)) return false;
      return await focusTarget(this.app, target, () => !this.stopped);
    } catch (error) {
      console.error("Canvas Jumplist could not open a node:", error);
      return false;
    }
  }
  async navigate(direction) {
    if (this.stopped || this.navigating) return false;
    if (direction < 0) this.recordCurrentSelection();
    this.navigating = true;
    const previous = this.history.index;
    try {
      for (let i = previous + direction; i >= 0 && i < this.history.entries.length; i += direction) {
        if (await this.visit(this.history.entries[i])) {
          this.history.index = i;
          this.changed();
          return true;
        }
        if (this.stopped) return false;
      }
      new Notice(direction < 0 ? "At start of canvas jumplist" : "At end of canvas jumplist");
      return false;
    } finally {
      const target = selectedTarget(this.app.workspace);
      this.selectionSignature = target ? JSON.stringify(target) : "";
      this.navigating = false;
    }
  }
  back() {
    return this.navigate(-1);
  }
  forward() {
    return this.navigate(1);
  }
  async goTo(index) {
    if (this.stopped || this.navigating || !this.history.entries[index]) return false;
    this.navigating = true;
    try {
      if (!await this.visit(this.history.entries[index])) return false;
      this.history.index = index;
      this.changed();
      return true;
    } finally {
      const target = selectedTarget(this.app.workspace);
      this.selectionSignature = target ? JSON.stringify(target) : "";
      this.navigating = false;
    }
  }
  zoomAndRecord() {
    this.recordCurrentSelection();
    this.app.workspace.activeLeaf?.view?.canvas?.zoomToSelection?.();
  }
  async openPanel() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }
};
module.exports = CanvasJumplistPlugin;
