var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// src/svg-source.js
var require_svg_source = __commonJS({
  "src/svg-source.js"(exports2, module2) {
    var svgNamespace = "http://www.w3.org/2000/svg";
    var unqualifiedRoot = /^(?:\s+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE\s[^>]*>)*<svg(?=[\s/>])/;
    function clipboardSvg2(text, parser) {
      let source = text.trim();
      if (!source.startsWith("<") || !/<(?:[\w.-]+:)?svg(?=[\s/>])/.test(source)) return null;
      const document = parser.parseFromString(source, "image/svg+xml");
      const root = document.documentElement;
      if (root?.localName !== "svg" || document.getElementsByTagNameNS("*", "parsererror").length) return null;
      if (root.namespaceURI !== svgNamespace) {
        if (root.namespaceURI !== null || root.hasAttribute("xmlns")) return null;
        const opening = source.match(unqualifiedRoot)?.[0];
        if (!opening) return null;
        source = `${opening} xmlns="${svgNamespace}"${source.slice(opening.length)}`;
      }
      return source.replace(/^<\?xml\s[^?]*\?>/, (declaration) => declaration.replace(/\bencoding\s*=\s*(['"])([^'"]*)\1/, (original, _quote, encoding) => /^utf-8$/i.test(encoding) ? original : 'encoding="UTF-8"'));
    }
    module2.exports = { clipboardSvg: clipboardSvg2 };
  }
});

// src/main.js
var { Notice, Plugin, editorInfoField } = require("obsidian");
var { isolateHistory } = require("@codemirror/commands");
var { Prec } = require("@codemirror/state");
var { EditorView, ViewPlugin } = require("@codemirror/view");
var { clipboardSvg } = require_svg_source();
module.exports = class SvgPaste extends Plugin {
  onload() {
    const app = this.app;
    let queue = Promise.resolve();
    const enqueue = (task) => {
      queue = queue.then(task).catch((error) => {
        console.error("[SVG Paste]", error);
        new Notice("SVG Paste could not complete the paste.");
      });
    };
    const extension = ViewPlugin.define((view) => new PasteEditor(app, view, enqueue), {
      eventHandlers: {
        paste(event) {
          return this.paste(event);
        }
      }
    });
    this.registerEditorExtension(Prec.highest(extension));
  }
};
function pasteSource(app, view) {
  const note = view.state.field(editorInfoField, false)?.file;
  if (note?.extension === "md") return { file: note, card: null };
  const card = view.dom.closest(".canvas-node-content") ?? view.dom.ownerDocument.defaultView?.frameElement?.closest(".canvas-node-content");
  if (!card) return null;
  const leaf = app.workspace.getLeavesOfType("canvas").find((leaf2) => leaf2.view.contentEl?.contains(card));
  const file = leaf?.view.file;
  return file?.extension === "canvas" ? { file, card } : null;
}
var PasteEditor = class {
  constructor(app, view, enqueue) {
    this.app = app;
    this.view = view;
    this.enqueue = enqueue;
    this.pending = /* @__PURE__ */ new Set();
  }
  paste(event) {
    const { clipboardData } = event;
    const { state, dom } = this.view;
    if (event.defaultPrevented || !event.cancelable || !clipboardData || clipboardData.files.length || state.readOnly || !state.facet(EditorView.editable) || state.selection.ranges.length !== 1) return false;
    const target = pasteSource(this.app, this.view);
    if (!target) return false;
    const svg = clipboardSvg(clipboardData.getData("text/plain"), new dom.ownerDocument.defaultView.DOMParser());
    if (svg === null) return false;
    const { from, to } = state.selection.main;
    const job = { ...target, sourcePath: target.file.path, from, to };
    this.pending.add(job);
    event.preventDefault();
    event.stopPropagation();
    this.enqueue(() => this.save(svg, job));
    return true;
  }
  update(update) {
    if (!update.docChanged) return;
    const ownPaste = update.transactions.length === 1 && update.transactions[0].isUserEvent("input.paste.svg");
    for (const job of this.pending) {
      const { from, to } = job;
      let repeatedPasteEnd;
      update.changes.iterChangedRanges((start, end, _newStart, newEnd) => {
        if (start < to && end > from) {
          if (ownPaste && start === from && end === to) repeatedPasteEnd = newEnd;
          else this.pending.delete(job);
        }
      });
      if (repeatedPasteEnd !== void 0) {
        job.from = job.to = repeatedPasteEnd;
        continue;
      }
      job.from = update.changes.mapPos(from, 1);
      job.to = from === to ? job.from : update.changes.mapPos(to, -1);
    }
  }
  destroy() {
    this.pending.clear();
  }
  async save(svg, job) {
    const { fileManager, vault, metadataCache } = this.app;
    let file;
    try {
      const path = await fileManager.getAvailablePathForAttachment("image.svg", job.sourcePath);
      file = await vault.createBinary(path, new TextEncoder().encode(svg).buffer);
    } catch (error) {
      console.error("[SVG Paste] Could not save attachment", error);
      this.pending.delete(job);
      new Notice("Could not save SVG. Try pasting again.");
      return;
    }
    try {
      if (this.pending.delete(job) && this.insert(job, file, metadataCache)) return;
    } catch (error) {
      console.error("[SVG Paste] Could not insert embed", error);
    }
    new Notice(`SVG saved to ${file.path}. Insert its embed where you want it.`);
  }
  insert(job, file, metadataCache) {
    const { view } = this;
    const target = pasteSource(this.app, view);
    if (!view.dom.isConnected || view.state.readOnly || target?.file !== job.file || target.card !== job.card || target.file.path !== job.sourcePath) return false;
    const link = metadataCache.fileToLinktext(file, job.sourcePath);
    const existing = metadataCache.getFirstLinkpathDest(link, job.sourcePath);
    const embed = `![[${existing && existing.path !== file.path ? file.path : link}]]`;
    const { from, to } = job;
    const selection = view.state.selection;
    const stillAtPaste = selection.ranges.length === 1 && selection.main.from === from && selection.main.to === to;
    view.dispatch({
      changes: { from, to, insert: embed },
      selection: stillAtPaste ? { anchor: from + embed.length } : void 0,
      scrollIntoView: stillAtPaste && view.hasFocus,
      annotations: isolateHistory.of("full"),
      userEvent: "input.paste.svg"
    });
    return true;
  }
};
