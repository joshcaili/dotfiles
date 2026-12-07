/**
 * Canonical identity for a preset tag is its displayed name plus its preset.
 * A plain tag deliberately has no preset identity and is never merged here.
 */
function normalizedPreset(value) {
  return String(value == null ? "" : value).trim().toLocaleLowerCase();
}

function tagPreset(tag) {
  if (!tag || typeof tag !== "object") return "";
  if (tag.preset != null && String(tag.preset).trim()) return String(tag.preset).trim();
  if (tag.__preset != null && String(tag.__preset).trim()) return String(tag.__preset).trim();
  const properties = tag.properties && typeof tag.properties === "object" ? tag.properties : {};
  if (properties.preset != null && String(properties.preset).trim()) return String(properties.preset).trim();
  if (properties.__preset != null && String(properties.__preset).trim()) return String(properties.__preset).trim();
  return "";
}

function presetTagKey(tag) {
  const name = String(tag && tag.name || "").trim().toLocaleLowerCase();
  const preset = normalizedPreset(tagPreset(tag));
  return name && preset ? `${name}\u0000${preset}` : "";
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value == null ? null : value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

function dedupe(rows, key) {
  const seen = new Set();
  return (rows || []).filter((row) => {
    const value = key(row);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function tagReferenceCount(data, tagId) {
  const id = String(tagId);
  let count = 0;
  const touches = (value) => String(value) === id;
  for (const row of data.tag_entries || []) if (touches(row && row.tag_id)) count++;
  for (const row of data.tag_parents || []) if (touches(row && row.parent_id) || touches(row && row.child_id)) count++;
  for (const row of data.tag_compositions || []) if (touches(row && row.subject_id) || touches(row && row.attribute_id)) count++;
  for (const row of data.tag_permanent_attributes || []) if (touches(row && row.subject_id) || touches(row && row.attribute_id)) count++;
  for (const row of data.tag_entry_attribute_flags || []) if (touches(row && row.tag_id)) count++;
  for (const row of data.tag_aliases || []) if (touches(row && row.tag_id)) count++;
  for (const row of data.tag_meta_tags || []) if (touches(row && row.tag_id) || touches(row && row.meta_tag_id)) count++;
  for (const edge of data.full_graph && data.full_graph.edges || []) {
    if (touches(edge && edge.source_id) || touches(edge && edge.target_id) || touches(String(edge && edge.source_id || "").replace(/^tag:/, "")) || touches(String(edge && edge.target_id || "").replace(/^tag:/, ""))) count++;
  }
  return count;
}

function findDuplicatePresetTagGroups(data) {
  const grouped = new Map();
  for (const tag of data && data.tags || []) {
    const key = presetTagKey(tag);
    if (!key) continue;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(tag);
  }
  return [...grouped.values()].filter((group) => group.length > 1).map((group) => {
    const ordered = group.slice().sort((left, right) => tagReferenceCount(data, right.id) - tagReferenceCount(data, left.id)
      || String(left.id).localeCompare(String(right.id)));
    return { key: presetTagKey(ordered[0]), name: ordered[0].name, preset: tagPreset(ordered[0]), winner: ordered[0], losers: ordered.slice(1) };
  });
}

function remapValue(value, replacements) {
  if (Array.isArray(value)) return value.map((item) => remapValue(item, replacements));
  if (!value || typeof value !== "object") {
    const text = String(value == null ? "" : value);
    return replacements.has(text) ? replacements.get(text) : value;
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapValue(item, replacements)]));
}

function mergeDuplicatePresetTagsData(data) {
  if (!data || !Array.isArray(data.tags)) return { groups: [], merged: 0, remappedIds: {} };
  const groups = findDuplicatePresetTagGroups(data);
  const replacements = new Map();
  for (const group of groups) for (const loser of group.losers) replacements.set(String(loser.id), String(group.winner.id));
  if (!replacements.size) return { groups: [], merged: 0, remappedIds: {} };

  const remap = (value) => replacements.get(String(value)) || value;
  const remapEndpoint = (value) => {
    const text = String(value);
    if (replacements.has(text)) return replacements.get(text);
    if (text.startsWith("tag:") && replacements.has(text.slice(4))) return `tag:${replacements.get(text.slice(4))}`;
    return value;
  };
  const loserIds = new Set(replacements.keys());
  data.tags = data.tags.filter((tag) => !loserIds.has(String(tag && tag.id))).map((tag) => {
    const next = Object.assign({}, tag);
    if (replacements.has(String(next.disambiguation_id))) next.disambiguation_id = replacements.get(String(next.disambiguation_id));
    return next;
  });
  const rowMaps = [
    ["tag_entries", (row) => Object.assign({}, row, { tag_id: remap(row.tag_id) }), (row) => `${row.entry_id}\u0000${row.tag_id}\u0000${row.relationType || row.label || ""}\u0000${stable(row.properties || {})}`],
    ["tag_parents", (row) => Object.assign({}, row, { parent_id: remap(row.parent_id), child_id: remap(row.child_id) }), (row) => `${row.parent_id}\u0000${row.child_id}\u0000${row.relationType || row.label || ""}\u0000${stable(row.properties || {})}`],
    ["tag_compositions", (row) => Object.assign({}, row, { subject_id: remap(row.subject_id), attribute_id: remap(row.attribute_id) }), (row) => `${row.entry_id}\u0000${row.subject_id}\u0000${row.attribute_id}\u0000${row.rel_type || ""}\u0000${row.sort_order == null ? "" : row.sort_order}\u0000${stable(row.properties || {})}`],
    ["tag_permanent_attributes", (row) => Object.assign({}, row, { subject_id: remap(row.subject_id), attribute_id: remap(row.attribute_id) }), (row) => `${row.subject_id}\u0000${row.attribute_id}\u0000${row.rel_type || ""}\u0000${row.sort_order == null ? "" : row.sort_order}`],
    ["tag_entry_attribute_flags", (row) => Object.assign({}, row, { tag_id: remap(row.tag_id) }), (row) => `${row.entry_id}\u0000${row.tag_id}\u0000${stable(row.properties || {})}`],
    ["tag_aliases", (row) => Object.assign({}, row, { tag_id: remap(row.tag_id) }), (row) => `${row.tag_id}\u0000${String(row.name || "").toLocaleLowerCase()}`],
    ["tag_meta_tags", (row) => Object.assign({}, row, { tag_id: remap(row.tag_id), meta_tag_id: remap(row.meta_tag_id) }), (row) => `${row.tag_id}\u0000${row.meta_tag_id}`]
  ];
  for (const [name, mapper, key] of rowMaps) {
    if (!Array.isArray(data[name])) continue;
    const rows = data[name].filter(Boolean).map(mapper).filter((row) => {
      if (name === "tag_parents" || name === "tag_compositions" || name === "tag_permanent_attributes" || name === "tag_meta_tags") {
        const left = row.parent_id || row.subject_id || row.tag_id;
        const right = row.child_id || row.attribute_id || row.meta_tag_id;
        return String(left) !== String(right);
      }
      return true;
    });
    data[name] = dedupe(rows, key);
  }
  const graph = data.full_graph || (data.full_graph = { nodes: [], edges: [] });
  graph.nodes = (graph.nodes || []).filter((node) => !loserIds.has(String(node && node.id)) && !loserIds.has(String(node && node.id || "").replace(/^tag:/, "")));
  graph.edges = dedupe((graph.edges || []).filter(Boolean).map((edge) => Object.assign({}, edge, {
    source_id: remapEndpoint(edge.source_id), target_id: remapEndpoint(edge.target_id)
  })).filter((edge) => String(edge.source_id) !== String(edge.target_id)), (edge) => `${edge.source_id}\u0000${edge.target_id}\u0000${String(edge.relation_type || "").toLocaleLowerCase()}\u0000${stable(edge.properties || {})}`);
  data._metaProperties = remapValue(data._metaProperties || {}, replacements);
  data._metaProperties.__tagstudio_full_graph = graph;
  return {
    groups: groups.map((group) => ({ name: group.name, preset: group.preset, winnerId: String(group.winner.id), loserIds: group.losers.map((tag) => String(tag.id)) })),
    merged: replacements.size,
    remappedIds: Object.fromEntries(replacements)
  };
}

module.exports = { tagPreset, presetTagKey, findDuplicatePresetTagGroups, mergeDuplicatePresetTagsData };
