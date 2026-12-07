const { tagPreset } = require("./services/preset-tag-duplicate-service.js");

const relationKey = value => String(value == null ? "" : value).trim().toLowerCase() || "()";

function isFolderTagParentEdge(parent, child, relationType) {
  const parentPath = parent?.properties?.uniCanvasFolderPath;
  const childPath = child?.properties?.uniCanvasFolderPath;
  return relationKey(relationType) === "is_a" && typeof parentPath === "string" && !!parentPath
    && typeof childPath === "string" && childPath.slice(0, childPath.lastIndexOf("/")) === parentPath
    && childPath.includes("/");
}

function isFocusedConfiguredRelations(plugin, surfaceId, mode = plugin?.sidebarTagGraphMode) {
  return mode === "is_a" && plugin?.graphSurfaceContentFilters?.[surfaceId]?.focusedConfiguredRelations === true;
}

function isEntryGraphNode(node) {
  return !!node && (node.entityType === "entry" || node._isEntry === true || String(node.id).startsWith("entry:"));
}

function withoutEntryNodes(graph) {
  const nodes = graph.nodes.filter(node => !isEntryGraphNode(node));
  const ids = new Set(nodes.map(node => String(node.id)));
  return { nodes, edges: graph.edges.filter(edge => edge.source && edge.target &&
    ids.has(String(edge.source.id)) && ids.has(String(edge.target.id))) };
}

// Membership is independent of display settings. Never cross an instance
// association or another Entry while finding the focused Entry's tag branch.
function focusedRelationPredicate({ graph, focusedNodeId, configuredRelationLabels = [], unrestrictedRelations = [] }) {
  const nodes = new Map((graph.nodes || []).map(node => [String(node.id), node]));
  const focused = String(focusedNodeId);
  const exemptions = new Set(unrestrictedRelations.map(relationKey));
  const restricted = new Set(configuredRelationLabels.map(relationKey).filter(key => !exemptions.has(key)));
  const ancestorsOnly = restricted.has("parentof");
  const adjacency = new Map();
  const parentsByChild = new Map();
  for (const edge of graph.edges || []) {
    if (!edge.source || !edge.target || relationKey(edge.relationType) === "hasinstance") continue;
    const a = String(edge.source.id), b = String(edge.target.id);
    const allowed = node => String(node.id) === focused || node.entityType === "tag";
    if (!allowed(edge.source) || !allowed(edge.target)) continue;
    if (ancestorsOnly && relationKey(edge.relationType) === "parentof" &&
      edge.source.entityType === "tag" && edge.target.entityType === "tag") {
      if (!parentsByChild.has(b)) parentsByChild.set(b, []);
      parentsByChild.get(b).push(a);
      continue;
    }
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a).push(b); adjacency.get(b).push(a);
  }
  const relevant = new Set(nodes.has(focused) ? [focused] : []);
  const queue = [...relevant];
  for (let index = 0; index < queue.length; index++) {
    for (const id of adjacency.get(queue[index]) || []) {
      if (!relevant.has(id)) { relevant.add(id); queue.push(id); }
    }
  }
  // Ancestors provide context without making their other children (or other
  // instances of their presets) members of the focused Entry's tag branch.
  const ancestry = new Set([...relevant].filter(id => nodes.get(id)?.entityType === "tag"));
  if (ancestorsOnly) {
    for (const edge of graph.edges || []) {
      if (!edge.source || !edge.target || relationKey(edge.relationType) !== "hasinstance") continue;
      const sourcePreset = !!(tagPreset(edge.source) || edge.source.hasPreset);
      const targetPreset = !!(tagPreset(edge.target) || edge.target.hasPreset);
      if (sourcePreset === targetPreset) continue;
      const preset = sourcePreset ? edge.source : edge.target;
      const instance = sourcePreset ? edge.target : edge.source;
      if (preset.entityType === "tag" && relevant.has(String(instance.id))) ancestry.add(String(preset.id));
    }
    const ancestorQueue = [...ancestry];
    for (let index = 0; index < ancestorQueue.length; index++) {
      for (const parent of parentsByChild.get(ancestorQueue[index]) || []) {
        if (!ancestry.has(parent)) { ancestry.add(parent); ancestorQueue.push(parent); }
      }
    }
  }
  return edge => {
    if (!restricted.has(relationKey(edge.relationType))) return true;
    if (!edge.source || !edge.target) return false;
    const a = String(edge.source.id), b = String(edge.target.id);
    if (ancestorsOnly && relationKey(edge.relationType) === "parentof" &&
      edge.source.entityType === "tag" && edge.target.entityType === "tag") return ancestry.has(a) && ancestry.has(b);
    if (relationKey(edge.relationType) === "hasinstance") {
      const sourcePreset = !!(tagPreset(edge.source) || edge.source.hasPreset);
      const targetPreset = !!(tagPreset(edge.target) || edge.target.hasPreset);
      if (sourcePreset !== targetPreset) return relevant.has(sourcePreset ? b : a);
    }
    return relevant.has(a) && relevant.has(b);
  };
}

module.exports = { focusedRelationPredicate, focusedRelationKey: relationKey, isFocusedConfiguredRelations, isEntryGraphNode, isFolderTagParentEdge, withoutEntryNodes };
