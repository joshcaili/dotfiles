const { rankGallerySearchCompletionCandidates } = require("./gallery-search-completions.js");

// Use the same projected names and normalized presets that search submits.
function supersetSearchCompletions(graph, field, query, fuzzySearchFactory) {
  const values = new Map();
  for (const node of graph.nodes || []) {
    const value = String(node[field] ?? "").trim();
    if (!value) continue;
    const key = value.toLocaleLowerCase();
    if (!values.has(key)) values.set(key, { label: value, matchText: value, labels: new Set() });
    for (const label of node.labels || []) values.get(key).labels.add(label);
  }
  const candidates = [...values.values()].map(({ labels, ...item }) => ({
    ...item, detail: [...labels].join(" · "), apply: item.label, type: "text"
  }));
  return rankGallerySearchCompletionCandidates(candidates, String(query).trim(), fuzzySearchFactory).slice(0, 100);
}

module.exports = { supersetSearchCompletions };
