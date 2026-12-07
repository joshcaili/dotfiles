const clean = (value) => String(value == null ? "" : value).trim();
const relationName = (value, fallback = "()") => {
  const name = clean(value) || fallback;
  return name.toLowerCase() === "(unlabeled)" ? "()" : name;
};
const relationKey = (value) => relationName(value).toLowerCase();
const endpoint = (value) => clean(value).replace(/^(tag|entry|graph):/, "");

function graphRelationName(row) {
  const type = relationName(row.relation_type);
  if (type === "is_a" || type === "()") {
    return relationName(row.properties?.relationType ?? row.properties?.label, type);
  }
  return type;
}

// Include storage projections without counting mirrored connections twice.
// Parallel records within one storage collection still count separately.
function relationRecords(data) {
  const records = [];
  const add = (row, bucket, name, source, target, context = "") => {
    records.push({ row, bucket, name, signature: JSON.stringify([endpoint(source), endpoint(target), context]) });
  };
  for (const bucket of ["full_graph", "full_graph_state"]) {
    for (const row of data[bucket]?.edges || []) add(row, bucket, graphRelationName(row), row.source_id, row.target_id);
  }
  for (const row of data.tag_parents || []) add(row, "tag_parents", relationName(row.relationType ?? row.label, "is_a"), row.parent_id, row.child_id);
  for (const row of data.tag_entries || []) {
    const incoming = row.direction === "incoming" || row.properties?.__direction === "incoming";
    add(row, "tag_entries", relationName(row.relationType ?? row.label), incoming ? row.tag_id : row.entry_id, incoming ? row.entry_id : row.tag_id);
  }
  for (const bucket of ["tag_compositions", "instance_attr", "tag_permanent_attributes", "permanent_attr"]) {
    for (const row of data[bucket] || []) add(row, bucket, relationName(row.rel_type ?? row.relationType ?? row.label),
      row.subject_id ?? row.parent_id, row.attribute_id ?? row.child_id,
      bucket === "tag_compositions" || bucket === "instance_attr" ? `instance:${clean(row.entry_id)}` : "permanent");
  }
  return records;
}

function getGlobalRelations(data = {}) {
  const groups = new Map();
  for (const record of relationRecords(data)) {
    const key = relationKey(record.name);
    if (!groups.has(key)) groups.set(key, { name: record.name, connections: new Map() });
    const connections = groups.get(key).connections;
    if (!connections.has(record.signature)) connections.set(record.signature, new Map());
    const buckets = connections.get(record.signature);
    buckets.set(record.bucket, (buckets.get(record.bucket) || 0) + 1);
  }
  return [...groups.values()].map(({ name, connections }) => ({ name,
    count: [...connections.values()].reduce((sum, buckets) => sum + Math.max(...buckets.values()), 0)
  })).sort((a, b) => a.name.localeCompare(b.name));
}

// Mutate a staged snapshot only, after validating the whole rename.
function renameGlobalRelationsData(data, oldName, value) {
  const name = clean(value);
  if (!name) return { ok: false, reason: "empty" };
  const nextName = relationName(name), oldKey = relationKey(oldName), nextKey = relationKey(nextName);
  const groups = getGlobalRelations(data);
  const selected = groups.find((group) => relationKey(group.name) === oldKey);
  if (!selected) return { ok: false, reason: "missing" };
  if (oldKey !== nextKey && (oldKey === "hasinstance" || nextKey === "hasinstance")) return { ok: false, reason: "managed" };
  if (nextKey !== oldKey && groups.map((group) => group.name).some((label) => relationKey(label) === nextKey)) {
    return { ok: false, reason: "collision" };
  }
  stripLegacyRelationRegistry(data);
  for (const { row, bucket, name: previous } of relationRecords(data)) {
    if (relationKey(previous) !== oldKey) continue;
    if (bucket === "full_graph" || bucket === "full_graph_state") {
      if (row.relation_type === "is_a" || row.relation_type === "()") {
        row.properties = { ...row.properties, relationType: nextName, label: nextName };
      } else row.relation_type = nextName;
    } else if (bucket === "tag_parents" || bucket === "tag_entries") {
      row.relationType = nextName;
      if (Object.hasOwn(row, "label")) row.label = nextName;
    } else {
      row.rel_type = nextName;
      if (Object.hasOwn(row, "relationType")) row.relationType = nextName;
      if (Object.hasOwn(row, "label")) row.label = nextName;
    }
    // These are legacy metadata aliases, not arbitrary custom fields.
    if (!((bucket === "full_graph" || bucket === "full_graph_state") && row.relation_type !== "is_a" && row.relation_type !== "()")) {
      for (const field of ["relationType", "label"]) {
        if (row.properties && Object.hasOwn(row.properties, field) && relationKey(row.properties[field]) === oldKey) row.properties[field] = nextName;
      }
    }
  }
  if (data._metaProperties?.__tagstudio_full_graph && data.full_graph) data._metaProperties.__tagstudio_full_graph = data.full_graph;
  const family = data._metaProperties?.__tagstudio_family_relations;
  for (const row of [...(family?.definitions || []), ...(family?.materializations || [])]) {
    if (relationKey(row.relationLabel) === oldKey) row.relationLabel = nextName;
  }
  return { ok: true, name: nextName, count: selected.count };
}

function deleteGlobalRelationsData(data, name) {
  const key = relationKey(name);
  const selected = getGlobalRelations(data).find((group) => relationKey(group.name) === key);
  if (!selected) return { ok: false, reason: "missing" };
  if (key === "hasinstance") return { ok: false, reason: "managed" };
  stripLegacyRelationRegistry(data);
  const removed = new Set(relationRecords(data).filter((record) => relationKey(record.name) === key).map((record) => record.row));
  for (const bucket of ["full_graph", "full_graph_state"]) {
    if (data[bucket]) {
      data[bucket].edges = (data[bucket].edges || []).filter((row) => !removed.has(row));
    }
  }
  for (const bucket of ["tag_parents", "tag_entries", "tag_compositions", "instance_attr", "tag_permanent_attributes", "permanent_attr"]) {
    if (Array.isArray(data[bucket])) data[bucket] = data[bucket].filter((row) => !removed.has(row));
  }
  if (data._metaProperties?.__tagstudio_full_graph && data.full_graph) data._metaProperties.__tagstudio_full_graph = data.full_graph;
  const family = data._metaProperties?.__tagstudio_family_relations;
  for (const field of ["definitions", "materializations"]) {
    if (Array.isArray(family?.[field])) family[field] = family[field].filter((row) => relationKey(row.relationLabel) !== key);
  }
  return { ok: true, name: selected.name, count: selected.count };
}

function deleteRelationSettingsPatch(plugin, name) {
  const matches = (value) => relationKey(value) === relationKey(name);
  const patch = {};
  if (plugin.graphEdgeColors) patch.graphEdgeColors = Object.fromEntries(Object.entries(plugin.graphEdgeColors).filter(([key]) => !matches(key)));
  for (const field of ["fullGraphHiddenEdgeRelations", "sharedTagRelationLabels", "graphPathBreadcrumbRelationTypes"]) {
    if (Array.isArray(plugin[field])) patch[field] = plugin[field].filter((value) => !matches(value));
  }
  if (matches(plugin.fullGraphCreateEdgeType)) patch.fullGraphCreateEdgeType = "()";
  if (matches(plugin.globalTagAddEntryEdgeLabel)) patch.globalTagAddEntryEdgeLabel = "";
  if (typeof plugin.tagGraphIsARelationLabels === "string") patch.tagGraphIsARelationLabels = plugin.tagGraphIsARelationLabels.split(",").map(clean).filter((value) => value && !matches(value)).join(", ");
  if (plugin.graphSurfaceContentFilters) {
    patch.graphSurfaceContentFilters = JSON.parse(JSON.stringify(plugin.graphSurfaceContentFilters));
    for (const filter of Object.values(patch.graphSurfaceContentFilters)) {
      for (const field of ["hiddenEdgeRelations", "unrestrictedRelations"]) {
        if (Array.isArray(filter[field])) filter[field] = filter[field].filter((value) => !matches(value));
      }
    }
  }
  if (Array.isArray(plugin.tagPresets)) {
    patch.tagPresets = JSON.parse(JSON.stringify(plugin.tagPresets));
    for (const preset of patch.tagPresets) {
      if (Array.isArray(preset.edges)) preset.edges = preset.edges.filter((edge) => !matches(edge.relationType ?? edge.relation_type ?? edge.label));
    }
  }
  if (Array.isArray(plugin.savedAddTagCommands)) patch.savedAddTagCommands = plugin.savedAddTagCommands.filter((command) => !matches(command.edgeLabel));
  if (Array.isArray(plugin.savedAddRelationCommands)) patch.savedAddRelationCommands = plugin.savedAddRelationCommands.filter(command => !matches(command.edgeLabel));
  return patch;
}

function renameRelationList(values, oldName, newName) {
  const seen = new Set();
  return values.map((value) => relationKey(value) === relationKey(oldName) ? newName : value)
    .filter((value) => { const key = relationKey(value); if (seen.has(key)) return false; seen.add(key); return true; });
}

function relationSettingsPatch(plugin, oldName, newName) {
  const patch = {};
  if (plugin.graphEdgeColors) {
    patch.graphEdgeColors = { ...plugin.graphEdgeColors };
    const oldKey = relationKey(oldName), nextKey = relationKey(newName);
    if (Object.hasOwn(patch.graphEdgeColors, oldKey)) {
      const color = patch.graphEdgeColors[oldKey];
      delete patch.graphEdgeColors[oldKey];
      patch.graphEdgeColors[nextKey] = color;
    }
  }
  for (const field of ["fullGraphHiddenEdgeRelations", "sharedTagRelationLabels", "graphPathBreadcrumbRelationTypes"]) {
    if (Array.isArray(plugin[field])) patch[field] = renameRelationList(plugin[field], oldName, newName);
  }
  for (const field of ["fullGraphCreateEdgeType", "globalTagAddEntryEdgeLabel"]) {
    if (typeof plugin[field] === "string" && relationKey(plugin[field]) === relationKey(oldName)) patch[field] = newName;
  }
  if (typeof plugin.tagGraphIsARelationLabels === "string") patch.tagGraphIsARelationLabels = renameRelationList(
    plugin.tagGraphIsARelationLabels.split(",").map(clean).filter(Boolean), oldName, newName).join(", ");
  if (plugin.graphSurfaceContentFilters) {
    patch.graphSurfaceContentFilters = JSON.parse(JSON.stringify(plugin.graphSurfaceContentFilters));
    for (const filter of Object.values(patch.graphSurfaceContentFilters)) {
      for (const field of ["hiddenEdgeRelations", "unrestrictedRelations"]) {
        if (Array.isArray(filter[field])) filter[field] = renameRelationList(filter[field], oldName, newName);
      }
    }
  }
  if (Array.isArray(plugin.savedAddRelationCommands)) patch.savedAddRelationCommands = plugin.savedAddRelationCommands.map(command => ({ ...command,
    edgeLabel: relationKey(command.edgeLabel) === relationKey(oldName) ? newName : command.edgeLabel }));
  if (Array.isArray(plugin.savedAddTagCommands)) patch.savedAddTagCommands = plugin.savedAddTagCommands.map((command) => ({ ...command,
    edgeLabel: relationKey(command.edgeLabel) === relationKey(oldName) ? newName : command.edgeLabel }));
  if (Array.isArray(plugin.tagPresets)) {
    patch.tagPresets = JSON.parse(JSON.stringify(plugin.tagPresets));
    for (const preset of patch.tagPresets) {
      for (const edge of preset.edges || []) {
        for (const field of ["relationType", "relation_type", "label"]) {
          if (Object.hasOwn(edge, field) && relationKey(edge[field]) === relationKey(oldName)) edge[field] = newName;
        }
      }
    }
  }
  return patch;
}

// Discard the retired registry from old snapshots and their storage mirrors.
function stripLegacyRelationRegistry(data) {
  let changed = false;
  for (const graph of [data.full_graph, data.full_graph_state, data._metaProperties?.__tagstudio_full_graph, data._metaProperties?.__tagstudio_full_graph_state]) {
    if (graph && Object.hasOwn(graph, "relation_types")) {
      delete graph.relation_types;
      changed = true;
    }
  }
  return changed;
}

module.exports = { stripLegacyRelationRegistry, relationName, graphRelationName, getGlobalRelations, renameGlobalRelationsData, relationSettingsPatch, deleteGlobalRelationsData, deleteRelationSettingsPatch };
