
function ensureEntryForNode(db, canvasPath, node, newId) {
  if (!canvasPath || !node || !node.id) return null;
  const existing = db._findEntry(canvasPath, node.id);
  if (existing) {
    existing.node_type = node.type || existing.node_type || "";
    existing.name = String(existing.name || "");
    db._save();
    return existing.id;
  }
  const entryId = newId();
  db.data.entries.push({ id: entryId, canvas_path: canvasPath, node_id: String(node.id), node_type: node.type || "", name: "" });
  db._save();
  return entryId;
}

function renameEntries(db, vaultSentinel, oldPath, newPath) {
  if (!db.data) return false;
  let changed = false;
  const oldPrefix = `${oldPath}/`;
  const newPrefix = `${newPath}/`;
  for (const entry of db.data.entries) {
    if (entry.canvas_path === vaultSentinel) {
      if (entry.node_id === oldPath) { entry.node_id = newPath; changed = true; }
      else if (entry.node_id.startsWith(oldPrefix)) { entry.node_id = newPrefix + entry.node_id.slice(oldPrefix.length); changed = true; }
    } else if (entry.canvas_path === oldPath) { entry.canvas_path = newPath; changed = true; }
    else if (entry.canvas_path.startsWith(oldPrefix)) { entry.canvas_path = newPrefix + entry.canvas_path.slice(oldPrefix.length); changed = true; }
  }
  if (changed) db._save();
  return changed;
}

module.exports = { ensureEntryForNode, renameEntries };
