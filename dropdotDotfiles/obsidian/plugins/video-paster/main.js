const { Plugin, MarkdownView, Notice, TFile } = require("obsidian");
const { EditorView } = require("@codemirror/view");

// Squared pixel distance the pointer must travel before a press is treated
// as a drag rather than a click.
const DRAG_THRESHOLD_SQ = 25;

const VIDEO_EXTENSIONS = new Set([
  "mp4", "webm", "mov", "mkv", "avi", "ogv", "m4v",
  "flv", "wmv", "3gp", "ts", "m2ts", "mpeg", "mpg"
]);

const MIN_WIDTH = 100;
const MAX_WIDTH = 3840;

function isVideoFile(file) {
  if (file.type && file.type.startsWith("video/")) {
    return true;
  }
  const ext = file.name?.split(".").pop()?.toLowerCase();
  return ext && VIDEO_EXTENSIONS.has(ext);
}

module.exports = class VideoPasterPlugin extends Plugin {
  _cleanups = [];
  _pendingVideos = new Set();
  _unresolvedVideos = new Set();
  _videoSources = new WeakMap();
  _videoWidths = new WeakMap();
  _resolvedSources = new WeakMap();
  _videoHandleCleanups = new Map();
  _videoFrame = null;
  _unloaded = false;
  _interactionTimers = new Set();

  onload() {
    console.log("Video Paster Plugin loading...");

    this._injectCSS();

    // Capture events at window level
    this.registerDomEvent(window, "paste", this.handlePaste.bind(this), true);
    this.registerDomEvent(window, "drop", this.handleDrop.bind(this), true);

    // Click selects the video widget, drag does not select.
    this._setupDragGuard();

    // MutationObserver to fix video srcs and attach resize handles
    this.setupMutationObserver();

    // One startup scan; later work is limited to affected video elements.
    this.scanAndResolveVideos();
    this.registerEvent(this.app.metadataCache.on("resolved", () => this._retryUnresolvedVideos()));
    this.registerEvent(this.app.metadataCache.on("changed", file => this._retryUnresolvedVideos(file)));
    for (const event of ["create", "modify", "delete"]) {
      this.registerEvent(this.app.vault.on(event, file => this._retryUnresolvedVideos(file)));
    }
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this._retryUnresolvedVideos(file, oldPath)));

    console.log("Video Paster Plugin loaded.");
  }

  onunload() {
    this._unloaded = true;
    if (this._videoFrame !== null) window.cancelAnimationFrame(this._videoFrame);
    this._videoFrame = null;
    this._pendingVideos.clear();
    for (const timer of this._interactionTimers) clearTimeout(timer);
    this._interactionTimers.clear();
    this._unresolvedVideos.clear();
    for (const cleanup of this._videoHandleCleanups.values()) cleanup();
    this._videoHandleCleanups.clear();
    if (this._observer) {
      this._observer.disconnect();
      this._observer = null;
    }
    this._cleanups.forEach(fn => { try { fn(); } catch(_){} });
    this._cleanups = [];
    document.querySelectorAll(".vp-video-wrap").forEach(wrap => {
      // Unwrap: move video out, remove wrapper
      const vid = wrap.querySelector("video");
      if (vid && wrap.parentNode) {
        wrap.parentNode.insertBefore(vid, wrap);
      }
      wrap.remove();
    });
    document.querySelectorAll(".vp-resize-handle, .vp-resize-badge").forEach(el => el.remove());
    document.querySelectorAll("[data-vp-resizable]").forEach(el => {
      el.removeAttribute("data-vp-resizable");
    });
    document.getElementById("vp-styles")?.remove();
  }

  /* ── CSS injection ──────────────────────────────────────────────── */

  _injectCSS() {
    if (document.getElementById("vp-styles")) return;
    const s = document.createElement("style");
    s.id = "vp-styles";
    s.textContent = `
/* Video Paster – resize wrapper */
.vp-video-wrap {
  position: relative;
  display: inline-block;
  max-width: 100%;
  user-select: none;
  -webkit-user-select: none;
}
.vp-video-wrap video {
  display: block;
  width: 100%;
  height: auto;
  pointer-events: auto;
}

/* Bottom-right corner handle — larger hit area for reliability */
.vp-resize-handle {
  position: absolute;
  bottom: -2px;
  right: -2px;
  width: 24px;
  height: 24px;
  cursor: nwse-resize;
  z-index: 9999;
  opacity: 0;
  transition: opacity 0.15s ease;
  background: transparent;
  touch-action: none;
}
.vp-resize-handle::before {
  content: '';
  position: absolute;
  bottom: 5px;
  right: 5px;
  width: 8px;
  height: 8px;
  border-right: 2px solid rgba(124,92,252,0.7);
  border-bottom: 2px solid rgba(124,92,252,0.7);
  border-radius: 0 0 2px 0;
  transition: border-color 0.12s ease;
}
.vp-video-wrap:hover .vp-resize-handle {
  opacity: 1;
}
.vp-resize-handle:hover::before,
.vp-resize-handle.vp-active::before {
  border-color: rgba(124,92,252,1);
}
.vp-resize-handle.vp-active {
  opacity: 1;
}

/* Full-screen drag overlay */
.vp-drag-overlay {
  position: fixed;
  top: 0; left: 0;
  width: 100vw; height: 100vh;
  z-index: 999999;
  cursor: nwse-resize;
}

/* Width badge shown while dragging */
.vp-resize-badge {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  background: rgba(0,0,0,0.75);
  color: #fff;
  font: 11px/1 ui-monospace, "SF Mono", monospace;
  padding: 2px 8px;
  border-radius: 5px;
  opacity: 0;
  pointer-events: none;
  z-index: 10000;
  transition: opacity 0.1s ease;
  backdrop-filter: blur(3px);
  white-space: nowrap;
}
.vp-resize-badge.vp-show {
  opacity: 1;
}
`;
    document.head.appendChild(s);
  }

  /* ── Drag-vs-click selection guard ──────────────────────────────── */

  // A single click on a video still selects its source tag, but dragging on
  // it must not leave a selection. CodeMirror runs its drag-selection on a
  // global document listener, so we intercept at the document level in the
  // capture phase: once the pointer crosses the drag threshold we block
  // CodeMirror's move handler (and native selection), then collapse whatever
  // remained once the gesture ends.
  //
  // In Live Preview a video has two render states: the rendered widget
  // (wrapped in .vp-video-wrap) and the raw `<video ...>` source that is
  // revealed when the line holds the selection. We must guard against drags
  // in BOTH states, so the press detection checks the wrapper first and then
  // falls back to mapping the pointer onto a video tag in the source text.
  _setupDragGuard() {
    let press = null;

    const onDown = (e) => {
      press = null;
      const t = e.target;
      if (!t || !t.closest || e.button !== 0) return;
      if (t.closest(".vp-resize-handle")) return; // handle has its own logic
      const view = this._videoPressView(e);
      if (!view && !t.closest(".vp-video-wrap")) return;
      // Record the press but do not block it, so a plain click still selects.
      press = { x: e.clientX, y: e.clientY, view, dragging: false };
    };

    const onMove = (e) => {
      if (!press) return;
      if (!press.dragging) {
        const dx = e.clientX - press.x;
        const dy = e.clientY - press.y;
        if (dx * dx + dy * dy <= DRAG_THRESHOLD_SQ) return;
        press.dragging = true;
      }
      // Stop CodeMirror's drag-select handler and native text selection.
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    const onUp = () => {
      if (!press) return;
      const { dragging, view } = press;
      press = null;
      if (!dragging) return;
      // Let CodeMirror finalize its own mouseup first, then clear so the
      // drag leaves nothing selected.
      const timer = setTimeout(() => {
        this._interactionTimers.delete(timer);
        if (!this._unloaded) this._collapseSelection(view);
      }, 0);
      this._interactionTimers.add(timer);
    };

    this.registerDomEvent(document, "mousedown", onDown, true);
    this.registerDomEvent(document, "mousemove", onMove, true);
    this.registerDomEvent(document, "mouseup", onUp, true);
  }

  // Returns the EditorView if the pointer is over a video — either the
  // rendered .vp-video-wrap widget or the raw <video ...> source token that
  // Live Preview reveals when the line holds the selection. Returns null
  // otherwise (and also when not inside any CodeMirror editor).
  _videoPressView(e) {
    const view = this._findEditorView(e.target);
    if (!view) return null;

    // Rendered widget: the pointer is inside our wrapper.
    if (e.target.closest && e.target.closest(".vp-video-wrap")) return view;

    // Raw source: map the pointer to a document position and see whether it
    // falls inside a <video ...> tag on that line.
    let pos = null;
    try { pos = view.posAtCoords({ x: e.clientX, y: e.clientY }); } catch (_) {}
    if (pos == null) return null;

    try {
      const line = view.state.doc.lineAt(pos);
      const re = /<video\b[^>]*?>(?:[\s\S]*?<\/video>)?/gi;
      let m;
      while ((m = re.exec(line.text)) !== null) {
        const from = line.from + m.index;
        const to = from + m[0].length;
        if (pos >= from && pos <= to) return view;
      }
    } catch (_) {}
    return null;
  }

  _findEditorView(node) {
    try {
      if (EditorView && typeof EditorView.findFromDOM === "function") {
        return EditorView.findFromDOM(node);
      }
    } catch (_) {}
    return null;
  }

  _collapseSelection(view) {
    try {
      if (view) {
        const r = view.state.selection.main;
        view.dispatch({ selection: { anchor: r.from, head: r.from } });
      }
    } catch (_) {}
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
  }

  /* ── Paste / Drop ───────────────────────────────────────────────── */

  async handlePaste(e) {
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;

    const videoFiles = Array.from(files).filter(f => isVideoFile(f));
    if (videoFiles.length === 0) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const isCanvas = this.app.workspace.activeLeaf?.view?.getViewType() === "canvas";

    if (!view && !isCanvas) {
      new Notice("Cannot paste video here. Please open a Markdown or Canvas file.");
      return;
    }

    for (const file of videoFiles) {
      await this.processVideoFile(file, view, isCanvas, e);
    }
  }

  async handleDrop(e) {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;

    const videoFiles = Array.from(files).filter(f => isVideoFile(f));
    if (videoFiles.length === 0) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const isCanvas = this.app.workspace.activeLeaf?.view?.getViewType() === "canvas";

    if (!view && !isCanvas) {
      new Notice("Cannot drop video here. Please open a Markdown or Canvas file.");
      return;
    }

    for (const file of videoFiles) {
      await this.processVideoFile(file, view, isCanvas, e);
    }
  }

  async processVideoFile(file, view, isCanvas, e) {
    try {
      const buffer = await file.arrayBuffer();

      const activeFile = this.app.workspace.getActiveFile();
      const sourcePath = activeFile ? activeFile.path : "";

      let savePath = "";
      if (this.app.fileManager && this.app.fileManager.getAvailablePathForAttachment) {
        savePath = await this.app.fileManager.getAvailablePathForAttachment(file.name, sourcePath);
      } else if (this.app.vault.getAvailablePathForAttachments) {
        savePath = await this.app.vault.getAvailablePathForAttachments(file.name, "", activeFile);
      } else {
        savePath = file.name;
      }

      const createdFile = await this.app.vault.createBinary(savePath, buffer);

      const uniqueName = createdFile.name;
      const videoTag = `<video src="${uniqueName}" controls width="600"></video>`;

      if (view) {
        view.editor.replaceSelection(videoTag);
        new Notice("Video tag pasted!");
      } else if (isCanvas) {
        const canvasView = this.app.workspace.activeLeaf.view;
        const canvas = canvasView.canvas;
        if (!canvas) throw new Error("Canvas not found");

        const activeEditor = this.app.workspace.activeEditor;
        let editedNode = null;

        if (canvas.selection) {
          for (const node of canvas.selection) {
            if (node.isEditing || (node.child && node.child.editing)) {
              editedNode = node;
              break;
            }
          }
        }

        if (activeEditor && activeEditor.editor) {
          activeEditor.editor.replaceSelection(videoTag);
          new Notice("Video pasted inside canvas node!");
        } else if (editedNode && editedNode.child && editedNode.child.editor) {
          editedNode.child.editor.replaceSelection(videoTag);
          new Notice("Video pasted inside canvas node!");
        } else {
          let pos;
          if (e.type === "drop" && canvas.posFromEvt) {
            pos = canvas.posFromEvt(e);
          } else {
            pos = { x: 0, y: 0 };
            if (canvasView.containerEl && canvas.posFromEvt) {
              const rect = canvasView.containerEl.getBoundingClientRect();
              pos = canvas.posFromEvt({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
            }
          }

          canvas.createTextNode({
            pos: pos,
            size: { width: 600, height: 400 },
            text: videoTag
          });
          canvas.requestSave();
          new Notice("Video pasted to new Canvas node!");
        }
      }
    } catch (err) {
      console.error("VideoPaster Error:", err);
      new Notice("Failed to paste video: " + err.message);
    }
  }

  /* ── MutationObserver ───────────────────────────────────────────── */

  setupMutationObserver() {
    this._observer = new MutationObserver(mutations => {
      if (this._unloaded) return;
      for (const mutation of mutations) {
        if (mutation.type === "attributes") {
          if (mutation.target.tagName === "VIDEO") this._queueVideo(mutation.target);
          continue;
        }
        for (const node of mutation.addedNodes) this._queueVideoSubtree(node);
        for (const node of mutation.removedNodes) this._queueVideoSubtree(node);
        // Handles may be stripped while the video itself survives a rerender.
        const wrap = mutation.target.closest?.(".vp-video-wrap");
        if (wrap) this._queueVideoSubtree(wrap);
      }
    });
    this._observer.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["src"]
    });
  }

  _queueVideoSubtree(node) {
    if (node.nodeType !== 1) return;
    if (node.tagName === "VIDEO") this._queueVideo(node);
    for (const video of node.querySelectorAll("video")) this._queueVideo(video);
  }

  _hasResizeHandle(video) {
    const wrap = video.parentElement;
    return video.hasAttribute("data-vp-resizable") && wrap?.classList.contains("vp-video-wrap")
      && !!wrap.querySelector(".vp-resize-handle") && !!wrap.querySelector(".vp-resize-badge");
  }

  _queueVideo(video, force = false) {
    if (this._unloaded) return;
    if (!force && video.isConnected && this._videoSources.has(video)
      && this._videoSources.get(video) === video.getAttribute("src") && this._hasResizeHandle(video)) return;
    this._pendingVideos.add(video);
    if (this._videoFrame !== null) return;
    this._videoFrame = window.requestAnimationFrame(() => {
      this._videoFrame = null;
      const videos = [...this._pendingVideos];
      this._pendingVideos.clear();
      if (this._unloaded) return;
      for (const current of videos) this._processVideo(current);
    });
  }

  _processVideo(video) {
    if (!video.isConnected) {
      this._forgetVideo(video);
      return;
    }
    this.resolveVideoElement(video);
    if (!this._hasResizeHandle(video)) {
      this._videoHandleCleanups.get(video)?.();
      this._videoHandleCleanups.delete(video);
      const oldWrap = video.parentElement;
      if (oldWrap?.classList.contains("vp-video-wrap")) {
        // Preserve the user's width when repairing a stripped handle.
        video.setAttribute("width", String(parseInt(oldWrap.style.width, 10) || 600));
        oldWrap.replaceWith(video);
      }
      video.removeAttribute("data-vp-resizable");
      this._attachResizeHandle(video);
    }
    this._videoSources.set(video, video.getAttribute("src"));
  }

  _forgetVideo(video) {
    this._unresolvedVideos.delete(video);
    this._videoHandleCleanups.get(video)?.();
    this._videoHandleCleanups.delete(video);
    this._videoSources.delete(video);
    video.removeAttribute("data-vp-resizable");
  }

  scanAndResolveVideos() {
    if (this._unloaded) return;
    for (const video of document.body.querySelectorAll("video")) this._queueVideo(video);
  }

  _retryUnresolvedVideos(file, oldPath) {
    if (this._unloaded) return;
    const names = file ? [file.name, oldPath?.split("/").pop()] : null;
    for (const video of this._unresolvedVideos) {
      if (!video.isConnected) { this._forgetVideo(video); continue; }
      const src = video.getAttribute("src") || "";
      const name = src.split("/").pop().split("\\").pop();
      if (!names || names.includes(name)) this._queueVideo(video, true);
    }
  }

  resolveVideoElement(videoEl) {
    const src = videoEl.getAttribute("src");
    this._unresolvedVideos.delete(videoEl);
    if (videoEl.hasAttribute("data-vp-resolved") && this._resolvedSources.get(videoEl) === src) return;
    // A new source on an existing element must not inherit its old resolved flag.
    videoEl.removeAttribute("data-vp-resolved");
    videoEl.removeAttribute("data-vp-original-src");
    if (!src || /^(https?:|data:|app:|blob:|file:|obsidian:)/i.test(src)) return;
    const shortName = src.split("/").pop().split("\\").pop();
    const file = this.app.metadataCache.getFirstLinkpathDest(shortName, "");
    if (file instanceof TFile) {
      const resourcePath = this.app.vault.getResourcePath(file);
      videoEl.setAttribute("data-vp-original-src", src);
      if (src !== resourcePath) videoEl.src = resourcePath;
      this._resolvedSources.set(videoEl, videoEl.getAttribute("src"));
      videoEl.setAttribute("data-vp-resolved", "1");
    } else {
      this._unresolvedVideos.add(videoEl);
    }
  }

  /* ── Resize handle ──────────────────────────────────────────────── */

  _attachResizeHandle(videoEl) {
    const document = videoEl.ownerDocument;
    const window = document.defaultView;
    if (videoEl.hasAttribute("data-vp-resizable")) return;
    videoEl.setAttribute("data-vp-resizable", "1");

    // Wrap the video in a relative container
    const wrap = document.createElement("span");
    wrap.className = "vp-video-wrap";

    const initWidth = parseInt(videoEl.getAttribute("width"), 10) || this._videoWidths.get(videoEl) || videoEl.getBoundingClientRect().width || 600;
    wrap.style.width = initWidth + "px";
    this._videoWidths.set(videoEl, initWidth);

    videoEl.parentNode.insertBefore(wrap, videoEl);
    wrap.appendChild(videoEl);

    videoEl.style.width = "100%";
    videoEl.removeAttribute("width");

    // Handle
    const handle = document.createElement("div");
    handle.className = "vp-resize-handle";
    wrap.appendChild(handle);

    // Badge
    const badge = document.createElement("div");
    badge.className = "vp-resize-badge";
    wrap.appendChild(badge);

    // ── Drag state ──
    let dragging = false;
    let startX = 0;
    let startW = 0;
    let overlay = null;
    let badgeTimer = null;
    let pendingSwallowCleanup = null;

    const killSelect = (e) => { e.preventDefault(); return false; };

    // The overlay blocks everything underneath during drag.
    // Pointer capture stays on the handle the entire time so events
    // always route there — the overlay is purely a click/selection shield.
    const createOverlay = () => {
      if (overlay) return;
      overlay = document.createElement("div");
      overlay.className = "vp-drag-overlay";
      document.body.appendChild(overlay);
      overlay.addEventListener("selectstart", killSelect, true);
    };

    const removeOverlay = () => {
      if (overlay) {
        overlay.removeEventListener("selectstart", killSelect, true);
        overlay.remove();
        overlay = null;
      }
    };

    const onDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      dragging = true;

      startX = e.clientX;
      startW = wrap.getBoundingClientRect().width;

      // Pointer capture: ALL pointer events route to the handle,
      // no matter where the cursor goes. This is the key to reliability.
      if (e.pointerId !== undefined) {
        handle.setPointerCapture(e.pointerId);
      }

      // Spawn overlay immediately to block CodeMirror/Canvas
      createOverlay();

      badge.textContent = Math.round(startW) + "px";
      badge.classList.add("vp-show");
      handle.classList.add("vp-active");

      document.addEventListener("selectstart", killSelect, true);
      document.body.style.userSelect = "none";
      document.body.style.webkitUserSelect = "none";
    };

    const onMove = (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const dx = e.clientX - startX;
      let w = Math.round(startW + dx);
      w = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w));
      wrap.style.width = w + "px";
      this._videoWidths.set(videoEl, w);
      badge.textContent = w + "px";
    };

    const onUp = (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      dragging = false;

      if (e.pointerId !== undefined) {
        try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
      }

      // Swallow the synthesized `click` the browser fires right after this
      // pointerup. Without this, the click lands on the video underneath and
      // Obsidian selects the embed, which makes Live Preview swap to raw
      // source. Armed before the overlay is removed so the click is caught
      // whether it targets the overlay, the handle, or the video.
      const swallowClick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        cleanupSwallow();
      };
      pendingSwallowCleanup?.();
      const cleanupSwallow = () => {
        pendingSwallowCleanup = null;
        document.removeEventListener("click", swallowClick, true);
        clearTimeout(swallowTimer);
      };
      const swallowTimer = setTimeout(cleanupSwallow, 400);
      document.addEventListener("click", swallowClick, true);
      pendingSwallowCleanup = cleanupSwallow;

      removeOverlay();
      document.removeEventListener("selectstart", killSelect, true);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.body.style.webkitUserSelect = "";
      handle.classList.remove("vp-active");

      const finalW = Math.round(wrap.getBoundingClientRect().width);
      badge.textContent = finalW + "px";
      if (badgeTimer !== null) clearTimeout(badgeTimer);
      badgeTimer = setTimeout(() => { badgeTimer = null; badge.classList.remove("vp-show"); }, 600);

      this._persistWidth(videoEl, finalW);

      // Clear stray selection
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
    };

    // ALL events go through the handle via pointer capture
    handle.addEventListener("pointerdown", onDown, true);
    handle.addEventListener("pointermove", onMove, true);
    handle.addEventListener("pointerup", onUp, true);
    handle.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }, true);
    handle.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }, true);
    handle.addEventListener("selectstart", killSelect, true);

    this._videoHandleCleanups.set(videoEl, () => {
      if (badgeTimer !== null) clearTimeout(badgeTimer);
      pendingSwallowCleanup?.();
      document.removeEventListener("selectstart", killSelect, true);
      if (dragging) {
        document.body.style.userSelect = "";
        document.body.style.webkitUserSelect = "";
        dragging = false;
      }
      handle.removeEventListener("pointerdown", onDown, true);
      handle.removeEventListener("pointermove", onMove, true);
      handle.removeEventListener("pointerup", onUp, true);
      handle.remove();
      badge.remove();
      removeOverlay();
    });
  }

  /* ── Persist width back to source ───────────────────────────────── */

  async _persistWidth(videoEl, newWidth) {
    const srcAttr = videoEl.getAttribute("data-vp-original-src") || videoEl.getAttribute("src") || "";
    let fileName = srcAttr;
    try {
      fileName = decodeURIComponent(srcAttr).split("/").pop().split("\\").pop().split("?")[0];
    } catch (_) {}

    if (!fileName) return;

    // Try markdown view first
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view && view.file) {
      await this._rewriteWidthInFile(view.file, fileName, newWidth);
      return;
    }

    // Try canvas
    const isCanvas = this.app.workspace.activeLeaf?.view?.getViewType() === "canvas";
    if (isCanvas) {
      const canvasView = this.app.workspace.activeLeaf.view;
      const canvas = canvasView?.canvas;
      if (!canvas) return;

      const nodeEl = videoEl.closest(".canvas-node");
      if (!nodeEl || !canvas.nodes) return;

      for (const node of canvas.nodes.values()) {
        if (node.nodeEl === nodeEl) {
          if (node.text !== undefined) {
            const newText = this._replaceWidthInText(node.text, fileName, newWidth);
            if (newText !== node.text) {
              node.setText(newText);
              canvas.requestSave();
            }
          } else if (node.file) {
            const f = this.app.vault.getAbstractFileByPath(node.file);
            if (f instanceof TFile) {
              await this._rewriteWidthInFile(f, fileName, newWidth);
            }
          }
          break;
        }
      }
    }
  }

  async _rewriteWidthInFile(file, fileName, newWidth) {
    try {
      const txt = await this.app.vault.read(file);
      const newTxt = this._replaceWidthInText(txt, fileName, newWidth);
      if (newTxt !== txt) {
        await this.app.vault.modify(file, newTxt);
      }
    } catch (err) {
      console.error("[VideoPaster] Failed to persist width:", err);
    }
  }

  _replaceWidthInText(text, fileName, newWidth) {
    const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(
      `(<video\\b[^>]*?src=["'][^"']*?${escaped}["'][^>]*?width=["'])([0-9]+)(["'][^>]*?>)`,
      "gi"
    );
    let result = text.replace(re, `$1${newWidth}$3`);

    const re2 = new RegExp(
      `(<video\\b[^>]*?width=["'])([0-9]+)(["'][^>]*?src=["'][^"']*?${escaped}["'][^>]*?>)`,
      "gi"
    );
    result = result.replace(re2, `$1${newWidth}$3`);

    return result;
  }
}
