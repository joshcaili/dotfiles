function buildNamedGraphNodes(data = {}, state = {}) {
  const nodes = [];
  const add = (node) => {
    const name = String(node && node.name != null ? node.name : "").trim();
    if (name) nodes.push(node);
  };
  for (const tag of Array.isArray(data.tags) ? data.tags : []) {
    const labels = String(tag && tag.label || "Tag").split(",").map((label) => label.trim()).filter(Boolean);
    add({
      id: `tag:${tag.id}`,
      rawId: String(tag.id),
      entityType: "tag",
      name: tag.name,
      labels: labels.length ? labels : ["Tag"],
      properties: Object.assign({}, tag.properties || {})
    });
  }
  for (const entry of Array.isArray(data.entries) ? data.entries : []) {
    const name = String(entry && entry.name || "").trim();
    if (!name) continue;
    add({
      id: `entry:${entry.id}`,
      rawId: String(entry.id),
      entityType: "entry",
      name,
      labels: ["Entry"],
      properties: Object.assign({}, entry.properties || {})
    });
  }
  for (const record of Array.isArray(state.nodes) ? state.nodes : []) {
    const properties = Object.assign({}, record && record.properties || {});
    if (!Object.prototype.hasOwnProperty.call(properties, "name")) continue;
    const labels = Array.isArray(record.labels) ? record.labels.map(String).filter(Boolean) : [];
    add({
      id: `graph:${record.id}`,
      rawId: String(record.id),
      entityType: "graph",
      name: properties.name,
      labels,
      structuralLabel: labels[0] || "",
      properties
    });
  }
  return nodes.sort((left, right) => {
    const byName = String(left.name).localeCompare(String(right.name));
    return byName || left.labels.join(":").localeCompare(right.labels.join(":"));
  });
}

module.exports = { buildNamedGraphNodes };
