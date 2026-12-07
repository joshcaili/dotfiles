const { openEditFavorite } = require("./GalleryFavoriteModals.js");

function availableShortcut(app, key, modifierOptions = [["Mod", "Shift"], ["Mod", "Alt"]]) {
  const manager = app.hotkeyManager;
  // Inspect effective custom and default bindings before claiming a shortcut.
  if (!manager || typeof manager.getHotkeys !== "function" || typeof manager.getDefaultHotkeys !== "function") return [];
  const signature = (binding) => `${(binding.modifiers || []).slice().sort().join("+")}:${String(binding.key).toUpperCase()}`;
  for (const modifiers of modifierOptions) {
    const proposed = { modifiers, key };
    const wanted = signature(proposed);
    const occupied = Object.keys(app.commands?.commands || {}).some((id) => {
      const bindings = manager.getHotkeys(id) ?? manager.getDefaultHotkeys(id) ?? [];
      return bindings.some((binding) => signature(binding) === wanted);
    });
    if (!occupied) return [proposed];
  }
  return [];
}

function registerFavoriteCommands(plugin, CardGalleryView) {
  for (const [id, name, key, action, modifierOptions] of [
    ["tagstudio-gallery-search-favorites", "Gallery: Favorite searches", "F", "toggleFavorites", [["Mod", "Alt"], ["Mod", "Shift"]]],
    ["tagstudio-gallery-save-search-favorite", "Gallery: Save current search", "S", "saveFavorite"]
  ]) {
    plugin.addCommand({
      id, name, hotkeys: availableShortcut(plugin.app, key, modifierOptions),
      checkCallback: (checking) => {
        const gallery = plugin.app.workspace.getActiveViewOfType(CardGalleryView);
        if (!gallery?.searchController) return false;
        if (!checking) gallery.searchController[action]();
        return true;
      }
    });
  }
  plugin.addCommand({ id: "tagstudio-gallery-edit-search-favorite", name: "Gallery: Edit favorite", callback: () => openEditFavorite(plugin) });
}

module.exports = { registerFavoriteCommands, availableShortcut };
