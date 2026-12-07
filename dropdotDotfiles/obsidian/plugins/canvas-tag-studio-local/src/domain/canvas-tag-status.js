// Match tagStudioSameEntryId's imported numeric ID equivalence without scanning
// every relationship for each visible card.
function entryKey(id) {
  const value = String(id ?? '').trim();
  if (!value) return null;
  const number = Number(value);
  return Number.isFinite(number) ? `number:${number}` : `id:${value}`;
}

function buildCanvasTagStatusIndex(data) {
  const tags = new Map((data.tags || []).map(tag => [String(tag.id),
    String(tag.name || '').trim().toLowerCase() === 'ignore' ? 2 : 1]));
  const statuses = new Map();
  const link = (entryId, tagId) => {
    const key = entryKey(entryId), status = tags.get(String(tagId));
    if (key && status) statuses.set(key, Math.max(statuses.get(key) || 0, status));
  };
  for (const row of data.tag_entries || []) link(row.entry_id, row.tag_id);
  for (const edge of data.full_graph?.edges || []) {
    link(edge.source_id, edge.target_id);
    link(edge.target_id, edge.source_id);
  }
  const paths = new Map();
  for (const entry of data.entries || []) {
    const nodeId = String(entry.node_id), status = statuses.get(entryKey(entry.id)) || 0;
    let nodes = paths.get(entry.canvas_path);
    if (!nodes) paths.set(entry.canvas_path, nodes = new Map());
    // _findEntry uses the first exact match, including untagged duplicates.
    if (!nodes.has(nodeId)) nodes.set(nodeId, status);
  }
  return (path, nodeId) => paths.get(path)?.get(String(nodeId)) ?? 0;
}

module.exports = { buildCanvasTagStatusIndex };
