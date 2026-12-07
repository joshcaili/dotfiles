import {
  App,
  ItemView,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  WorkspaceLeaf,
} from "obsidian";
import { EditorView } from "@codemirror/view";

const JUMPLIST_VIEW_TYPE = "vim-jumplist-view";

/* ------------------------------------------------------------------ */
/* Types & settings                                                    */
/* ------------------------------------------------------------------ */

interface Viewport {
  tx: number;
  ty: number;
  tZoom: number;
}

interface JumpPos {
  path: string;
  line: number;
  ch: number;
  // Canvas-only: id of the node this position lives in.
  nodeId?: string;
  // Whether the position was captured while editing the node (so we
  // re-enter edit mode on the way back).
  editing?: boolean;
  // Canvas-level entry: the viewport to restore (no specific node).
  view?: Viewport;
}

interface VimJumplistSettings {
  backKey: string;
  forwardKey: string;
  maxEntries: number;
  openDelayMs: number;
  recordCrossFile: boolean;
  canvasZoomFactor: number;
  debug: boolean;
}

const DEFAULT_SETTINGS: VimJumplistSettings = {
  backKey: "<C-o>",
  forwardKey: "<C-i>",
  maxEntries: 100,
  openDelayMs: 200,
  recordCrossFile: true,
  canvasZoomFactor: 2,
  debug: true,
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const isCanvasPos = (p: JumpPos) => !!p.nodeId || p.path.endsWith(".canvas");

/* ------------------------------------------------------------------ */
/* JumpList — faithful to `:help jumplist`                             */
/*                                                                     */
/* `entries` is oldest -> newest. `idx` normally === entries.length    */
/* (meaning "at the live position, not navigating"). A jump records    */
/* the position you are LEAVING, dedups by path+nodeId+line, drops any  */
/* forward history, and resets the pointer past the end.               */
/* ------------------------------------------------------------------ */

class JumpList {
  entries: JumpPos[] = [];
  // idx in [0, entries.length]; === entries.length means "at the live
  // position, not navigating".
  idx = 0;
  onChange?: () => void;
  // The live position captured when we first step back, so Ctrl-I can
  // return to it WITHOUT polluting `entries`.
  private pendingForward: JumpPos | null = null;

  constructor(private getMax: () => number) {}

  /** Record the pre-jump position (the place you are leaving). */
  record(pos: JumpPos | null): void {
    if (!pos) return;
    // Drop any forward history first (a new jump truncates the future).
    if (this.idx < this.entries.length) this.entries.length = this.idx;
    // Vim dedups by file+line (here: file+node+line).
    this.entries = this.entries.filter(
      (e) =>
        !(e.path === pos.path && e.nodeId === pos.nodeId && e.line === pos.line)
    );
    this.entries.push({ ...pos });
    const max = Math.max(1, this.getMax());
    while (this.entries.length > max) this.entries.shift();
    this.idx = this.entries.length;
    this.pendingForward = null;
    this.onChange?.();
  }

  /** Go to an older position (Ctrl-O). */
  back(n: number, current: JumpPos | null): JumpPos | null {
    if (this.entries.length === 0) return null;
    // First step away from the live position: remember it for Ctrl-I.
    if (this.idx === this.entries.length)
      this.pendingForward = current ? { ...current } : null;
    const target = Math.max(0, this.idx - n);
    if (target === this.idx) return null; // already at the oldest
    this.idx = target;
    this.onChange?.();
    return { ...this.entries[this.idx] };
  }

  /** Go to a newer position (Ctrl-I). */
  forward(n: number): JumpPos | null {
    if (this.idx >= this.entries.length) return null; // already live
    const target = this.idx + n;
    if (target >= this.entries.length) {
      // Past the newest entry — return to the live position we left.
      this.idx = this.entries.length;
      this.onChange?.();
      return this.pendingForward ? { ...this.pendingForward } : null;
    }
    this.idx = target;
    this.onChange?.();
    return { ...this.entries[this.idx] };
  }

  clear(): void {
    this.entries = [];
    this.idx = 0;
    this.pendingForward = null;
    this.onChange?.();
  }
}

/* ------------------------------------------------------------------ */
/* Jump-command recognizer                                             */
/* ------------------------------------------------------------------ */

const JUMP_SINGLE = new Set([
  "G", "H", "M", "L", "{", "}", "(", ")", "%", "*", "#", "n", "N",
]);

type ChordClass = "jump" | "search" | "prefix" | "no";

/**
 * Classify an accumulated key chord. We parse the keys ourselves rather
 * than trust `vim-command-done` (which, in Obsidian, fires per-key and
 * before the cursor settles).
 */
function classifyChord(chord: string[]): ChordClass {
  let i = 0;
  while (i < chord.length && /^[0-9]$/.test(chord[i])) i++;
  const rest = chord.slice(i);
  if (rest.length === 0) return "prefix"; // only a count so far
  const s = rest.join("");

  if (s === "/" || s === "?") return "search";
  if (rest.length === 1 && JUMP_SINGLE.has(s)) return "jump";
  if (s === "gg" || s === "]]" || s === "[[") return "jump";
  if (rest.length === 2 && (rest[0] === "'" || rest[0] === "`")) return "jump";

  if (rest.length === 1 && ["g", "]", "[", "'", "`"].includes(rest[0]))
    return "prefix";
  return "no";
}

/* ------------------------------------------------------------------ */
/* Plugin                                                              */
/* ------------------------------------------------------------------ */

export default class VimJumplistPlugin extends Plugin {
  settings: VimJumplistSettings;
  jumplist: JumpList;

  private navigating = false;
  private mode = "normal";

  // In-file/in-node jump tracking.
  private chord: string[] = [];
  private chordBefore: JumpPos | null = null;
  private pendingSearch: JumpPos | null = null;
  private prefixTimer: number | null = null;
  // Source position captured on mousedown (before a click can move focus
  // into a node), used for double-click "ctag" jumps.
  private clickSource: JumpPos | null = null;
  private lastDownTs = 0;
  // The exact CM5 instance vim is driving in the focused canvas node, plus
  // which node it is. Pinned on focusin so cursor reads stay consistent even
  // when the embed's editor object is re-resolved/recreated.
  private activeCm5: any = null;
  private activeCm6: any = null;
  private activeNode: { canvasPath: string; nodeId: string } | null = null;

  // Cross-location tracking.
  private lastCursor = new Map<string, { line: number; ch: number }>();
  private lastActiveFile: string | null = null;
  private lastLocation: JumpPos | null = null;

  // Bookkeeping for CM event wiring & cleanup.
  private wiredCms = new Set<any>();
  private vimRegistered = false;
  private mappedBack: string | null = null;
  private mappedForward: string | null = null;

  private log(...args: any[]): void {
    if (this.settings?.debug) console.log("[vim-jumplist]", ...args);
  }

  // Bound handlers (stable references so off() works).
  private hKeypress = (key: string) => this.onKeypress(key);
  private hCommandDone = () => this.onCommandDone();
  private hModeChange = (cm: any) => this.onModeChange(cm);
  private hCursorActivity = () => this.onCursorActivity();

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
      this.registerVim();
      this.attachToActiveView();
      this.lastActiveFile = this.app.workspace.getActiveFile()?.path ?? null;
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

    // Attach vim events to canvas-node editors as they gain focus, and
    // catch double-click "ctag" jumps into nodes.
    this.registerDomEvent(document, "focusin", this.onFocusIn);
    this.registerDomEvent(document, "mousedown", this.onMouseDown, {
      capture: true,
    });
    this.registerDomEvent(document, "dblclick", this.onDblClick, {
      capture: true,
    });

    // Keep jumplist paths sane across renames/deletes.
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

    // Obsidian commands (work at the canvas level, where vim can't fire).
    this.addCommand({
      id: "jumplist-back",
      name: "Jumplist: back",
      hotkeys: [{ modifiers: ["Ctrl"], key: "O" }],
      callback: () => {
        this.log("command: back");
        this.go(-1, 1);
      },
    });
    this.addCommand({
      id: "jumplist-forward",
      name: "Jumplist: forward",
      hotkeys: [{ modifiers: ["Ctrl"], key: "I" }],
      callback: () => {
        this.log("command: forward");
        this.go(1, 1);
      },
    });
    this.addCommand({
      id: "jumplist-debug-dump",
      name: "Jumplist: debug dump state",
      callback: () => {
        const node = this.getEditingCanvasNode();
        console.log("[vim-jumplist] === DEBUG DUMP ===", {
          entries: this.jumplist.entries,
          idx: this.jumplist.idx,
          mode: this.mode,
          activePos: this.getActivePos(),
          lastLocation: this.lastLocation,
          wiredCmCount: this.wiredCms.size,
          vimFound: !!this.getVim(),
          editingCanvasNode: node
            ? {
                nodeId: node.nodeId,
                hasCm5: !!node.cm5,
                cm5HasOn: typeof node.cm5?.on,
                cm5HasGetCursor: typeof node.cm5?.getCursor,
              }
            : null,
        });
        new Notice("Jumplist state dumped to console");
      },
    });
    this.addCommand({
      id: "jumplist-follow-link",
      name: "Jumplist: follow link under cursor",
      callback: () => this.followLink(),
    });
    this.addCommand({
      id: "clear-jumplist",
      name: "Clear jumplist",
      callback: () => {
        this.jumplist.clear();
        new Notice("Vim jumplist cleared");
      },
    });
    this.addCommand({
      id: "jumplist-open-panel",
      name: "Show jumplist panel",
      callback: () => this.activateView(),
    });
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(JUMPLIST_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false)!;
      await leaf.setViewState({ type: JUMPLIST_VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(JUMPLIST_VIEW_TYPE)) {
      (leaf.view as any)?.render?.();
    }
  }

  /** Jump directly to a jumplist entry by index (from the panel). */
  async jumpToIndex(i: number): Promise<void> {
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
        /* ignore */
      }
    }
  }

  /* ---------------- vim registration ---------------- */

  private getVim(): any {
    return (window as any).CodeMirrorAdapter?.Vim;
  }

  private registerVim(): boolean {
    const Vim = this.getVim();
    if (!Vim) return false;
    if (!this.vimRegistered) {
      Vim.defineAction("jumplistBack", (_cm: any, args: any) => {
        const n = Math.max(1, args?.repeat ?? 1);
        this.log("vim action: back");
        window.setTimeout(() => this.go(-1, n), 0);
      });
      Vim.defineAction("jumplistForward", (_cm: any, args: any) => {
        const n = Math.max(1, args?.repeat ?? 1);
        this.log("vim action: forward");
        window.setTimeout(() => this.go(1, n), 0);
      });
      this.vimRegistered = true;
      this.log("vim actions defined");
    }
    this.applyKeyMappings(Vim);
    return true;
  }

  applyKeyMappings(vim?: any): void {
    const Vim = vim ?? this.getVim();
    if (!Vim || !this.vimRegistered) return;
    try {
      if (this.mappedBack && this.mappedBack !== this.settings.backKey)
        Vim.unmap(this.mappedBack, "normal");
      if (this.mappedForward && this.mappedForward !== this.settings.forwardKey)
        Vim.unmap(this.mappedForward, "normal");
      Vim.mapCommand(this.settings.backKey, "action", "jumplistBack", {}, {
        context: "normal",
      });
      Vim.mapCommand(this.settings.forwardKey, "action", "jumplistForward", {}, {
        context: "normal",
      });
      this.mappedBack = this.settings.backKey;
      this.mappedForward = this.settings.forwardKey;
    } catch (e) {
      console.error("vim-jumplist: failed to map keys", e);
    }
  }

  /* ---------------- CM event wiring ---------------- */

  private getMarkdownCm(view: MarkdownView): any {
    return (view as any)?.editMode?.editor?.cm?.cm;
  }

  private attachToActiveView(): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) return;
    const cm = this.getMarkdownCm(view);
    if (cm && !this.wiredCms.has(cm)) {
      this.attachCm(cm);
      this.wiredCms.add(cm);
    }
  }

  private attachCm(cm: any): void {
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

  private detachCm(cm: any): void {
    try {
      cm.off("vim-keypress", this.hKeypress);
      cm.off("vim-command-done", this.hCommandDone);
      cm.off("vim-mode-change", this.hModeChange);
      cm.off("cursorActivity", this.hCursorActivity);
    } catch (e) {
      /* ignore */
    }
  }

  /** Focus entered an editor — wire it (covers canvas node editors). */
  private onFocusIn = (evt: FocusEvent): void => {
    const el = evt.target as HTMLElement;
    // Resolve the canvas node owning the focused element. Works for inline
    // text nodes (.cm-editor) AND file-embed nodes (the focused <iframe>).
    const node = this.resolveCanvasNodeFromEl(el);
    if (!node) return; // markdown editors are wired via attachToActiveView
    if (node.cm5 && !this.wiredCms.has(node.cm5)) {
      this.attachCm(node.cm5);
      this.wiredCms.add(node.cm5);
      this.log(
        "ATTACHED canvas node",
        node.nodeId,
        "on?",
        typeof node.cm5?.on,
        "getCursor?",
        typeof node.cm5?.getCursor
      );
    } else if (!node.cm5) {
      this.log("canvas node resolved but NO cm5 wrapper", node.nodeId);
    }
    if (node.cm5 || node.cm6) {
      // Pin these exact instances as the active editor for cursor reads.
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
        editing: true,
      };
    }
  };

  /* ---------------- canvas helpers ---------------- */

  private getCanvasViewContaining(el: HTMLElement | null): any {
    if (!el) return null;
    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      const v: any = leaf.view;
      if (!v?.canvas) continue;
      if (v.containerEl?.contains?.(el)) return v;
      if (v.canvas.wrapperEl?.contains?.(el)) return v;
    }
    return null;
  }

  private getActiveCanvasView(): any {
    const leaf = this.app.workspace.getMostRecentLeaf();
    const v: any = leaf?.view;
    if (v?.getViewType?.() === "canvas" && v.canvas && v.file) return v;
    return null;
  }

  private nodeIdForEl(canvas: any, el: HTMLElement): string | null {
    let found: string | null = null;
    canvas?.nodes?.forEach?.((n: any, id: string) => {
      if (!found && n?.nodeEl?.contains?.(el)) found = id;
    });
    return found;
  }

  /**
   * Resolve the canvas node that owns `el` (the inline `.cm-editor` of a
   * text node, or the `<iframe>` of a file-embed node), with its editor.
   */
  private resolveCanvasNodeFromEl(
    el: HTMLElement | null
  ):
    | {
        canvasPath: string;
        nodeId: string;
        node: any;
        cm5: any;
        cm6: any;
        editor: any;
      }
    | null {
    if (!el) return null;
    const view = this.getCanvasViewContaining(el);
    if (!view?.canvas || !view.file) return null;
    const canvas = view.canvas;
    let nodeId: string | null = this.nodeIdForEl(canvas, el);
    if (!nodeId) {
      const sel = canvas.selection ? Array.from(canvas.selection) : [];
      if (sel.length === 1) nodeId = (sel[0] as any)?.id;
    }
    if (!nodeId) return null;
    const node = canvas.nodes?.get?.(nodeId);
    const child = node?.child;
    // The note rendered in the node (text or iframe embed) keeps its
    // editor on `node.child`; CM6 view at `.cm`, vim CM5 wrapper at `.cm.cm`.
    const editor = child?.editor ?? child?.editMode?.editor ?? null;
    const cm6 = child?.editMode?.cm ?? child?.editor?.cm ?? editor?.cm ?? null;
    const cm5 = cm6?.cm ?? null;
    return { canvasPath: view.file.path, nodeId, node, cm5, cm6, editor };
  }

  /** Read line/ch from a CM6 view's selection (authoritative, synchronous). */
  private cm6Cursor(cm6: any): { line: number; ch: number } | null {
    try {
      const head = cm6?.state?.selection?.main?.head;
      if (typeof head !== "number") return null;
      const ln = cm6.state.doc.lineAt(head);
      return { line: ln.number - 1, ch: head - ln.from };
    } catch (e) {
      return null;
    }
  }

  /** If the user is currently editing a canvas node, resolve it. */
  private getEditingCanvasNode() {
    return this.resolveCanvasNodeFromEl(
      document.activeElement as HTMLElement | null
    );
  }

  /** Put the cursor on a target line inside a (now-editing) node. */
  private restoreNodeCursor(node: any, target: JumpPos): void {
    const child = node?.child;
    const ed = child?.editor ?? child?.editMode?.editor;
    const cm5 = child?.editMode?.cm?.cm ?? child?.editor?.cm?.cm;
    const lp = { line: target.line, ch: target.ch };
    try {
      if (cm5?.setCursor) {
        cm5.setCursor(lp);
        cm5.focus?.();
        return;
      }
      if (ed?.setCursor) {
        ed.setCursor(lp);
        ed.focus?.();
        return;
      }
      const cm6 = child?.editMode?.cm ?? child?.editor?.cm;
      if (cm6?.dispatch) {
        const lines = cm6.state.doc.lines;
        const ln = Math.min(target.line + 1, lines);
        const off = cm6.state.doc.line(ln).from + target.ch;
        cm6.dispatch({ selection: { anchor: off } });
        cm6.focus?.();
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
  private nodeCursor(node: {
    editor: any;
    cm5: any;
  }): { line: number; ch: number } | null {
    try {
      if (node.cm5?.getCursor) {
        const c = node.cm5.getCursor();
        return { line: c.line, ch: c.ch };
      }
      if (node.editor?.getCursor) {
        const c = node.editor.getCursor();
        return { line: c.line, ch: c.ch };
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  private async waitForCanvasNode(
    canvas: any,
    nodeId: string,
    timeoutMs = 1500
  ): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (canvas?.nodes?.get?.(nodeId)) return true;
      await sleep(40);
    }
    return !!canvas?.nodes?.get?.(nodeId);
  }

  /* ---------------- double-click = ctag jump ---------------- */

  // Clicking moves focus into the node on mousedown — BEFORE dblclick fires.
  // Capture the source position on the first mousedown of a click sequence.
  private onMouseDown = (): void => {
    const now = Date.now();
    if (now - this.lastDownTs > 450) this.clickSource = this.getActivePos();
    this.lastDownTs = now;
  };

  private onDblClick = (evt: MouseEvent): void => {
    if (this.navigating) return;
    const target = evt.target as HTMLElement;
    const nodeEl = target?.closest?.(".canvas-node") as HTMLElement | null;
    if (!nodeEl) return;
    const view = this.getCanvasViewContaining(nodeEl);
    if (!view?.canvas || !view.file) return;
    const targetNodeId = this.nodeIdForEl(view.canvas, nodeEl);

    const src = this.clickSource;
    if (!src) {
      this.log("dblclick: no source captured");
      return;
    }
    // Ignore a double-click inside the node we were already editing.
    if (src.nodeId && src.nodeId === targetNodeId) {
      this.log("dblclick: within same node, skip");
      return;
    }
    this.jumplist.record(src);
    this.log("dblclick RECORDED source", src, "-> node", targetNodeId);
  };

  /* ---------------- follow link = ctag jump ---------------- */

  private followLink(): void {
    const src = this.getActivePos() ?? this.lastLocation;
    this.log("followLink source", src);
    this.jumplist.record(src);
    try {
      (this.app as any).commands.executeCommandById("editor:follow-link");
    } catch (e) {
      console.error("vim-jumplist: follow-link failed", e);
    }
  }

  /* ---------------- recording: vim motions ---------------- */

  private resetChord(): void {
    this.chord = [];
    this.chordBefore = null;
    if (this.prefixTimer !== null) {
      window.clearTimeout(this.prefixTimer);
      this.prefixTimer = null;
    }
  }

  private samePos(a: JumpPos, b: JumpPos): boolean {
    return a.path === b.path && a.nodeId === b.nodeId && a.line === b.line;
  }

  private onKeypress(key: string): void {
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
      // Reset a stale prefix if no follow-up key arrives (vim timeoutlen).
      if (this.prefixTimer !== null) window.clearTimeout(this.prefixTimer);
      this.prefixTimer = window.setTimeout(() => this.resetChord(), 1000);
      return;
    }
    if (cls === "jump") {
      const before = this.chordBefore;
      this.resetChord();
      // Vim records the pre-jump position unconditionally (captured here
      // while the cursor is resting — reliable, unlike post-motion reads).
      if (before) {
        this.jumplist.record(before);
        this.log("RECORDED", before, "entries=", this.jumplist.entries.length);
      }
      return;
    }
    if (cls === "search") {
      // Resolves later (after typing the query + Enter); record on the
      // next cursor move via onCursorActivity.
      this.pendingSearch = this.chordBefore;
      this.resetChord();
      return;
    }
    // "no" — not (the start of) a jump command.
    this.resetChord();
  }

  private onCommandDone(): void {
    // Intentionally a no-op: Obsidian fires this per-key and before the
    // cursor settles, so jump detection is driven from onKeypress instead.
  }

  private onModeChange(cm: any): void {
    this.mode = cm?.mode ?? "normal";
    if (this.mode === "insert") this.resetChord();
  }

  private onCursorActivity(): void {
    if (this.navigating) return;
    const p = this.getActivePos();
    if (!p) return;
    // A pending search resolves on the cursor move it produces.
    if (this.pendingSearch && !this.samePos(p, this.pendingSearch)) {
      this.jumplist.record(this.pendingSearch);
      this.log("RECORDED (search)", this.pendingSearch);
      this.pendingSearch = null;
    }
    this.lastCursor.set(this.locKey(p), { line: p.line, ch: p.ch });
    this.lastLocation = p;
  }

  private onFileChange(): void {
    if (this.navigating) return;
    const current = this.app.workspace.getActiveFile()?.path ?? null;
    if (!current || current === this.lastActiveFile) return;
    if (
      this.settings.recordCrossFile &&
      this.lastActiveFile &&
      this.lastCursor.has(this.lastActiveFile)
    ) {
      const c = this.lastCursor.get(this.lastActiveFile)!;
      this.jumplist.record({
        path: this.lastActiveFile,
        line: c.line,
        ch: c.ch,
      });
    }
    this.lastActiveFile = current;
  }

  /* ---------------- position helpers ---------------- */

  private locKey(p: JumpPos): string {
    return p.nodeId ? `${p.path}#${p.nodeId}` : p.path;
  }

  private getActivePos(): JumpPos | null {
    // Markdown editor.
    const mv = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (mv?.file) {
      const c = mv.editor.getCursor();
      return { path: mv.file.path, line: c.line, ch: c.ch };
    }
    // Editing a canvas node: read the cursor from the pinned CM5 instance
    // vim is actually driving (re-resolving from the DOM can return a stale
    // editor for file-embed nodes).
    const ae = document.activeElement as HTMLElement | null;
    const inCanvasEditor =
      !!ae &&
      ((ae as any).tagName === "IFRAME"
        ? !!this.getCanvasViewContaining(ae)
        : !!ae.closest?.(".cm-editor") && !!this.getCanvasViewContaining(ae));
    if (inCanvasEditor && this.activeNode) {
      const cm6c = this.cm6Cursor(this.activeCm6);
      let cm5c: any = null;
      let aeC: any = null;
      try {
        cm5c = this.activeCm5?.getCursor?.();
      } catch (e) {
        /* ignore */
      }
      try {
        aeC = (this.app.workspace as any).activeEditor?.editor?.getCursor?.();
      } catch (e) {
        /* ignore */
      }
      // Obsidian's activeEditor is the live editor for the focused embed;
      // prefer it over the parent-side phantom CM instances.
      const c =
        (aeC ? { line: aeC.line, ch: aeC.ch } : null) ??
        cm6c ??
        (cm5c ? { line: cm5c.line, ch: cm5c.ch } : null);
      if (c)
        return {
          path: this.activeNode.canvasPath,
          nodeId: this.activeNode.nodeId,
          line: c.line,
          ch: c.ch,
          editing: true,
        };
    }
    // Canvas level (not editing): capture the viewport.
    const cv = this.getActiveCanvasView();
    if (cv) {
      const canvas = cv.canvas;
      return {
        path: cv.file.path,
        line: 0,
        ch: 0,
        view: { tx: canvas.tx, ty: canvas.ty, tZoom: canvas.tZoom },
      };
    }
    return null;
  }

  private resolveFile(path: string): TFile | null {
    const f = this.app.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  /* ---------------- navigation ---------------- */

  async go(dir: -1 | 1, count: number): Promise<void> {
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
    let target: JumpPos | null = null;
    const guard = this.jumplist.entries.length + 1;
    for (let i = 0; i < guard; i++) {
      const step = i === 0 ? count : 1;
      const t =
        dir < 0 ? this.jumplist.back(step, live) : this.jumplist.forward(step);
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

  private async navigateTo(target: JumpPos): Promise<void> {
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

  private async navigateToMarkdown(
    target: JumpPos,
    file: TFile
  ): Promise<void> {
    const leaf = this.app.workspace.getMostRecentLeaf();
    if (!leaf) return;
    const current = this.app.workspace.getActiveFile()?.path ?? null;
    if (current !== target.path) {
      await leaf.openFile(file);
      if (this.settings.openDelayMs > 0) await sleep(this.settings.openDelayMs);
    }
    const view =
      leaf.view instanceof MarkdownView
        ? leaf.view
        : this.app.workspace.getActiveViewOfType(MarkdownView);
    const editor = view?.editor;
    if (!editor) return;
    const pos = { line: target.line, ch: target.ch };
    editor.setSelection(pos, pos);
    editor.scrollIntoView({ from: pos, to: pos }, this.shouldCenter(editor, pos));
    editor.focus();
    this.lastActiveFile = target.path;
    this.lastLocation = target;
    this.lastCursor.set(this.locKey(target), { line: target.line, ch: target.ch });
  }

  private async navigateToCanvas(target: JumpPos, file: TFile): Promise<void> {
    // Fast path: jumping within the node we're already editing — just move
    // the cursor on the pinned live editor, no re-select / re-zoom.
    if (
      target.nodeId &&
      this.activeNode &&
      this.activeNode.canvasPath === target.path &&
      this.activeNode.nodeId === target.nodeId &&
      this.activeCm5?.setCursor
    ) {
      this.activeCm5.setCursor({ line: target.line, ch: target.ch });
      this.activeCm5.focus?.();
      this.lastLocation = target;
      this.log("nav: same-node fast path ->", target.line);
      return;
    }

    const leaf = await this.openCanvas(file);
    if (!leaf) return;
    await sleep(this.settings.openDelayMs);
    const canvas: any = (leaf.view as any)?.canvas;
    if (!canvas) return;

    if (!target.nodeId) {
      if (target.view) canvas.setViewport(target.view.tx, target.view.ty, target.view.tZoom);
      this.lastActiveFile = target.path;
      this.lastLocation = target;
      return;
    }

    await this.waitForCanvasNode(canvas, target.nodeId);
    const node: any = canvas.nodes?.get?.(target.nodeId);
    if (!node) {
      if (target.view) canvas.setViewport(target.view.tx, target.view.ty, target.view.tZoom);
      return;
    }

    try {
      canvas.deselectAll?.();
      if (typeof node.setSelected === "function") node.setSelected(true);
      else canvas.selectOnly?.(node);
    } catch (e) {
      /* ignore */
    }

    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    const z = Math.max(0.1, this.settings.canvasZoomFactor);
    try {
      canvas.setViewport(cx, cy, Math.log2(z));
    } catch (e) {
      try {
        canvas.zoomToBbox?.({
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height,
        });
      } catch (e2) {
        /* ignore */
      }
    }

    // Re-enter edit mode and restore the cursor line within the node.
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
          typeof node.child?.setEditable,
          "child.editable=",
          node.child?.editable
        );
        node.focus?.();
        if (typeof node.startEditing === "function") node.startEditing();
        else node.setIsEditing?.(true);
        await sleep(Math.max(120, this.settings.openDelayMs));
        // If it still didn't enter edit mode, try the other method, then
        // fall back to simulating a double-click on the node element.
        if (node.isEditing === false || node.isEditing === undefined) {
          node.setIsEditing?.(true);
          await sleep(80);
        }
        if (node.isEditing === false) {
          const elToHit = node.contentEl ?? node.nodeEl;
          elToHit?.dispatchEvent(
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

  private async openCanvas(file: TFile): Promise<WorkspaceLeaf | null> {
    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      if ((leaf.view as any)?.file?.path === file.path) {
        this.app.workspace.revealLeaf(leaf);
        return leaf;
      }
    }
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file);
    this.app.workspace.revealLeaf(leaf);
    return leaf;
  }

  private shouldCenter(editor: any, pos: { line: number; ch: number }): boolean {
    try {
      const cm = editor.cm;
      const ranges = cm?.visibleRanges;
      if (ranges && ranges.length > 0) {
        const r = ranges[0];
        const off = cm.state.doc.line(pos.line + 1).from + pos.ch;
        return !(off >= r.from && off <= r.to);
      }
    } catch (e) {
      /* fall through */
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
}

/* ------------------------------------------------------------------ */
/* Jumplist panel                                                      */
/* ------------------------------------------------------------------ */

class JumplistView extends ItemView {
  plugin: VimJumplistPlugin;

  constructor(leaf: WorkspaceLeaf, plugin: VimJumplistPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return JUMPLIST_VIEW_TYPE;
  }
  getDisplayText(): string {
    return "Jumplist";
  }
  getIcon(): string {
    return "history";
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  render(): void {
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
    // Newest at the top reads best in a side panel.
    for (let i = jl.entries.length - 1; i >= 0; i--) {
      const e = jl.entries[i];
      const current = i === jl.idx;
      const row = list.createDiv({
        cls: "vjl-row" + (current ? " vjl-current" : ""),
      });
      row.createSpan({ cls: "vjl-num", text: current ? "▶" : String(i + 1) });
      const name = e.path.split("/").pop() ?? e.path;
      row.createSpan({ cls: "vjl-name", text: name });
      let loc: string;
      if (e.nodeId) loc = `▢ ${e.nodeId.slice(0, 6)} · L${e.line + 1}`;
      else if (e.view) loc = "canvas view";
      else loc = `L${e.line + 1}`;
      row.createSpan({ cls: "vjl-loc", text: loc });
      row.addEventListener("click", () => this.plugin.jumpToIndex(i));
    }

    if (jl.idx === jl.entries.length) {
      list
        .createDiv({ cls: "vjl-row vjl-current vjl-here" })
        .createSpan({ text: "▶ (current position)" });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Settings tab                                                        */
/* ------------------------------------------------------------------ */

class VimJumplistSettingTab extends PluginSettingTab {
  plugin: VimJumplistPlugin;

  constructor(app: App, plugin: VimJumplistPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h3", { text: "Keys" });
    containerEl.createEl("p", {
      text:
        "Vim mappings use CodeMirror-vim notation (e.g. <C-o>, <C-i>) and fire while editing in normal mode. " +
        "For the canvas level, bind the \"Jumplist: back/forward\" commands in Settings → Hotkeys (default Ctrl-O / Ctrl-I). " +
        "These default to the same keys as the canvas-filter jumplist — unbind canvas-filter there if they conflict.",
      cls: "setting-item-description",
    });

    new Setting(containerEl)
      .setName("Jump back key (vim)")
      .setDesc("Older position (vim default: <C-o>).")
      .addText((t) =>
        t
          .setPlaceholder("<C-o>")
          .setValue(this.plugin.settings.backKey)
          .onChange(async (v) => {
            this.plugin.settings.backKey = v.trim() || "<C-o>";
            await this.plugin.saveSettings();
            this.plugin.applyKeyMappings();
          })
      );

    new Setting(containerEl)
      .setName("Jump forward key (vim)")
      .setDesc("Newer position (vim default: <C-i>).")
      .addText((t) =>
        t
          .setPlaceholder("<C-i>")
          .setValue(this.plugin.settings.forwardKey)
          .onChange(async (v) => {
            this.plugin.settings.forwardKey = v.trim() || "<C-i>";
            await this.plugin.saveSettings();
            this.plugin.applyKeyMappings();
          })
      );

    containerEl.createEl("h3", { text: "Behavior" });

    new Setting(containerEl)
      .setName("Record cross-file / cross-node jumps")
      .setDesc("Record the position you leave when switching notes.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.recordCrossFile).onChange(async (v) => {
          this.plugin.settings.recordCrossFile = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Canvas zoom factor")
      .setDesc(
        "How zoomed-in to land when jumping to a canvas node (1 = 100%, 2 = 200%)."
      )
      .addSlider((s) =>
        s
          .setLimits(1, 8, 0.25)
          .setValue(this.plugin.settings.canvasZoomFactor)
          .setDynamicTooltip()
          .onChange(async (v) => {
            this.plugin.settings.canvasZoomFactor = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Maximum jumplist entries")
      .setDesc("Vim's default is 100.")
      .addSlider((s) =>
        s
          .setLimits(20, 500, 10)
          .setValue(this.plugin.settings.maxEntries)
          .setDynamicTooltip()
          .onChange(async (v) => {
            this.plugin.settings.maxEntries = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Delay after opening a file/canvas (ms)")
      .setDesc("Wait before restoring the cursor, to let the editor mount.")
      .addSlider((s) =>
        s
          .setLimits(0, 500, 10)
          .setValue(this.plugin.settings.openDelayMs)
          .setDynamicTooltip()
          .onChange(async (v) => {
            this.plugin.settings.openDelayMs = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Debug logging")
      .setDesc("Log jumplist activity to the developer console.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.debug).onChange(async (v) => {
          this.plugin.settings.debug = v;
          await this.plugin.saveSettings();
        })
      );
  }
}
