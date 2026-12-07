const { randomUUID } = require("crypto");
const { VAULT_FILE_SENTINEL } = require("../utils/entry-vault-path.js");

function existingEntry(plugin, target) {
  const details = plugin.getEntryDetails?.(target.canvasPath, target.nodeId);
  const id = details?.entry?.id;
  return (plugin.db.data.entries || []).find(row => id != null ? String(row.id) === String(id)
    : row.canvas_path === target.canvasPath && String(row.node_id) === String(target.nodeId));
}

function canvasEntryTarget(plugin, canvasPath, node) {
  const data = node?.getData?.() || node;
  if (!data?.id || !data.type || plugin.isIgnoredCanvasNode?.(canvasPath, data)) throw new Error("The destination Canvas card is unavailable.");
  const target = { canvasPath, nodeId: String(data.id) }, entry = existingEntry(plugin, target);
  return { ...target, id: entry ? String(entry.id) : randomUUID(),
    binding: entry ? { canvasPath: entry.canvas_path, nodeId: entry.node_id, nodeFile: entry.properties?.node_file } : null,
    newEntry: entry ? null : { canvas_path: canvasPath, node_id: String(data.id), node_type: data.type, name: "" } };
}

/** Resolve every card without persisting anything. Missing Entries are staged
 * with the attachment patch, so a failed batch cannot leave half-created cards.
 */
async function resolveEntryTargets(plugin, targets) {
  const unique = [...new Map((targets || []).map(target => [JSON.stringify([target.canvasPath, target.nodeId]), target])).values()];
  if (!unique.length) throw new Error("Select at least one destination Entry/card.");
  const resolved = [];
  for (const target of unique) {
    const ignoredPath = target.canvasPath === VAULT_FILE_SENTINEL ? target.nodeId : target.canvasPath;
    if (plugin.isIgnoredVaultPath?.(ignoredPath)) throw new Error("A selected card is ignored.");
    if (target.canvasPath === VAULT_FILE_SENTINEL) {
      let path = plugin.normalizeVaultPath?.(target.nodeId) || String(target.nodeId);
      const entry = existingEntry(plugin, target);
      if (entry) path = entry.properties?.node_file || entry.node_id || path;
      const file = plugin.app.vault.getAbstractFileByPath(path);
      if (!file) throw new Error("A selected gallery file no longer exists.");
      resolved.push({ ...target, id: entry ? String(entry.id) : randomUUID(),
        binding: entry ? { canvasPath: entry.canvas_path, nodeId: entry.node_id, nodeFile: entry.properties?.node_file } : null,
        newEntry: entry ? null : {
          canvas_path: VAULT_FILE_SENTINEL, node_id: path, node_type: file.children ? "folder" : file.extension || "file",
          name: file.basename || file.name || ""
        } });
    } else {
      const node = await plugin.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
      if (!node) throw new Error("A selected Canvas card no longer exists.");
      resolved.push(canvasEntryTarget(plugin, target.canvasPath, node));
    }
  }
  return resolved;
}

function stageEntryTargets(data, targets) {
  for (const target of targets) {
    const existing = data.entries.find(row => String(row.id) === target.id);
    if (existing) {
      if (target.binding && (existing.canvas_path !== target.binding.canvasPath || existing.node_id !== target.binding.nodeId
        || existing.properties?.node_file !== target.binding.nodeFile)) throw new Error("A destination card moved while the clipboard was resolving.");
      if (existing.canvas_path !== target.canvasPath || existing.node_id && String(existing.node_id) !== String(target.nodeId)
        && target.canvasPath !== VAULT_FILE_SENTINEL) throw new Error("A destination card moved while the clipboard was resolving.");
      continue;
    }
    if (!target.newEntry) throw new Error("A destination Entry no longer exists.");
    if (data.entries.some(row => row.canvas_path === target.newEntry.canvas_path && String(row.node_id) === target.newEntry.node_id)) {
      throw new Error("A destination Entry changed while the clipboard was resolving. Paste again.");
    }
    data.entries.push({ id: target.id, ...target.newEntry });
  }
  return data;
}

module.exports = { existingEntry, canvasEntryTarget, resolveEntryTargets, stageEntryTargets };
