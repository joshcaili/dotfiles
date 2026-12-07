const { stripLegacyRelationRegistry } = require("./global-relation-rename-service.js");

function cleanId(value) {
  return value == null ? "" : String(value).trim();
}

function graphNodeIdentity(node) {
  if (!node) return null;
  const renderedId = cleanId(node.id);
  let entityType = cleanId(node.entityType).toLowerCase();
  let rawId = cleanId(node.rawId);
  const prefixed = renderedId.match(/^(entry|tag|graph):(.*)$/);

  if (!entityType && prefixed) entityType = prefixed[1];
  if (!entityType) entityType = node._isEntry ? "entry" : "tag";
  if (!rawId) rawId = prefixed ? cleanId(prefixed[2]) : renderedId;
  if (!rawId || !["entry", "tag", "graph"].includes(entityType)) return null;

  return {
    targetKind: "graph-node",
    entityType,
    rawId,
    nodeId: renderedId || `${entityType}:${rawId}`,
    name: cleanId(node.name || node.label || rawId)
  };
}

function selectedRendererNodes(renderer) {
  if (!renderer || !Array.isArray(renderer.nodes) || renderer.selectedEdge) return [];
  const selectedIds = renderer.selectedNodeIds instanceof Set
    ? Array.from(renderer.selectedNodeIds)
    : Array.isArray(renderer.selectedNodeIds) ? renderer.selectedNodeIds : [];
  const ids = selectedIds.length
    ? selectedIds.map(cleanId).filter(Boolean)
    : renderer.selectedNode ? [cleanId(renderer.selectedNode.id)] : [];
  const selected = [];
  const seen = new Set();

  for (const id of ids) {
    const node = renderer.nodes.find((candidate) => candidate && (
      cleanId(candidate.id) === id || cleanId(candidate.rawId) === id
    ));
    const target = graphNodeIdentity(node);
    if (!target) continue;
    const key = `${target.entityType}:${target.rawId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(target);
  }
  return selected;
}

function activeGraphRenderers(workspace, hierarchyWidgetEditorView) {
  const activeView = workspace && workspace.activeLeaf && workspace.activeLeaf.view
    ? workspace.activeLeaf.view
    : null;
  const renderers = [];
  const add = (renderer) => {
    if (!renderer || renderers.includes(renderer)) return;
    if (!Array.isArray(renderer.nodes)) return;
    renderers.push(renderer);
  };

  add(activeView && activeView.renderer);
  add(activeView && activeView._hierarchyWidgetHost && activeView._hierarchyWidgetHost.renderer);
  add(activeView && activeView._houseHierarchyWidgetHost && activeView._houseHierarchyWidgetHost.renderer);
  if (hierarchyWidgetEditorView && (
    !activeView || hierarchyWidgetEditorView === activeView || hierarchyWidgetEditorView.panelView === activeView
  )) {
    add(hierarchyWidgetEditorView.renderer);
  }
  return renderers;
}

function getSelectedGraphTagTargets(workspace, hierarchyWidgetEditorView) {
  for (const renderer of activeGraphRenderers(workspace, hierarchyWidgetEditorView)) {
    const targets = selectedRendererNodes(renderer);
    if (targets.length) return targets;
  }
  return [];
}

function hasTagParent(data, parentId, childId) {
  if (!data) return false;
  if (Array.isArray(data.tag_parents) && data.tag_parents.some((row) =>
    cleanId(row && row.parent_id) === cleanId(parentId)
      && cleanId(row && row.child_id) === cleanId(childId)
  )) return true;
  return !!(data.full_graph && Array.isArray(data.full_graph.edges) && data.full_graph.edges.some((row) =>
    row && row.relation_type === "is_a"
      && cleanId(row.source_id) === cleanId(parentId)
      && cleanId(row.target_id) === cleanId(childId)
  ));
}

function createGraphEdgeId() {
  if (typeof crypto !== "undefined" && crypto && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  try {
    const nodeCrypto = require("crypto");
    if (typeof nodeCrypto.randomUUID === "function") return nodeCrypto.randomUUID();
  } catch (_) {}
  return `edge:${Date.now()}:${Math.random().toString(36).slice(2)}`;
}

function attachResolvedTagToGraphTarget({ db, target, tagId, edgeLabel, attachToEntry }) {
  if (!db || !target || target.targetKind !== "graph-node" || tagId == null) return false;
  const sourceId = cleanId(target.rawId);
  const resolvedTagId = cleanId(tagId);
  const relationType = cleanId(edgeLabel) || "()";
  if (!sourceId || !resolvedTagId) return false;

  if (target.entityType === "entry") {
    return typeof attachToEntry === "function"
      ? !!attachToEntry(sourceId, resolvedTagId, relationType)
      : false;
  }

  if (sourceId === resolvedTagId) return false;

  if (target.entityType === "tag") {
    const exists = hasTagParent(db.data, sourceId, resolvedTagId);
    if (exists) {
      if (typeof db.updateTagParentRecord !== "function") return true;
      return !!db.updateTagParentRecord(sourceId, resolvedTagId, {
        relationType,
        label: relationType
      });
    }
    if (typeof db.addTagParent !== "function") return false;
    return !!db.addTagParent(sourceId, resolvedTagId, {
      relationType,
      label: relationType,
      properties: {},
      exactEndpoints: true
    });
  }

  if (target.entityType !== "graph" || typeof db.getFullGraphState !== "function" || typeof db.setFullGraphState !== "function") {
    return false;
  }
  const current = db.getFullGraphState();
  if (!current) return false;
  const state = JSON.parse(JSON.stringify(current));
  stripLegacyRelationRegistry({ full_graph: state });
  if (!Array.isArray(state.edges)) state.edges = [];
  if (state.edges.some((edge) => cleanId(edge && edge.source_id) === sourceId
    && cleanId(edge && edge.target_id) === resolvedTagId
    && (cleanId(edge && edge.relation_type) || "()") === relationType)) {
    return true;
  }
  state.edges.push({
    id: createGraphEdgeId(),
    source_id: sourceId,
    target_id: resolvedTagId,
    relation_type: relationType,
    properties: {}
  });

  return !!db.setFullGraphState(state);
}

module.exports = {
  graphNodeIdentity,
  selectedRendererNodes,
  activeGraphRenderers,
  getSelectedGraphTagTargets,
  attachResolvedTagToGraphTarget
};
