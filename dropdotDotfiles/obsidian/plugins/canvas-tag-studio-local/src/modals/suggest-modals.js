const import_obsidian = require("obsidian");
const { ConfirmImportModal } = require("./react-modals.js");

var TagSelectionModal = class extends import_obsidian.FuzzySuggestModal {
  constructor(app, tags, onSelect) {
    super(app);
    this.tags = tags;
    this.onSelect = onSelect;
  }
  getItems() {
    return this.tags;
  }
  getItemText(item) {
    return item;
  }
  onOpen() {
    super.onOpen();
    this.setInstructions([
      { command: "Enter", purpose: "Edit selected tag" },
      { command: "Shift+Enter", purpose: "Create and edit new tag" },
      { command: "Cmd + 1-9", purpose: "Quick Select" },
      { command: "Opt + 1-9", purpose: "Fill & Continue" }
    ]);
    this.inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.shiftKey) {
        const value = this.inputEl.value.trim();
        if (value) {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.close();
          this.onSelect(value, { created: true });
        }
      }
    });

    // Add Cmd+1-9 and 0 hotkey support
    this.inputEl.addEventListener("keydown", (event) => {
      const isDigit1to9 = event.key >= "1" && event.key <= "9";
      const isDigit0 = event.key === "0";
      if ((event.metaKey || event.ctrlKey) && !event.altKey && (isDigit1to9 || isDigit0)) {
        const index = isDigit0 ? 9 : parseInt(event.key) - 1;
        const chooser = (this).chooser;
        if (chooser && chooser.values && index < chooser.values.length) {
          event.preventDefault();
          event.stopPropagation();
          chooser.setSelectedItem(index);
          chooser.useSelectedItem(event);
        }
      }
    });

    // Add Opt/Alt+1-9 and 0 hotkey support (tab-complete)
    this.inputEl.addEventListener("keydown", (event) => {
      const isDigit1to9 = event.code >= "Digit1" && event.code <= "Digit9";
      const isDigit0 = event.code === "Digit0";
      if (event.altKey && !event.metaKey && !event.ctrlKey && (isDigit1to9 || isDigit0)) {
        event.preventDefault();
        event.stopPropagation();

        const index = isDigit0 ? 9 : parseInt(event.code.replace("Digit", "")) - 1;
        const chooser = (this).chooser;
        let text = null;
        if (chooser && chooser.values && index < chooser.values.length) {
          const item = chooser.values[index].item;
          text = String(item);
        }
        if (text !== null) {
          this.inputEl.value = text;
          this.inputEl.dispatchEvent(new Event('input'));
        }
      }
    });
  }
  onChooseItem(item, evt) {
    this.onSelect(item, { created: false });
  }
};

var ConfirmFullMirrorModal = class extends import_obsidian.Modal {
  constructor(app, title, message, onConfirm) {
    super(app); this.title = title; this.message = message; this.onConfirm = onConfirm;
  }
  onOpen() {
    this.contentEl.empty();
    this.contentEl.createEl("h3", { text: this.title });
    this.contentEl.createEl("p", { text: this.message, attr: { style: "margin-bottom:16px;color:var(--text-muted);" } });
    const row = this.contentEl.createDiv({ attr: { style: "display:flex;gap:8px;justify-content:flex-end;" } });
    row.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    row.createEl("button", { text: "Yes, overwrite", cls: "mod-warning" }).addEventListener("click", async () => { this.close(); await this.onConfirm(); });
  }
  onClose() { this.contentEl.empty(); }
};

var SyncDirectionModal = class extends import_obsidian.SuggestModal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }
  getSuggestions(query) {
    return [
      { label: "Import: Neo4j → LadybugDB", value: "import" },
      { label: "Export: LadybugDB → Neo4j", value: "export" },
      { label: "Export Full Mirror: LadybugDB → Neo4j", value: "export-full" },
      { label: "Restore Full Mirror: Neo4j → LadybugDB", value: "restore-full" }
    ].filter(s => s.label.toLowerCase().includes(query.toLowerCase()));
  }
  renderSuggestion(suggestion, el) {
    el.createEl("div", { text: suggestion.label });
  }
  async onChooseSuggestion(item, evt) {
    if (!this.plugin.db || this.plugin.db.fallbackMode !== "ladybugdb") {
      new import_obsidian.Notice("Embedded LadybugDB is unavailable in this Obsidian renderer session.", 10000);
      return;
    }
    if (item.value === "import") {
      // Show a confirmation dialog before the destructive overwrite.
      const plugin = this.plugin;
      new ConfirmImportModal(this.app, async () => {
        try {
          await plugin.db.rebuildFromNeo4j();
          plugin.refreshSidebarViews();
          new import_obsidian.Notice("Canvas Tag Studio: embedded graph rebuilt from Neo4j.");
        } catch (error) {
          const detail = error && error.message ? error.message : String(error);
          console.error("Canvas Tag Studio rebuild failed:", error);
          new import_obsidian.Notice(`Canvas Tag Studio rebuild failed: ${detail}`, 15000);
        }
      }).open();
    } else if (item.value === "export") {
      try {
        new import_obsidian.Notice("Exporting LadybugDB to Neo4j...");
        await this.plugin.db.exportToNeo4j();
        new import_obsidian.Notice("Canvas Tag Studio: successfully exported to Neo4j.");
      } catch (error) {
        const detail = error && error.message ? error.message : String(error);
        console.error("Canvas Tag Studio export failed:", error);
        new import_obsidian.Notice(`Canvas Tag Studio export failed: ${detail}`, 15000);
      }
    } else if (item.value === "export-full") {
      new ConfirmFullMirrorModal(this.app, "Overwrite Neo4j with the full LadybugDB mirror?", "This will erase ALL data in the configured Neo4j database, including the simplified graph view, and replace it with the raw LadybugDB mirror. This cannot be undone.", async () => {
        try {
          new import_obsidian.Notice("Exporting full LadybugDB mirror to Neo4j...");
          await this.plugin.db.exportFullToNeo4j();
          new import_obsidian.Notice("Canvas Tag Studio: full LadybugDB mirror exported to Neo4j.");
        } catch (error) {
          const detail = error && error.message ? error.message : String(error);
          console.error("Canvas Tag Studio full mirror export failed:", error);
          new import_obsidian.Notice(`Full mirror export failed: ${detail}`, 15000);
        }
      }).open();
    } else if (item.value === "restore-full") {
      new ConfirmFullMirrorModal(this.app, "Restore the full Neo4j mirror into LadybugDB?", "This will erase ALL data in this vault’s LadybugDB database and restore the raw full mirror from Neo4j. This cannot be undone.", async () => {
        try {
          new import_obsidian.Notice("Restoring full LadybugDB mirror from Neo4j...");
          await this.plugin.db.restoreFullFromNeo4j();
          this.plugin.refreshSidebarViews();
          if (typeof this.plugin.refreshFullGraphPages === "function") this.plugin.refreshFullGraphPages();
          new import_obsidian.Notice("Canvas Tag Studio: full LadybugDB mirror restored from Neo4j.");
        } catch (error) {
          const detail = error && error.message ? error.message : String(error);
          console.error("Canvas Tag Studio full mirror restore failed:", error);
          new import_obsidian.Notice(`Full mirror restore failed: ${detail}`, 15000);
        }
      }).open();
    }
  }
};

var TagCommandPaletteModal = class extends import_obsidian.FuzzySuggestModal {
  constructor(app, tags, onSubmit, options = {}) {
    super(app);
    this.tags = tags;
    this.onSubmit = onSubmit;
    this.options = options;
    this.didSubmit = false;
    this.limit = 200; // Increase visible results limit
  }
  getItems() {
    return this.tags;
  }
  getItemText(item) {
    return this.options.searchTextFn ? this.options.searchTextFn(item) : (this.options.displayFn ? this.options.displayFn(item) : item);
  }
  getSuggestions(query) {
    if (this.options && this.options.isFolderSelect && query.includes('/')) {
      const parts = query.split('/').map(p => p.trim());
      const lastPart = parts.pop();
      const parentPath = parts.join('/');
      const parentPathWithSlash = parentPath + (parentPath ? '/' : '');

      const relevantFolders = this.tags.filter(f => 
        f.toLowerCase().startsWith(parentPathWithSlash.toLowerCase()) && 
        f.length > parentPathWithSlash.length
      );

      const matches = [];
      const fuzzySearch = (0, import_obsidian.prepareFuzzySearch)(lastPart);
      for (const folder of relevantFolders) {
        const baseName = folder.split('/').pop() || "";
        const match = fuzzySearch(baseName);
        if (match) {
          matches.push({
            item: folder,
            match: match,
            display: baseName + "/"
          });
        }
      }
      return matches.sort((a, b) => b.match.score - a.match.score);
    }

    return super.getSuggestions(query);
  }
  renderSuggestion(match, el) {
    if (this.options && typeof this.options.renderSuggestionFn === "function") {
      this.options.renderSuggestionFn(match.item, el);
      return;
    }
    if (match.display) {
      el.setText(match.display);
      // We don't call super.renderSuggestion because it would use match.item (full path)
      // and we want to show the relative part.
    } else {
      super.renderSuggestion(match, el);
    }
    
    // Reset counter if it's the first render or list changed
    if (!this._lastRenderTime || Date.now() - this._lastRenderTime > 100) {
      this._suggestionIndex = 0;
    }
    this._lastRenderTime = Date.now();
    
    this._suggestionIndex++;


    if (this.options && this.options.isFolderSelect && match.item) {
      try {
        const electron = require('electron');
        const pathModule = require('path');
        const fullPath = pathModule.join(this.app.vault.adapter.getBasePath(), match.item);
        if (electron.nativeImage.createThumbnailFromPath) {
          electron.nativeImage.createThumbnailFromPath(fullPath, { width: 32, height: 32 })
            .then(nativeImg => {
              if (nativeImg && !nativeImg.isEmpty() && !el.querySelector('.native-folder-icon')) {
                const img = document.createElement('img');
                img.src = nativeImg.toDataURL();
                img.className = 'native-folder-icon';
                img.style.width = '16px';
                img.style.height = '16px';
                img.style.marginRight = '8px';
                img.style.verticalAlign = 'middle';
                el.prepend(img);
              }
            })
            .catch(() => { });
        }
      } catch (e) {
      }
    }
  }
  onChooseItem(item, evt) {
    this.didSubmit = true;
    this.onSubmit(item, { created: false });
  }
  onClose() {
    super.onClose();
    if (!this.didSubmit && this.options && typeof this.options.onCancel === "function") {
      this.options.onCancel();
    }
  }
  onOpen() {
    if (this.options.isIgnoreManager) {
      this.filterMode = this.options.initialFilterMode !== undefined ? this.options.initialFilterMode : 0;
      this.allOriginalItems = [...this.tags];
      const isDot = (p) => String(p || "").split("/").some(part => part.startsWith("."));
      if (this.filterMode === 0) {
        this.tags = this.allOriginalItems.filter(p => !isDot(p));
      } else if (this.filterMode === 2) {
        this.tags = this.allOriginalItems.filter(p => isDot(p));
      } else {
        this.tags = this.allOriginalItems;
      }
    }

    super.onOpen();
    this.setPlaceholder(this.options.placeholder || "Search existing tags...");
    
    if (this.options.initialValue) {
      this.inputEl.value = this.options.initialValue;
      this.inputEl.dispatchEvent(new Event('input'));
    }

    if (this.options.isIgnoreManager) {
      this.inputEl.addEventListener("keydown", (evt) => {
        if (evt.key === "Tab") {
          evt.preventDefault();
          evt.stopPropagation();
          this.filterMode = (this.filterMode + 1) % 3;
          this.updateFilteredItems();
        }
      });
      this.updateFilteredItems();
      const defaultInstructions = [
        { command: "Enter", purpose: "Add selected existing tag and continue" },
        { command: "Shift+Enter", purpose: "Create typed tag if missing, then add" },
        { command: "Cmd + 1-9", purpose: "Quick Select" },
        { command: "Opt + 1-9", purpose: "Fill & Continue" }
      ];
      this.setInstructions(this.options.instructions || defaultInstructions);
    }

    if (this.options && !this.options.isIgnoreManager && typeof this.options.onTab === "function") {
      this.inputEl.addEventListener("keydown", (event) => {
        if (event.key !== "Tab" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        // Closing is intentional navigation, not cancellation. This matters
        // because FuzzySuggestModal closes before its usual select callback.
        this.didSubmit = true;
        this.close();
        globalThis.setTimeout(() => this.options.onTab(), 0);
      }, true);
    }

    if (this.options.allowCreate !== false) {
      this.inputEl.addEventListener("keydown", async (event) => {
        if (event.key === "Enter" && event.shiftKey) {
          event.preventDefault();
          event.stopImmediatePropagation();
          const rawValue = String(this.inputEl.value || "").trim();
          if (!rawValue) {
            return;
          }
          if (this.options.allowMultiple === false && rawValue.includes(",")) {
            new import_obsidian.Notice("Add one tag at a time in this menu.");
            return;
          }
          // Global Entry -> Tag additions intentionally resolve one tag at a
          // time, so each tag can get its own instance/merge decision.
          const tagNames = this.options.allowMultiple === false
            ? [rawValue]
            : rawValue.split(",").map(s => s.trim()).filter(Boolean);
          this.didSubmit = true;
          for (const tagName of tagNames) {
            const exists = this.tags.some((t) => String(t).toLowerCase() === tagName.toLowerCase());
            await this.onSubmit(tagName, {
              created: !exists,
              forceCreate: true,
              isMulti: tagNames.length > 1
            });
          }
          this.close();
        }
      });
    }

    if (this.options.allowEmpty) {
      this.inputEl.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
          return;
        }
        const rawValue = String(this.inputEl.value || "").trim();
        if (rawValue) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.didSubmit = true;
        this.onSubmit("", { empty: true, created: false });
        this.close();
      }, true);
      const baseInstructions = this.options.instructions || [
        { command: "Enter", purpose: "Use selected type" },
        { command: "Shift+Enter", purpose: "Create typed type" },
        { command: "Enter (empty)", purpose: "Leave unlabeled / empty" },
        { command: "Esc", purpose: "Cancel" }
      ];
      this.setInstructions(baseInstructions);
    } else if (this.options.instructions && !this.options.isIgnoreManager) {
      this.setInstructions(this.options.instructions);
    }

    // Add Cmd/Ctrl + 1-9 and 0 hotkeys: always execute (select and submit)
    this.inputEl.addEventListener("keydown", (event) => {
      const isDigit1to9 = event.key >= "1" && event.key <= "9";
      const isDigit0 = event.key === "0";
      if ((event.metaKey || event.ctrlKey) && !event.altKey && (isDigit1to9 || isDigit0)) {
        const index = isDigit0 ? 9 : parseInt(event.key) - 1;
        
        // Use internal chooser if available (more robust)
        const chooser = (this).chooser;
        if (chooser && chooser.values && index < chooser.values.length) {
          event.preventDefault();
          event.stopPropagation();
          chooser.setSelectedItem(index);
          chooser.useSelectedItem(event);
          return;
        }

        // Fallback to DOM click if chooser not accessible
        const suggestions = this.containerEl.querySelectorAll('.suggestion-item');
        if (suggestions && suggestions[index]) {
          event.preventDefault();
          event.stopPropagation();
          (suggestions[index]).click();
        }
      }
    });

    // Add Opt/Alt + 1-9 and 0: fill the literal tag name or continue a folder path.
    // Use event.code ("Digit1"-"Digit9", "Digit0") instead of event.key because on macOS
    // Alt+1..9 produces special characters (¡™£¢∞§¶•ª) rather than "1"-"9" and "0".
    this.inputEl.addEventListener("keydown", (event) => {
      const isDigit1to9 = event.code >= "Digit1" && event.code <= "Digit9";
      const isDigit0 = event.code === "Digit0";
      if (event.altKey && !event.metaKey && !event.ctrlKey && (isDigit1to9 || isDigit0)) {
        // Prevent the macOS special char (£, ¢, ∞…) from being inserted immediately
        event.preventDefault();
        event.stopPropagation();

        const index = isDigit0 ? 9 : parseInt(event.code.replace("Digit", "")) - 1;
        const chooser = (this).chooser;
        let text = null;
        if (chooser && chooser.values && index < chooser.values.length) {
          const item = chooser.values[index].item;
          text = String(item);
        } else {
          const suggestions = this.containerEl.querySelectorAll('.suggestion-item');
          if (suggestions && suggestions[index]) {
            // strip the hotkey badge number prefix from text
            text = Array.from(suggestions[index].childNodes)
              .filter(n => n.nodeType === Node.TEXT_NODE || (n.nodeType === Node.ELEMENT_NODE && !n.classList.contains('tagstudio-hotkey-badge')))
              .map(n => n.textContent)
              .join('').trim();
          }
        }
        if (text !== null) {
          if (this.options && this.options.isFolderSelect) {
            // Check if folder has descendants in vault
            const folderLower = text.toLowerCase().replace(/\/$/, '') + '/';
            const hasDescendants = this.tags.some(f => f.toLowerCase().startsWith(folderLower));
            this.inputEl.value = text.replace(/\/$/, '') + (hasDescendants ? '/' : '');
          } else {
            this.inputEl.value = text;
          }
          this.inputEl.dispatchEvent(new Event('input'));
        }
      }
    });
    if (this.options.allowDirectEdit) {
      this.inputEl.addEventListener("keydown", async (event) => {
        if (event.key === "Enter" && !event.shiftKey) {
          const rawValue = String(this.inputEl.value || "").trim();
          if (!rawValue) {
            return;
          }
          const hasSuggestedItem = this.chooser && Array.isArray(this.chooser.values) && this.chooser.values.length > 0;
          if (this.options.allowDirectEditOnlyWhenNoSuggestion && hasSuggestedItem) {
            return;
          }
          event.preventDefault();
          event.stopImmediatePropagation();
          const exists = this.tags.some((t) => String(t).toLowerCase() === rawValue.toLowerCase());
          this.didSubmit = true;
          await this.onSubmit(rawValue, { created: !exists });
          this.close();
        }
      }, true);
    }

    // Add Cmd+1-9 and 0 hotkey support (secondary DOM-based fallback — non-folder modals only)
    this.inputEl.addEventListener("keydown", (event) => {
      const isDigit1to9 = event.key >= "1" && event.key <= "9";
      const isDigit0 = event.key === "0";
      if ((event.metaKey || event.ctrlKey) && !event.altKey && (isDigit1to9 || isDigit0)) {
        const index = isDigit0 ? 9 : parseInt(event.key) - 1;
        const suggestions = this.resultEl.querySelectorAll('.suggestion-item');
        if (suggestions[index]) {
          event.preventDefault();
          event.stopPropagation();
          suggestions[index].click();
        }
      }
    });

    const defaultInstructions = [
      { command: "Enter", purpose: "Select" },
      { command: "Shift+Enter", purpose: "Create/Force (tag1, tag2, ... for multi)" },
      { command: "Cmd + 1-9", purpose: "Quick Select" },
      { command: "Opt + 1-9", purpose: "Fill & Continue" }
    ];
    this.setInstructions(this.options.instructions || defaultInstructions);
  }

  updateFilteredItems() {
    const isDot = (p) => String(p || "").split("/").some(part => part.startsWith("."));
    
    let modeText = "";
    if (this.filterMode === 0) {
      this.tags = this.allOriginalItems.filter(p => !isDot(p));
      modeText = "NORMAL ONLY";
    } else if (this.filterMode === 1) {
      this.tags = this.allOriginalItems;
      modeText = "ALL (Inc. Hidden)";
    } else {
      this.tags = this.allOriginalItems.filter(p => isDot(p));
      modeText = "DOT ONLY (Hidden)";
    }
    
    this.setInstructions([
      { command: "Tab", purpose: `Cycle Mode: ${modeText}` },
      { command: "Enter", purpose: "Select/Toggle" },
      { command: "Esc", purpose: "Close" }
    ]);
    
    // Refresh the suggestions list
    if (typeof this.updateSuggestions === "function") {
       this.updateSuggestions();
    } else if (this.inputEl) {
      // Fallback: Trigger a refresh by dispatching an input event
      const event = new Event('input', { bubbles: true });
      this.inputEl.dispatchEvent(event);
    }
  }
};

module.exports = {
  TagSelectionModal,
  SyncDirectionModal,
  TagCommandPaletteModal
};
