const { Modal } = require("obsidian");
const { EditorState, Prec, Compartment } = require("@codemirror/state");
const { EditorView, keymap, drawSelection } = require("@codemirror/view");
const { history, historyKeymap, defaultKeymap } = require("@codemirror/commands");
const { vim, Vim, getCM } = require("@replit/codemirror-vim");
const { installCodeMirrorEscapeScope, exitInsertMode } = require("./CodeMirrorEscapeScope.js");
const { flashFieldExtension, registerFlashField } = require("./flash-fields.js");
const { normalizeModifiedDate } = require("../domain/canvas-node-dates.js");

const dateNumberKeys = new Map([
  ["a", { key: "<TagStudioDateIncrement>", step: 1 }],
  ["x", { key: "<TagStudioDateDecrement>", step: -1 }]
]);

Vim.defineAction("tagStudioAdjustDateNumber", (cm, { repeat, step }) => {
  if (cm.getOption("readOnly") || !cm.getWrapperElement().closest(".tagstudio-date-editor")) return;
  const { line, ch } = cm.getCursor();
  // Hyphens and offset signs are separators. All date and time fields use decimal.
  for (const match of cm.getLine(line).matchAll(/\d+/g)) {
    const from = match.index;
    const to = from + match[0].length;
    if (ch >= to) continue;
    const value = Math.max(0, Number(match[0]) + repeat * step);
    if (!Number.isSafeInteger(value)) return;
    const text = String(value).padStart(match[0].length, "0");
    if (text !== match[0]) cm.replaceRange(text, { line, ch: from }, { line, ch: to });
    cm.setCursor(line, from + text.length - 1);
    return;
  }
});

// Use Vim actions for numeric counts and repeat, with keys sent only by the date editor.
for (const { key, step } of dateNumberKeys.values()) {
  Vim.mapCommand(key, "action", "tagStudioAdjustDateNumber", { step }, { context: "normal", isEdit: true });
}

function editableDate(value) {
  if (value == null) return "";
  if (typeof value === "string" && value.length === 10) return value;
  const date = new Date(value);
  const pad = (number, width = 2) => String(number).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

class CanvasNodeDateEditor extends Modal {
  constructor(plugin, options) {
    super(plugin.app);
    this.options = options;
    this.closed = false;
    this.saving = null;
  }

  onOpen() {
    this.modalEl.classList.add("tagstudio-date-editor");
    const doc = this.contentEl.ownerDocument;
    const element = (tag, text, parent = this.contentEl) => {
      const el = doc.createElement(tag);
      if (text) el.textContent = text;
      parent.appendChild(el);
      return el;
    };
    element("h3", `Edit ${this.options.label}`);
    element("p", "Enter saves · Esc in Normal mode cancels · Leaving saves");
    const host = element("div");
    const controls = element("div");
    controls.className = "tagstudio-date-editor-controls";
    for (const [index, name] of ["Date", "Time", "All"].entries()) {
      const button = element("button", `${name} (Ctrl+${index + 1})`, controls);
      button.type = "button";
      button.addEventListener("click", () => this.selectPart(index));
    }
    const done = element("button", "Done", controls);
    done.type = "button";
    done.addEventListener("click", () => { void this.finish(); });
    this.cancelButton = element("button", "Cancel", controls);
    this.cancelButton.type = "button";
    this.cancelButton.addEventListener("click", () => this.dismiss());
    this.conflictButton = element("button", this.options.conflictLabel, controls);
    this.conflictButton.type = "button";
    this.conflictButton.hidden = true;
    this.conflictButton.addEventListener("click", () => {
      this.options.resolveConflict?.(this.conflict);
      void this.finish();
    });
    this.error = element("div");
    this.error.className = "tagstudio-card-dates-error";
    this.error.setAttribute("role", "alert");
    this.editable = new Compartment();
    const state = EditorState.create({
      doc: editableDate(this.options.value),
      extensions: [
        history(), drawSelection(), vim(), this.editable.of([]), flashFieldExtension,
        Prec.highest(keymap.of([{ key: "Enter", run: () => { void this.finish(); return true; } }])),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorState.transactionFilter.of(transaction => transaction.newDoc.lines > 1 ? [] : transaction),
        EditorView.contentAttributes.of({ "aria-label": `${this.options.label} to edit` }),
        EditorView.theme({ ".cm-content": { padding: "8px", fontFamily: "monospace" }, ".cm-scroller": { overflowX: "auto" } })
      ]
    });
    this.view = new EditorView({ state, parent: host });
    this.unregisterFlash = registerFlashField(this.app, this.view);
    const cm = getCM(this.view);
    // Wrap only this editor's command prompt; other Vim editors keep their commands.
    const openDialog = cm.openDialog;
    cm.openDialog = (template, callback, options) => openDialog.call(cm, template, value => {
      const command = value.trim();
      if (template.textContent.startsWith(":")) {
        if (/^(?:q(?:uit)?!?|wq!?|x(?:it)?!?)$/.test(command)) { void this.finish(); return; }
        if (/^w(?:rite)?!?$/.test(command)) { void this.finish(false); return; }
      }
      callback?.(value);
    }, options);
    const escape = () => {
      if (this.saving) return true;
      const state = cm.state.vim;
      if (!this.view.state.doc.toString().trim()) this.dismiss();
      else if (state?.insertMode) exitInsertMode(this.view);
      else if (state?.visualMode) Vim.handleKey(cm, "<Esc>");
      else this.dismiss();
      return true;
    };
    const key = event => {
      if (event.ctrlKey && !event.altKey && !event.metaKey && /^[123]$/.test(event.key)) {
        this.selectPart(Number(event.key) - 1);
        return true;
      }
      const adjustment = dateNumberKeys.get(event.key);
      const vimState = cm.state.vim;
      if (adjustment && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
        && vimState && !vimState.insertMode && !vimState.visualMode && this.view.contentDOM.contains(event.target)) {
        Vim.handleKey(cm, adjustment.key, "user");
        return true;
      }
      // Enter inside a Vim command prompt belongs to that prompt.
      if (event.key === "Enter" && this.view.contentDOM.contains(event.target)) { void this.finish(); return true; }
      return false;
    };
    this.cleanupScope = installCodeMirrorEscapeScope(this.app, this.view, this.modalEl, event => {
      if (event.target?.closest?.(".cm-dialog")) return false;
      return escape();
    }, this.modalEl, key);
    this.keyListener = event => {
      if (key(event)) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    this.modalEl.addEventListener("keydown", this.keyListener, true);
    this.focusListener = event => {
      if (!this.containerEl.contains(event.target)) void this.finish();
    };
    doc.addEventListener("focusin", this.focusListener);
    this.selectPart(2);
  }

  selectPart(part) {
    if (!this.view || this.saving) return;
    let text = this.view.state.doc.toString();
    if (part !== 2) {
      const normalized = normalizeModifiedDate(text);
      if (normalized) {
        const formatted = editableDate(normalized);
        if (formatted !== text) this.view.dispatch({ changes: { from: 0, to: text.length, insert: formatted } });
        text = formatted;
      }
    }
    if (part === 1 && /^\d{4}-\d{2}-\d{2}$/.test(text)) {
      this.view.dispatch({ changes: { from: text.length, insert: " 00:00:00" } });
      text = this.view.state.doc.toString();
    }
    const match = /^(\d{4}-\d{2}-\d{2})[ T_](\d{2}[:-]\d{2}(?:[:-]\d{2}(?:\.\d{1,3})?)?)/.exec(text);
    const from = part === 1 && match ? match[1].length + 1 : 0;
    const to = part === 0 && match ? match[1].length : part === 1 && match ? from + match[2].length : text.length;
    const cm = getCM(this.view);
    if (!cm.state.vim?.insertMode) Vim.handleKey(cm, "i");
    this.view.dispatch({ selection: { anchor: from, head: to } });
    this.view.focus();
  }

  finish(close = true) {
    if (this.closed) return Promise.resolve(true);
    if (this.saving) return this.saving.then(ok => ok && close ? this.finish() : ok);
    const value = this.view.state.doc.toString();
    if (!value.trim()) {
      if (close) this.dismiss();
      return Promise.resolve(close);
    }
    this.error.textContent = "";
    this.conflictButton.hidden = true;
    this.cancelButton.disabled = true;
    this.view.dispatch({ effects: this.editable.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)]) });
    // Keep the draft available when a save fails.
    this.saving = Promise.resolve().then(() => this.options.save(value)).then(() => {
      if (close) this.dismiss();
      return true;
    }, failure => {
      this.error.textContent = failure.message;
      this.conflict = failure;
      this.conflictButton.hidden = failure.code !== "DATE_CONFLICT" || !this.options.resolveConflict;
      return false;
    }).finally(() => {
      this.saving = null;
      if (!this.closed) {
        this.cancelButton.disabled = false;
        this.view.dispatch({ effects: this.editable.reconfigure([]) });
        if (this.error.textContent) this.view.focus();
      }
    });
    return this.saving;
  }

  dismiss() {
    this.closed = true;
    super.close();
  }

  close() { return this.view ? this.finish() : super.close(); }

  onClose() {
    this.unregisterFlash?.();
    this.cleanupScope?.();
    this.modalEl.removeEventListener("keydown", this.keyListener, true);
    this.contentEl.ownerDocument.removeEventListener("focusin", this.focusListener);
    this.view?.destroy();
    this.options.onClose?.();
    this.contentEl.replaceChildren();
  }
}

async function openCanvasNodeDateEditor(plugin, options) {
  const service = plugin.canvasNodeDates;
  if (!service?.canWrite(options.path)) return;
  if (service.dateEditor && !await service.dateEditor.finish()) return;
  const editor = new CanvasNodeDateEditor(plugin, { ...options, onClose: () => {
    if (service.dateEditor === editor) service.dateEditor = null;
    options.onClose?.();
  } });
  service.dateEditor = editor;
  editor.open();
  return editor;
}

module.exports = { CanvasNodeDateEditor, openCanvasNodeDateEditor, editableDate };
