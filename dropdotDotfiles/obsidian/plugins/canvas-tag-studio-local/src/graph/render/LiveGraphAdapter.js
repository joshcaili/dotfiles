const { focusedRelationPredicate, focusedRelationKey, isFocusedConfiguredRelations, isEntryGraphNode, withoutEntryNodes } = require("../../domain/focused-relation-filter.js");
const import_obsidian = require("obsidian");
const { TAGSTUDIO_DEFAULT_ISA_LABEL } = require("../../domain/constants.js");
const { relationModePredicate, filterRetainedRelationNodes } = require("../../domain/relation-mode.js");

function tagStudioSameEntryId(a, b) {
  if (a == null || b == null) return false;
  const aText = String(a).trim();
  const bText = String(b).trim();
  if (!aText || !bText) return false;
  const aNumber = Number(aText);
  const bNumber = Number(bText);
  if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber === bNumber;
  return aText === bText;
}

function tagStudioGraphEndpoint(value) {
  if (value == null) return { id: null, type: null };
  const objectValue = value && typeof value === "object" ? value : null;
  let id = objectValue
    ? (objectValue.rawId != null ? objectValue.rawId
      : objectValue.id != null ? objectValue.id
        : objectValue.key != null ? objectValue.key : null)
    : value;
  let type = objectValue && objectValue.entityType ? String(objectValue.entityType) : null;
  if (id == null) return { id: null, type };
  id = String(id).trim();
  const prefixed = id.match(/^(entry|tag):(.*)$/);
  if (prefixed) {
    type = type || prefixed[1];
    id = prefixed[2];
  }
  return { id: id || null, type };
}

function tagStudioHasEntryTag(data, entryId, tagId) {
  return !!(data && Array.isArray(data.tag_entries) && data.tag_entries.some((row) =>
    tagStudioSameEntryId(row && row.entry_id, entryId) && String(row && row.tag_id) === String(tagId)
  ));
}

function tagStudioHasTagParent(data, parentId, childId) {
  return !!(data && Array.isArray(data.tag_parents) && data.tag_parents.some((row) =>
    String(row && row.parent_id) === String(parentId) && String(row && row.child_id) === String(childId)
  ));
}

function tagStudioFindFullGraphEdge(data, sourceId, targetId, relationType, edgeId = null) {
  return (data && data.full_graph && Array.isArray(data.full_graph.edges) ? data.full_graph.edges : []).find((row) => {
    if (edgeId != null && row && row.id != null && String(row.id) !== String(edgeId)) return false;
    return String(row && row.source_id) === String(sourceId)
      && String(row && row.target_id) === String(targetId)
      && (relationType == null || String(row && row.relation_type) === String(relationType));
  }) || null;
}

function tagStudioDeleteFullGraphEdge(db, row) {
  if (!db || !row) return false;
  if (typeof db.getFullGraphState === "function" && typeof db.setFullGraphState === "function") {
    const current = db.getFullGraphState();
    if (!current) return false;
    const state = JSON.parse(JSON.stringify(current));
    if (!state || !Array.isArray(state.edges)) return false;
    const before = state.edges.length;
    state.edges = state.edges.filter((edge) => row.id != null
      ? String(edge && edge.id) !== String(row.id)
      : !(String(edge && edge.source_id) === String(row.source_id)
        && String(edge && edge.target_id) === String(row.target_id)
        && String(edge && edge.relation_type) === String(row.relation_type)));
    return state.edges.length !== before && !!db.setFullGraphState(state);
  }
  return false;
}

class LiveGraphAdapter {
  constructor(plugin, editorView) {
    this.plugin = plugin;
    this.editorView = editorView;
  }
  
  computeDataSignature(renderer) { return null; }
  
  initData(renderer) {
    const oldPositions = new Map((renderer.nodes || []).map((node) => [node.id, {
      x: node.x, y: node.y, vx: node.vx, vy: node.vy, pinned: node.pinned
    }]));

    const focusedVariant = isFocusedConfiguredRelations(this.plugin, renderer.config.surfaceId, renderer.config.graphMode);
    renderer.buildGraphData();
    // Live hierarchy views also retain pasted Entry/custom nodes and all internal
    // component edges, even when their normal projection only shows tag parents.
    const retained = renderer.editorView?.session?.getDetachedNodes() || [];
    if (!renderer.config.fullGraph && retained.length) {
      const { buildSharedFullGraphData } = require("../../domain/full-graph-data.js");
      const full = buildSharedFullGraphData({ data: this.plugin.db.data, state: this.plugin.db.getFullGraphState() });
      const clean = value => String(value).replace(/^(entry|tag|graph):/, "");
      const matchesRelation = relationModePredicate(this.plugin.getTagGraphIsARelationLabels?.() || [], renderer.config.graphMode);
      const filterMode = ["is_a", "other_relations"].includes(renderer.config.graphMode);
      const allRecords = new Map(retained.map(record => [clean(record.rawId || record.id), record]));
      const records = filterMode ? filterRetainedRelationNodes(allRecords, full.edges, matchesRelation) : allRecords;
      const surfaceFilters = this.plugin.graphSurfaceContentFilters?.[renderer.config.surfaceId] || {};
      const hiddenLabels = new Set(surfaceFilters.hiddenNodeLabels || []);
      const nodes = new Map(renderer.nodes.map(node => [clean(node.rawId || node.id), node]));
      for (const node of full.nodes) {
        if (focusedVariant && isEntryGraphNode(node)) continue;
        if (!node.labels.some(label => !hiddenLabels.has(label))) continue;
        const id = clean(node.rawId || node.id), record = records.get(id);
        if (!record || nodes.has(id)) continue;
        const visible = { ...node, id, ...record.position, pinned: true, _isNew: false };
        renderer.nodes.push(visible); nodes.set(id, visible);
      }
      const relevantEdge = focusedVariant
        ? focusedRelationPredicate({ graph: full, focusedNodeId: `entry:${renderer.config.entryId}`,
          configuredRelationLabels: this.plugin.getTagGraphIsARelationLabels?.() || [],
          unrestrictedRelations: surfaceFilters.unrestrictedRelations || [] }) : () => true;
      const hiddenRelations = new Set((surfaceFilters.hiddenEdgeRelations || []).map(focusedRelationKey));
      const edgeIds = new Set(renderer.edges.map(edge => edge.id));
      for (const edge of full.edges) {
        if (!relevantEdge(edge) || hiddenRelations.has(focusedRelationKey(edge.relationType))) continue;
        if (filterMode && !matchesRelation(edge.relationType)) continue;
        const a = clean(edge.source.rawId || edge.source.id), b = clean(edge.target.rawId || edge.target.id);
        if (records.has(a) && records.has(b) && nodes.has(a) && nodes.has(b) && !edgeIds.has(edge.id)) {
          renderer.edges.push({ ...edge, source: nodes.get(a), target: nodes.get(b) });
        }
      }
    }
    if (focusedVariant) Object.assign(renderer, withoutEntryNodes(renderer));
    renderer.syncEdgeData();

    // Preserve live node positions across debounced data reloads
    for (const n of renderer.nodes || []) {
      const old = oldPositions.get(n.id);
      if (old) {
        n.x = old.x; n.y = old.y;
        n.targetX = old.x; n.targetY = old.y;
        n.vx = old.vx; n.vy = old.vy;
        n.pinned = old.pinned;
        n._isNew = false;
      }
    }

    const restored = renderer.config && renderer.config.restoredPositions;
    if (restored && restored.size) {
      for (const n of renderer.nodes || []) {
        if (oldPositions.has(n.id)) continue; // Don't override live positions
        const pos = restored.get(n.id) || restored.get(Number(n.id)) || restored.get(String(n.id));
        if (!pos) continue;
        n.x = pos.x; n.y = pos.y;
        n.targetX = pos.x; n.targetY = pos.y;
        n.vx = pos.vx || 0; n.vy = pos.vy || 0;
        n.pinned = pos.pinned !== undefined ? !!pos.pinned : true;
        n._isNew = false;
      }
    }
    if (renderer._pendingPinPositions && renderer._pendingPinPositions.size) {
      const take = (id) => {
        let p = renderer._pendingPinPositions.get(id);
        if (!p) p = renderer._pendingPinPositions.get(Number(id));
        if (!p) p = renderer._pendingPinPositions.get(String(id));
        if (p) {
          renderer._pendingPinPositions.delete(id);
          renderer._pendingPinPositions.delete(Number(id));
          renderer._pendingPinPositions.delete(String(id));
        }
        return p || null;
      };
      for (const n of renderer.nodes || []) {
        const pending = take(n.id);
        if (!pending) continue;
        n.x = pending.x; n.y = pending.y;
        n.targetX = pending.x; n.targetY = pending.y;
        n.pinned = true;
        n._isNew = false;
      }
    }
  }
  
  createEdgeWithLabel(renderer, sourceNode, targetNode, choice, presetName) {
    renderer._createEdgeWithLabel(sourceNode, targetNode, choice, presetName);
  }
  
  finishConnectDrag(renderer, source, targetNode, dropSim) {
    renderer._finishConnectDrag(source, targetNode, dropSim);
  }
  
  beginCreateStandalone(renderer, dropX, dropY) {
    renderer._beginCreateStandalone(dropX, dropY);
  }
  
  beginCreateAndConnect(renderer, source, dropX, dropY) {
    renderer._beginCreateAndConnect(source, dropX, dropY);
  }
  
  deleteNode(renderer, tagId) {
    renderer.deleteNode(tagId);
  }
  
  selectNode(renderer, node) {
    renderer._selectNode(node);
  }
  
  selectEdge(renderer, edge) {
    renderer._selectEdge(edge);
  }
  
  deleteEdgeRecord(edgeReference) {
    if (!this.plugin || !this.plugin.db) return false;
    let parentRef = null;
    let childRef = null;
    let edgeKind = null;
    let entryId = this.editorView ? this.editorView._entryId : null;

    if (edgeReference && typeof edgeReference === "object") {
      parentRef = edgeReference.source != null
        ? edgeReference.source
        : (edgeReference.parent_id != null ? edgeReference.parent_id
          : edgeReference.parentId != null ? edgeReference.parentId : edgeReference.sourceKey);
      childRef = edgeReference.target != null
        ? edgeReference.target
        : (edgeReference.child_id != null ? edgeReference.child_id
          : edgeReference.childId != null ? edgeReference.childId : edgeReference.targetKey);
      edgeKind = edgeReference.edgeKind || edgeReference.kind;
      if (edgeReference.entry_id != null) entryId = edgeReference.entry_id;
    }

    const parent = tagStudioGraphEndpoint(parentRef);
    const child = tagStudioGraphEndpoint(childRef);
    if (!parent.id || !child.id) return false;

    const db = this.plugin.db;
    const edgeId = edgeReference && typeof edgeReference === "object"
      ? edgeReference.id
      : edgeReference;

    // Full-graph relationships are not necessarily is_a or membership edges.
    // Route their exact UUID before the legacy hierarchy-only fallbacks.
    const fullGraphRow = edgeId != null && tagStudioFindFullGraphEdge(db.data, parent.id, child.id, null, edgeId);
    if (fullGraphRow && edgeReference.storageKind !== "legacy" && edgeReference.storageKind !== "native") {
      return tagStudioDeleteFullGraphEdge(db, fullGraphRow);
    }

    if (edgeKind === "instance_attr" && entryId != null && typeof this.plugin.db.removeInstanceAttribute === "function") {
      return !!this.plugin.db.removeInstanceAttribute(entryId, parent.id, child.id);
    } else if (edgeKind === "permanent_attr" && typeof this.plugin.db.removePermanentAttribute === "function") {
      return !!this.plugin.db.removePermanentAttribute(parent.id, child.id);
    }

    const resolvedEntryId = parent.type === "entry"
      ? parent.id
      : child.type === "entry"
        ? child.id
        : entryId != null ? String(entryId).replace(/^entry:/, "") : null;
    const isEntryTagEdge = edgeKind === "tagged"
      || parent.type === "entry"
      || child.type === "entry";

    if (isEntryTagEdge) {
      if (resolvedEntryId == null || typeof db.removeTagFromEntry !== "function") return false;
      const tagId = tagStudioSameEntryId(parent.id, resolvedEntryId) ? child.id : parent.id;
      const nativeExists = tagStudioHasEntryTag(db.data, resolvedEntryId, tagId);
      const graphRow = tagStudioFindFullGraphEdge(db.data, resolvedEntryId, tagId, "()", edgeId);
      if (!nativeExists && !graphRow) return false;

      // Bypass plugin.removeTagFromEntry(): that higher-level workflow may run
      // containment cleanup, while a graph edit must delete exactly this UUID
      // pair and nothing else.
      if (nativeExists) {
        db.removeTagFromEntry(resolvedEntryId, tagId);
        return !tagStudioHasEntryTag(db.data, resolvedEntryId, tagId);
      }
      db.removeTagFromEntry(resolvedEntryId, tagId);
      if (!tagStudioFindFullGraphEdge(db.data, resolvedEntryId, tagId, "()", edgeId)) return true;
      return tagStudioDeleteFullGraphEdge(db, graphRow);
    }

    const knownTags = new Set((db.data && db.data.tags || []).map((tag) => String(tag && tag.id)));
    if (!knownTags.has(parent.id) || !knownTags.has(child.id)) return false;
    if (tagStudioHasTagParent(db.data, parent.id, child.id)) {
      if (typeof db.removeTagParent !== "function") return false;
      db.removeTagParent(parent.id, child.id);
      return !tagStudioHasTagParent(db.data, parent.id, child.id);
    }
    const graphRow = tagStudioFindFullGraphEdge(db.data, parent.id, child.id, "is_a", edgeId);
    if (!graphRow) return false;
    if (typeof db.removeTagParent === "function") db.removeTagParent(parent.id, child.id);
    if (!tagStudioFindFullGraphEdge(db.data, parent.id, child.id, "is_a", edgeId)) return true;
    return tagStudioDeleteFullGraphEdge(db, graphRow);
  }

  clearSelection(renderer) {
    renderer.clearSelection();
  }
}

module.exports = {
  LiveGraphAdapter,
  tagStudioSameEntryId,
  tagStudioGraphEndpoint,
  tagStudioHasEntryTag,
  tagStudioHasTagParent,
  tagStudioFindFullGraphEdge
};
