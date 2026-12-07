const import_obsidian = require("obsidian");

var ConfirmImportModal = class extends import_obsidian.Modal {
  constructor(app, onConfirm) {
    super(app);
    this.onConfirm = onConfirm;
  }
  onOpen() {
    this.contentEl.empty();
    const { createRoot } = require("react-dom/client");
    const React = require("react");
    const { ConfirmImportModalUI } = require("../components/ConfirmImportModalUI.tsx");
    this._reactRoot = createRoot(this.contentEl);
    this._reactRoot.render(React.createElement(ConfirmImportModalUI, {
      onCancel: () => this.close(),
      onConfirm: async () => {
        this.close();
        await this.onConfirm();
      }
    }));
  }
  onClose() {
    if (this._reactRoot) {
      this._reactRoot.unmount();
      this._reactRoot = null;
    }
    this.contentEl.empty();
  }
};

var SimpleTextInputModal = class extends import_obsidian.Modal {
  constructor(app, options = {}) {
    super(app);
    this.options = options;
    this.didSubmit = false;
  }
  onOpen() {
    this.contentEl.empty();
    const { createRoot } = require("react-dom/client");
    const React = require("react");
    const { SimpleTextInputModalUI } = require("../components/SimpleTextInputModalUI.tsx");
    this._reactRoot = createRoot(this.contentEl);
    this._reactRoot.render(React.createElement(SimpleTextInputModalUI, {
      title: this.options.title,
      initialValue: this.options.initialValue,
      placeholder: this.options.placeholder || "",
      onSubmit: async (inputValue) => {
        const value = String(inputValue || "").trim();
        if (!value) {
          if (this.options.emptyMessage) new import_obsidian.Notice(this.options.emptyMessage);
          return;
        }
        if (!this.options.allowSlashes && value.includes("/")) {
          new import_obsidian.Notice("Input cannot contain forward slashes (/).");
          return;
        }
        this.didSubmit = true;
        if (typeof this.options.onSubmit === "function") {
          if (await this.options.onSubmit(value) === false) {
            this.didSubmit = false;
            return;
          }
        }
        this.close();
      }
    }));
  }
  onClose() {
    if (this._reactRoot) {
      this._reactRoot.unmount();
      this._reactRoot = null;
    }
    this.contentEl.empty();
    if (!this.didSubmit && typeof this.options.onCancel === "function") {
      this.options.onCancel();
    }
  }
};

var FolderPathBatchModal = class extends import_obsidian.Modal {
  constructor(app, availableFolders, onSubmit) {
    super(app);
    this.availableFolders = availableFolders;
    this.onSubmit = onSubmit;
  }
  onOpen() {
    this.contentEl.empty();
    const { createRoot } = require("react-dom/client");
    const React = require("react");
    const { FolderPathBatchModalUI } = require("../components/FolderPathBatchModalUI.tsx");
    this._reactRoot = createRoot(this.contentEl);
    this._reactRoot.render(React.createElement(FolderPathBatchModalUI, {
      availableFolders: this.availableFolders,
      onInvalidFolder: () => new import_obsidian.Notice("Choose an existing folder from the vault."),
      onSubmit: async (selectedFolders) => {
        await this.onSubmit(selectedFolders);
        this.close();
      },
      onCancel: () => this.close()
    }));
  }
  onClose() {
    if (this._reactRoot) {
      this._reactRoot.unmount();
      this._reactRoot = null;
    }
    this.contentEl.empty();
  }
};

var IgnoredPathsEditModal = class extends import_obsidian.Modal {
  constructor(app, currentIgnoredPaths, suggestions, onSubmit) {
    super(app);
    this.currentIgnoredPaths = currentIgnoredPaths;
    this.suggestions = suggestions;
    this.onSubmit = onSubmit;
  }
  onOpen() {
    this.contentEl.empty();
    const { createRoot } = require("react-dom/client");
    const React = require("react");
    const { IgnoredPathsEditModalUI } = require("../components/IgnoredPathsEditModalUI.tsx");
    this._reactRoot = createRoot(this.contentEl);
    this._reactRoot.render(React.createElement(IgnoredPathsEditModalUI, {
      currentIgnoredPaths: this.currentIgnoredPaths,
      suggestions: this.suggestions,
      onSubmit: async (ignoredPaths) => {
        await this.onSubmit(ignoredPaths);
        this.close();
      },
      onCancel: () => this.close()
    }));
  }
  onClose() {
    if (this._reactRoot) {
      this._reactRoot.unmount();
      this._reactRoot = null;
    }
    this.contentEl.empty();
  }
};

var IgnoredTagsEditModal = class extends import_obsidian.Modal {
  constructor(app, currentIgnoredTags, suggestions, onSubmit) {
    super(app);
    this.currentIgnoredTags = currentIgnoredTags;
    this.suggestions = suggestions;
    this.onSubmit = onSubmit;
  }
  onOpen() {
    this.contentEl.empty();
    const { createRoot } = require("react-dom/client");
    const React = require("react");
    const { IgnoredTagsEditModalUI } = require("../components/IgnoredTagsEditModalUI.tsx");
    this._reactRoot = createRoot(this.contentEl);
    this._reactRoot.render(React.createElement(IgnoredTagsEditModalUI, {
      currentIgnoredTags: this.currentIgnoredTags,
      suggestions: this.suggestions,
      onSubmit: async (ignoredTags) => {
        await this.onSubmit(ignoredTags);
        this.close();
      },
      onCancel: () => this.close()
    }));
  }
  onClose() {
    if (this._reactRoot) {
      this._reactRoot.unmount();
      this._reactRoot = null;
    }
    this.contentEl.empty();
  }
};

module.exports = {
  ConfirmImportModal,
  SimpleTextInputModal,
  FolderPathBatchModal,
  IgnoredPathsEditModal,
  IgnoredTagsEditModal
};
