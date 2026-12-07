function sameEntryId(a, b) {
  if (a == null || b == null) return false;
  const aText = String(a).trim();
  const bText = String(b).trim();
  if (!aText || !bText) return false;
  const aNumber = Number(aText);
  const bNumber = Number(bText);
  if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber === bNumber;
  return aText === bText;
}

function collectHierarchyEntryTagIds(data, entryId) {
  const ids = new Set();
  if (!data || entryId == null) return ids;
  for (const row of data.tag_entries || []) {
    if (sameEntryId(row && row.entry_id, entryId) && row.tag_id != null) ids.add(String(row.tag_id));
  }

  const knownTags = new Set((data.tags || []).map((tag) => String(tag && tag.id)));
  for (const edge of data.full_graph && data.full_graph.edges || []) {
    const sourceId = String(edge && edge.source_id || "");
    const targetId = String(edge && edge.target_id || "");
    if (sameEntryId(sourceId, entryId) && knownTags.has(targetId)) ids.add(targetId);
    if (sameEntryId(targetId, entryId) && knownTags.has(sourceId)) ids.add(sourceId);
  }
  return ids;
}

function getHierarchyEntryTagDefinitions(plugin, entryId) {
  const data = plugin && plugin.db && plugin.db.data;
  if (!data) return [];
  const ids = collectHierarchyEntryTagIds(data, entryId);
  return (data.tags || []).filter((tag) => ids.has(String(tag && tag.id)));
}

module.exports = {
  collectHierarchyEntryTagIds,
  getHierarchyEntryTagDefinitions
};
