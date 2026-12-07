const { isFolderTagParentEdge, withoutEntryNodes } = require("./focused-relation-filter.js");
function normalizeRelationType(value) {
  const relation = String(value == null ? "" : value).trim().toLowerCase();
  return relation || "()";
}

/**
 * Resolve a HouseGraph label without writing a display fallback into the
 * Entry's stored name.
 */
function resolveHouseGraphEntryName(entry, canvasNode, fallbackName = "") {
  // Filename defaults belong to Entry creation, never to display. A cleared
  // name must stay blank for standalone/House Entries as well as Canvas ones.
  return String(entry && entry.name || "").trim();
}

/**
 * Build the focused Entry's tag component alongside its ancestor Entry path.
 * Ancestors provide context, but only the focused Entry seeds tag traversal.
 */
function buildHouseGraphData(options = {}) {
  const graph = options.graph || { nodes: [], edges: [] };
  const rawCardId = options.focusedSelectedCardId != null ? options.focusedSelectedCardId : options.entryId;
  const focusedSelectedCardId = rawCardId == null ? null : String(rawCardId);
  if (!focusedSelectedCardId) return { nodes: [], edges: [] };

  const focusedSelectedCardNodeId = `entry:${focusedSelectedCardId}`;
  const nodesById = new Map((graph.nodes || []).map((node) => [String(node.id), node]));
  const focusedMembershipExists = options.graphMode !== "other_relations" && options.focusedConfiguredRelations === true &&
    (options.membershipGraph?.nodes || []).some(node => String(node.id) === focusedSelectedCardNodeId);
  if (!nodesById.has(focusedSelectedCardNodeId) && !focusedMembershipExists) return { nodes: [], edges: [] };

  const isEntry = (node) => node && node.entityType === "entry";
  const parentEdgeByChild = new Map();
  for (const edge of graph.edges || []) {
    if (!isEntry(edge.source) || !isEntry(edge.target)) continue;
    // A house hierarchy is stored parent -> child.  The product guarantees a
    // single parent path, so the first parent edge is the authoritative one.
    const childId = String(edge.target.id);
    if (!parentEdgeByChild.has(childId)) parentEdgeByChild.set(childId, edge);
  }

  const pathNodeIds = new Set();
  const pathEdgeIds = new Set();
  let currentId = focusedSelectedCardNodeId;
  while (currentId && !pathNodeIds.has(currentId)) {
    pathNodeIds.add(currentId);
    const parentEdge = parentEdgeByChild.get(currentId);
    if (!parentEdge) break;
    pathEdgeIds.add(parentEdge);
    currentId = String(parentEdge.source.id);
  }

  const configuredRelations = new Set((options.configuredRelationLabels || []).map(normalizeRelationType));
  const graphMode = options.graphMode === "other_relations" ? "other_relations" : "is_a";
  const matchesMode = (edge) => {
    const configured = configuredRelations.has(normalizeRelationType(edge.relationType));
    return graphMode === "is_a" ? configured : !configured;
  };

  const visibleNodeIds = new Set(pathNodeIds);
  const visibleEdges = new Set();
  for (const edge of pathEdgeIds) {
    if (matchesMode(edge)) visibleEdges.add(edge);
  }

  const tagEdgesById = new Map();
  const tagQueue = [];
  const reachableTags = new Set();
  const showEdge = (edge) => {
    if (!matchesMode(edge)) return;
    visibleNodeIds.add(String(edge.source.id));
    visibleNodeIds.add(String(edge.target.id));
    visibleEdges.add(edge);
  };
  const visitTag = (id) => {
    if (reachableTags.has(id)) return;
    reachableTags.add(id);
    tagQueue.push(id);
  };
  // In the focused variant, hidden membership edges still seed the visible
  // tag branch. Hidden nodes themselves never re-enter the projection.
  if (options.membershipGraph) {
    for (const edge of options.membershipGraph.edges || []) {
      if (!edge.source || !edge.target || normalizeRelationType(edge.relationType) === "hasinstance") continue;
      const sourceFocused = String(edge.source.id) === focusedSelectedCardNodeId;
      const targetFocused = String(edge.target.id) === focusedSelectedCardNodeId;
      if (sourceFocused === targetFocused) continue;
      const neighbour = sourceFocused ? edge.target : edge.source;
      if (neighbour.entityType === "tag" && nodesById.has(String(neighbour.id))) visitTag(String(neighbour.id));
    }
  }
  // Discover entry membership independently of the display filter. A hidden
  // `contains` or `()` edge can lead to a visible `hasInstance` relationship.
  for (const edge of graph.edges || []) {
    if (!edge.source || !edge.target) continue;
    const sourceId = String(edge.source && edge.source.id);
    const targetId = String(edge.target && edge.target.id);
    // Configured relations need indirect membership paths (Entry -> item ->
    // instance) even when those path edges aren't displayed. The focused
    // variant has already rejected irrelevant configured edges upstream.
    // Other relations must stop at configured links to avoid crossing presets
    // into unrelated instances and displaying their local branches.
    if (edge.source.entityType === "tag" && edge.target.entityType === "tag" &&
      (graphMode === "is_a" || matchesMode(edge))) {
      if (!tagEdgesById.has(sourceId)) tagEdgesById.set(sourceId, []);
      if (!tagEdgesById.has(targetId)) tagEdgesById.set(targetId, []);
      tagEdgesById.get(sourceId).push(edge);
      tagEdgesById.get(targetId).push(edge);
    }
    const sourceIsFocused = sourceId === focusedSelectedCardNodeId;
    const targetIsFocused = targetId === focusedSelectedCardNodeId;
    if (sourceIsFocused === targetIsFocused) continue;
    const neighbour = sourceIsFocused ? edge.target : edge.source;
    if (isEntry(neighbour)) continue;
    const neighbourId = String(neighbour.id);
    if (neighbour.entityType === "tag") visitTag(neighbourId);
    showEdge(edge);
  }

  for (let index = 0; index < tagQueue.length; index++) {
    const tagId = tagQueue[index];
    for (const edge of tagEdgesById.get(tagId) || []) {
      const atParent = String(edge.source.id) === tagId;
      // A card inherits its folder ancestors. Their other folder branches
      // belong to different source paths.
      if (atParent && isFolderTagParentEdge(edge.source, edge.target, edge.relationType)) continue;
      const neighbour = atParent ? edge.target : edge.source;
      const neighbourId = String(neighbour.id);
      visitTag(neighbourId);
      showEdge(edge);
    }
  }

  // The Gallery entry toggle is only honored in configured-relations mode.
  // Its direct neighbours deliberately remain visible as disconnected nodes.
  if (graphMode === "is_a" && options.showGalleryEntry !== true) {
    visibleNodeIds.delete(focusedSelectedCardNodeId);
  }

  const result = {
    nodes: (graph.nodes || []).filter((node) => visibleNodeIds.has(String(node.id))),
    edges: [...visibleEdges].filter((edge) =>
      visibleNodeIds.has(String(edge.source.id)) && visibleNodeIds.has(String(edge.target.id))
    )
  };
  return graphMode === "is_a" && options.focusedConfiguredRelations === true ? withoutEntryNodes(result) : result;
}

// Keep the focused Entry in the layout when its display toggle is off. Its
// incident edges still determine the positions of the visible traversal.
function buildHouseGraphLayoutData(options = {}) {
  if (options.graphMode !== "other_relations" && options.focusedConfiguredRelations === true) return buildHouseGraphData(options);
  const graph = buildHouseGraphData({ ...options, showGalleryEntry: true });
  const focusedId = options.focusedSelectedCardId != null ? options.focusedSelectedCardId : options.entryId;
  const anchor = graph.nodes.find((node) => String(node.id) === `entry:${focusedId}`);
  if (anchor) anchor._layoutOnly = options.graphMode !== "other_relations" && options.showGalleryEntry !== true;
  return graph;
}

module.exports = {
  buildHouseGraphData,
  buildHouseGraphLayoutData,
  normalizeHouseGraphRelationType: normalizeRelationType,
  resolveHouseGraphEntryName
};
