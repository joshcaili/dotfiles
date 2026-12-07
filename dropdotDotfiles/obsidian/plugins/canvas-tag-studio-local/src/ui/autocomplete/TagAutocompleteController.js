class TagAutocompleteController {
  constructor(inputEl, getItems, options = {}) {
    this.inputEl = inputEl;
    this.getItems = getItems;
    this.options = options;
    this.app = options.app || window.app;
    this.items = [];
    this.activeIndex = -1;
    this.menuEl = null;
    this.inputEl._tagAutocompleteController = this;
    this.boundInput = () => this.refresh();
    this.boundBlur = () => {
      globalThis.setTimeout(() => this.hide(), 120);
    };
    this.boundKeydown = (event) => this.onKeydown(event);
    this.boundGlobalKeydown = (event) => {
      if (document.activeElement === this.inputEl) {
        const isOpen = !!(this.menuEl && this.menuEl.style.display !== "none" && this.items.length > 0);
        const isDigit1to9 = event.code >= "Digit1" && event.code <= "Digit9";
        const isDigit0 = event.code === "Digit0";
        if (isOpen && (event.metaKey || event.ctrlKey) && !event.altKey && (isDigit1to9 || isDigit0)) {
          if (event.defaultPrevented) return;
          const idx = isDigit0 ? 9 : parseInt(event.code.replace("Digit", ""), 10) - 1;
          if (idx < this.items.length) {
            event.preventDefault();
            event.stopPropagation();
            this.acceptIndex(idx);
          }
        }
        if (isOpen && event.altKey && !event.metaKey && !event.ctrlKey && (isDigit1to9 || isDigit0)) {
          event.preventDefault();
          event.stopPropagation();
          const idx = isDigit0 ? 9 : parseInt(event.code.replace("Digit", "")) - 1;
          if (idx < this.items.length) {
            this.fillIndex(idx);
          }
        }
      }
    };
    this.inputEl.addEventListener("input", this.boundInput);
    this.inputEl.addEventListener("focus", this.boundInput);
    this.inputEl.addEventListener("blur", this.boundBlur);
    this.inputEl.addEventListener("keydown", this.boundKeydown);
    window.addEventListener("keydown", this.boundGlobalKeydown, true);
  }
  destroy() {
    this.hide();
    if (this.menuEl) {
      this.menuEl.remove();
      this.menuEl = null;
    }
    this.inputEl.removeEventListener("input", this.boundInput);
    this.inputEl.removeEventListener("focus", this.boundInput);
    this.inputEl.removeEventListener("blur", this.boundBlur);
    this.inputEl.removeEventListener("keydown", this.boundKeydown);
    window.removeEventListener("keydown", this.boundGlobalKeydown, true);
    delete this.inputEl._tagAutocompleteController;
  }
  getTokenRange() {
    const value = this.inputEl.value || "";
    if (this.options.expressionSeparated) {
      const caret = typeof this.inputEl.selectionStart === "number" ? this.inputEl.selectionStart : value.length;
      let tokenStart = caret;
      while (tokenStart > 0 && !/[\s(),]/.test(value[tokenStart - 1])) {
        tokenStart--;
      }
      let tokenEnd = caret;
      while (tokenEnd < value.length && !/[\s(),]/.test(value[tokenEnd])) {
        tokenEnd++;
      }
      const prefix = value.slice(0, tokenStart);
      const token = value.slice(tokenStart, tokenEnd);
      const suffix = value.slice(tokenEnd);
      return { prefix, token, suffix, from: tokenStart, to: tokenEnd };
    }
    if (!this.options.commaSeparated) {
      return { prefix: "", token: value.trimStart(), suffix: "", from: 0, to: value.length };
    }
    // Comma-separated token detection
    const caret = typeof this.inputEl.selectionStart === "number" ? this.inputEl.selectionStart : value.length;
    let tokenStart = caret;
    while (tokenStart > 0 && value[tokenStart - 1] !== ",") {
      tokenStart--;
    }
    let tokenEnd = caret;
    while (tokenEnd < value.length && value[tokenEnd] !== ",") {
      tokenEnd++;
    }
    const token = value.slice(tokenStart, tokenEnd).trimStart();
    const prefix = value.slice(0, tokenStart);
    const suffix = value.slice(tokenEnd);
    return { prefix, token, suffix, from: tokenStart, to: tokenEnd };
  }
  filteredItems() {
    const tokenRange = this.getTokenRange();
    const query = String(tokenRange.token || "").trim().toLowerCase();
    const all = Array.isArray(this.getItems()) ? this.getItems() : [];
    const normalized = [];
    const seen = new Set();
    for (const item of all) {
      if (!item) continue;
      const val = typeof item === "string" ? item.trim() : item.value.trim();
      const display = typeof item === "string" ? item.trim() : item.display.trim();
      if (!val || seen.has(val)) continue;
      seen.add(val);
      normalized.push({ display, value: val });
    }
    if (!query) {
      if (this.inputEl.value === "") {
        return normalized.slice(0, 12);
      }
      return [];
    }
    const starts = [];
    const contains = [];
    for (const item of normalized) {
      const lower = item.display.toLowerCase();
      if (lower.startsWith(query)) {
        starts.push(item);
      } else if (lower.includes(query)) {
        contains.push(item);
      }
    }
    return [...starts, ...contains].slice(0, 12);
  }
  ensureMenu() {
    if (this.menuEl) {
      return this.menuEl;
    }
    this.menuEl = document.createElement("div");
    this.menuEl.className = "tagstudio-autocomplete-menu";
    this.menuEl.style.display = "none";
    this.menuEl.style.position = "fixed";
    this.menuEl.style.zIndex = "9999"; // Extreme z-index to stay above sidebars
    document.body.appendChild(this.menuEl);
    return this.menuEl;
  }
  refresh() {
    this.items = this.filteredItems();
    if (!this.items.length) {
      this.hide();
      return;
    }
    if (this.activeIndex >= this.items.length) {
      this.activeIndex = 0;
    }
    const menu = this.ensureMenu();
    menu.innerHTML = "";

    // Update position relative to the input element
    const rect = this.inputEl.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.left = `${rect.left}px`;
    menu.style.width = `${Math.max(200, rect.width)}px`; // Minimum width for readability
    menu.style.maxWidth = "450px";

    this.items.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = `tagstudio-autocomplete-item${idx === this.activeIndex ? " is-active" : ""}`;
      
      const textSpan = document.createElement("span");
      textSpan.textContent = item.display;
      row.appendChild(textSpan);


      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        this.acceptIndex(idx);
      });
      menu.appendChild(row);
    });
    menu.style.display = "block";
  }
  hide() {
    if (!this.menuEl) {
      return;
    }
    this.menuEl.style.display = "none";
    this.menuEl.innerHTML = "";
    this.items = [];
    this.activeIndex = -1;
  }
  acceptIndex(index) {
    if (index < 0 || index >= this.items.length) {
      return false;
    }
    const selected = this.items[index].value;
    const tokenRange = this.getTokenRange();
    if (this.options.commaSeparated) {
      const prefix = tokenRange.prefix;
      const suffix = tokenRange.suffix || "";
      const needsSpace = prefix && !/\s$/.test(prefix) ? " " : "";
      const nextValue = `${prefix}${needsSpace}${selected}${suffix}`;
      this.inputEl.value = nextValue;
      const caret = (prefix + needsSpace + selected).length;
      if (typeof this.inputEl.setSelectionRange === "function") {
        this.inputEl.setSelectionRange(caret, caret);
      }
    } else if (this.options.expressionSeparated) {
      const prefix = tokenRange.prefix || "";
      const suffix = tokenRange.suffix || "";
      const needsLeadingSpace = prefix && !/[\s(]$/.test(prefix) ? " " : "";
      const needsTrailingSpace = suffix ? "" : " ";
      const nextValue = `${prefix}${needsLeadingSpace}${selected}${needsTrailingSpace}${suffix}`;
      this.inputEl.value = nextValue;
      const caret = (prefix + needsLeadingSpace + selected + needsTrailingSpace).length;
      if (typeof this.inputEl.setSelectionRange === "function") {
        this.inputEl.setSelectionRange(caret, caret);
      }
    } else {
      this.inputEl.value = selected;
      if (typeof this.inputEl.setSelectionRange === "function") {
        this.inputEl.setSelectionRange(selected.length, selected.length);
      }
    }
    this.hide();
    if (typeof this.options.onAccept === "function") {
      this.options.onAccept(selected);
    }
    return true;
  }
  fillIndex(index) {
    if (index < 0 || index >= this.items.length) {
      return false;
    }
    const selected = this.items[index].value;
    const tokenRange = this.getTokenRange();
    if (this.options.commaSeparated) {
      const prefix = tokenRange.prefix;
      const suffix = tokenRange.suffix || "";
      const needsSpace = prefix && !/\s$/.test(prefix) ? " " : "";
      const nextValue = `${prefix}${needsSpace}${selected}${suffix}`;
      this.inputEl.value = nextValue;
      const caret = (prefix + needsSpace + selected).length;
      if (typeof this.inputEl.setSelectionRange === "function") {
        this.inputEl.setSelectionRange(caret, caret);
      }
    } else if (this.options.expressionSeparated) {
      const prefix = tokenRange.prefix || "";
      const suffix = tokenRange.suffix || "";
      const needsLeadingSpace = prefix && !/[\s(]$/.test(prefix) ? " " : "";
      const needsTrailingSpace = suffix ? "" : " ";
      const nextValue = `${prefix}${needsLeadingSpace}${selected}${needsTrailingSpace}${suffix}`;
      this.inputEl.value = nextValue;
      const caret = (prefix + needsLeadingSpace + selected + needsTrailingSpace).length;
      if (typeof this.inputEl.setSelectionRange === "function") {
        this.inputEl.setSelectionRange(caret, caret);
      }
    } else {
      this.inputEl.value = selected;
      if (typeof this.inputEl.setSelectionRange === "function") {
        this.inputEl.setSelectionRange(selected.length, selected.length);
      }
    }
    this.hide();
    this.inputEl.dispatchEvent(new Event('input'));
    return true;
  }
  onKeydown(event) {
    const isOpen = !!(this.menuEl && this.menuEl.style.display !== "none" && this.items.length > 0);
    // Cmd/Ctrl + 1-9 is now handled in boundGlobalKeydown during the capture phase
    if (event.key === "ArrowDown") {
      if (!isOpen) {
        this.refresh();
      }
      if (this.items.length > 0) {
        event.preventDefault();
        this.activeIndex = this.activeIndex < 0 ? 0 : (this.activeIndex + 1) % this.items.length;
        this.refresh();
      }
      return;
    }
    if (event.key === "ArrowUp" && isOpen) {
      event.preventDefault();
      this.activeIndex = this.activeIndex <= 0 ? this.items.length - 1 : this.activeIndex - 1;
      this.refresh();
      return;
    }
    if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      this.hide();
      return;
    }
    if (event.key === "Enter" && isOpen) {
      const accepted = this.acceptIndex(this.activeIndex >= 0 ? this.activeIndex : 0);
      if (accepted) {
        event.preventDefault();
      }
      return;
    }
    if (event.ctrlKey && event.key === "f") {
      event.preventDefault();
      const openVimSearch = async () => {
        const fileName = "Search Command.md";
        let file = this.app.vault.getAbstractFileByPath(fileName);
        if (!file) {
          file = await this.app.vault.create(fileName, this.inputEl.value);
        } else {
          await this.app.vault.modify(file, this.inputEl.value);
        }
        const leaf = this.app.workspace.getLeaf('split', 'horizontal');
        await leaf.openFile(file);
        
        const editorChangeRef = this.app.workspace.on("editor-change", (editor, view) => {
          if (view && view.file && view.file === file) {
            this.inputEl.value = editor.getValue().replace(/\r?\n+$/, "");
            this.inputEl.dispatchEvent(new Event("input"));
          }
        });
        
        const layoutRef = this.app.workspace.on("layout-change", () => {
          let leafExists = false;
          this.app.workspace.iterateAllLeaves((l) => {
            if (l === leaf) leafExists = true;
          });
          if (!leafExists) {
            this.app.workspace.offref(editorChangeRef);
            this.app.workspace.offref(layoutRef);
            this.app.vault.trash(file, true).catch(() => {});
          }
        });
      };
      openVimSearch();
      return;
    }
  }
}

module.exports = { TagAutocompleteController };
