var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// src/usage-guide.js
var require_usage_guide = __commonJS({
  "src/usage-guide.js"(exports2, module2) {
    module2.exports = [
      "# Native Vim Surround",
      "",
      "Use these commands in Obsidian\u2019s built-in Vim mode, in an editable Markdown pane or while editing a native text card on a Canvas. Turn on **Settings \u2192 Editor \u2192 Vim key bindings** first.",
      "",
      "## Add a pair with `ys`",
      "",
      "Type `ys`, a Vim motion or text object, then one delimiter key. Vim resolves the motion and its count.",
      "",
      "| Starting text and cursor | Keys | Result |",
      "| --- | --- | --- |",
      "| `hello world`, cursor on `hello` | `ysiw)` | `(hello) world` |",
      "| `hello world`, cursor on `hello` | `ysiw(` | `( hello ) world` |",
      "| `hello world`, cursor on `hello` | `ys2w)` | Wrap the range Vim selects with its counted `2w` motion |",
      "| `hello world`, cursor on `hello` | `ys3iw]` | Wrap the range Vim selects with its counted text object |",
      "",
      "Try motions such as `w`, `$`, or `j`, and text objects such as `iw` (inner word) or `aw` (word with surrounding whitespace). The document changes after you enter a valid delimiter.",
      "",
      "## Delete a pair with `ds`",
      "",
      "Type `ds` and the delimiter identifying the pair. An enclosing pair takes priority. Counts choose enclosing pairs from the cursor outward, starting with the innermost.",
      "",
      "| Text and cursor | Keys | Result |",
      "| --- | --- | --- |",
      "| `(hello) world`, cursor on `hello` | `ds)` | `hello world` |",
      "| `(outer (hello))`, cursor on `hello` | `2ds)` | `outer (hello)` |",
      "| `go (hello)`, cursor on `go` | `ds)` | `go hello` |",
      "| `go (first) (second)`, cursor on `go` | `2ds)` | `go (first) second` |",
      "",
      "If no pair encloses the cursor, the command searches forward for complete pairs in opening order. Bracket pairs can span lines. Symmetric pairs, such as quotes, are matched on the cursor\u2019s line. A missing pair or requested count leaves the text unchanged. Search never wraps around to text before the cursor.",
      "",
      "## Change a pair with `cs`",
      "",
      "Type `cs`, the old delimiter, then the new delimiter. It follows the same enclosing-first and forward-search rules as `ds`.",
      "",
      "| Text and cursor | Keys | Result |",
      "| --- | --- | --- |",
      "| `(hello) world`, cursor on `hello` | `cs)[` | `[hello] world` |",
      "| `go (hello)`, cursor on `go` | `cs)(` | `go ( hello )` |",
      "| `go (first) (second)`, cursor on `go` | `2cs)]` | `go (first) [second]` |",
      "",
      "If the old delimiter has no matching pair, entering the new delimiter leaves the document unchanged.",
      "",
      "## Surround a Visual selection with `S`",
      "",
      "For a characterwise selection, press `v`, select text with Vim motions, then press `S` and a delimiter. The exact selection is wrapped, including its last character and backward selections.",
      "",
      '`one two` with `one` selected, then `S"` becomes `"one" two`.',
      "",
      "For a linewise selection, use `V` and motions, then `S` and a delimiter. The delimiters go on separate lines around the selected lines. Their indentation follows the first selected line. Existing text, newlines, and indentation are preserved.",
      "",
      "Visual block selection is unsupported and remains unchanged.",
      "",
      "## Delimiter spacing",
      "",
      "Opening bracket keys add one inner space on each side. Closing bracket keys create a tight pair.",
      "",
      "| Key | Result around `word` |",
      "| --- | --- |",
      "| `(`, `[`, `{`, `<` | `( word )`, `[ word ]`, `{ word }`, `< word >` |",
      "| `)`, `]`, `}`, `>` | `(word)`, `[word]`, `{word}`, `<word>` |",
      "| Quotes, backticks, or other printable single characters | `\"word\"`, `'word'`, or `*word*` |",
      "",
      "For delete or change, an opening bracket key removes adjacent inner spaces and tabs. Newlines and indentation on a separate closing-delimiter line are preserved. A closing bracket key preserves inner whitespace. Opening bracket keys used as replacements add one space inside the new pair.",
      "",
      'The bracket pairs are `()`, `[]`, `{}`, and `<>`. Use either bracket in a pair to identify it. Other printable single characters make symmetric pairs. Escaped delimiters such as `\\"` inside quotes are ignored. Symmetric pairs are matched left to right on the cursor\u2019s line.',
      "",
      "## Cancel, undo, and other keys",
      "",
      "Press `Esc` while entering a delimiter to cancel without editing. Pending input also clears when the editor loses focus, its document changes, the editor closes, or the plugin is disabled.",
      "",
      "Each finished edit is one undo step. Use Vim\u2019s `u` to undo and `Ctrl-r` to redo. Surround edits leave Vim registers untouched. Normal-mode `s` remains available to plugins such as Flash, and ordinary `y`, `d`, and `c` commands keep their usual behavior.",
      "",
      "Mappings from another plugin or Vimrc that use the same surround keys can conflict. Competing mappings are unsupported.",
      "",
      "## Not included",
      "",
      "This version does not support `yss`, visual block surrounds, aliases, multi-character delimiters, tag or function prompts, dot-repeat, macros, or register integration. Vimrc Support is optional."
    ].join("\n");
  }
});

// src/settings-tab.js
var require_settings_tab = __commonJS({
  "src/settings-tab.js"(exports2, module2) {
    var { MarkdownRenderer, PluginSettingTab } = require("obsidian");
    var usageGuide = require_usage_guide();
    module2.exports = class NativeVimSurroundSettingTab extends PluginSettingTab {
      constructor(app, plugin) {
        super(app, plugin);
      }
      display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl("h2", { text: "Native Vim Surround" });
        const guide = containerEl.createDiv({ cls: "native-vim-surround-guide" });
        MarkdownRenderer.render(this.app, usageGuide, guide, "", this);
      }
    };
  }
});

// src/surround.js
var require_surround = __commonJS({
  "src/surround.js"(exports2, module2) {
    var brackets = /* @__PURE__ */ new Map([
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
      ["<", ">"]
    ]);
    var closing = new Map([...brackets].map(([open, close]) => [close, open]));
    function delimiter(key) {
      if (typeof key !== "string" || !/^[^\s\p{C}]$/u.test(key)) return null;
      if (brackets.has(key)) return { open: key, close: brackets.get(key), padded: true };
      if (closing.has(key)) return { open: closing.get(key), close: key, padded: false };
      return { open: key, close: key, padded: false };
    }
    function characterBoundary(text, offset, direction) {
      const before = text.charCodeAt(offset - 1);
      const after = text.charCodeAt(offset);
      return before >= 55296 && before <= 56319 && after >= 56320 && after <= 57343 ? offset + direction : offset;
    }
    function lineStart(text, offset) {
      return offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
    }
    function lineEnd(text, offset) {
      const end = text.indexOf("\n", offset);
      return end === -1 ? text.length : end;
    }
    function findPair(text, cursor, pair, count = 1) {
      if (!pair || !Number.isSafeInteger(count) || count < 1) return null;
      const { open, close } = pair;
      if (open === close) return findSymmetricPair(text, cursor, open, count);
      const enclosing = findEnclosingBrackets(text, cursor, open, close, count);
      return enclosing.length ? enclosing[count - 1] ?? null : findForwardBrackets(text, cursor, open, close, count);
    }
    function findSymmetricPair(text, cursor, key, count) {
      const start = lineStart(text, cursor);
      const end = lineEnd(text, cursor);
      let left = null;
      let escaped = false;
      for (let index = start; index < end; ) {
        if (!escaped && text.startsWith(key, index)) {
          if (left === null) {
            left = index;
          } else {
            const match = { left, right: index };
            if (left > cursor) {
              if (--count === 0) return match;
            } else if (cursor < index + key.length) {
              return count === 1 ? match : null;
            }
            left = null;
          }
          index += key.length;
          escaped = key === "\\";
        } else {
          escaped = !escaped && text[index] === "\\";
          index++;
        }
      }
      return null;
    }
    function findEnclosingBrackets(text, cursor, open, close, count) {
      const lefts = [];
      let nested = 0;
      for (let index = cursor; index >= 0; index--) {
        if (text[index] === open) {
          if (nested) nested--;
          else {
            lefts.push(index);
            if (lefts.length === count) break;
          }
        } else if (index < cursor && text[index] === close) nested++;
      }
      const enclosing = [];
      nested = 0;
      for (let index = cursor; index < text.length && enclosing.length < lefts.length; index++) {
        if (index > cursor && text[index] === open) nested++;
        else if (text[index] === close) {
          if (nested) nested--;
          else enclosing.push({ left: lefts[enclosing.length], right: index });
        }
      }
      return enclosing;
    }
    function findForwardBrackets(text, cursor, open, close, count) {
      const candidates = [];
      const stack = [];
      for (let index = cursor + 1; index < text.length; index++) {
        if (text[index] === open) {
          const candidate = { left: index, right: null };
          candidates.push(candidate);
          stack.push(candidate);
        } else if (text[index] === close && stack.length) {
          stack.pop().right = index;
          if (!stack.length && candidates.length >= count) return candidates[count - 1];
        }
      }
      for (const candidate of candidates) {
        if (candidate.right !== null && --count === 0) return candidate;
      }
      return null;
    }
    function wrap(text, from, to, pair, linewise = false) {
      if (linewise) {
        const indent = /^[ \t]*/.exec(text.slice(from, lineEnd(text, from)))[0];
        return around(from, to, indent + pair.open + "\n", "\n" + indent + pair.close);
      }
      const pad = pair.padded ? " " : "";
      const start = characterBoundary(text, from, -1);
      const end = characterBoundary(text, to, 1);
      return around(start, end, pair.open + pad, pad + pair.close);
    }
    function around(from, to, prefix, suffix) {
      return {
        changes: from === to ? [{ from, insert: prefix + suffix }] : [{ from, insert: prefix }, { from: to, insert: suffix }],
        cursor: from + prefix.length
      };
    }
    function replacePair(text, target, pair, replacement) {
      const { left, right } = target;
      let start = left + pair.open.length;
      let end = right;
      if (pair.padded) {
        while (start < end && isPadding(text[start])) start++;
        let trimEnd = end;
        while (trimEnd > start && isPadding(text[trimEnd - 1])) trimEnd--;
        if (trimEnd === 0 || text[trimEnd - 1] !== "\n") end = trimEnd;
      }
      const pad = replacement?.padded ? " " : "";
      const prefix = replacement ? replacement.open + pad : "";
      const suffix = replacement ? pad + replacement.close : "";
      const after = right + pair.close.length;
      return {
        changes: [
          { from: left, to: start, insert: prefix },
          { from: end, to: after, insert: suffix }
        ].filter(({ from, to, insert }) => text.slice(from, to) !== insert),
        cursor: left + prefix.length
      };
    }
    function isPadding(character) {
      return character === " " || character === "	";
    }
    module2.exports = { delimiter, findPair, lineStart, lineEnd, wrap, replacePair };
  }
});

// src/pending-input.js
var require_pending_input = __commonJS({
  "src/pending-input.js"(exports2, module2) {
    var { delimiter } = require_surround();
    var PendingInput = class {
      constructor() {
        this.sessions = /* @__PURE__ */ new Map();
      }
      start(view, accept, escape) {
        this.clear(view);
        if (!view.hasFocus || view.state.readOnly) return;
        const doc = view.state.doc;
        const onKey = (event) => {
          if (event.isComposing || event.metaKey || event.ctrlKey && !event.getModifierState("AltGraph")) {
            return;
          }
          if (["Shift", "Control", "Alt", "AltGraph", "Meta"].includes(event.key)) return;
          if (view.state.doc !== doc || !view.hasFocus) {
            this.clear(view);
            return;
          }
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.key === "Escape") {
            this.clear(view);
            escape();
            return;
          }
          const pair = delimiter(event.key);
          if (pair) accept(pair, () => this.clear(view));
        };
        this.sessions.set(view, onKey);
        view.dom.addEventListener("keydown", onKey, true);
      }
      clear(view) {
        const listener = this.sessions.get(view);
        if (!listener) return;
        view.dom.removeEventListener("keydown", listener, true);
        this.sessions.delete(view);
      }
      dispose() {
        for (const view of this.sessions.keys()) this.clear(view);
      }
    };
    module2.exports = { PendingInput };
  }
});

// src/vim-surround.js
var require_vim_surround = __commonJS({
  "src/vim-surround.js"(exports2, module2) {
    var { isolateHistory } = require("@codemirror/commands");
    var { ViewPlugin } = require("@codemirror/view");
    var { PendingInput } = require_pending_input();
    var { findPair, wrap, replacePair } = require_surround();
    var addOperator = "nativeVimSurroundAdd";
    var prefixMotion = "nativeVimSurroundPrefix";
    var deleteAction = "nativeVimSurroundDelete";
    var changeAction = "nativeVimSurroundChange";
    var visualAction = "nativeVimSurroundVisual";
    var addKey = "<NativeVimSurroundAdd>";
    var deleteKey = "<NativeVimSurroundDelete>";
    var changeKey = "<NativeVimSurroundChange>";
    var bindings = [
      ["s", "motion", prefixMotion, "operatorPending"],
      [addKey, "operator", addOperator, "normal"],
      [deleteKey, "action", deleteAction, "normal"],
      [changeKey, "action", changeAction, "normal"],
      ["S", "action", visualAction, "visual"]
    ];
    function supportsSurround2(vim) {
      return ["defineMotion", "defineOperator", "defineAction", "mapCommand", "unmap", "handleKey", "exitVisualMode"].every((method) => typeof vim?.[method] === "function");
    }
    function installSurround2(vim) {
      const pending = new PendingInput();
      const awaitingMotion = /* @__PURE__ */ new Set();
      const cancel = (view) => {
        pending.clear(view);
        if (!awaitingMotion.delete(view)) return;
        const cm = view.cm;
        if (cm?.state.vim?.inputState.operator === addOperator) vim.handleKey(cm, "<Esc>", "mapping");
      };
      const extension = ViewPlugin.define((view) => ({
        update(update) {
          if (update.docChanged || update.focusChanged && !update.view.hasFocus) cancel(view);
        },
        destroy() {
          cancel(view);
        }
      }), {
        eventHandlers: {
          blur(_event, view) {
            cancel(view);
          }
        }
      });
      vim.defineMotion(prefixMotion, (cm, _head, args, state, input) => {
        const key = input.operator === "yank" ? addKey : input.operator === "delete" ? deleteKey : input.operator === "change" ? changeKey : null;
        if (state.lastEditInputState === input) state.lastEditInputState = void 0;
        if (!key || !cm.cm6 || cm.virtualSelection) return;
        const count = args.repeat;
        if (count > 1 && Number.isSafeInteger(count)) {
          for (const digit of String(count)) vim.handleKey(cm, digit, "mapping");
        }
        vim.handleKey(cm, key, "mapping");
        if (key === addKey) awaitingMotion.add(cm.cm6);
      });
      vim.defineOperator(addOperator, (cm, args, ranges, originalCursor) => {
        awaitingMotion.delete(cm.cm6);
        const state = cm.state.vim;
        const last = state.lastEditInputState;
        if (last?.operator === addOperator) state.lastEditInputState = void 0;
        if (ranges.length === 1 && cm.cm6) {
          const { anchor, head } = ranges[0];
          const view = cm.cm6;
          const doc = view.state.doc;
          const from = cm.indexFromPos(anchor);
          let to = cm.indexFromPos(head);
          if (args.linewise && head.ch === 0 && head.line > anchor.line && head.line < doc.lines) to--;
          startWrap(cm, from, to, Boolean(args.linewise));
        }
        return originalCursor;
      });
      vim.defineAction(deleteAction, (cm, args) => startPairEdit(cm, args.repeat, false));
      vim.defineAction(changeAction, (cm, args) => startPairEdit(cm, args.repeat, true));
      vim.defineAction(visualAction, (cm) => {
        const view = cm.cm6;
        const state = cm.state.vim;
        if (!view || state.visualBlock || view.state.selection.ranges.length !== 1) return;
        const { from, to } = view.state.selection.main;
        if (state.visualLine) {
          const doc = view.state.doc;
          startWrap(
            cm,
            doc.line(Math.min(state.sel.anchor.line, state.sel.head.line) + 1).from,
            doc.line(Math.max(state.sel.anchor.line, state.sel.head.line) + 1).to,
            true
          );
        } else {
          startWrap(cm, from, to, false);
        }
      });
      for (const [key, type, name, context] of bindings) vim.mapCommand(key, type, name, {}, { context });
      function startWrap(cm, from, to, linewise) {
        const view = cm.cm6;
        pending.start(view, (pair, finish) => {
          finish();
          apply(cm, wrap(view.state.doc.toString(), from, to, pair, linewise));
        }, () => exitVisual(cm));
      }
      function startPairEdit(cm, count, change) {
        const view = cm.cm6;
        if (!view || view.state.selection.ranges.length !== 1) return;
        const cursor = view.state.selection.main.head;
        let requested;
        let target;
        pending.start(view, (pair, finish) => {
          const text = view.state.doc.toString();
          if (requested) {
            finish();
            if (target) apply(cm, replacePair(text, target, requested, pair));
            return;
          }
          target = findPair(text, cursor, pair, count);
          if (!change) {
            finish();
            if (target) apply(cm, replacePair(text, target, pair));
            return;
          }
          requested = pair;
        }, () => exitVisual(cm));
      }
      function exitVisual(cm) {
        if (cm.state.vim?.visualMode) vim.exitVisualMode(cm);
      }
      function apply(cm, { changes, cursor }) {
        const view = cm.cm6;
        if (!cm.state.vim || view.state.readOnly) return;
        cm.operation(() => {
          cm.curOp.isVimOp = true;
          if (cm.state.vim.visualMode) vim.exitVisualMode(cm, false);
          view.dispatch({
            changes,
            selection: { anchor: cursor },
            annotations: isolateHistory.of("full"),
            userEvent: "input.nativeVimSurround",
            scrollIntoView: true
          });
        });
      }
      return {
        extension,
        dispose() {
          pending.dispose();
          for (const view of awaitingMotion) cancel(view);
          for (const [key, , , context] of bindings) vim.unmap(key, context);
          vim.defineMotion(prefixMotion, noop);
          vim.defineOperator(addOperator, restoreCursor);
          for (const action of [deleteAction, changeAction, visualAction]) vim.defineAction(action, noop);
        }
      };
    }
    function noop() {
    }
    function restoreCursor(_cm, _args, _ranges, cursor) {
      return cursor;
    }
    module2.exports = { installSurround: installSurround2, supportsSurround: supportsSurround2 };
  }
});

// src/main.js
var { Notice, Plugin } = require("obsidian");
var NativeVimSurroundSettingTab = require_settings_tab();
var { installSurround, supportsSurround } = require_vim_surround();
module.exports = class NativeVimSurround extends Plugin {
  onload() {
    this.enabled = true;
    this.addSettingTab(new NativeVimSurroundSettingTab(this.app, this));
    if (this.initialize()) return;
    this.app.workspace.onLayoutReady(() => {
      if (this.enabled && !this.initialize()) {
        new Notice("Native Vim Surround could not initialize. The Obsidian Vim API is unavailable.");
      }
    });
  }
  initialize() {
    const vim = window.CodeMirrorAdapter?.Vim;
    if (!supportsSurround(vim)) return false;
    this.surround = installSurround(vim);
    this.registerEditorExtension(this.surround.extension);
    return true;
  }
  onunload() {
    this.enabled = false;
    this.surround?.dispose();
    this.surround = void 0;
  }
};
