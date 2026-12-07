var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// main.ts
var main_exports = {};
__export(main_exports, {
  default: () => VimJumplistPlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian = require("obsidian");
var JUMPLIST_VIEW_TYPE = "vim-jumplist-view";
var DEFAULT_SETTINGS = {
  backKey: "<C-o>",
  forwardKey: "<C-i>",
  maxEntries: 100,
  openDelayMs: 200,
  recordCrossFile: true,
  canvasZoomFactor: 2,
  debug: true
};
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var isCanvasPos = (p) => !!p.nodeId || p.path.endsWith(".canvas");
var JumpList = class {
  constructor(getMax) {
    this.getMax = getMax;
    this.entries = [];
    // idx in [0, entries.length]; === entries.length means "at the live
    // position, not navigating".
    this.idx = 0;
    // The live position captured when we first step back, so Ctrl-I can
    // return to it WITHOUT polluting `entries`.
    this.pendingForward = null;
  }
  /** Record the pre-jump position (the place you are leaving). */
  record(pos) {
    var _a;
    if (!pos) return;
    if (this.idx < this.entries.length) this.entries.length = this.idx;
    this.entries = this.entries.filter(
      (e) => !(e.path === pos.path && e.nodeId === pos.nodeId && e.line === pos.line)
    );
    this.entries.push({ ...pos });
    const max = Math.max(1, this.getMax());
    while (this.entries.length > max) this.entries.shift();
    this.idx = this.entries.length;
    this.pendingForward = null;
    (_a = this.onChange) == null ? void 0 : _a.call(this);
  }
  /** Go to an older position (Ctrl-O). */
  back(n, current) {
    var _a;
    if (this.entries.length === 0) return null;
    if (this.idx === this.entries.length)
      this.pendingForward = current ? { ...current } : null;
    const target = Math.max(0, this.idx - n);
    if (target === this.idx) return null;
    this.idx = target;
    (_a = this.onChange) == null ? void 0 : _a.call(this);
    return { ...this.entries[this.idx] };
  }
  /** Go to a newer position (Ctrl-I). */
  forward(n) {
    var _a, _b;
    if (this.idx >= this.entries.length) return null;
    const target = this.idx + n;
    if (target >= this.entries.length) {
      this.idx = this.entries.length;
      (_a = this.onChange) == null ? void 0 : _a.call(this);
      return this.pendingForward ? { ...this.pendingForward } : null;
    }
    this.idx = target;
    (_b = this.onChange) == null ? void 0 : _b.call(this);
    return { ...this.entries[this.idx] };
  }
  clear() {
    var _a;
    this.entries = [];
    this.idx = 0;
    this.pendingForward = null;
    (_a = this.onChange) == null ? void 0 : _a.call(this);
  }
};
var JUMP_SINGLE = /* @__PURE__ */ new Set([
  "G",
  "H",
  "M",
  "L",
  "{",
  "}",
  "(",
  ")",
  "%",
  "*",
  "#",
  "n",
  "N"
]);
function classifyChord(chord) {
  let i = 0;
  while (i < chord.length && /^[0-9]$/.test(chord[i])) i++;
  const rest = chord.slice(i);
  if (rest.length === 0) return "prefix";
  const s = rest.join("");
  if (s === "/" || s === "?") return "search";
  if (rest.length === 1 && JUMP_SINGLE.has(s)) return "jump";
  if (s === "gg" || s === "]]" || s === "[[") return "jump";
  if (rest.length === 2 && (rest[0] === "'" || rest[0] === "`")) return "jump";
  if (rest.length === 1 && ["g", "]", "[", "'", "`"].includes(rest[0]))
    return "prefix";
  return "no";
}
var VimJumplistPlugin = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.navigating = false;
    this.mode = "normal";
    // In-file/in-node jump tracking.
    this.chord = [];
    this.chordBefore = null;
    this.pendingSearch = null;
    this.prefixTimer = null;
    // Source position captured on mousedown (before a click can move focus
    // into a node), used for double-click "ctag" jumps.
    this.clickSource = null;
    this.lastDownTs = 0;
    // The exact CM5 instance vim is driving in the focused canvas node, plus
    // which node it is. Pinned on focusin so cursor reads stay consistent even
    // when the embed's editor object is re-resolved/recreated.
    this.activeCm5 = null;
    this.activeCm6 = null;
    this.activeNode = null;
    // Cross-location tracking.
    this.lastCursor = /* @__PURE__ */ new Map();
    this.lastActiveFile = null;
    this.lastLocation = null;
    // Bookkeeping for CM event wiring & cleanup.
    this.wiredCms = /* @__PURE__ */ new Set();
    this.vimRegistered = false;
    this.mappedBack = null;
    this.mappedForward = null;
    // Bound handlers (stable references so off() works).
    this.hKeypress = (key) => this.onKeypress(key);
    this.hCommandDone = () => this.onCommandDone();
    this.hModeChange = (cm) => this.onModeChange(cm);
    this.hCursorActivity = () => this.onCursorActivity();
    /** Focus entered an editor — wire it (covers canvas node editors). */
    this.onFocusIn = (evt) => {
      var _a, _b;
      const el = evt.target;
      const node = this.resolveCanvasNodeFromEl(el);
      if (!node) return;
      if (node.cm5 && !this.wiredCms.has(node.cm5)) {
        this.attachCm(node.cm5);
        this.wiredCms.add(node.cm5);
        this.log(
          "ATTACHED canvas node",
          node.nodeId,
          "on?",
          typeof ((_a = node.cm5) == null ? void 0 : _a.on),
          "getCursor?",
          typeof ((_b = node.cm5) == null ? void 0 : _b.getCursor)
        );
      } else if (!node.cm5) {
        this.log("canvas node resolved but NO cm5 wrapper", node.nodeId);
      }
      if (node.cm5 || node.cm6) {
        this.activeCm5 = node.cm5;
        this.activeCm6 = node.cm6;
        this.activeNode = { canvasPath: node.canvasPath, nodeId: node.nodeId };
      }
      const c = this.nodeCursor(node);
      if (c) {
        this.lastLocation = {
          path: node.canvasPath,
          nodeId: node.nodeId,
          line: c.line,
          ch: c.ch,
          editing: true
        };
      }
    };
    /* ---------------- double-click = ctag jump ---------------- */
    // Clicking moves focus into the node on mousedown — BEFORE dblclick fires.
    // Capture the source position on the first mousedown of a click sequence.
    this.onMouseDown = () => {
      const now = Date.now();
      if (now - this.lastDownTs > 450) this.clickSource = this.getActivePos();
      this.lastDownTs = now;
    };
    this.onDblClick = (evt) => {
      var _a;
      if (this.navigating) return;
      const target = evt.target;
      const nodeEl = (_a = target == null ? void 0 : target.closest) == null ? void 0 : _a.call(target, ".canvas-node");
      if (!nodeEl) return;
      const view = this.getCanvasViewContaining(nodeEl);
      if (!(view == null ? void 0 : view.canvas) || !view.file) return;
      const targetNodeId = this.nodeIdForEl(view.canvas, nodeEl);
      const src = this.clickSource;
      if (!src) {
        this.log("dblclick: no source captured");
        return;
      }
      if (src.nodeId && src.nodeId === targetNodeId) {
        this.log("dblclick: within same node, skip");
        return;
      }
      this.jumplist.record(src);
      this.log("dblclick RECORDED source", src, "-> node", targetNodeId);
    };
  }
  log(...args) {
    var _a;
    if ((_a = this.settings) == null ? void 0 : _a.debug) console.log("[vim-jumplist]", ...args);
  }
  async onload() {
    await this.loadSettings();
    this.jumplist = new JumpList(() => this.settings.maxEntries);
    this.jumplist.onChange = () => this.refreshViews();
    this.addSettingTab(new VimJumplistSettingTab(this.app, this));
    this.registerView(
      JUMPLIST_VIEW_TYPE,
      (leaf) => new JumplistView(leaf, this)
    );
    this.addRibbonIcon("history", "Show jumplist", () => this.activateView());
    this.registerVim();
    this.app.workspace.onLayoutReady(() => {
      var _a, _b;
      this.registerVim();
      this.attachToActiveView();
      this.lastActiveFile = (_b = (_a = this.app.workspace.getActiveFile()) == null ? void 0 : _a.path) != null ? _b : null;
    });
    window.setTimeout(() => this.registerVim(), 500);
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.attachToActiveView();
        this.onFileChange();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.attachToActiveView();
        this.onFileChange();
      })
    );
    this.registerDomEvent(document, "focusin", this.onFocusIn);
    this.registerDomEvent(document, "mousedown", this.onMouseDown, {
      capture: true
    });
    this.registerDomEvent(document, "dblclick", this.onDblClick, {
      capture: true
    });
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        for (const e of this.jumplist.entries)
          if (e.path === oldPath) e.path = file.path;
        const c = this.lastCursor.get(oldPath);
        if (c) {
          this.lastCursor.set(file.path, c);
          this.lastCursor.delete(oldPath);
        }
        if (this.lastActiveFile === oldPath) this.lastActiveFile = file.path;
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        this.jumplist.entries = this.jumplist.entries.filter(
          (e) => e.path !== file.path
        );
        this.jumplist.idx = this.jumplist.entries.length;
        this.lastCursor.delete(file.path);
      })
    );
    this.addCommand({
      id: "jumplist-back",
      name: "Jumplist: back",
      hotkeys: [{ modifiers: ["Ctrl"], key: "O" }],
      callback: () => {
        this.log("command: back");
        this.go(-1, 1);
      }
    });
    this.addCommand({
      id: "jumplist-forward",
      name: "Jumplist: forward",
      hotkeys: [{ modifiers: ["Ctrl"], key: "I" }],
      callback: () => {
        this.log("command: forward");
        this.go(1, 1);
      }
    });
    this.addCommand({
      id: "jumplist-debug-dump",
      name: "Jumplist: debug dump state",
      callback: () => {
        var _a, _b;
        const node = this.getEditingCanvasNode();
        console.log("[vim-jumplist] === DEBUG DUMP ===", {
          entries: this.jumplist.entries,
          idx: this.jumplist.idx,
          mode: this.mode,
          activePos: this.getActivePos(),
          lastLocation: this.lastLocation,
          wiredCmCount: this.wiredCms.size,
          vimFound: !!this.getVim(),
          editingCanvasNode: node ? {
            nodeId: node.nodeId,
            hasCm5: !!node.cm5,
            cm5HasOn: typeof ((_a = node.cm5) == null ? void 0 : _a.on),
            cm5HasGetCursor: typeof ((_b = node.cm5) == null ? void 0 : _b.getCursor)
          } : null
        });
        new import_obsidian.Notice("Jumplist state dumped to console");
      }
    });
    this.addCommand({
      id: "jumplist-follow-link",
      name: "Jumplist: follow link under cursor",
      callback: () => this.followLink()
    });
    this.addCommand({
      id: "clear-jumplist",
      name: "Clear jumplist",
      callback: () => {
        this.jumplist.clear();
        new import_obsidian.Notice("Vim jumplist cleared");
      }
    });
    this.addCommand({
      id: "jumplist-open-panel",
      name: "Show jumplist panel",
      callback: () => this.activateView()
    });
  }
  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(JUMPLIST_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: JUMPLIST_VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }
  refreshViews() {
    var _a, _b;
    for (const leaf of this.app.workspace.getLeavesOfType(JUMPLIST_VIEW_TYPE)) {
      (_b = (_a = leaf.view) == null ? void 0 : _a.render) == null ? void 0 : _b.call(_a);
    }
  }
  /** Jump directly to a jumplist entry by index (from the panel). */
  async jumpToIndex(i) {
    const t = this.jumplist.entries[i];
    if (!t) return;
    this.jumplist.idx = i;
    await this.navigateTo({ ...t });
    this.refreshViews();
  }
  onunload() {
    for (const cm of this.wiredCms) this.detachCm(cm);
    this.wiredCms.clear();
    const Vim = this.getVim();
    if (Vim) {
      try {
        if (this.mappedBack) Vim.unmap(this.mappedBack, "normal");
        if (this.mappedForward) Vim.unmap(this.mappedForward, "normal");
      } catch (e) {
      }
    }
  }
  /* ---------------- vim registration ---------------- */
  getVim() {
    var _a;
    return (_a = window.CodeMirrorAdapter) == null ? void 0 : _a.Vim;
  }
  registerVim() {
    const Vim = this.getVim();
    if (!Vim) return false;
    if (!this.vimRegistered) {
      Vim.defineAction("jumplistBack", (_cm, args) => {
        var _a;
        const n = Math.max(1, (_a = args == null ? void 0 : args.repeat) != null ? _a : 1);
        this.log("vim action: back");
        window.setTimeout(() => this.go(-1, n), 0);
      });
      Vim.defineAction("jumplistForward", (_cm, args) => {
        var _a;
        const n = Math.max(1, (_a = args == null ? void 0 : args.repeat) != null ? _a : 1);
        this.log("vim action: forward");
        window.setTimeout(() => this.go(1, n), 0);
      });
      this.vimRegistered = true;
      this.log("vim actions defined");
    }
    this.applyKeyMappings(Vim);
    return true;
  }
  applyKeyMappings(vim) {
    const Vim = vim != null ? vim : this.getVim();
    if (!Vim || !this.vimRegistered) return;
    try {
      if (this.mappedBack && this.mappedBack !== this.settings.backKey)
        Vim.unmap(this.mappedBack, "normal");
      if (this.mappedForward && this.mappedForward !== this.settings.forwardKey)
        Vim.unmap(this.mappedForward, "normal");
      Vim.mapCommand(this.settings.backKey, "action", "jumplistBack", {}, {
        context: "normal"
      });
      Vim.mapCommand(this.settings.forwardKey, "action", "jumplistForward", {}, {
        context: "normal"
      });
      this.mappedBack = this.settings.backKey;
      this.mappedForward = this.settings.forwardKey;
    } catch (e) {
      console.error("vim-jumplist: failed to map keys", e);
    }
  }
  /* ---------------- CM event wiring ---------------- */
  getMarkdownCm(view) {
    var _a, _b, _c;
    return (_c = (_b = (_a = view == null ? void 0 : view.editMode) == null ? void 0 : _a.editor) == null ? void 0 : _b.cm) == null ? void 0 : _c.cm;
  }
  attachToActiveView() {
    const view = this.app.workspace.getActiveViewOfType(import_obsidian.MarkdownView);
    if (!view) return;
    const cm = this.getMarkdownCm(view);
    if (cm && !this.wiredCms.has(cm)) {
      this.attachCm(cm);
      this.wiredCms.add(cm);
    }
  }
  attachCm(cm) {
    try {
      cm.off("vim-keypress", this.hKeypress);
      cm.on("vim-keypress", this.hKeypress);
      cm.off("vim-command-done", this.hCommandDone);
      cm.on("vim-command-done", this.hCommandDone);
      cm.off("vim-mode-change", this.hModeChange);
      cm.on("vim-mode-change", this.hModeChange);
      cm.off("cursorActivity", this.hCursorActivity);
      cm.on("cursorActivity", this.hCursorActivity);
    } catch (e) {
      console.error("vim-jumplist: failed to attach CM events", e);
    }
  }
  detachCm(cm) {
    try {
      cm.off("vim-keypress", this.hKeypress);
      cm.off("vim-command-done", this.hCommandDone);
      cm.off("vim-mode-change", this.hModeChange);
      cm.off("cursorActivity", this.hCursorActivity);
    } catch (e) {
    }
  }
  /* ---------------- canvas helpers ---------------- */
  getCanvasViewContaining(el) {
    var _a, _b, _c, _d;
    if (!el) return null;
    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      const v = leaf.view;
      if (!(v == null ? void 0 : v.canvas)) continue;
      if ((_b = (_a = v.containerEl) == null ? void 0 : _a.contains) == null ? void 0 : _b.call(_a, el)) return v;
      if ((_d = (_c = v.canvas.wrapperEl) == null ? void 0 : _c.contains) == null ? void 0 : _d.call(_c, el)) return v;
    }
    return null;
  }
  getActiveCanvasView() {
    var _a;
    const leaf = this.app.workspace.getMostRecentLeaf();
    const v = leaf == null ? void 0 : leaf.view;
    if (((_a = v == null ? void 0 : v.getViewType) == null ? void 0 : _a.call(v)) === "canvas" && v.canvas && v.file) return v;
    return null;
  }
  nodeIdForEl(canvas, el) {
    var _a, _b;
    let found = null;
    (_b = (_a = canvas == null ? void 0 : canvas.nodes) == null ? void 0 : _a.forEach) == null ? void 0 : _b.call(_a, (n, id) => {
      var _a2, _b2;
      if (!found && ((_b2 = (_a2 = n == null ? void 0 : n.nodeEl) == null ? void 0 : _a2.contains) == null ? void 0 : _b2.call(_a2, el))) found = id;
    });
    return found;
  }
  /**
   * Resolve the canvas node that owns `el` (the inline `.cm-editor` of a
   * text node, or the `<iframe>` of a file-embed node), with its editor.
   */
  resolveCanvasNodeFromEl(el) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l;
    if (!el) return null;
    const view = this.getCanvasViewContaining(el);
    if (!(view == null ? void 0 : view.canvas) || !view.file) return null;
    const canvas = view.canvas;
    let nodeId = this.nodeIdForEl(canvas, el);
    if (!nodeId) {
      const sel = canvas.selection ? Array.from(canvas.selection) : [];
      if (sel.length === 1) nodeId = (_a = sel[0]) == null ? void 0 : _a.id;
    }
    if (!nodeId) return null;
    const node = (_c = (_b = canvas.nodes) == null ? void 0 : _b.get) == null ? void 0 : _c.call(_b, nodeId);
    const child = node == null ? void 0 : node.child;
    const editor = (_f = (_e = child == null ? void 0 : child.editor) != null ? _e : (_d = child == null ? void 0 : child.editMode) == null ? void 0 : _d.editor) != null ? _f : null;
    const cm6 = (_k = (_j = (_i = (_g = child == null ? void 0 : child.editMode) == null ? void 0 : _g.cm) != null ? _i : (_h = child == null ? void 0 : child.editor) == null ? void 0 : _h.cm) != null ? _j : editor == null ? void 0 : editor.cm) != null ? _k : null;
    const cm5 = (_l = cm6 == null ? void 0 : cm6.cm) != null ? _l : null;
    return { canvasPath: view.file.path, nodeId, node, cm5, cm6, editor };
  }
  /** Read line/ch from a CM6 view's selection (authoritative, synchronous). */
  cm6Cursor(cm6) {
    var _a, _b, _c;
    try {
      const head = (_c = (_b = (_a = cm6 == null ? void 0 : cm6.state) == null ? void 0 : _a.selection) == null ? void 0 : _b.main) == null ? void 0 : _c.head;
      if (typeof head !== "number") return null;
      const ln = cm6.state.doc.lineAt(head);
      return { line: ln.number - 1, ch: head - ln.from };
    } catch (e) {
      return null;
    }
  }
  /** If the user is currently editing a canvas node, resolve it. */
  getEditingCanvasNode() {
    return this.resolveCanvasNodeFromEl(
      document.activeElement
    );
  }
  /** Put the cursor on a target line inside a (now-editing) node. */
  restoreNodeCursor(node, target) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m;
    const child = node == null ? void 0 : node.child;
    const ed = (_b = child == null ? void 0 : child.editor) != null ? _b : (_a = child == null ? void 0 : child.editMode) == null ? void 0 : _a.editor;
    const cm5 = (_g = (_d = (_c = child == null ? void 0 : child.editMode) == null ? void 0 : _c.cm) == null ? void 0 : _d.cm) != null ? _g : (_f = (_e = child == null ? void 0 : child.editor) == null ? void 0 : _e.cm) == null ? void 0 : _f.cm;
    const lp = { line: target.line, ch: target.ch };
    try {
      if (cm5 == null ? void 0 : cm5.setCursor) {
        cm5.setCursor(lp);
        (_h = cm5.focus) == null ? void 0 : _h.call(cm5);
        return;
      }
      if (ed == null ? void 0 : ed.setCursor) {
        ed.setCursor(lp);
        (_i = ed.focus) == null ? void 0 : _i.call(ed);
        return;
      }
      const cm6 = (_l = (_j = child == null ? void 0 : child.editMode) == null ? void 0 : _j.cm) != null ? _l : (_k = child == null ? void 0 : child.editor) == null ? void 0 : _k.cm;
      if (cm6 == null ? void 0 : cm6.dispatch) {
        const lines = cm6.state.doc.lines;
        const ln = Math.min(target.line + 1, lines);
        const off = cm6.state.doc.line(ln).from + target.ch;
        cm6.dispatch({ selection: { anchor: off } });
        (_m = cm6.focus) == null ? void 0 : _m.call(cm6);
      }
    } catch (e) {
      this.log("restoreNodeCursor error", String(e));
    }
  }
  /**
   * Read the cursor for a resolved node. Prefer the CM5 vim wrapper (the
   * editor vim actually moves and that we attached events to); `child.editor`
   * can lag for file-embed nodes.
   */
  nodeCursor(node) {
    var _a, _b;
    try {
      if ((_a = node.cm5) == null ? void 0 : _a.getCursor) {
        const c = node.cm5.getCursor();
        return { line: c.line, ch: c.ch };
      }
      if ((_b = node.editor) == null ? void 0 : _b.getCursor) {
        const c = node.editor.getCursor();
        return { line: c.line, ch: c.ch };
      }
    } catch (e) {
    }
    return null;
  }
  async waitForCanvasNode(canvas, nodeId, timeoutMs = 1500) {
    var _a, _b, _c, _d;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if ((_b = (_a = canvas == null ? void 0 : canvas.nodes) == null ? void 0 : _a.get) == null ? void 0 : _b.call(_a, nodeId)) return true;
      await sleep(40);
    }
    return !!((_d = (_c = canvas == null ? void 0 : canvas.nodes) == null ? void 0 : _c.get) == null ? void 0 : _d.call(_c, nodeId));
  }
  /* ---------------- follow link = ctag jump ---------------- */
  followLink() {
    var _a;
    const src = (_a = this.getActivePos()) != null ? _a : this.lastLocation;
    this.log("followLink source", src);
    this.jumplist.record(src);
    try {
      this.app.commands.executeCommandById("editor:follow-link");
    } catch (e) {
      console.error("vim-jumplist: follow-link failed", e);
    }
  }
  /* ---------------- recording: vim motions ---------------- */
  resetChord() {
    this.chord = [];
    this.chordBefore = null;
    if (this.prefixTimer !== null) {
      window.clearTimeout(this.prefixTimer);
      this.prefixTimer = null;
    }
  }
  samePos(a, b) {
    return a.path === b.path && a.nodeId === b.nodeId && a.line === b.line;
  }
  onKeypress(key) {
    if (this.navigating || this.mode === "insert") return;
    if (key === "<Esc>") {
      this.resetChord();
      this.pendingSearch = null;
      return;
    }
    if (this.chord.length === 0) this.chordBefore = this.getActivePos();
    this.chord.push(key);
    const cls = classifyChord(this.chord);
    this.log("keypress", JSON.stringify(key), "chord=", this.chord.join(""), cls);
    if (cls === "prefix") {
      if (this.prefixTimer !== null) window.clearTimeout(this.prefixTimer);
      this.prefixTimer = window.setTimeout(() => this.resetChord(), 1e3);
      return;
    }
    if (cls === "jump") {
      const before = this.chordBefore;
      this.resetChord();
      if (before) {
        this.jumplist.record(before);
        this.log("RECORDED", before, "entries=", this.jumplist.entries.length);
      }
      return;
    }
    if (cls === "search") {
      this.pendingSearch = this.chordBefore;
      this.resetChord();
      return;
    }
    this.resetChord();
  }
  onCommandDone() {
  }
  onModeChange(cm) {
    var _a;
    this.mode = (_a = cm == null ? void 0 : cm.mode) != null ? _a : "normal";
    if (this.mode === "insert") this.resetChord();
  }
  onCursorActivity() {
    if (this.navigating) return;
    const p = this.getActivePos();
    if (!p) return;
    if (this.pendingSearch && !this.samePos(p, this.pendingSearch)) {
      this.jumplist.record(this.pendingSearch);
      this.log("RECORDED (search)", this.pendingSearch);
      this.pendingSearch = null;
    }
    this.lastCursor.set(this.locKey(p), { line: p.line, ch: p.ch });
    this.lastLocation = p;
  }
  onFileChange() {
    var _a, _b;
    if (this.navigating) return;
    const current = (_b = (_a = this.app.workspace.getActiveFile()) == null ? void 0 : _a.path) != null ? _b : null;
    if (!current || current === this.lastActiveFile) return;
    if (this.settings.recordCrossFile && this.lastActiveFile && this.lastCursor.has(this.lastActiveFile)) {
      const c = this.lastCursor.get(this.lastActiveFile);
      this.jumplist.record({
        path: this.lastActiveFile,
        line: c.line,
        ch: c.ch
      });
    }
    this.lastActiveFile = current;
  }
  /* ---------------- position helpers ---------------- */
  locKey(p) {
    return p.nodeId ? `${p.path}#${p.nodeId}` : p.path;
  }
  getActivePos() {
    var _a, _b, _c, _d, _e, _f, _g, _h;
    const mv = this.app.workspace.getActiveViewOfType(import_obsidian.MarkdownView);
    if (mv == null ? void 0 : mv.file) {
      const c = mv.editor.getCursor();
      return { path: mv.file.path, line: c.line, ch: c.ch };
    }
    const ae = document.activeElement;
    const inCanvasEditor = !!ae && (ae.tagName === "IFRAME" ? !!this.getCanvasViewContaining(ae) : !!((_a = ae.closest) == null ? void 0 : _a.call(ae, ".cm-editor")) && !!this.getCanvasViewContaining(ae));
    if (inCanvasEditor && this.activeNode) {
      const cm6c = this.cm6Cursor(this.activeCm6);
      let cm5c = null;
      let aeC = null;
      try {
        cm5c = (_c = (_b = this.activeCm5) == null ? void 0 : _b.getCursor) == null ? void 0 : _c.call(_b);
      } catch (e) {
      }
      try {
        aeC = (_f = (_e = (_d = this.app.workspace.activeEditor) == null ? void 0 : _d.editor) == null ? void 0 : _e.getCursor) == null ? void 0 : _f.call(_e);
      } catch (e) {
      }
      const c = (_h = (_g = aeC ? { line: aeC.line, ch: aeC.ch } : null) != null ? _g : cm6c) != null ? _h : cm5c ? { line: cm5c.line, ch: cm5c.ch } : null;
      if (c)
        return {
          path: this.activeNode.canvasPath,
          nodeId: this.activeNode.nodeId,
          line: c.line,
          ch: c.ch,
          editing: true
        };
    }
    const cv = this.getActiveCanvasView();
    if (cv) {
      const canvas = cv.canvas;
      return {
        path: cv.file.path,
        line: 0,
        ch: 0,
        view: { tx: canvas.tx, ty: canvas.ty, tZoom: canvas.tZoom }
      };
    }
    return null;
  }
  resolveFile(path) {
    const f = this.app.vault.getAbstractFileByPath(path);
    return f instanceof import_obsidian.TFile ? f : null;
  }
  /* ---------------- navigation ---------------- */
  async go(dir, count) {
    this.log(
      "go",
      dir,
      "navigating=",
      this.navigating,
      "entries=",
      this.jumplist.entries.length,
      "idx=",
      this.jumplist.idx
    );
    if (this.navigating) return;
    const live = this.getActivePos();
    let target = null;
    const guard = this.jumplist.entries.length + 1;
    for (let i = 0; i < guard; i++) {
      const step = i === 0 ? count : 1;
      const t = dir < 0 ? this.jumplist.back(step, live) : this.jumplist.forward(step);
      if (!t) break;
      if (this.resolveFile(t.path)) {
        target = t;
        break;
      }
    }
    this.log("go target=", target);
    if (!target) return;
    await this.navigateTo(target);
  }
  async navigateTo(target) {
    this.navigating = true;
    try {
      const file = this.resolveFile(target.path);
      if (!file) return;
      if (isCanvasPos(target)) {
        await this.navigateToCanvas(target, file);
      } else {
        await this.navigateToMarkdown(target, file);
      }
    } catch (e) {
      console.error("vim-jumplist: navigation failed", e);
    } finally {
      window.setTimeout(() => {
        this.navigating = false;
      }, this.settings.openDelayMs + 100);
    }
  }
  async navigateToMarkdown(target, file) {
    var _a, _b;
    const leaf = this.app.workspace.getMostRecentLeaf();
    if (!leaf) return;
    const current = (_b = (_a = this.app.workspace.getActiveFile()) == null ? void 0 : _a.path) != null ? _b : null;
    if (current !== target.path) {
      await leaf.openFile(file);
      if (this.settings.openDelayMs > 0) await sleep(this.settings.openDelayMs);
    }
    const view = leaf.view instanceof import_obsidian.MarkdownView ? leaf.view : this.app.workspace.getActiveViewOfType(import_obsidian.MarkdownView);
    const editor = view == null ? void 0 : view.editor;
    if (!editor) return;
    const pos = { line: target.line, ch: target.ch };
    editor.setSelection(pos, pos);
    editor.scrollIntoView({ from: pos, to: pos }, this.shouldCenter(editor, pos));
    editor.focus();
    this.lastActiveFile = target.path;
    this.lastLocation = target;
    this.lastCursor.set(this.locKey(target), { line: target.line, ch: target.ch });
  }
  async navigateToCanvas(target, file) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n, _o;
    if (target.nodeId && this.activeNode && this.activeNode.canvasPath === target.path && this.activeNode.nodeId === target.nodeId && ((_a = this.activeCm5) == null ? void 0 : _a.setCursor)) {
      this.activeCm5.setCursor({ line: target.line, ch: target.ch });
      (_c = (_b = this.activeCm5).focus) == null ? void 0 : _c.call(_b);
      this.lastLocation = target;
      this.log("nav: same-node fast path ->", target.line);
      return;
    }
    const leaf = await this.openCanvas(file);
    if (!leaf) return;
    await sleep(this.settings.openDelayMs);
    const canvas = (_d = leaf.view) == null ? void 0 : _d.canvas;
    if (!canvas) return;
    if (!target.nodeId) {
      if (target.view) canvas.setViewport(target.view.tx, target.view.ty, target.view.tZoom);
      this.lastActiveFile = target.path;
      this.lastLocation = target;
      return;
    }
    await this.waitForCanvasNode(canvas, target.nodeId);
    const node = (_f = (_e = canvas.nodes) == null ? void 0 : _e.get) == null ? void 0 : _f.call(_e, target.nodeId);
    if (!node) {
      if (target.view) canvas.setViewport(target.view.tx, target.view.ty, target.view.tZoom);
      return;
    }
    try {
      (_g = canvas.deselectAll) == null ? void 0 : _g.call(canvas);
      if (typeof node.setSelected === "function") node.setSelected(true);
      else (_h = canvas.selectOnly) == null ? void 0 : _h.call(canvas, node);
    } catch (e) {
    }
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    const z = Math.max(0.1, this.settings.canvasZoomFactor);
    try {
      canvas.setViewport(cx, cy, Math.log2(z));
    } catch (e) {
      try {
        (_i = canvas.zoomToBbox) == null ? void 0 : _i.call(canvas, {
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height
        });
      } catch (e2) {
      }
    }
    if (target.editing !== false) {
      try {
        this.log(
          "enter-edit methods: startEditing=",
          typeof node.startEditing,
          "setIsEditing=",
          typeof node.setIsEditing,
          "isEditing=",
          node.isEditing,
          "focus=",
          typeof node.focus,
          "child.setEditable=",
          typeof ((_j = node.child) == null ? void 0 : _j.setEditable),
          "child.editable=",
          (_k = node.child) == null ? void 0 : _k.editable
        );
        (_l = node.focus) == null ? void 0 : _l.call(node);
        if (typeof node.startEditing === "function") node.startEditing();
        else (_m = node.setIsEditing) == null ? void 0 : _m.call(node, true);
        await sleep(Math.max(120, this.settings.openDelayMs));
        if (node.isEditing === false || node.isEditing === void 0) {
          (_n = node.setIsEditing) == null ? void 0 : _n.call(node, true);
          await sleep(80);
        }
        if (node.isEditing === false) {
          const elToHit = (_o = node.contentEl) != null ? _o : node.nodeEl;
          elToHit == null ? void 0 : elToHit.dispatchEvent(
            new MouseEvent("dblclick", { bubbles: true, cancelable: true })
          );
          await sleep(120);
        }
        this.restoreNodeCursor(node, target);
      } catch (e) {
        this.log("enter-edit error", String(e));
      }
    }
    this.lastActiveFile = target.path;
    this.lastLocation = target;
    this.lastCursor.set(this.locKey(target), { line: target.line, ch: target.ch });
  }
  async openCanvas(file) {
    var _a, _b;
    for (const leaf2 of this.app.workspace.getLeavesOfType("canvas")) {
      if (((_b = (_a = leaf2.view) == null ? void 0 : _a.file) == null ? void 0 : _b.path) === file.path) {
        this.app.workspace.revealLeaf(leaf2);
        return leaf2;
      }
    }
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file);
    this.app.workspace.revealLeaf(leaf);
    return leaf;
  }
  shouldCenter(editor, pos) {
    try {
      const cm = editor.cm;
      const ranges = cm == null ? void 0 : cm.visibleRanges;
      if (ranges && ranges.length > 0) {
        const r = ranges[0];
        const off = cm.state.doc.line(pos.line + 1).from + pos.ch;
        return !(off >= r.from && off <= r.to);
      }
    } catch (e) {
    }
    return true;
  }
  /* ---------------- settings ---------------- */
  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }
};
var JumplistView = class extends import_obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() {
    return JUMPLIST_VIEW_TYPE;
  }
  getDisplayText() {
    return "Jumplist";
  }
  getIcon() {
    return "history";
  }
  async onOpen() {
    this.render();
  }
  render() {
    var _a;
    const c = this.contentEl;
    c.empty();
    c.addClass("vjl");
    const head = c.createDiv({ cls: "vjl-head" });
    head.createSpan({ text: "Jumplist" });
    const clearBtn = head.createEl("button", { text: "Clear", cls: "vjl-clear" });
    clearBtn.onclick = () => this.plugin.jumplist.clear();
    const jl = this.plugin.jumplist;
    if (jl.entries.length === 0) {
      c.createDiv({ cls: "vjl-empty", text: "No jumps yet." });
      return;
    }
    const list = c.createDiv({ cls: "vjl-list" });
    for (let i = jl.entries.length - 1; i >= 0; i--) {
      const e = jl.entries[i];
      const current = i === jl.idx;
      const row = list.createDiv({
        cls: "vjl-row" + (current ? " vjl-current" : "")
      });
      row.createSpan({ cls: "vjl-num", text: current ? "\u25B6" : String(i + 1) });
      const name = (_a = e.path.split("/").pop()) != null ? _a : e.path;
      row.createSpan({ cls: "vjl-name", text: name });
      let loc;
      if (e.nodeId) loc = `\u25A2 ${e.nodeId.slice(0, 6)} \xB7 L${e.line + 1}`;
      else if (e.view) loc = "canvas view";
      else loc = `L${e.line + 1}`;
      row.createSpan({ cls: "vjl-loc", text: loc });
      row.addEventListener("click", () => this.plugin.jumpToIndex(i));
    }
    if (jl.idx === jl.entries.length) {
      list.createDiv({ cls: "vjl-row vjl-current vjl-here" }).createSpan({ text: "\u25B6 (current position)" });
    }
  }
};
var VimJumplistSettingTab = class extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h3", { text: "Keys" });
    containerEl.createEl("p", {
      text: 'Vim mappings use CodeMirror-vim notation (e.g. <C-o>, <C-i>) and fire while editing in normal mode. For the canvas level, bind the "Jumplist: back/forward" commands in Settings \u2192 Hotkeys (default Ctrl-O / Ctrl-I). These default to the same keys as the canvas-filter jumplist \u2014 unbind canvas-filter there if they conflict.',
      cls: "setting-item-description"
    });
    new import_obsidian.Setting(containerEl).setName("Jump back key (vim)").setDesc("Older position (vim default: <C-o>).").addText(
      (t) => t.setPlaceholder("<C-o>").setValue(this.plugin.settings.backKey).onChange(async (v) => {
        this.plugin.settings.backKey = v.trim() || "<C-o>";
        await this.plugin.saveSettings();
        this.plugin.applyKeyMappings();
      })
    );
    new import_obsidian.Setting(containerEl).setName("Jump forward key (vim)").setDesc("Newer position (vim default: <C-i>).").addText(
      (t) => t.setPlaceholder("<C-i>").setValue(this.plugin.settings.forwardKey).onChange(async (v) => {
        this.plugin.settings.forwardKey = v.trim() || "<C-i>";
        await this.plugin.saveSettings();
        this.plugin.applyKeyMappings();
      })
    );
    containerEl.createEl("h3", { text: "Behavior" });
    new import_obsidian.Setting(containerEl).setName("Record cross-file / cross-node jumps").setDesc("Record the position you leave when switching notes.").addToggle(
      (t) => t.setValue(this.plugin.settings.recordCrossFile).onChange(async (v) => {
        this.plugin.settings.recordCrossFile = v;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian.Setting(containerEl).setName("Canvas zoom factor").setDesc(
      "How zoomed-in to land when jumping to a canvas node (1 = 100%, 2 = 200%)."
    ).addSlider(
      (s) => s.setLimits(1, 8, 0.25).setValue(this.plugin.settings.canvasZoomFactor).setDynamicTooltip().onChange(async (v) => {
        this.plugin.settings.canvasZoomFactor = v;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian.Setting(containerEl).setName("Maximum jumplist entries").setDesc("Vim's default is 100.").addSlider(
      (s) => s.setLimits(20, 500, 10).setValue(this.plugin.settings.maxEntries).setDynamicTooltip().onChange(async (v) => {
        this.plugin.settings.maxEntries = v;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian.Setting(containerEl).setName("Delay after opening a file/canvas (ms)").setDesc("Wait before restoring the cursor, to let the editor mount.").addSlider(
      (s) => s.setLimits(0, 500, 10).setValue(this.plugin.settings.openDelayMs).setDynamicTooltip().onChange(async (v) => {
        this.plugin.settings.openDelayMs = v;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian.Setting(containerEl).setName("Debug logging").setDesc("Log jumplist activity to the developer console.").addToggle(
      (t) => t.setValue(this.plugin.settings.debug).onChange(async (v) => {
        this.plugin.settings.debug = v;
        await this.plugin.saveSettings();
      })
    );
  }
};
