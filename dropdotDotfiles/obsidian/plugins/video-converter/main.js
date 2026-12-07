/*
 * Video Converter Plugin for Obsidian
 * Drag-resize any video file in markdown notes AND canvas.
 * Supports: mp4, webm, mov, mkv, avi, ogv, m4v, flv, wmv, 3gp, ts, m2ts, mpeg, mpg
 */

const { Plugin, MarkdownView, PluginSettingTab, Setting, Notice, ItemView } = require("obsidian");

const VIDEO_EXTENSIONS = new Set([
  "mp4", "webm", "mov", "mkv", "avi", "ogv", "m4v",
  "flv", "wmv", "3gp", "ts", "m2ts", "mpeg", "mpg",
]);

const MIN_WIDTH = 50;
const MAX_WIDTH = 3840;
const HANDLE_W = 8; // slim handle

const DEFAULT_SETTINGS = {
  defaultWidth: 0,
  showControls: true,
  autoplay: false,
  loop: false,
  muted: false,
  handleColor: "#7c5cfc",
};

/* ── tiny helpers ─────────────────────────────────────────────────── */

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function hexToRgba(hex, a) {
  let r = 0, g = 0, b = 0;
  if (hex.length === 4) { r = parseInt(hex[1] + hex[1], 16); g = parseInt(hex[2] + hex[2], 16); b = parseInt(hex[3] + hex[3], 16); }
  else if (hex.length === 7) { r = parseInt(hex.slice(1, 3), 16); g = parseInt(hex.slice(3, 5), 16); b = parseInt(hex.slice(5, 7), 16); }
  return `rgba(${r},${g},${b},${a})`;
}

function findLinkInLine(line, fileName) {
  const esc = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let m;
  const wl = new RegExp(`!\\[\\[[^\\]]*?${esc}(?:\\|[^\\]]*)?\\]\\]`, "g");
  if ((m = wl.exec(line))) return { start: m.index, end: m.index + m[0].length, raw: m[0] };
  const md = new RegExp(`!\\[[^\\]]*\\]\\([^)]*?${esc}[^)]*\\)`, "g");
  if ((m = md.exec(line))) return { start: m.index, end: m.index + m[0].length, raw: m[0] };
  return null;
}

function setWikilinkWidth(raw, w) {
  const m = raw.match(/^(!\[\[)([^|\]]+)(?:\|[^\]]*)?(\]\])$/);
  return m ? `${m[1]}${m[2]}|${w}${m[3]}` : raw;
}

/* ── grip SVG (small) ─────────────────────────────────────────────── */

const GRIP_SVG = `<svg width="4" height="16" viewBox="0 0 4 16" fill="none"
  xmlns="http://www.w3.org/2000/svg" style="pointer-events:none">
  <circle cx="1.5" cy="3"  r="1" fill="white" opacity="0.85"/>
  <circle cx="1.5" cy="8"  r="1" fill="white" opacity="0.85"/>
  <circle cx="1.5" cy="13" r="1" fill="white" opacity="0.85"/>
</svg>`;

/* ══════════════════════════════════════════════════════════════════
   MAIN PLUGIN
   ══════════════════════════════════════════════════════════════════ */

module.exports = class VideoConverterPlugin extends Plugin {
  settings = DEFAULT_SETTINGS;
  _cleanups = [];
  _observers = [];

  async onload() {
    await this.loadSettings();
    this.addSettingTab(new VCSettingTab(this.app, this));
    this._injectCSS();

    this._debouncedScan = debounce(() => this._scanAll(), 250);

    this.registerEvent(this.app.workspace.on("layout-change", this._debouncedScan));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => setTimeout(() => this._scanAll(), 350)));
    this.registerEvent(this.app.workspace.on("file-open", () => setTimeout(() => this._scanAll(), 400)));

    // initial passes — Obsidian renders lazily
    this.registerInterval(window.setTimeout(() => this._scanAll(), 800));
    this.registerInterval(window.setTimeout(() => this._scanAll(), 2500));

    console.log("[VideoConverter] loaded ✓");
  }

  onunload() {
    this._cleanups.forEach(fn => { try { fn(); } catch (_) { } });
    this._cleanups = [];
    this._observers.forEach(o => o.disconnect());
    this._observers = [];
    document.querySelectorAll(".vc-handle, .vc-badge").forEach(el => el.remove());
    document.querySelectorAll("[data-vc]").forEach(el => {
      el.removeAttribute("data-vc");
      el.style.removeProperty("--vc-c");
      el.style.removeProperty("--vc-ch");
    });
    document.getElementById("vc-styles")?.remove();
    console.log("[VideoConverter] unloaded");
  }

  async loadSettings() { this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData()); }
  async saveSettings() { await this.saveData(this.settings); }

  /* ── CSS injection ─────────────────────────────────────────────── */

  _injectCSS() {
    if (document.getElementById("vc-styles")) return;
    const s = document.createElement("style");
    s.id = "vc-styles";
    s.textContent = `
/* Video Converter */
[data-vc] { position:relative !important; display:inline-block !important; }

.vc-handle {
  position:absolute; top:0; bottom:0; width:8px;
  cursor:ew-resize; z-index:9999;
  display:flex; align-items:center; justify-content:center;
  opacity:0; background:transparent;
  transition:background .12s ease, opacity .12s ease;
  touch-action:none;
}
.vc-handle.vc-r { right:0; border-radius:0 3px 3px 0; }
.vc-handle.vc-l { left:0;  border-radius:3px 0 0 3px; }

/* show on hover */
[data-vc] > .vc-handle {
  opacity: 1 !important; 
  background: rgba(255, 0, 0, 0.8) !important; /* DEBUG RED */
}
.vc-handle:hover, .vc-handle.vc-active {
  background: rgba(255, 0, 0, 1) !important;
}

/* subtle outline on hover */
[data-vc]:hover {
  outline:1.5px solid rgba(124,92,252,.35);
  outline-offset:-1px; border-radius:3px;
}

/* badge */
.vc-badge {
  position:absolute; top:6px; left:50%; transform:translateX(-50%);
  background:rgba(0,0,0,.7); color:#fff;
  font:11px/1 ui-monospace,"SF Mono",monospace;
  padding:2px 8px; border-radius:5px;
  opacity:0; pointer-events:none; z-index:101;
  transition:opacity .1s ease; backdrop-filter:blur(3px);
  white-space:nowrap;
}
.vc-badge.vc-show { opacity:1; }

[data-vc] video { display:block; width:100%; height:auto; }

/* In canvas: video can be independently sized (not forced to 100% of node) */
.canvas-node [data-vc] video { width:auto; max-width:100%; }

`;
    document.head.appendChild(s);
  }

  /* ── scanning ───────────────────────────────────────────────────── */

  _scanAll() {
    this.app.workspace.iterateAllLeaves(leaf => {
      const view = leaf.view;
      if (!view) return;

      const vtype = view.getViewType?.() || "";

      if (view instanceof MarkdownView) {
        // covers both Reading view and Live Preview
        this._observeRoot(view.contentEl, { view, mode: "markdown" });
      }
      else if (vtype === "canvas" && view.canvas) {
        // Canvas view – the whole container
        const root = view.contentEl || view.containerEl;
        if (root) this._observeRoot(root, { view, mode: "canvas" });
      }
    });
  }

  _observeRoot(root, ctx) {
    this._decorateVideos(root, ctx);

    // Bulletproof global interval
    if (!this.__globalVcInterval) {
      this.__globalVcInterval = setInterval(() => {
        // Find ALL videos AND video embeds (in case the video tag is hidden in an iframe or shadow DOM)
        const vids = document.body.querySelectorAll("video, .internal-embed[src$='.mp4'], .internal-embed[src$='.webm'], .internal-embed[src$='.mov'], .internal-embed[src$='.mkv'], .internal-embed.video-embed");

        for (const v of vids) {
          let container = v.closest(".internal-embed") || v;
          if (container.tagName !== "DIV" && v.parentElement) {
            container = v.closest(".internal-embed") || v.parentElement;
          }

          let hasHandles = container && container.querySelector(".vc-handle");

          if (!v.hasAttribute("data-vc-handled") || !hasHandles) {
            const activeLeaf = this.app.workspace.activeLeaf;
            const mode = activeLeaf?.view?.getViewType?.() === "canvas" ? "canvas" : "markdown";

            if (container) {
              container.removeAttribute("data-vc");
              const oldHandles = container.querySelectorAll(".vc-handle, .vc-badge");
              oldHandles.forEach(h => h.remove());
            }

            this._attach(v, { view: activeLeaf?.view, mode });
          } else {
            if (!v.dataset.notifiedSkip) {
              v.dataset.notifiedSkip = "1";
              new Notice("Debug: Found video, but it already has handles in the DOM.");
            }
          }
        }
      }, 500);
      this._cleanups.push(() => clearInterval(this.__globalVcInterval));
    }
  }

  _decorateVideos(root, ctx) {
    const vids = root.querySelectorAll("video:not([data-vc-handled])");
    for (const v of vids) this._attach(v, ctx);
  }

  /* ── attach handles to one <video> ─────────────────────────────── */

  _attach(videoEl, ctx) {
    new Notice("Debug: _attach is running for a video.");
    videoEl.setAttribute("data-vc-handled", "1");

    // apply user prefs only if it's actually a video tag
    if (videoEl.tagName === "VIDEO") {
      if (this.settings.showControls) videoEl.setAttribute("controls", "");
      else videoEl.removeAttribute("controls");
      videoEl.loop = this.settings.loop;
      videoEl.muted = this.settings.muted || this.settings.autoplay;
      if (this.settings.autoplay) { videoEl.autoplay = true; videoEl.muted = true; }
    }

    // container = the embed wrapper OR direct parent
    let container = videoEl.closest(".internal-embed") || videoEl;
    if (container.tagName !== "DIV" && videoEl.parentElement) {
      container = videoEl.closest(".internal-embed") || videoEl.parentElement;
    }
    if (!container || container.hasAttribute("data-vc")) return;
    container.setAttribute("data-vc", "1");

    // handle color vars
    const c = this.settings.handleColor || "#7c5cfc";
    container.style.setProperty("--vc-c", hexToRgba(c, .5));
    container.style.setProperty("--vc-ch", hexToRgba(c, .85));

    // figure out initial width
    const isCanvas = ctx.mode === "canvas";
    let initW = this._readWidth(container);
    if (initW && !isCanvas) {
      container.style.width = initW + "px";
      container.style.maxWidth = "100%";
    }
    if (isCanvas) {
      // In canvas: let video have its own explicit width, don't touch the container/node
      videoEl.style.width = "";
      videoEl.style.maxWidth = "100%";
    }

    // file name (for markdown link rewriting)
    const fileName = this._fileName(videoEl);

    // ── handles ──
    const rh = this._mkHandle("vc-r");
    const lh = this._mkHandle("vc-l");
    container.appendChild(rh);
    container.appendChild(lh);

    // ── badge ──
    const badge = document.createElement("div");
    badge.className = "vc-badge";
    container.appendChild(badge);

    // ── canvas-specific: find the matching canvas node object ──
    let canvasNodeObj = null;
    if (isCanvas && ctx.view.canvas) {
      const nodeEl = videoEl.closest(".canvas-node");
      if (nodeEl && ctx.view.canvas.nodes) {
        for (const n of ctx.view.canvas.nodes.values()) {
          if (n.nodeEl === nodeEl) { canvasNodeObj = n; break; }
        }
      }
    }

    // The element we actually resize during drag:
    // - markdown: the container (.internal-embed)
    // - canvas: the <video> element directly (so the canvas node stays put)
    const resizeTarget = isCanvas ? videoEl : container;

    // ── drag state (pointer-capture based to block canvas node drag) ──
    let dragging = false, startX = 0, startW = 0, side = "r";
    let activeHandle = null;

    const down = (e, s, handle) => {
      // Block EVERYTHING — pointer, mouse, touch — so canvas never sees it
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      dragging = true; side = s; activeHandle = handle;
      startX = e.clientX;
      startW = resizeTarget.getBoundingClientRect().width;
      badge.textContent = Math.round(startW) + "px";
      badge.classList.add("vc-show");
      handle.classList.add("vc-active");

      // Pointer capture: routes ALL subsequent pointer events to this handle,
      // so the canvas drag system never receives them.
      if (e.pointerId !== undefined) {
        handle.setPointerCapture(e.pointerId);
      }

      document.body.style.cursor = "ew-resize";
      document.body.style.userSelect = "none";
    };

    const move = e => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const dx = e.clientX - startX;
      let w = Math.round(startW + (side === "r" ? dx : -dx));
      w = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w));
      resizeTarget.style.width = w + "px";
      resizeTarget.style.maxWidth = isCanvas ? "none" : "100%";
      badge.textContent = w + "px";
    };

    const up = e => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      dragging = false;

      if (activeHandle && e.pointerId !== undefined) {
        try { activeHandle.releasePointerCapture(e.pointerId); } catch (_) { }
      }

      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      rh.classList.remove("vc-active");
      lh.classList.remove("vc-active");
      activeHandle = null;

      const fw = Math.round(resizeTarget.getBoundingClientRect().width);
      badge.textContent = fw + "px";
      setTimeout(() => badge.classList.remove("vc-show"), 500);

      // persist (markdown only — canvas videos are CSS-only resize)
      if (ctx.mode === "markdown" && fileName && ctx.view) {
        this._writeMarkdownWidth(ctx.view, fileName, fw);
      } else if (ctx.mode === "canvas" && canvasNodeObj && ctx.view.canvas && fileName) {
        this._writeCanvasWidth(ctx.view.canvas, canvasNodeObj, fileName, fw);
      }
    };

    // Use pointer events — these fire before mouse events and can be captured
    rh.addEventListener("pointerdown", e => down(e, "r", rh), true);
    lh.addEventListener("pointerdown", e => down(e, "l", lh), true);
    rh.addEventListener("pointermove", move, true);
    lh.addEventListener("pointermove", move, true);
    rh.addEventListener("pointerup", up, true);
    lh.addEventListener("pointerup", up, true);

    // Also block mouse events from bubbling to canvas (belt-and-suspenders)
    const blockMouse = e => { if (dragging) { e.stopPropagation(); e.stopImmediatePropagation(); e.preventDefault(); } };
    rh.addEventListener("mousedown", blockMouse, true);
    lh.addEventListener("mousedown", blockMouse, true);

    this._cleanups.push(() => {
      rh.remove(); lh.remove(); badge.remove();
      container.removeAttribute("data-vc");
    });

    console.log("[VideoConverter] attached handles → ", fileName || videoEl.src?.slice(-40));
    new Notice("Video Converter attached: " + (fileName || "video"));
  }

  _mkHandle(cls) {
    const h = document.createElement("div");
    h.className = `vc-handle ${cls}`;
    h.innerHTML = GRIP_SVG;
    return h;
  }

  _fileName(videoEl) {
    try {
      const src = videoEl.src || videoEl.currentSrc || "";
      const dec = decodeURIComponent(src);
      return dec.split(/[/\\]/).pop().split("?")[0] || null;
    } catch (_) { return null; }
  }

  _readWidth(container) {
    const alt = container.getAttribute("alt") || "";
    let m = alt.match(/^(\d+)/);
    if (m) return parseInt(m[1], 10);
    const src = container.getAttribute("src") || "";
    m = src.match(/\|(\d+)/);
    if (m) return parseInt(m[1], 10);
    const w = container.getAttribute("width");
    if (w) return parseInt(w, 10);
    return null;
  }

  /* ── persist: Markdown ─────────────────────────────────────────── */

  async _writeMarkdownWidth(view, fileName, w) {
    const file = view.file;
    if (!file) return;
    try {
      const txt = await this.app.vault.read(file);
      const lines = txt.split("\n");
      let changed = false;
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].includes(fileName)) continue;
        const f = findLinkInLine(lines[i], fileName);
        if (!f) continue;
        const nw = setWikilinkWidth(f.raw, w);
        if (nw !== f.raw) {
          lines[i] = lines[i].slice(0, f.start) + nw + lines[i].slice(f.end);
          changed = true;
        } else {
          const bare = f.raw.match(/^(!\[\[)([^\]|]+)(\]\])$/);
          if (bare) {
            lines[i] = lines[i].slice(0, f.start) + `${bare[1]}${bare[2]}|${w}${bare[3]}` + lines[i].slice(f.end);
            changed = true;
          }
        }
        break;
      }
      if (changed) {
        await this.app.vault.modify(file, lines.join("\n"));
        console.log(`[VideoConverter] markdown width → ${w}px`);
      }
    } catch (e) {
      console.error("[VideoConverter]", e);
      new Notice("Video Converter: could not update width.");
    }
  }

  /* ── persist: Canvas ───────────────────────────────────────────── */

  _writeCanvasWidth(canvas, nodeObj, fileName, w) {
    if (nodeObj.type === "text" && nodeObj.text) {
      try {
        const lines = nodeObj.text.split("\n");
        let changed = false;
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].includes(fileName)) continue;
          const f = findLinkInLine(lines[i], fileName);
          if (!f) continue;
          const nw = setWikilinkWidth(f.raw, w);
          if (nw !== f.raw) {
            lines[i] = lines[i].slice(0, f.start) + nw + lines[i].slice(f.end);
            changed = true;
          } else {
            const bare = f.raw.match(/^(!\[\[)([^\]|]+)(\]\])$/);
            if (bare) {
              lines[i] = lines[i].slice(0, f.start) + `${bare[1]}${bare[2]}|${w}${bare[3]}` + lines[i].slice(f.end);
              changed = true;
            }
          }
          break;
        }
        if (changed) {
          const newText = lines.join("\n");
          // If the user is currently editing, we can try to update the editor directly
          if (nodeObj.child && nodeObj.child.editor) {
            // Let the mutation observer pick up the size, but just updating the text is safer
            // nodeObj.child.editor.setValue(newText);
          }
          nodeObj.setText(newText);
          canvas.requestSave();
          console.log(`[VideoConverter] canvas text node width → ${w}px`);
        }
      } catch (e) {
        console.error("[VideoConverter]", e);
      }
    } else if (nodeObj.type === "file") {
      const file = this.app.vault.getAbstractFileByPath(nodeObj.file);
      if (file) {
        this._writeMarkdownWidth({ file }, fileName, w);
      }
    }
  }
};

/* ── Settings tab ────────────────────────────────────────────────── */

class VCSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const { containerEl: c } = this;
    c.empty();
    c.createEl("h2", { text: "Video Converter" });

    new Setting(c).setName("Default width (px)")
      .setDesc("0 = natural size")
      .addText(t => t.setPlaceholder("0").setValue(String(this.plugin.settings.defaultWidth))
        .onChange(async v => { const n = parseInt(v, 10); this.plugin.settings.defaultWidth = isNaN(n) ? 0 : Math.max(0, n); await this.plugin.saveSettings(); }));

    new Setting(c).setName("Show video controls")
      .addToggle(t => t.setValue(this.plugin.settings.showControls)
        .onChange(async v => { this.plugin.settings.showControls = v; await this.plugin.saveSettings(); }));

    new Setting(c).setName("Autoplay").setDesc("Forces muted.")
      .addToggle(t => t.setValue(this.plugin.settings.autoplay)
        .onChange(async v => { this.plugin.settings.autoplay = v; await this.plugin.saveSettings(); }));

    new Setting(c).setName("Loop")
      .addToggle(t => t.setValue(this.plugin.settings.loop)
        .onChange(async v => { this.plugin.settings.loop = v; await this.plugin.saveSettings(); }));

    new Setting(c).setName("Muted")
      .addToggle(t => t.setValue(this.plugin.settings.muted)
        .onChange(async v => { this.plugin.settings.muted = v; await this.plugin.saveSettings(); }));

    new Setting(c).setName("Handle color")
      .addColorPicker(cp => cp.setValue(this.plugin.settings.handleColor)
        .onChange(async v => { this.plugin.settings.handleColor = v; await this.plugin.saveSettings(); }));
  }
}
