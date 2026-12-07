"use strict";

function stringId(value) {
  return value == null ? "" : String(value);
}

/**
 * Build a conservative cleanup plan from a committed compatibility projection.
 *
 * Entries are grouped only by their exact canvas_path + node_id identity.
 */
function planDuplicateUntaggedEntryCleanup(data) {
  const source = data && typeof data === "object" ? data : {};
  const entries = (Array.isArray(source.entries) ? source.entries : []).filter(function(entry) {
    return entry && stringId(entry.id) && stringId(entry.node_id);
  });
  const taggedEntryIds = new Set(((source.full_graph && source.full_graph.edges) ? source.full_graph.edges : []).filter(e => e && e.relation_type === "()").map(function(row) {
    return stringId(row && row.source_id);
  }).filter(Boolean));

  const parent = entries.map(function(_, index) { return index; });
  function find(index) {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== index) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  }
  function union(left, right) {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  }

  const exactIdentities = new Map();
  entries.forEach(function(entry, index) {
    const key = stringId(entry.canvas_path) + "\u0000" + stringId(entry.node_id);
    const previous = exactIdentities.get(key);
    if (previous == null) exactIdentities.set(key, index);
    else union(previous, index);
  });

  const groupedIndexes = new Map();
  entries.forEach(function(_, index) {
    const root = find(index);
    if (!groupedIndexes.has(root)) groupedIndexes.set(root, []);
    groupedIndexes.get(root).push(index);
  });

  const candidateIds = [];
  const retainedTaggedEntryIds = [];
  const groups = [];
  for (const indexes of groupedIndexes.values()) {
    if (indexes.length < 2) continue;
    const members = indexes.map(function(index) { return entries[index]; });
    const tagged = members.filter(function(entry) { return taggedEntryIds.has(stringId(entry.id)); });
    if (!tagged.length) continue;
    const untagged = members.filter(function(entry) { return !taggedEntryIds.has(stringId(entry.id)); });
    if (!untagged.length) continue;
    const taggedIds = tagged.map(function(entry) { return stringId(entry.id); }).sort();
    const untaggedIds = untagged.map(function(entry) { return stringId(entry.id); }).sort();
    candidateIds.push.apply(candidateIds, untaggedIds);
    retainedTaggedEntryIds.push.apply(retainedTaggedEntryIds, taggedIds);
    groups.push({
      nodeId: stringId(members[0].node_id),
      nodeType: stringId(members[0].node_type),
      memberIds: members.map(function(entry) { return stringId(entry.id); }).sort(),
      candidateIds: untaggedIds,
      retainedTaggedEntryIds: taggedIds
    });
  }

  return {
    candidateIds: Array.from(new Set(candidateIds)).sort(),
    retainedTaggedEntryIds: Array.from(new Set(retainedTaggedEntryIds)).sort(),
    groups: groups.sort(function(left, right) {
      return left.memberIds.join("\u0000").localeCompare(right.memberIds.join("\u0000"));
    })
  };
}

module.exports = {
  planDuplicateUntaggedEntryCleanup
};
