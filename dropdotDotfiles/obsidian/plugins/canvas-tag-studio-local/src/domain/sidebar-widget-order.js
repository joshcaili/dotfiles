function tagStudioNormalizeHouseSidebarWidgetOrder(order) {
  const defaults = ["node-preview", "house-graph", "graph-properties"];
  const known = new Set(defaults);
  const raw = Array.isArray(order) ? order.filter((id) => known.has(id)) : [];
  const seen = new Set();
  const next = [];
  for (const id of [...raw, ...defaults]) {
    if (!seen.has(id) && known.has(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  return next;
}
function tagStudioNormalizeSidebarWidgetOrder(order) {
  const defaults = ["node-preview", "hierarchy-graph", "graph-properties"];
  const known = new Set(defaults);
  const raw = Array.isArray(order) ? order.filter((id) => known.has(id)) : [];
  const seen = new Set();
  const next = [];
  for (const id of [...raw, ...defaults]) {
    if (!seen.has(id) && known.has(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  if (!seen.has("node-preview")) {
    next.unshift("node-preview");
  }
  return next;
}

module.exports = { tagStudioNormalizeHouseSidebarWidgetOrder, tagStudioNormalizeSidebarWidgetOrder };
