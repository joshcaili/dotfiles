const { isInstanceLink, isAutomaticInstanceLink } = require("../instance-general-link-service.js");
const { Modal } = require("obsidian");

function normalizeGraphNodeId(value) {
  if (value == null) return "";
  const raw = value && typeof value === "object"
    ? (value.rawId != null ? value.rawId : value.id != null ? value.id : value.key)
    : value;
  return String(raw == null ? "" : raw).replace(/^(entry|tag|graph):/, "");
}

function sameGraphNodeId(left, right) {
  const a = normalizeGraphNodeId(left);
  const b = normalizeGraphNodeId(right);
  return !!a && !!b && a === b;
}

function findTagDefinition(data, nodeReference) {
  const id = normalizeGraphNodeId(nodeReference);
  if (!id) return null;
  return (data && data.tags || []).find((tag) => sameGraphNodeId(tag && tag.id, id)) || null;
}

function presetNameForTag(tag) {
  if (!tag) return "";
  const properties = tag.properties && typeof tag.properties === "object" ? tag.properties : {};
  for (const value of [tag.preset, tag.__preset, properties.preset, properties.__preset]) {
    const normalized = String(value == null ? "" : value).trim();
    if (normalized) return normalized;
  }
  return "";
}

function rowTouchesTag(row, tagId, fields) {
  return !!row && fields.some((field) => sameGraphNodeId(row[field], tagId));
}

/**
 * Return whether a tag still participates in any semantic database relation.
 * Aliases and scalar properties are intentionally not graph connections.
 */
function isTagConnected(data, tagId) {
  if (!data || !normalizeGraphNodeId(tagId)) return false;
  const isGeneral = !!presetNameForTag(findTagDefinition(data, tagId));
  const checks = [
    [data.tag_entries, ["tag_id"]],
    [data.tag_parents, ["parent_id", "child_id"]],
    [data.tag_meta_tags, ["tag_id", "meta_tag_id"]],
    [data.tag_compositions, ["subject_id", "attribute_id"]],
    [data.tag_permanent_attributes, ["subject_id", "attribute_id"]],
    [data.tag_entry_attribute_flags, ["tag_id"]],
    [data.full_graph && data.full_graph.edges, ["source_id", "target_id"]]
  ];
  return checks.some(([rows, fields]) => Array.isArray(rows)
    && rows.some((row) => (isGeneral || !isInstanceLink(row)) && rowTouchesTag(row, tagId, fields)));
}

/** Collect tags that are still connected to one entry's graph context. */
function collectEntryConnectedTagIds(data, entryId) {
  const connected = new Set();
  if (!data || entryId == null) return connected;
  const tags = new Set((data.tags || []).map((tag) => normalizeGraphNodeId(tag && tag.id)).filter(Boolean));
  const adjacency = new Map();
  const addEdge = (left, right) => {
    const a = normalizeGraphNodeId(left);
    const b = normalizeGraphNodeId(right);
    if (!a || !b || !tags.has(a) || !tags.has(b)) return;
    if (!adjacency.has(a)) adjacency.set(a, new Set());
    if (!adjacency.has(b)) adjacency.set(b, new Set());
    adjacency.get(a).add(b);
    adjacency.get(b).add(a);
  };
  for (const row of data.tag_parents || []) if (!isInstanceLink(row)) addEdge(row && row.parent_id, row && row.child_id);
  for (const row of data.tag_meta_tags || []) if (!isInstanceLink(row)) addEdge(row && row.tag_id, row && row.meta_tag_id);
  for (const row of data.tag_compositions || []) if (!isInstanceLink(row)) addEdge(row && row.subject_id, row && row.attribute_id);
  for (const row of data.tag_permanent_attributes || []) if (!isInstanceLink(row)) addEdge(row && row.subject_id, row && row.attribute_id);
  for (const row of data.full_graph && data.full_graph.edges || []) if (!isInstanceLink(row)) addEdge(row && row.source_id, row && row.target_id);

  const queue = [];
  const seed = (tagId) => {
    const id = normalizeGraphNodeId(tagId);
    if (!id || !tags.has(id) || connected.has(id)) return;
    connected.add(id);
    queue.push(id);
  };
  for (const row of data.tag_entries || []) {
    if (isInstanceLink(row)) continue;
    if (sameGraphNodeId(row && row.entry_id, entryId)) seed(row && row.tag_id);
  }
  for (const row of data.tag_entry_attribute_flags || []) {
    if (sameGraphNodeId(row && row.entry_id, entryId)) seed(row && row.tag_id);
  }
  for (const row of data.tag_compositions || []) {
    if (isInstanceLink(row)) continue;
    if (!sameGraphNodeId(row && row.entry_id, entryId)) continue;
    seed(row && row.subject_id);
    seed(row && row.attribute_id);
  }
  for (const row of data.full_graph && data.full_graph.edges || []) {
    if (isInstanceLink(row)) continue;
    if (sameGraphNodeId(row && row.source_id, entryId)) seed(row && row.target_id);
    if (sameGraphNodeId(row && row.target_id, entryId)) seed(row && row.source_id);
  }
  while (queue.length) {
    const current = queue.shift();
    for (const neighbor of adjacency.get(current) || []) seed(neighbor);
  }
  return connected;
}

class PresetNodeRemovedModal extends Modal {
  constructor(app, tagName, presetName) {
    super(app);
    this.tagName = tagName;
    this.presetName = presetName;
    this._acknowledged = false;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Preset node removed from database" });
    const label = this.presetName ? ` (${this.presetName})` : "";
    contentEl.createEl("p", {
      text: `“${this.tagName}”${label} had no remaining connections, so its preset-backed node was removed from the database.`
    });
    const closeButton = this.modalEl && this.modalEl.querySelector
      ? this.modalEl.querySelector(".modal-close-button")
      : null;
    if (closeButton) closeButton.remove();
    const actions = contentEl.createDiv({ cls: "modal-button-container" });
    const ok = actions.createEl("button", { text: "OK", cls: "mod-cta" });
    ok.addEventListener("click", () => {
      this._acknowledged = true;
      this.close();
    });
    globalThis.setTimeout(() => ok.focus(), 0);
  }

  close() {
    if (!this._acknowledged) return;
    super.close();
  }

  onClose() {
    this.contentEl.empty();
  }
}

function showPresetNodeRemoved(plugin, tag, presetName) {
  if (!plugin || !plugin.app) return;
  try {
    new PresetNodeRemovedModal(plugin.app, String(tag && tag.name || tag && tag.id || "Preset node"), presetName).open();
  } catch (error) {
    console.warn("[TagStudio] Could not show preset-node removal acknowledgement", error);
  }
}

function recordIsTag(record) {
  if (!record) return false;
  const entityType = String(record.entityType || "").toLowerCase();
  if (entityType) return entityType === "tag";
  return !/^(entry|graph):/.test(String(record.id == null ? "" : record.id));
}

function graphNodeRecordId(record) {
  if (!recordIsTag(record)) return "";
  return normalizeGraphNodeId(record.rawId != null ? record.rawId : record.id);
}

/**
 * Finalize one tag that has been explicitly removed from a graph widget.
 * Instance definitions always go away. Preset-backed definitions go away only
 * after their final semantic relationship has been removed.
 */
function finalizeGraphNodeRemoval(plugin, record, options = {}) {
  const db = plugin && plugin.db;
  const tagId = graphNodeRecordId(record);
  if (!tagId) {
    return { ok: true, nodeId: tagId, ignored: true, definitionDeleted: false };
  }
  if (!db || !db.data || typeof db.deleteTagDefinitionById !== "function") {
    return { ok: false, nodeId: tagId, reason: "database_unavailable", definitionDeleted: false };
  }
  const tag = findTagDefinition(db.data, tagId);
  if (!tag) {
    if (plugin && typeof plugin.removeTagGraphStandaloneNode === "function") {
      plugin.removeTagGraphStandaloneNode(tagId);
    }
    return { ok: true, nodeId: tagId, alreadyDeleted: true, definitionDeleted: false };
  }

  const presetName = presetNameForTag(tag);
  const isPreset = !!presetName;
  if (isPreset && isTagConnected(db.data, tagId)) {
    return {
      ok: true,
      nodeId: tagId,
      nodeKind: "preset",
      definitionDeleted: false,
      definitionRetained: true
    };
  }

  let deleted = null;
  try {
    deleted = db.deleteTagDefinitionById(tagId);
  } catch (error) {
    console.error("[TagStudio] Could not delete graph node definition", error);
  }
  if (!deleted) {
    return {
      ok: false,
      nodeId: tagId,
      nodeKind: isPreset ? "preset" : "instance",
      reason: "definition_delete_failed",
      definitionDeleted: false
    };
  }
  if (plugin && typeof plugin.removeTagGraphStandaloneNode === "function") {
    plugin.removeTagGraphStandaloneNode(tagId);
  }
  if (isPreset && options.acknowledgePreset !== false) {
    showPresetNodeRemoved(plugin, tag, presetName);
  }
  return {
    ok: true,
    nodeId: tagId,
    nodeKind: isPreset ? "preset" : "instance",
    definitionDeleted: true,
    definitionRetained: false
  };
}

function forgetRemovedGraphNodes(plugin, result, session = null, renderer = session?.getRenderer?.()) {
  // A shared descendant must not remain queued for finalization in the old view.
  const forget = [...result.removedNodeIds, ...result.preservedNodeIds];
  const renderers = new Set([renderer, ...(plugin.subtreeCutPasteRenderers || [])]);
  for (const current of renderers) {
    if (!current) continue;
    for (const id of forget) (current.editorView?.session || session)?.forgetDetachedNode?.(id);
    for (const id of result.removedNodeIds) {
      for (const key of [id, `tag:${id}`, `entry:${id}`, `graph:${id}`]) {
        current.editorView?.rootIds?.delete(key);
        current._pendingPinPositions?.delete?.(key);
      }
    }
  }
  for (const id of forget) session?.forgetDetachedNode?.(id);
  for (const id of result.removedNodeIds) plugin.removeTagGraphStandaloneNode?.(id);
}

/** Delete exclusive descendants in one persistence operation, preserving shared branches. */
function removeGraphSubtree(plugin, session, nodeReference, options = {}) {
  const nodeId = normalizeGraphNodeId(nodeReference);
  const db = plugin?.db;
  const renderer = session?.getRenderer?.();
  const { prepareGraphSubtreeRemoval } = require("./graph-subtree-removal.js");
  const { createScopedPatch } = require("./graph-clipboard-patch.js");
  const { runGraphOperation } = require("./graph-history-service.js");
  try {
    return runGraphOperation(plugin, "Remove node subtree", () => {
      const result = prepareGraphSubtreeRemoval(db.data, nodeReference, {
        contextEntryId: session?.contextId ?? renderer?.editorView?._entryId,
        renderedEdges: renderer?.edges || []
      });
      if (!result.ok) return result;
      const tag = findTagDefinition(db.data, nodeId);
      const tagIdsBefore = (db.data.tags || []).map(tag => normalizeGraphNodeId(tag.id));
      if (!db.applyGraphClipboardPatch(createScopedPatch(db.data, result.data))) {
        throw new Error("Could not persist subtree removal.");
      }
      // Persistence may also remove a preset exposed by the last instance's
      // deletion. Drop that identity from view roots and detached state too.
      const remainingTags = new Set((db.data.tags || []).map(tag => normalizeGraphNodeId(tag.id)));
      result.removedNodeIds = [...new Set([...result.removedNodeIds,
        ...tagIdsBefore.filter(id => !remainingTags.has(id))])];
      forgetRemovedGraphNodes(plugin, { ...result, preservedNodeIds: [...result.preservedNodeIds, nodeId] }, session, renderer);
      if (result.definitionDeleted && presetNameForTag(tag) && options.acknowledgePreset !== false) showPresetNodeRemoved(plugin, tag, presetNameForTag(tag));
      const { data, ...outcome } = result;
      return { ...outcome, edgesAttempted: 0, edgesRemoved: 0, nodeKind: presetNameForTag(tag) ? "preset" : "instance" };
    });
  } catch (error) {
    console.error("[TagStudio] Could not remove graph subtree", error);
    return { ok: false, nodeId, definitionDeleted: false, edgesAttempted: 0, edgesRemoved: 0, reason: "subtree_persistence_failure" };
  }
}

function removeGraphWidgetNode(plugin, session, nodeReference, options = {}) {
  if (typeof plugin?.db?.applyGraphClipboardPatch === "function" && session?.getRenderer?.()) {
    return removeGraphSubtree(plugin, session, nodeReference, options);
  }
  const nodeId = normalizeGraphNodeId(nodeReference);
  if (!nodeId || !session || typeof session.deleteIncidentEdges !== "function") {
    return {
      ok: false,
      nodeId,
      edgesAttempted: 0,
      edgesRemoved: 0,
      definitionDeleted: false,
      reason: "session_unavailable"
    };
  }

  const record = typeof session.getNodeRecord === "function"
    ? session.getNodeRecord(nodeReference)
    : null;
  const db = plugin && plugin.db;
  const tag = recordIsTag(record) && db && db.data
    ? findTagDefinition(db.data, nodeId)
    : null;
  // Removing an automatic association alone immediately recreates it while
  // both definitions exist. Delete an explicitly removed general atomically
  // when it has no other semantic connections, preserving its instances.
  const onlyAutomaticConnections = tag && presetNameForTag(tag) && !isTagConnected({
    ...db.data,
    full_graph: { ...db.data.full_graph,
      edges: (db.data.full_graph && db.data.full_graph.edges || []).filter((edge) => !isAutomaticInstanceLink(edge)) }
  }, nodeId);
  if (tag && (!presetNameForTag(tag) || onlyAutomaticConnections) && db.supportsAtomicTagDeletion === true) {
    let deleted = null;
    try {
      deleted = db.deleteTagDefinitionById(nodeId);
    } catch (error) {
      console.error("[TagStudio] Could not atomically delete graph node", error);
    }
    if (!deleted) {
      return { ok: false, nodeId, edgesAttempted: 0, edgesRemoved: 0,
        definitionDeleted: false, reason: "definition_delete_failed" };
    }
    if (typeof session.retainSurvivingSidesAfterNodeDeletion === "function") {
      session.retainSurvivingSidesAfterNodeDeletion(nodeReference);
    } else if (typeof session.forgetDetachedNode === "function") {
      session.forgetDetachedNode(nodeReference);
    }
    if (plugin && typeof plugin.removeTagGraphStandaloneNode === "function") {
      plugin.removeTagGraphStandaloneNode(nodeId);
    }
    if (presetNameForTag(tag) && options.acknowledgePreset !== false) {
      showPresetNodeRemoved(plugin, tag, presetNameForTag(tag));
    }
    return { ok: true, nodeId, edgesAttempted: 0, edgesRemoved: 0,
      definitionDeleted: true, nodeKind: presetNameForTag(tag) ? "preset" : "instance" };
  }
  const rendered = session.deleteIncidentEdges(nodeReference, {
    refresh: false,
    clearInspector: false
  });
  let edgesAttempted = Number(rendered && rendered.attempted) || 0;
  let edgesRemoved = Number(rendered && rendered.removed) || 0;

  if (edgesAttempted > 0 && edgesRemoved !== edgesAttempted) {
    return {
      ok: false,
      nodeId,
      edgesAttempted,
      edgesRemoved,
      definitionDeleted: false,
      reason: "edge_persistence_failure"
    };
  }

  if (typeof options.removeHiddenEdges === "function") {
    let hidden;
    try {
      hidden = options.removeHiddenEdges() || {};
    } catch (error) {
      console.error("[TagStudio] Could not remove hidden graph-node relationships", error);
      hidden = { attempted: 1, removed: 0, reason: "hidden_edge_persistence_failure" };
    }
    const hiddenAttempted = Number(hidden.attempted) || 0;
    const hiddenRemoved = Number(hidden.removed) || 0;
    edgesAttempted += hiddenAttempted;
    edgesRemoved += hiddenRemoved;
    if (hiddenRemoved !== hiddenAttempted) {
      return {
        ok: false,
        nodeId,
        edgesAttempted,
        edgesRemoved,
        definitionDeleted: false,
        reason: hidden.reason || "hidden_edge_persistence_failure"
      };
    }
  }

  const canFinalizeWithoutEdges = typeof options.canFinalizeWithoutEdges === "function"
    ? options.canFinalizeWithoutEdges()
    : options.canFinalizeWithoutEdges === true;
  if (edgesAttempted === 0 && !canFinalizeWithoutEdges) {
    return {
      ok: false,
      nodeId,
      edgesAttempted,
      edgesRemoved,
      definitionDeleted: false,
      reason: rendered && rendered.reason || "node_not_present"
    };
  }

  const finalized = typeof session.finalizeExplicitNode === "function"
    ? session.finalizeExplicitNode(nodeReference)
    : { ok: false, definitionDeleted: false, reason: "finalizer_unavailable" };
  if (!finalized || !finalized.ok) {
    // The edge operation succeeded, but definition persistence did not. Keep
    // the requested node visible and eligible for cleanup on context closure.
    if (record && typeof session.retainDetachedNode === "function") {
      session.retainDetachedNode(record.id, record.position || null, record.name || "", record);
    }
    return Object.assign({}, finalized || {}, {
      ok: false,
      nodeId,
      edgesAttempted,
      edgesRemoved,
      definitionDeleted: false,
      reason: "definition_delete_failed",
      definitionFailureReason: finalized && finalized.reason || "finalizer_failed"
    });
  }

  return Object.assign({
    ok: true,
    nodeId,
    edgesAttempted,
    edgesRemoved,
    definitionDeleted: false
  }, finalized);
}

/**
 * Finalize a detached component. Instances are processed before preset nodes
 * so removing an instance can expose a preset node as truly unconnected.
 */
function finalizeDetachedGraphNodes(plugin, records, options = {}) {
  if (plugin?._graphHistoryReplaying) return { ok: true, attempted: 0, definitionDeleted: 0, results: [] };
  return require("./graph-history-service.js").runGraphOperation(plugin, "Finalize disconnected nodes", () => finalizeDetachedGraphNodesNow(plugin, records, options));
}
function finalizeDetachedGraphNodesNow(plugin, records, options = {}) {
  const pendingCuts = new Set(require("../system-graph-clipboard.js").protectedCuts(plugin));
  if (plugin?.pendingSubtreeCut) pendingCuts.add(plugin.pendingSubtreeCut);
  for (const pending of pendingCuts) {
    const held = (records || []).filter((record) => pending.componentIds.has(graphNodeRecordId(record)));
    if (held.length) pending.deferredFinalizers.push({ records: held, options });
    records = (records || []).filter((record) => !pending.componentIds.has(graphNodeRecordId(record)));
  }
  const data = plugin && plugin.db && plugin.db.data;
  const reconnected = options.contextId != null
    ? collectEntryConnectedTagIds(data, options.contextId)
    : new Set();
  const unique = new Map();
  for (const record of records || []) {
    const tagId = graphNodeRecordId(record);
    if (tagId && !reconnected.has(tagId) && !unique.has(tagId)) unique.set(tagId, record);
  }
  const ordered = Array.from(unique.values()).sort((left, right) => {
    const leftPreset = !!presetNameForTag(findTagDefinition(data, graphNodeRecordId(left)));
    const rightPreset = !!presetNameForTag(findTagDefinition(data, graphNodeRecordId(right)));
    return Number(leftPreset) - Number(rightPreset);
  });
  let results;
  if (plugin?.db?.applyGraphHistoryPatch) {
    const prepared = require("./graph-edit-preparation.js").runPreparedGraphEdit(plugin.db, "Finalize disconnected nodes", staged => {
      const outcomes = ordered.map(record => finalizeGraphNodeRemoval({ db: staged }, record, { ...options, acknowledgePreset: false }));
      return { ok: outcomes.every(outcome => outcome.ok), outcomes };
    });
    results = prepared.outcomes;
    if (prepared.ok) {
      for (let index = 0; index < results.length; index++) {
        const result = results[index];
        if (result.definitionDeleted || result.alreadyDeleted) plugin.removeTagGraphStandaloneNode?.(result.nodeId);
        const tag = findTagDefinition(data, graphNodeRecordId(ordered[index]));
        if (result.definitionDeleted && presetNameForTag(tag) && options.acknowledgePreset !== false) showPresetNodeRemoved(plugin, tag, presetNameForTag(tag));
      }
    } else results = results.map(result => ({ ...result, definitionDeleted: false }));
  } else results = ordered.map((record) => finalizeGraphNodeRemoval(plugin, record, options));
  return {
    ok: results.every((result) => result.ok),
    attempted: ordered.length,
    definitionDeleted: results.filter((result) => result.definitionDeleted).length,
    results
  };
}

function scheduleGraphNodeRemovalRefresh(plugin, result) {
  const deleted = result && (result.definitionDeleted === true || Number(result.definitionDeleted) > 0);
  if (!deleted || !plugin || plugin._tagStudioUnloading) return;
  globalThis.setTimeout(() => {
    if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
    if (typeof plugin.refreshFullGraphPages === "function") plugin.refreshFullGraphPages();
  }, 0);
}

module.exports = {
  normalizeGraphNodeId,
  findTagDefinition,
  presetNameForTag,
  isTagConnected,
  collectEntryConnectedTagIds,
  graphNodeRecordId,
  finalizeGraphNodeRemoval,
  removeGraphWidgetNode,
  removeGraphSubtree,
  forgetRemovedGraphNodes,
  finalizeDetachedGraphNodes,
  scheduleGraphNodeRemovalRefresh,
  PresetNodeRemovedModal
};
