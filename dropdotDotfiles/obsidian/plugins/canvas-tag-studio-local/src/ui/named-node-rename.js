const { Notice } = require("obsidian");

function refreshRenamedNodes(plugin) {
  if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews(true);
  if (typeof plugin.refreshFullGraphPages === "function") plugin.refreshFullGraphPages();
}

function renameNamedNodeFromEditor(plugin, reference, name, updates) {
  let result;
  try {
    result = plugin && plugin.db && typeof plugin.db.renameNamedNode === "function"
      ? plugin.db.renameNamedNode(reference, name, updates) : { ok: false, reason: "unavailable" };
  } catch (error) {
    console.error("Canvas Tag Studio failed to rename nodes:", error);
    result = { ok: false, reason: "persistence" };
  }
  if (!result.ok) {
    new Notice(result.reason === "collision" ? "A node with that name and matching labels already exists. No names were changed."
      : result.reason === "empty" ? "Node name cannot be empty." : "Could not save node names.");
  }
  return result;
}

function saveEntryFromEditor(plugin, rawId, properties, name) {
  const entry = (plugin.db && plugin.db.data.entries || []).find((record) => String(record.id) === String(rawId));
  if (name != null && String(name).trim() !== String(entry && entry.name || "").trim()) {
    const result = renameNamedNodeFromEditor(plugin, { entityType: "entry", rawId }, name, { properties });
    if (!result.ok) return false;
    refreshRenamedNodes(plugin);
    return true;
  }
  const updates = { properties };
  if (name != null) updates.name = String(name).trim();
  return !!plugin.db.updateEntryById(rawId, updates);
}

module.exports = { renameNamedNodeFromEditor, refreshRenamedNodes, saveEntryFromEditor };
