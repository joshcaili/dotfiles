const { clone } = require("./graph-clipboard-patch.js");
const { connectionRecords, cleanId, validateClipboardPatch } = require("./graph-clipboard-data.js");
const { isInstanceLink, isAutomaticInstanceLink } = require("../instance-general-link-service.js");
const { tagPreset } = require("../preset-tag-duplicate-service.js");

/** Follow child relationships, then keep shared descendants and everything below them. */
function prepareGraphSubtreeRemoval(data, rootReference, options = {}) {
  const root = cleanId(rootReference && typeof rootReference === "object"
    ? rootReference.rawId ?? rootReference.id : rootReference);
  const known = new Set([
    ...(data.tags || []), ...(data.entries || []),
    ...(data.full_graph?.nodes || []), ...(data.full_graph_state?.nodes || [])
  ].map(node => cleanId(node.id)));
  if (!root || !known.has(root)) return { ok: false, reason: "missing_node" };
  const entryIds = new Set((data.entries || []).map(node => cleanId(node.id)));
  const additionalEntries = (options.additionalEntryIds || []).map(cleanId);
  if (additionalEntries.some(id => !entryIds.has(id))) return { ok: false, reason: "missing_node" };
  const roots = new Set([root, ...additionalEntries]);
  const records = connectionRecords(data);
  const semantic = records.filter(record => !isInstanceLink(record.row));
  const outgoing = new Map();
  const membership = record => record.bucket === "tag_entries"
    || ["full_graph", "full_graph_state"].includes(record.bucket) && record.row.relation_type === "()";
  const addChild = (source, target) => {
    if (!outgoing.has(source)) outgoing.set(source, new Set());
    outgoing.get(source).add(target);
  };
  for (const record of semantic) {
    // An incoming tag assignment references an Entry; it does not own that Entry.
    if (membership(record) && entryIds.has(record.target)) {
      // Native card deletion owns its attachments regardless of arrow direction.
      if (options.preserveOtherEntries && !entryIds.has(record.source)) addChild(record.target, record.source);
      continue;
    }
    addChild(record.source, record.target);
  }
  const candidates = new Set(roots), queue = [...roots];
  for (let i = 0; i < queue.length; i++) {
    for (const child of outgoing.get(queue[i]) || []) {
      if (options.preserveOtherEntries && entryIds.has(child) && !roots.has(child)) continue;
      if (known.has(child) && !candidates.has(child)) { candidates.add(child); queue.push(child); }
    }
  }
  const protectedIds = new Set(), protectedQueue = [];
  const protect = id => {
    id = cleanId(id);
    if (!roots.has(id) && candidates.has(id) && !protectedIds.has(id)) {
      protectedIds.add(id); protectedQueue.push(id);
    }
  };
  for (const record of semantic) {
    if (!candidates.has(record.source)) protect(record.target);
    if ((membership(record) || options.preserveOtherEntries && entryIds.has(record.target))
      && !candidates.has(record.target)) protect(record.source);
    if (["tag_compositions", "instance_attr"].includes(record.bucket)
      && cleanId(record.row.entry_id) !== cleanId(options.contextEntryId)
      && !candidates.has(cleanId(record.row.entry_id))) {
      protect(record.source); protect(record.target);
    }
  }
  // Metadata references also make a descendant shared even when filtered out of the view.
  for (const row of data.tag_meta_tags || []) {
    if (!candidates.has(cleanId(row.tag_id))) protect(row.meta_tag_id);
    if (!candidates.has(cleanId(row.meta_tag_id))) protect(row.tag_id);
  }
  for (const row of data.tag_entry_attribute_flags || []) {
    if (!candidates.has(cleanId(row.entry_id)) && cleanId(row.entry_id) !== cleanId(options.contextEntryId)) protect(row.tag_id);
  }
  for (const tag of data.tags || []) {
    if (!candidates.has(cleanId(tag.id))) protect(tag.disambiguation_id);
  }
  const presetIds = new Set((data.tags || []).filter(tag => tagPreset(tag)).map(tag => cleanId(tag.id)));
  for (const record of records.filter(record => isInstanceLink(record.row))) {
    if (!candidates.has(record.target) && presetIds.has(record.source)) protect(record.source);
    if (!candidates.has(record.source) && presetIds.has(record.target)) protect(record.target);
  }
  for (let i = 0; i < protectedQueue.length; i++) {
    for (const child of outgoing.get(protectedQueue[i]) || []) protect(child);
  }
  const removed = new Set([...candidates].filter(id => !protectedIds.has(id)));
  const next = clone(data);
  const detachIndices = new Map();
  const rootTag = (data.tags || []).find(tag => cleanId(tag.id) === root);
  if (rootTag && tagPreset(rootTag)) {
    // Keep the existing preset identity policy: hidden uses in other contexts survive.
    const visibleEdges = options.renderedEdges || [];
    const renderedRootEdge = record => visibleEdges.some(edge => {
      if (edge.storageKind === "full_graph") return String(edge.id) === String(record.row.id);
      const source = cleanId(edge.source?.rawId ?? edge.source?.id);
      const target = cleanId(edge.target?.rawId ?? edge.target?.id);
      return source === record.source && target === record.target
        && (edge.entry_id == null || cleanId(edge.entry_id) === cleanId(record.row.entry_id));
    });
    const detach = record => record.source === root || renderedRootEdge(record)
      || membership(record) && cleanId(record.row.entry_id ?? record.row.source_id) === cleanId(options.contextEntryId);
    const retainedMetadata = (data.tag_meta_tags || []).some(row =>
      [row.tag_id, row.meta_tag_id].some(id => cleanId(id) === root)
      && [row.tag_id, row.meta_tag_id].some(id => cleanId(id) !== root && !removed.has(cleanId(id))))
      || (data.tag_entry_attribute_flags || []).some(row => cleanId(row.tag_id) === root
        && !removed.has(cleanId(row.entry_id)) && cleanId(row.entry_id) !== cleanId(options.contextEntryId));
    const retainedUse = retainedMetadata || records.some(record => (record.source === root || record.target === root)
      && !isAutomaticInstanceLink(record.row) && !detach(record)
      && !removed.has(record.source === root ? record.target : record.source));
    if (retainedUse) {
      removed.delete(root);
      for (const record of records.filter(record => (record.source === root || record.target === root) && detach(record))) {
        const index = data[record.bucket]?.edges ? data[record.bucket].edges.indexOf(record.row) : data[record.bucket].indexOf(record.row);
        // Mark by identity from the original snapshot; filtering below keeps indices stable.
        if (!detachIndices.has(record.bucket)) detachIndices.set(record.bucket, new Set());
        detachIndices.get(record.bucket).add(index);
      }
    }
  }
  const touches = (row, fields) => fields.some(field => row?.[field] != null && removed.has(cleanId(row[field])));
  for (const [bucket, fields] of [
    ["tags", ["id"]], ["entries", ["id"]], ["fields", ["entry_id"]],
    ["tag_entries", ["entry_id", "tag_id"]], ["tag_parents", ["parent_id", "child_id"]],
    ["tag_aliases", ["tag_id"]], ["tag_meta_tags", ["tag_id", "meta_tag_id"]],
    ["tag_compositions", ["entry_id", "subject_id", "attribute_id"]], ["instance_attr", ["entry_id", "subject_id", "attribute_id", "parent_id", "child_id"]],
    ["tag_permanent_attributes", ["subject_id", "attribute_id"]], ["permanent_attr", ["subject_id", "attribute_id", "parent_id", "child_id"]],
    ["tag_entry_attribute_flags", ["entry_id", "tag_id"]]
  ]) {
    if (Array.isArray(next[bucket])) next[bucket] = next[bucket].filter((row, index) => !touches(row, fields) && !detachIndices.get(bucket)?.has(index));
  }
  for (const bucket of ["full_graph", "full_graph_state"]) {
    if (!next[bucket]) continue;
    next[bucket].nodes = (next[bucket].nodes || []).filter(row => !touches(row, ["id"]));
    next[bucket].edges = (next[bucket].edges || []).filter((row, index) => !touches(row, ["source_id", "target_id"]) && !detachIndices.get(bucket)?.has(index));
  }
  for (const tag of next.tags || []) if (removed.has(cleanId(tag.disambiguation_id))) tag.disambiguation_id = null;
  const family = next._metaProperties?.__tagstudio_family_relations;
  if (family) {
    for (const bucket of ["definitions", "materializations"]) {
      if (Array.isArray(family[bucket])) family[bucket] = family[bucket].filter(row => !touches(row, ["sourceTagId", "targetTagId"]));
    }
  }
  validateClipboardPatch(data, next);
  return { ok: true, data: next, nodeId: root, removedNodeIds: [...removed], preservedNodeIds: [...protectedIds],
    definitionDeleted: removed.has(root), definitionRetained: !removed.has(root) };
}

module.exports = { prepareGraphSubtreeRemoval };
