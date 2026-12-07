const { Modal, Setting, FuzzySuggestModal, Notice } = require("obsidian");
const { saveGallerySearchFavorite, deleteGallerySearchFavorite } = require("../../domain/services/gallery/gallery-search-favorites.js");

class FavoriteForm extends Modal {
  constructor(plugin, favorite, onDone) {
    super(plugin.app);
    this.plugin = plugin;
    this.favorite = favorite;
    this.onDone = onDone;
  }
  onOpen() {
    const { contentEl } = this;
    const existing = !!this.favorite.id;
    contentEl.createEl("h2", { text: existing ? "Edit favorite search" : "Save current search" });
    let name = this.favorite.name, query = this.favorite.query;
    let nameInput;
    new Setting(contentEl).setName("Name").addText((text) => {
      nameInput = text.inputEl;
      text.setValue(name).onChange((value) => { name = value; });
    });
    new Setting(contentEl).setName("Query").addTextArea((text) => {
      text.setValue(query).onChange((value) => { query = value; });
      text.inputEl.rows = 5;
      text.inputEl.style.width = "100%";
    });
    let busy = false;
    const commit = async (action) => {
      if (busy) return;
      busy = true;
      try { await action(); this.close(); this.onDone?.(); }
      catch (error) { new Notice(error.message); }
      finally { busy = false; }
    };
    const actions = new Setting(contentEl);
    const save = () => commit(() => saveGallerySearchFavorite(this.plugin, { id: this.favorite.id, name, query }));
    if (existing) actions.addButton((button) => button.setButtonText("Delete…").setWarning().onClick(() => {
      new DeleteFavoriteConfirmation(this.app, this.favorite.name, () => commit(() => deleteGallerySearchFavorite(this.plugin, this.favorite.id))).open();
    }));
    actions.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()));
    actions.addButton((button) => button.setButtonText(existing ? "Save changes" : "Save new favorite").setCta().onClick(() => {
      void save();
    }));
    contentEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.target === nameInput || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.stopPropagation();
        void save();
      }
    });
    nameInput.focus();
    nameInput.select();
  }
  onClose() { this.contentEl.empty(); }
}

class DeleteFavoriteConfirmation extends Modal {
  constructor(app, name, onConfirm) { super(app); this.name = name; this.onConfirm = onConfirm; }
  onOpen() {
    this.contentEl.createEl("h2", { text: "Delete favorite?" });
    this.contentEl.createEl("p", { text: this.name });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText("Delete").setWarning().onClick(() => { this.close(); void this.onConfirm(); }));
  }
  onClose() { this.contentEl.empty(); }
}

class FavoriteEditPicker extends FuzzySuggestModal {
  constructor(plugin) { super(plugin.app); this.plugin = plugin; this.setPlaceholder("Edit favorite search…"); }
  getItems() { return this.plugin.gallerySearchFavorites || []; }
  getItemText(item) { return item.name; }
  renderSuggestion(result, el) {
    el.createDiv({ text: result.item.name });
    el.createDiv({ text: result.item.query, cls: "tagstudio-favorite-query" });
  }
  onChooseItem(item) { new FavoriteForm(this.plugin, item).open(); }
}

function openSaveFavorite(plugin, query, onDone) {
  if (!query.trim()) { new Notice("Enter a search before saving a favorite."); return; }
  new FavoriteForm(plugin, { name: query, query }, onDone).open();
}
function openEditFavorite(plugin) {
  if (!plugin.gallerySearchFavorites?.length) { new Notice("No favorite searches yet. Use Save current search to add one."); return; }
  new FavoriteEditPicker(plugin).open();
}

module.exports = { openSaveFavorite, openEditFavorite };
