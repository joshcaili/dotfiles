const import_obsidian = require("obsidian");
const { EditorState } = require("@codemirror/state");
const { EditorView, keymap, drawSelection, dropCursor } = require("@codemirror/view");
const { defaultKeymap, history, historyKeymap } = require("@codemirror/commands");
const { vim, Vim, getCM } = require("@replit/codemirror-vim");
const { autocompletion, closeCompletion } = require("@codemirror/autocomplete");
const { flashFieldExtension, registerFlashField } = require("../ui/flash-fields.js");
const { installCodeMirrorEscapeScope } = require("../ui/CodeMirrorEscapeScope.js");
const { normalizeGalleryPath } = require("../gallery/gallery-path.js");
const { validateHouseIconDestination, saveHouseIconDestination } = require("../domain/services/house/house-icon-destination-setting.js");
const { formatFamilyIdentityRules: tagStudioFormatFamilyIdentityRules, parseFamilyIdentityRules: tagStudioParseFamilyIdentityRules } = require("../domain/services/family-rules-service.js");
const { tagStudioNormalizeGlobalTagAddEdgeReturnMode } = require("../domain/relation-labels.js");

class CanvasFilterSettingTab extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  hide() {
    if (this._reactRoot) {
        this._reactRoot.unmount();
        this._reactRoot = null;
    }
  }
  display() {
    const { CanvasFilterSettingTabUI, isOwnSettingsSectionToggle } = require("../components/CanvasFilterSettingTabUI.tsx");
    const { containerEl } = this;
    this.hide();
    containerEl.empty();

    const mountPathEditor = (editorWrapper, propertyName) => {
      let destinationStatus = null;
      let disposed = false;
      const showDestinationStatus = (value) => {
        if (!destinationStatus) return;
        const result = validateHouseIconDestination(this.plugin, value);
        destinationStatus.textContent = result.message;
        destinationStatus.style.color = result.ok ? "var(--text-muted)" : "var(--text-error)";
        return result;
      };
      const completionSource = (context) => {
          let word = context.matchBefore(/.*/);
          if (word === null) return null;
          const destinationNameEditor = propertyName === "newHouseIconDestinationName";
          const path = destinationNameEditor ? word.text.trim().toLocaleLowerCase() : normalizeGalleryPath(word.text);
          const allFiles = this.plugin.app.vault.getAllLoadedFiles();
          const folders = allFiles.filter(f =>
              f instanceof import_obsidian.TFolder &&
              f.path &&
              (destinationNameEditor
                ? (f.name.toLocaleLowerCase().includes(path)
                   && validateHouseIconDestination(this.plugin, f.name).destinationPath === f.path)
                : f.path.toLowerCase().includes(path.toLowerCase()))
          );
          return {
              from: word.from,
              options: folders.slice(0, 50).map(f => destinationNameEditor
                ? { label: f.name, detail: f.path, type: "folder" }
                : { label: f.path, type: "folder" })
          };
      };

      const updateListener = EditorView.updateListener.of((update) => {
          if (update.docChanged) {
              const value = update.state.doc.toString();
              if (propertyName === "newHouseIconDestinationName") {
                showDestinationStatus(value);
                return;
              }
              this.plugin[propertyName] = normalizeGalleryPath(value);
              void this.plugin.saveSettings();
              this.plugin.scheduleGalleryRefresh();
          }
      });

      const state = EditorState.create({
          doc: this.plugin[propertyName] || "",
          extensions: [
              keymap.of([...defaultKeymap, ...historyKeymap]),
              history(),
              drawSelection(),
              dropCursor(),
              vim(),
              flashFieldExtension,
              autocompletion({ override: [completionSource] }),
              updateListener,
              EditorView.theme({
                  "&": { backgroundColor: "transparent", fontSize: "14px", fontFamily: "inherit" },
                  ".cm-content": { padding: "4px" },
                  ".cm-line": { padding: "0" },
                  "&.cm-focused": { outline: "none" },
                  ".cm-cursor": { borderLeftColor: "var(--text-normal)" },
                  ".cm-fat-cursor": { backgroundColor: "var(--text-normal) !important", opacity: "0.5 !important" }
              })
          ]
      });

      const view = new EditorView({
          state,
          parent: editorWrapper
      });

      const unregisterFlash = registerFlashField(this.app, view, () => closeCompletion(view));
      const cleanupScope = installCodeMirrorEscapeScope(this.app, view, editorWrapper, () => {
        if (closeCompletion(view)) return;
        const cm = getCM(view);
        if (cm) Vim.handleKey(cm, "<Esc>", "user");
      });
      const saveDestination = (event) => {
        if (editorWrapper.contains(event.relatedTarget) || isOwnSettingsSectionToggle(editorWrapper, event.relatedTarget)) return;
        const value = view.state.doc.toString();
        if (value === this.plugin.newHouseIconDestinationName) return;
        void saveHouseIconDestination(this.plugin, value).then((result) => {
          if (!result.ok) {
            new import_obsidian.Notice(`Destination not saved: ${result.message}`, 8000);
            if (disposed) return;
            const previous = this.plugin.newHouseIconDestinationName || "";
            view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: previous } });
            destinationStatus.textContent = `Not saved: ${result.message}`;
            destinationStatus.style.color = "var(--text-error)";
          } else if (!disposed) showDestinationStatus(result.name);
        }).catch((error) => {
          new import_obsidian.Notice(`Could not save destination: ${error.message}`, 8000);
        });
      };
      if (propertyName === "newHouseIconDestinationName") {
        destinationStatus = editorWrapper.ownerDocument.createElement("div");
        destinationStatus.setAttribute("role", "status");
        destinationStatus.style.fontSize = "var(--font-ui-small)";
        editorWrapper.appendChild(destinationStatus);
        showDestinationStatus(view.state.doc.toString());
        editorWrapper.addEventListener("focusout", saveDestination);
      }

      return () => {
        disposed = true;
        unregisterFlash();
        cleanupScope();
        editorWrapper.removeEventListener("focusout", saveDestination);
        destinationStatus?.remove();
        view.destroy();
      };
    };

    const { createRoot } = require("react-dom/client");
    this._reactRoot = createRoot(containerEl);

    const React = require("react");

    this._reactRoot.render(
      React.createElement(CanvasFilterSettingTabUI, {
        plugin: this.plugin,
        app: this.app,
        onManageIgnoredTags: () => {
          this.app.commands.executeCommandById(`${this.plugin.manifest.id}:tagstudio-manage-ignored-tags`);
        },
        mountPathEditor,
        tagStudioFormatFamilyIdentityRules,
        tagStudioParseFamilyIdentityRules,
        tagStudioNormalizeGlobalTagAddEdgeReturnMode
      })
    );
  }
}

module.exports = { CanvasFilterSettingTab };
