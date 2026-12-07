function updateTagParentRecord(db, defaultIsaLabel, parentId, childId, updates) {
  const record = ((db.data.full_graph && db.data.full_graph.edges) || []).find((row) => String(row.source_id) === String(parentId) && String(row.target_id) === String(childId) && row.relation_type === "is_a");
  if (!record) return false;
  if (Object.prototype.hasOwnProperty.call(updates, "label")) record.label = updates.label == null ? defaultIsaLabel : updates.label;
  if (Object.prototype.hasOwnProperty.call(updates, "properties")) record.properties = Object.assign({}, updates.properties || {});
  db._save();
  return true;
}

module.exports = { updateTagParentRecord };
