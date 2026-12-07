function normalizeRelation(value) {
  return String(value == null ? "" : value).trim().toLowerCase() || "()";
}

function relationModePredicate(configuredLabels = [], mode = "is_a") {
  const configured = new Set(configuredLabels.map(normalizeRelation));
  return (relation) => configured.has(normalizeRelation(relation)) === (mode === "is_a");
}

// Retaining an editing node must not bypass its saved relation labels. Truly
// isolated nodes remain available in either view; connected nodes follow the
// same configured/complement rule as their edges. This does not delete records.
function filterRetainedRelationNodes(records, edges, matchesRelation) {
  const cleanId = (id) => String(id).replace(/^(entry|tag|graph):/, "");
  const connected = new Set();
  const matching = new Set();
  for (const edge of edges || []) {
    const endpoints = [edge.source && edge.source.id, edge.target && edge.target.id];
    for (const id of endpoints) {
      if (id == null) continue;
      connected.add(cleanId(id));
      if (matchesRelation(edge.relationType)) matching.add(cleanId(id));
    }
  }
  return new Map([...records].filter(([id]) => !connected.has(cleanId(id)) || matching.has(cleanId(id))));
}

module.exports = { relationModePredicate, filterRetainedRelationNodes };
