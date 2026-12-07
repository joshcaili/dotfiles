const { ENTRY_NAME_OVERRIDE_KEY } = require("../utils/entry-name.js");
const { ENTRY_SYSTEM_PROPERTY_KEYS } = require("../utils/entry-avatar.js");

const cleanName = (value) => String(value == null ? "" : value).trim();
const nameKey = (value) => cleanName(value).toLocaleLowerCase();
const labelKey = (labels) => JSON.stringify([...new Set(labels.map(String).map((label) => label.trim()).filter(Boolean))].sort());
function tagLabels(record) {
  if (Array.isArray(record.properties && record.properties.__tagstudio_full_labels)) return record.properties.__tagstudio_full_labels;
  const labels = String(record.label || "").split(",").map((label) => label.trim()).filter(Boolean);
  return labels.length ? labels : ["Tag"];
}

function namedRecords(data) {
  return [
    ...(data.tags || []).map((record) => ({ record, entityType: "tag", labels: tagLabels(record) })),
    ...(data.entries || []).map((record) => ({ record, entityType: "entry", labels: ["Entry"] })),
    ...(data.full_graph && data.full_graph.nodes || []).map((record) => ({ record, entityType: "graph", labels: record.labels || [] }))
  ].map((node) => ({ ...node, name: cleanName(node.entityType === "graph"
    ? node.record.name || node.record.properties && node.record.properties.name : node.record.name), labelKey: labelKey(node.labels) }));
}

// Mutates only the caller's staged snapshot, after validating the entire group.
function renameNamedNodesData(data, reference, value, updates = {}) {
  const nodes = namedRecords(data);
  const selected = nodes.find((node) => node.entityType === reference.entityType && String(node.record.id) === String(reference.rawId));
  if (!selected) return { ok: false, reason: "missing" };
  const name = cleanName(value);
  if (!name && selected.entityType !== "entry") return { ok: false, reason: "empty" };
  // Clearing an Entry unnames that Entry only. It must neither be blocked by
  // nor clear same-named Tags/custom nodes, which still require names.
  const group = selected.name && name
    ? nodes.filter((node) => node.labelKey === selected.labelKey && nameKey(node.name) === nameKey(selected.name))
    : [selected];
  if (name && nodes.some((node) => !group.includes(node) && node.labelKey === selected.labelKey && nameKey(node.name) === nameKey(name))) {
    return { ok: false, reason: "collision" };
  }
  if (selected.entityType === "entry" && Object.prototype.hasOwnProperty.call(updates, "properties")) {
    const managed = Object.fromEntries(Object.entries(selected.record.properties || {})
      .filter(([key]) => ENTRY_SYSTEM_PROPERTY_KEYS.includes(key) || key === ENTRY_NAME_OVERRIDE_KEY));
    selected.record.properties = { ...managed, ...updates.properties };
    delete selected.record.properties.name;
    delete selected.record.properties.display_name;
  }
  for (const node of group) {
    node.record.name = name;
    if (node.entityType === "graph") node.record.properties = { ...node.record.properties, name };
    if (node.entityType === "entry") node.record.properties = { ...node.record.properties, [ENTRY_NAME_OVERRIDE_KEY]: true };
  }
  return { ok: true, name, renamed: group.map((node) => ({ entityType: node.entityType, rawId: String(node.record.id) })) };
}

module.exports = { renameNamedNodesData };
