const { EditorState, Prec } = require("@codemirror/state");
const { EditorView, keymap, placeholder, drawSelection, dropCursor, tooltips } = require("@codemirror/view");
const { defaultKeymap, history, historyKeymap } = require("@codemirror/commands");
const { vim, Vim, getCM } = require("@replit/codemirror-vim");
const { prepareFuzzySearch } = require("obsidian");
const { flashFieldExtension, registerFlashField } = require("../flash-fields.js");
const {
  analyzeGallerySearchCompletionContext,
  gallerySearchCompletionDescriptors,
  applyGallerySearchCompletion,
  galleryCompletionShortcut,
  galleryCompletionShortcutIndex
} = require("./gallery-search-completions.js");

function enterInsertMode(view) {
  const cm = view && getCM(view);
  if (cm && (!cm.state.vim || !cm.state.vim.insertMode)) Vim.handleKey(cm, "i");
}

function exitInsertMode(view) {
  const cm = view && getCM(view);
  if (!cm) return;
  if (cm.state.vim && cm.state.vim.insertMode) {
    Vim.exitInsertMode(cm);
    Vim.handleKey(cm, "<Esc>");
  }
}

/**
 * Mounts the common Tag Studio CodeMirror/Vim search input.
 *
 * @param {HTMLElement} parent   - DOM element to mount inside.
 * @param {object}      options
 * @param {Function}    [options.onSubmit]   - Called when Enter is pressed.
 * @param {string}      [options.placeholder]
 * @param {string}      [options.value]
 * @param {Function}    [options.getCompletionCatalog] - Live contextual completion catalog provider.
 * @param {Function}    [options.completionSource] - Synchronous CodeMirror completion source; overrides the Gallery source.
 * @param {Function}    [options.onChange] - Receives the current text after a document change.
 * @param {Function}    [options.onFocus] - Called when the input receives focus.
 * @param {Function}    [options.onFieldSwitch] - Handles Tab (1) and Shift+Tab (-1) after closing completion.
 * @param {boolean}     [options.autoFocus] - Set false to disable delayed initial focus.
 * @param {string}      [options.ariaLabel] - Accessible input name.
 * @param {boolean}     [options.quickCompletionDigits] - Enable Cmd/Ctrl+1..9,0 acceptance.
 * @param {object}      [options.app]        - Obsidian App instance. When provided,
 *                                            a Scope is pushed/popped on focus so
 *                                            Escape is handled before Obsidian's own
 *                                            window-level navigation handler.
 */
function mountCodeMirrorSearchInput(parent, options = {}) {
  const { app } = options;
  let favorites = null;
  let autocomplete = null;
  const completionExtensions = [];

  if (typeof options.getCompletionCatalog === "function" || typeof options.completionSource === "function") {
    autocomplete = require("@codemirror/autocomplete");
    const completionSource = (context) => {
      if (options.completionSource) {
        const result = options.completionSource(context);
        return result && { ...result, options: result.options.map((completion, index) => ({
          ...completion, shortcut: galleryCompletionShortcut(index)
        })) };
      }
      const documentText = context.state.doc.toString();
      const queryContext = analyzeGallerySearchCompletionContext(documentText, context.pos);
      const descriptors = gallerySearchCompletionDescriptors(
        options.getCompletionCatalog(),
        queryContext,
        prepareFuzzySearch
      ).slice(0, 100);
      if (!queryContext || !descriptors.length) return null;
      return {
        from: queryContext.from,
        to: queryContext.to,
        filter: false,
        options: descriptors.map((descriptor, index) => ({
          label: descriptor.label,
          detail: descriptor.detail,
          apply: (view, completion, from, to) => {
            const edit = applyGallerySearchCompletion(view.state.doc.toString(), { ...queryContext, from, to }, descriptor);
            view.dispatch({
              changes: { from: edit.from, to: edit.to, insert: edit.insert },
              selection: { anchor: edit.cursor },
              annotations: autocomplete.pickedCompletion.of(completion),
              userEvent: "input.complete"
            });
          },
          type: "text",
          shortcut: galleryCompletionShortcut(index),
          chain: descriptor.chain
        }))
      };
    };
    const navigationKeymap = autocomplete.completionKeymap.filter((binding) => binding.key !== "Enter");
    completionExtensions.push(
      autocomplete.autocompletion({
        override: [completionSource],
        activateOnTyping: true,
        defaultKeymap: false,
        interactionDelay: 0,
        maxRenderedOptions: 100,
        icons: false,
        activateOnCompletion: (completion) => !!completion.chain,
        tooltipClass: () => "tagstudio-gallery-search-completions",
        addToOptions: [{
          position: 5,
          render: (completion) => {
            if (!completion.shortcut) return null;
            const badge = document.createElement("span");
            badge.className = "tagstudio-gallery-completion-hotkey";
            badge.textContent = completion.shortcut;
            return badge;
          }
        }]
      }),
      Prec.highest(keymap.of(navigationKeymap)),
      tooltips({ parent: document.body })
    );
  }

  const closeActiveCompletion = () => {
    if (!autocomplete || !autocomplete.completionStatus(view.state)) return false;
    return autocomplete.closeCompletion(view);
  };
  const submit = () => {
    closeActiveCompletion();
    return options.onSubmit && options.onSubmit(view);
  };
  const handleEnter = () => {
    if (autocomplete) {
      const status = autocomplete.completionStatus(view.state);
      if (status === "pending") return true;
      if (status === "active") {
        autocomplete.acceptCompletion(view);
        return true;
      }
    }
    submit();
    return true;
  };

  const state = EditorState.create({
    doc: options.value || "",
    extensions: [
      history(), drawSelection(), dropCursor(), flashFieldExtension,
      Prec.highest(keymap.of([{ key: "Enter", run: handleEnter }, { key: "Shift-Enter", run: () => false }])),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      placeholder(options.placeholder || "Search"), vim(),
      EditorView.contentAttributes.of({ "aria-label": options.ariaLabel || options.placeholder || "Search" }),
      EditorView.updateListener.of(update => {
        if (update.docChanged) options.onChange?.(update.state.doc.toString());
      }),
      EditorView.domEventHandlers({ focus: () => { options.onFocus?.(); return false; } }),
      ...completionExtensions,
      EditorView.theme({
        "&": { backgroundColor: "transparent !important", height: "auto", fontSize: "14px", fontFamily: "'JetBrains Mono', monospace" },
        ".cm-content": { padding: "4px 8px" }, ".cm-line": { padding: "0" }, "&.cm-focused": { outline: "none" },
        ".cm-cursor": { borderLeftColor: "var(--text-normal)" }, ".cm-fat-cursor": { backgroundColor: "var(--text-normal) !important", opacity: "0.5 !important" },
        ".cm-scroller": { overflow: "hidden" }
      })
    ]
  });

  const view = new EditorView({ state, parent });
  const unregisterFlash = registerFlashField(app, view, closeActiveCompletion);

  const focusEditor = () => { view.focus(); enterInsertMode(view); };
  if (options.favoritesPlugin) {
    favorites = require("./GallerySearchFavorites.js").mountGallerySearchFavorites(parent, view, {
      plugin: options.favoritesPlugin, closeCompletion: closeActiveCompletion, submit, focusEditor
    });
  }

  const { installCodeMirrorEscapeScope } = require("../CodeMirrorEscapeScope.js");
  const cleanupScope = installCodeMirrorEscapeScope(app, view, parent, () => {
    if (favorites?.cancel()) return true;
    if (closeActiveCompletion()) return true;
    exitInsertMode(view);
    return true;
  }, favorites ? parent : view.dom, (event) => keydown(event));

  const keydown = (event) => {
    if (!parent.contains(document.activeElement)) return false;
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey && options.onFieldSwitch) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeActiveCompletion();
      options.onFieldSwitch(event.shiftKey ? -1 : 1);
      return true;
    }
    if (favorites?.handleKey(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    }
    if (autocomplete && options.quickCompletionDigits) {
      const index = galleryCompletionShortcutIndex(event);
      const completions = index >= 0 && autocomplete.completionStatus(view.state) === "active"
        ? autocomplete.currentCompletions(view.state)
        : [];
      if (index >= 0 && index < completions.length) {
        event.preventDefault();
        event.stopImmediatePropagation();
        view.dispatch({ effects: autocomplete.setSelectedCompletion(index) });
        autocomplete.acceptCompletion(view);
        return true;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.stopImmediatePropagation(); handleEnter(); return true; }
    return false;
  };
  window.addEventListener("keydown", keydown, true);

  let focusEstablished = parent.contains(document.activeElement);
  const markFocused = () => { focusEstablished = true; };
  parent.addEventListener("focusin", markFocused);
  const timers = (options.autoFocus === false ? [] : [150, 400]).map((delay) =>
    window.setTimeout(() => { if (!focusEstablished) { view.focus(); enterInsertMode(view); } }, delay)
  );
  enterInsertMode(view);

  return {
    view,
    setValue: value => {
      const text = String(value ?? "");
      if (view.state.doc.toString() !== text) {
        closeActiveCompletion();
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      }
    },
    focus: () => favorites ? favorites.focus() : focusEditor(),
    toggleFavorites: () => favorites?.toggle(),
    saveFavorite: () => favorites?.save(),
    destroy: () => {
      unregisterFlash();
      favorites?.destroy();
      if (cleanupScope) cleanupScope();
      window.removeEventListener("keydown", keydown, true);
      parent.removeEventListener("focusin", markFocused);
      timers.forEach(window.clearTimeout);
      view.destroy();
    }
  };
}

module.exports = { mountCodeMirrorSearchInput };
