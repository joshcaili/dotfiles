const { randomUUID } = require("crypto");

function normalizeGallerySearchFavorites(values) {
  const ids = new Set();
  return (Array.isArray(values) ? values : []).flatMap((value) => {
    if (!value || typeof value.id !== "string" || !value.id || ids.has(value.id)
      || typeof value.name !== "string" || !value.name.trim()
      || typeof value.query !== "string" || !value.query.trim()) return [];
    ids.add(value.id);
    return [{ id: value.id, name: value.name.trim(), query: value.query }];
  });
}

// Serialize favorite writes so a failed save cannot roll back a later edit.
function writeFavorite(plugin, change) {
  const operation = (plugin._galleryFavoriteWrite || Promise.resolve()).then(async () => {
    const previous = plugin.gallerySearchFavorites || [];
    const next = change(previous);
    plugin.gallerySearchFavorites = next;
    try { await plugin.saveSettings(); }
    catch (error) { plugin.gallerySearchFavorites = previous; throw error; }
    plugin.app.workspace.trigger("tagstudio:search-favorites-changed");
  });
  plugin._galleryFavoriteWrite = operation.catch(() => {});
  return operation;
}

function saveGallerySearchFavorite(plugin, { id, name, query }) {
  if (typeof name !== "string" || !name.trim() || typeof query !== "string" || !query.trim()) {
    return Promise.reject(new Error("A name and a nonempty query are required."));
  }
  const favorite = { id: id || randomUUID(), name: name.trim(), query };
  return writeFavorite(plugin, (values) => {
    if (!id) return [...values, favorite];
    if (!values.some((item) => item.id === id)) throw new Error("This favorite no longer exists.");
    return values.map((item) => item.id === id ? favorite : item);
  });
}

function deleteGallerySearchFavorite(plugin, id) {
  return writeFavorite(plugin, (values) => values.filter((item) => item.id !== id));
}

module.exports = { normalizeGallerySearchFavorites, saveGallerySearchFavorite, deleteGallerySearchFavorite };
