const { Scope } = require("obsidian");
const { Vim, getCM } = require("@replit/codemirror-vim");
const { routeFlashKey } = require("./flash-fields.js");

function exitInsertMode(view) {
  const cm = view && getCM(view);
  if (!cm) return;
  if (cm.state.vim && cm.state.vim.insertMode) {
    Vim.exitInsertMode(cm);
    Vim.handleKey(cm, "<Esc>");
  }
}

/**
 * Routes keys for a focused field through its Obsidian scope and window capture.
 */
function installCodeMirrorEscapeScope(app, view, parent, onEscape, focusRoot = view.dom, onKey) {
  let scope = null;
  let scopePushed = false;

  // --- Obsidian Scope approach (preferred) ---
  if (app && app.keymap) {
    scope = new Scope(app.scope);

    scope.register([], "Escape", (evt) => {
      if (routeFlashKey(app, evt)) return false;
      if (onEscape) {
        if (onEscape(evt) === false) return;
      } else {
        exitInsertMode(view);
      }
      evt.preventDefault();
      evt.stopImmediatePropagation();
      return false; // Obsidian Scope consumes keys when the handler returns false.
    });
    scope.register(null, null, (evt) => {
      if (routeFlashKey(app, evt)) return false;
      if (!onKey?.(evt)) return;
      evt.preventDefault();
      evt.stopImmediatePropagation();
      return false;
    });

    const editorDom = focusRoot;

    const onFocusIn = () => {
      if (!scopePushed) {
        app.keymap.pushScope(scope);
        scopePushed = true;
      }
    };
    const onFocusOut = (evt) => {
      // Only pop if focus is leaving our editor entirely (not moving between
      // CM internal elements, e.g., line gutter → content area).
      if (!editorDom.contains(evt.relatedTarget)) {
        if (scopePushed) {
          app.keymap.popScope(scope);
          scopePushed = false;
        }
      }
    };

    editorDom.addEventListener("focusin",  onFocusIn);
    editorDom.addEventListener("focusout", onFocusOut);

    // Store references so destroy() can clean up.
    scope._focusIn  = onFocusIn;
    scope._focusOut = onFocusOut;
    scope._dom      = editorDom;
  }

  // --- Fallback window listener ---
  const doc = parent.ownerDocument;
  const win = doc.defaultView;
  const keydown = (event) => {
    if (!parent.contains(doc.activeElement)) return;
    if (routeFlashKey(app, event)) return;
    if (event.key === "Escape") {
      if (onEscape) {
        if (onEscape(event) === false) return;
      } else {
        exitInsertMode(view);
      }
      event.preventDefault(); 
      event.stopImmediatePropagation(); 
    }
  };
  win.addEventListener("keydown", keydown, true);

  return () => {
    if (scope && scopePushed && app && app.keymap) {
      app.keymap.popScope(scope);
      scopePushed = false;
    }
    if (scope && scope._dom) {
      scope._dom.removeEventListener("focusin",  scope._focusIn);
      scope._dom.removeEventListener("focusout", scope._focusOut);
    }
    win.removeEventListener("keydown", keydown, true);
  };
}

module.exports = {
  installCodeMirrorEscapeScope,
  exitInsertMode
};
