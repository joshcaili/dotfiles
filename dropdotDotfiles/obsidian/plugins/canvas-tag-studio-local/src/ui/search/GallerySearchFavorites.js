const { Menu, prepareFuzzySearch, setIcon } = require("obsidian");
const { openSaveFavorite, openEditFavorite } = require("./GalleryFavoriteModals.js");
const { galleryCompletionShortcut, galleryCompletionShortcutIndex } = require("./gallery-search-completions.js");

function mountGallerySearchFavorites(parent, view, { plugin, closeCompletion, submit, focusEditor }) {
  const doc = parent.ownerDocument;
  const win = doc.defaultView;
  parent.classList.add("tagstudio-favorites-search");
  const filter = doc.createElement("input");
  filter.className = "tagstudio-favorites-filter";
  filter.placeholder = "Find favorite search…";
  filter.setAttribute("aria-label", "Find favorite search");
  filter.setAttribute("role", "combobox");
  filter.setAttribute("aria-autocomplete", "list");
  filter.setAttribute("aria-expanded", "false");
  filter.hidden = true;
  parent.appendChild(filter);
  const buttons = doc.createElement("div");
  buttons.className = "tagstudio-favorites-buttons";
  parent.appendChild(buttons);
  const button = (icon, label, action) => {
    const element = doc.createElement("button");
    element.type = "button";
    element.title = label;
    element.setAttribute("aria-label", label);
    setIcon(element, icon);
    element.addEventListener("click", action);
    buttons.appendChild(element);
    return element;
  };
  let dropdown = null, snapshot = null, matches = [], selected = 0;
  const star = button("star", "Favorite searches", () => toggle());
  star.setAttribute("aria-expanded", "false");
  button("chevron-down", "Favorite search actions", (event) => {
    cancel();
    closeCompletion();
    const menu = new Menu();
    menu.addItem((item) => item.setTitle("Save current search").setIcon("star").onClick(save));
    menu.addItem((item) => item.setTitle("Edit favorite").setIcon("pencil").onClick(() => openEditFavorite(plugin)));
    menu.showAtMouseEvent(event);
  });
  function position() {
    if (!dropdown) return;
    const rect = parent.getBoundingClientRect();
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.width = `${rect.width}px`;
    dropdown.style.maxHeight = `${Math.max(80, win.innerHeight - rect.bottom - 16)}px`;
  }
  function highlight() {
    if (!dropdown) return;
    Array.from(dropdown.querySelectorAll(".suggestion-item")).forEach((row, index) => {
      row.classList.toggle("is-selected", index === selected);
      row.setAttribute("aria-selected", String(index === selected));
      if (index === selected) {
        filter.setAttribute("aria-activedescendant", row.id);
        row.scrollIntoView?.({ block: "nearest" });
      }
    });
    if (!matches.length) filter.removeAttribute("aria-activedescendant");
  }
  function render() {
    if (!dropdown) return;
    const favorites = plugin.gallerySearchFavorites || [];
    const search = prepareFuzzySearch(filter.value.trim());
    matches = favorites.filter((item) => !filter.value.trim() || search(item.name));
    selected = 0;
    dropdown.replaceChildren();
    if (!matches.length) {
      const empty = doc.createElement("div");
      empty.className = "tagstudio-favorites-empty";
      empty.textContent = favorites.length ? "No matching favorites." : "No favorites yet. Use Save current search to add one.";
      dropdown.appendChild(empty);
    }
    matches.forEach((favorite, index) => {
      const row = doc.createElement("div");
      row.className = "suggestion-item";
      row.id = `${dropdown.id}-${index}`;
      row.setAttribute("role", "option");
      const content = doc.createElement("div");
      content.className = "suggestion-content";
      const name = doc.createElement("div");
      name.textContent = favorite.name;
      const query = doc.createElement("div");
      query.className = "tagstudio-favorite-query";
      query.textContent = favorite.query;
      content.append(name, query);
      row.appendChild(content);
      if (index < 10) {
        const badge = doc.createElement("div");
        badge.className = "alfred-shortcut suggestion-flair";
        badge.textContent = galleryCompletionShortcut(index);
        row.appendChild(badge);
      }
      row.addEventListener("mousedown", (event) => event.preventDefault());
      row.addEventListener("click", () => choose(index));
      dropdown.appendChild(row);
    });
    position();
    highlight();
  }
  function close() {
    if (!dropdown) return;
    dropdown.remove();
    dropdown = null;
    filter.hidden = true;
    filter.setAttribute("aria-expanded", "false");
    filter.removeAttribute("aria-activedescendant");
    star.setAttribute("aria-expanded", "false");
    view.dom.hidden = false;
    win.removeEventListener("resize", position);
    win.removeEventListener("scroll", position, true);
    doc.removeEventListener("pointerdown", outside, true);
  }
  function cancel() {
    if (!dropdown) return false;
    close();
    view.dispatch({ selection: snapshot.selection });
    snapshot = null;
    focusEditor();
    return true;
  }
  function choose(index) {
    const favorite = matches[index];
    if (!dropdown || !favorite) return;
    close();
    snapshot = null;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: favorite.query }, selection: { anchor: favorite.query.length } });
    closeCompletion();
    submit();
    focusEditor();
  }
  function toggle() {
    if (cancel()) return;
    snapshot = { selection: view.state.selection };
    closeCompletion();
    view.dom.hidden = true;
    filter.hidden = false;
    filter.value = "";
    dropdown = doc.createElement("div");
    dropdown.className = "suggestion-container tagstudio-favorites-dropdown";
    dropdown.id = `tagstudio-favorites-${Math.random().toString(36).slice(2)}`;
    dropdown.setAttribute("role", "listbox");
    filter.setAttribute("aria-controls", dropdown.id);
    filter.setAttribute("aria-expanded", "true");
    star.setAttribute("aria-expanded", "true");
    doc.body.appendChild(dropdown);
    render();
    filter.focus();
    win.addEventListener("resize", position);
    win.addEventListener("scroll", position, true);
    doc.addEventListener("pointerdown", outside, true);
  }
  function outside(event) {
    if (!parent.contains(event.target) && !dropdown?.contains(event.target)) cancel();
  }
  function save() {
    cancel();
    closeCompletion();
    openSaveFavorite(plugin, view.state.doc.toString(), focusEditor);
  }
  function handleKey(event) {
    if (!dropdown) return false;
    const index = galleryCompletionShortcutIndex(event);
    if (index >= 0) { choose(index); return true; }
    if (event.key === "Enter") { choose(selected); return true; }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (matches.length) selected = (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      highlight();
      return true;
    }
    return false;
  }
  filter.addEventListener("input", render);
  const changeEvent = plugin.app.workspace.on("tagstudio:search-favorites-changed", render);
  return {
    toggle, cancel, save, handleKey,
    focus: () => dropdown ? filter.focus() : focusEditor(),
    destroy: () => {
      close();
      plugin.app.workspace.offref(changeEvent);
      filter.remove(); buttons.remove();
      parent.classList.remove("tagstudio-favorites-search");
    }
  };
}

module.exports = { mountGallerySearchFavorites };
