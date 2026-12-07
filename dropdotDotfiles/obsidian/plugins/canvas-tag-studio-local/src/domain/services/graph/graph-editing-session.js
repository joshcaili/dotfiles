/**
 * GraphEditingSession
 *
 * Graph-editing session controller used by GraphSidebarWidget.
 *
 * Responsibilities:
 * - Single edge deletion without cascades.
 * - Identifying and retaining newly detached components in memory during active editing.
 * - Surviving graph refreshes and view remounts.
 * - Disposing / clearing detached state on view close, context changes, or plugin unload.
 */
class GraphEditingSession {
  /**
   * @param {object} options
   * @param {object} options.adapter - Storage adapter (LiveGraphAdapter or FullGraphAdapter)
   * @param {Function} [options.getRenderer] - Function returning current GraphRenderEngine instance
   * @param {Function} [options.onGraphChanged] - Callback to refresh graph / UI
   * @param {Function} [options.clearInspector] - Callback to clear inspector
   * @param {Function} [options.finalizeNode] - Finalize one explicitly removed node
   * @param {Function} [options.finalizeNodes] - Finalize retained nodes at context disposal
   * @param {string|number|null} [options.contextId] - Current entry ID
   */
  constructor(options = {}) {
    this.adapter = options.adapter || null;
    this.getRenderer = options.getRenderer || (() => null);
    this.getContextRootIds = options.getContextRootIds || null;
    this.onGraphChanged = options.onGraphChanged || (() => {});
    this.clearInspector = options.clearInspector || (() => {});
    this.finalizeNode = options.finalizeNode || null;
    this.finalizeNodes = options.finalizeNodes || null;
    this.contextId = options.contextId != null ? options.contextId : null;
    /** @type {Map<string, { id: string, rawId?: string, entityType?: string, name?: string, position?: { x: number, y: number, pinned?: boolean } }>} */
    this._detachedNodes = new Map();
  }

  /**
   * Sets or updates the adapter.
   * @param {object} adapter
   */
  setAdapter(adapter) {
    this.adapter = adapter;
  }

  /**
   * Returns an array of currently retained detached node records.
   * @returns {Array<{ id: string, name?: string, position?: { x: number, y: number, pinned?: boolean } }>}
   */
  getDetachedNodes() {
    return Array.from(this._detachedNodes.values());
  }

  /**
   * Returns the map of detached node IDs to their records.
   * @returns {Map<string, object>}
   */
  getDetachedComponents() {
    // Do not expose the mutable session map.  Views may keep this result while
    // their renderer is being replaced, and should not be able to accidentally
    // alter the session's lifecycle state.
    return new Map(this._detachedNodes);
  }

  /**
   * Checks if a node is currently tracked as detached.
   * @param {string|number} nodeId
   * @returns {boolean}
   */
  isDetached(nodeId) {
    if (nodeId == null) return false;
    const wanted = String(nodeId).replace(/^(entry|tag|graph):/, "");
    return Array.from(this._detachedNodes.keys()).some((key) =>
      String(key).replace(/^(entry|tag|graph):/, "") === wanted
    );
  }

  /**
   * Registers or updates a detached node position.
   * @param {string|number} nodeId
   * @param {object} [position]
   * @param {string} [name]
   */
  retainDetachedNode(nodeId, position = null, name = "", metadata = {}) {
    if (nodeId == null) return;
    const idStr = String(nodeId);
    const existing = this._detachedNodes.get(idStr) || {};
    const pos = position ? { x: position.x, y: position.y, pinned: true } : existing.position;
    this._detachedNodes.set(idStr, {
      id: idStr,
      rawId: metadata.rawId != null ? String(metadata.rawId) : existing.rawId,
      entityType: metadata.entityType || existing.entityType,
      name: name || existing.name || idStr,
      position: pos
    });
  }

  /**
   * Removes a node from detached tracking (e.g. when reconnected or explicitly deleted).
   * @param {string|number} nodeId
   */
  forgetDetachedNode(nodeId) {
    if (nodeId == null) return false;
    const wanted = String(nodeId).replace(/^(entry|tag|graph):/, "");
    let removed = false;
    for (const key of Array.from(this._detachedNodes.keys())) {
      if (String(key).replace(/^(entry|tag|graph):/, "") !== wanted) continue;
      this._detachedNodes.delete(key);
      removed = true;
    }
    return removed;
  }

  /** Restore state captured during a renderer remount. */
  restoreDetachedNodes(records) {
    for (const record of records || []) {
      if (!record || record.id == null) continue;
      this.retainDetachedNode(record.id, record.position || null, record.name || "", record);
    }
  }

  /** Remove retained records that have become connected to the context root. */
  reconcileConnectedNodes(nodeIds) {
    for (const id of nodeIds || []) this.forgetDetachedNode(id);
  }

  /**
   * Deletes exactly the specified edge from storage and captures any newly detached components.
   * Does NOT cascade or invoke cleanupOrphanedContains.
   *
   * @param {object|string} edgeReference - Edge object or ID
   * @returns {boolean} Whether deletion succeeded
   */
  deleteEdge(edgeReference) {
    const renderer = typeof this.getRenderer === "function" ? this.getRenderer() : null;
    const detachedBeforeDelete = new Map(this._detachedNodes);
    
    // 1. Capture current node positions from renderer before deletion
    const currentPositions = new Map();
    if (renderer && Array.isArray(renderer.nodes)) {
      for (const node of renderer.nodes) {
        if (node && node.id != null) {
          currentPositions.set(String(node.id), {
            x: node.x,
            y: node.y,
            pinned: node.pinned !== undefined ? !!node.pinned : true
          });
        }
      }
    }

    // 2. Identify the endpoints of the edge being removed
    let sourceId = null;
    let targetId = null;
    let edgeId = null;

    if (edgeReference && typeof edgeReference === "object") {
      edgeId = edgeReference.id;
      sourceId = edgeReference.source
        ? (edgeReference.source.id || edgeReference.source.key || edgeReference.source)
        : (edgeReference.parent_id || edgeReference.sourceKey || edgeReference.parentId);
      targetId = edgeReference.target
        ? (edgeReference.target.id || edgeReference.target.key || edgeReference.target)
        : (edgeReference.child_id || edgeReference.targetKey || edgeReference.childId);
    } else if (typeof edgeReference === "string") {
      edgeId = edgeReference;
    }

    // 3. Find nodes in the disconnected branch if deleting this edge.
    // If the renderer has graph edges, we can analyze the components
    if (renderer && Array.isArray(renderer.edges) && Array.isArray(renderer.nodes)) {
      const sId = sourceId != null ? String(sourceId) : null;
      const tId = targetId != null ? String(targetId) : null;
      
      // Build adjacency of remaining edges
      const adj = new Map();
      for (const edge of renderer.edges) {
        const eSource = edge.source ? String(edge.source.id || edge.source.key || edge.source) : String(edge.parent_id || edge.sourceKey || "");
        const eTarget = edge.target ? String(edge.target.id || edge.target.key || edge.target) : String(edge.child_id || edge.targetKey || "");
        // An id identifies exactly one edge.  Falling back to endpoints when an
        // id exists incorrectly treats parallel relations as one edge.
        const isTargetEdge = edgeId != null
          ? String(edge.id) === String(edgeId)
          : (sId && tId && eSource === sId && eTarget === tId);
        
        if (!isTargetEdge && eSource && eTarget) {
          if (!adj.has(eSource)) adj.set(eSource, new Set());
          if (!adj.has(eTarget)) adj.set(eTarget, new Set());
          adj.get(eSource).add(eTarget);
          adj.get(eTarget).add(eSource);
        }
      }

      // Find all entry / root nodes
      const rootIds = this.getContextRootIds ? new Set(Array.from(this.getContextRootIds(), String)) : null;
      const entryNodes = renderer.nodes.filter((n) => n && (rootIds ? rootIds.has(String(n.id)) : n._isEntry));
      const reachableFromEntry = new Set();
      const queue = entryNodes.map((n) => String(n.id));
      for (const id of queue) reachableFromEntry.add(id);

      for (let index = 0; index < queue.length; index++) {
        const curr = queue[index];
        const neighbors = adj.get(curr);
        if (neighbors) {
          for (const next of neighbors) {
            if (!reachableFromEntry.has(next)) {
              reachableFromEntry.add(next);
              queue.push(next);
            }
          }
        }
      }

      // Any node previously visible in renderer but now not reachable from entry is detached
      for (const node of renderer.nodes) {
        if (!node || (!rootIds && node._isEntry)) continue;
        const nId = String(node.id);
        if (!reachableFromEntry.has(nId)) {
          const pos = currentPositions.get(nId) || { x: node.x, y: node.y, pinned: true };
          this.retainDetachedNode(nId, pos, node.name || nId, node);
        }
      }
    } else if (targetId != null) {
      // Fallback if renderer is not mounted: retain target endpoint as detached
      const tIdStr = String(targetId);
      this.retainDetachedNode(tIdStr, currentPositions.get(tIdStr) || null, tIdStr);
    }

    // 4. Delegate exact edge removal to storage adapter.  A failed persistence
    // operation must not leave a phantom detached component in the session.
    let removed = false;
    if (this.adapter && typeof this.adapter.deleteEdgeRecord === "function") {
      try {
        removed = this.adapter.deleteEdgeRecord(edgeReference);
      } catch (error) {
        console.error("Canvas Tag Studio failed to persist graph edge removal:", error);
        removed = false;
      }
    }

    if (!removed) {
      // Rebuild from the persisted graph instead of retaining a hypothetical
      // branch when a stale inspector attempted to delete an absent edge.
      this._detachedNodes = detachedBeforeDelete;
    }

    // 5. Only dismiss the inspector after the database confirms the edit.
    // Leaving it open on failure gives the caller somewhere to surface/retry
    // the operation and avoids the old "button reacted, edge stayed" state.
    if (removed) {
      if (typeof this.clearInspector === "function") this.clearInspector();
      if (typeof this.onGraphChanged === "function") this.onGraphChanged();
    }

    return removed;
  }

  /**
   * Detach every currently rendered relationship incident to one node. The
   * node definition itself is never deleted. All relationships go through the
   * same adapter used by Remove Edge, and the graph refreshes only once.
   *
   * @param {string|number} nodeId
   * @returns {{ok: boolean, attempted: number, removed: number, reason?: string}}
   */
  deleteIncidentEdges(nodeId, options = {}) {
    const renderer = typeof this.getRenderer === "function" ? this.getRenderer() : null;
    if (!renderer || !Array.isArray(renderer.edges) || !this.adapter || typeof this.adapter.deleteEdgeRecord !== "function") {
      return { ok: false, attempted: 0, removed: 0, reason: "unavailable" };
    }
    const wanted = String(nodeId == null ? "" : nodeId).replace(/^(entry|tag|graph):/, "");
    if (!wanted) return { ok: false, attempted: 0, removed: 0, reason: "missing_node" };
    const endpointMatches = (endpoint) => {
      if (endpoint == null) return false;
      const values = endpoint && typeof endpoint === "object"
        ? [endpoint.id, endpoint.rawId, endpoint.key]
        : [endpoint];
      return values.some((value) => value != null && String(value).replace(/^(entry|tag|graph):/, "") === wanted);
    };
    const incident = renderer.edges.filter((edge) => edge && (endpointMatches(edge.source) || endpointMatches(edge.target)));
    if (!incident.length) return { ok: false, attempted: 0, removed: 0, reason: "no_edges" };

    let removed = 0;
    const removedEdges = new Set();
    const retainedNeighbors = new Map();
    const rememberNeighbor = (endpoint) => {
      if (!endpoint || endpointMatches(endpoint)) return;
      const endpointId = endpoint && typeof endpoint === "object"
        ? (endpoint.id != null ? endpoint.id : endpoint.rawId != null ? endpoint.rawId : endpoint.key)
        : endpoint;
      if (endpointId == null) return;
      const normalizedEndpointId = String(endpointId).replace(/^(entry|tag|graph):/, "");
      const rendererNode = (renderer.nodes || []).find((node) => node && [node.id, node.rawId, node.key].some((value) =>
        value != null && String(value).replace(/^(entry|tag|graph):/, "") === normalizedEndpointId
      )) || (endpoint && typeof endpoint === "object" ? endpoint : null);
      if (!this.getContextRootIds && rendererNode && (rendererNode._isEntry || rendererNode.entityType === "entry")) return;
      const id = String(rendererNode && rendererNode.id != null ? rendererNode.id : endpointId);
      retainedNeighbors.set(id, {
        id,
        rawId: rendererNode && rendererNode.rawId != null ? String(rendererNode.rawId) : undefined,
        entityType: rendererNode && rendererNode.entityType || undefined,
        name: rendererNode && rendererNode.name || id,
        position: rendererNode && Number.isFinite(rendererNode.x) && Number.isFinite(rendererNode.y)
          ? { x: rendererNode.x, y: rendererNode.y, pinned: true }
          : null
      });
    };
    for (const edge of incident) {
      try {
        if (this.adapter.deleteEdgeRecord(edge)) {
          removed++;
          removedEdges.add(edge);
          if (endpointMatches(edge.source)) rememberNeighbor(edge.target);
          if (endpointMatches(edge.target)) rememberNeighbor(edge.source);
        }
      } catch (error) {
        console.error("Canvas Tag Studio failed to persist incident edge removal:", error);
      }
    }
    const ok = removed === incident.length;
    if (removed > 0) {
      // Retain each whole surviving side, not only the node immediately next
      // to the removed node. The requested node is a traversal boundary.
      const adjacency = new Map();
      const endpointId = (endpoint) => {
        const value = endpoint && typeof endpoint === "object"
          ? (endpoint.id != null ? endpoint.id : endpoint.rawId != null ? endpoint.rawId : endpoint.key)
          : endpoint;
        return value == null ? "" : String(value).replace(/^(entry|tag|graph):/, "");
      };
      const connect = (left, right) => {
        if (!left || !right) return;
        if (!adjacency.has(left)) adjacency.set(left, new Set());
        if (!adjacency.has(right)) adjacency.set(right, new Set());
        adjacency.get(left).add(right);
        adjacency.get(right).add(left);
      };
      for (const edge of renderer.edges || []) {
        if (!edge || removedEdges.has(edge)) continue;
        connect(endpointId(edge.source), endpointId(edge.target));
      }
      const queue = Array.from(retainedNeighbors.values()).map((record) => endpointId(record.id)).filter(Boolean);
      const visited = new Set(queue);
      while (queue.length) {
        const current = queue.shift();
        for (const next of adjacency.get(current) || []) {
          if (!next || next === wanted || visited.has(next)) continue;
          visited.add(next);
          queue.push(next);
          const rendererNode = (renderer.nodes || []).find((node) => node
            && [node.id, node.rawId, node.key].some((value) => endpointId(value) === next));
          if (rendererNode) rememberNeighbor(rendererNode);
        }
      }
      for (const neighbor of retainedNeighbors.values()) {
        this.retainDetachedNode(neighbor.id, neighbor.position, neighbor.name, neighbor);
      }
      if (ok) this.forgetDetachedNode(wanted);
      if (ok && options.clearInspector !== false && typeof this.clearInspector === "function") this.clearInspector();
      if (options.refresh !== false && typeof this.onGraphChanged === "function") this.onGraphChanged();
    }
    return { ok, attempted: incident.length, removed, reason: ok ? undefined : "persistence_failure" };
  }

  /** Retain surviving graph sides after the database atomically deletes a tag. */
  retainSurvivingSidesAfterNodeDeletion(nodeId) {
    const renderer = typeof this.getRenderer === "function" ? this.getRenderer() : null;
    if (!renderer || !Array.isArray(renderer.edges) || typeof this.retainDetachedNode !== "function") return;
    const normalize = (value) => String(value == null ? "" : value).replace(/^(entry|tag|graph):/, "");
    const endpointId = (endpoint) => normalize(endpoint && typeof endpoint === "object"
      ? (endpoint.id != null ? endpoint.id : endpoint.rawId != null ? endpoint.rawId : endpoint.key)
      : endpoint);
    const wanted = normalize(nodeId);
    const adjacency = new Map();
    const queue = [];
    const seen = new Set();
    const enqueue = (id) => {
      if (!id || id === wanted || seen.has(id)) return;
      seen.add(id);
      queue.push(id);
    };
    for (const edge of renderer.edges) {
      if (!edge) continue;
      const source = endpointId(edge.source);
      const target = endpointId(edge.target);
      if (source === wanted) { enqueue(target); continue; }
      if (target === wanted) { enqueue(source); continue; }
      if (!source || !target) continue;
      if (!adjacency.has(source)) adjacency.set(source, new Set());
      if (!adjacency.has(target)) adjacency.set(target, new Set());
      adjacency.get(source).add(target);
      adjacency.get(target).add(source);
    }
    while (queue.length) {
      const current = queue.shift();
      const node = (renderer.nodes || []).find((item) => item && [item.id, item.rawId, item.key].some((value) => normalize(value) === current));
      if (node && !node._isEntry && node.entityType !== "entry") {
        this.retainDetachedNode(node.id, Number.isFinite(node.x) && Number.isFinite(node.y)
          ? { x: node.x, y: node.y, pinned: true } : null, node.name || String(node.id), node);
      }
      for (const neighbor of adjacency.get(current) || []) enqueue(neighbor);
    }
    this.forgetDetachedNode(wanted);
  }

  /** Return the best renderer/session record for a node reference. */
  getNodeRecord(nodeId) {
    if (nodeId == null) return null;
    const wanted = String(nodeId).replace(/^(entry|tag|graph):/, "");
    const renderer = typeof this.getRenderer === "function" ? this.getRenderer() : null;
    const node = renderer && Array.isArray(renderer.nodes)
      ? renderer.nodes.find((candidate) => candidate && [candidate.id, candidate.rawId, candidate.key].some((value) =>
        value != null && String(value).replace(/^(entry|tag|graph):/, "") === wanted
      ))
      : null;
    if (node) {
      return {
        id: String(node.id != null ? node.id : nodeId),
        rawId: node.rawId != null ? String(node.rawId) : wanted,
        entityType: node.entityType || (/^entry:/.test(String(node.id)) || node._isEntry ? "entry" : /^graph:/.test(String(node.id)) ? "graph" : "tag"),
        name: node.name || wanted,
        position: Number.isFinite(node.x) && Number.isFinite(node.y)
          ? { x: node.x, y: node.y, pinned: true }
          : null
      };
    }
    const retained = this.getDetachedNodes().find((candidate) =>
      String(candidate.id).replace(/^(entry|tag|graph):/, "") === wanted
    );
    return retained || { id: String(nodeId), rawId: wanted, entityType: /^entry:/.test(String(nodeId)) ? "entry" : /^graph:/.test(String(nodeId)) ? "graph" : "tag", name: wanted };
  }

  /** Apply database identity policy to one explicitly removed node. */
  finalizeExplicitNode(nodeId) {
    const record = this.getNodeRecord(nodeId);
    if (!record || typeof this.finalizeNode !== "function") {
      return { ok: true, definitionDeleted: false, skipped: true };
    }
    const result = this.finalizeNode(record) || { ok: false, reason: "finalizer_failed" };
    if (result.ok) this.forgetDetachedNode(nodeId);
    return result;
  }

  /** Finalize all nodes that are still detached when the editing context ends. */
  finalizeDetachedNodes() {
    const records = this.getDetachedNodes();
    if (!records.length) return { ok: true, attempted: 0, results: [] };
    const result = typeof this.finalizeNodes === "function"
      ? this.finalizeNodes(records)
      : typeof this.finalizeNode === "function"
        ? { results: records.map((record) => this.finalizeNode(record)) }
        : { results: [] };
    const results = Array.isArray(result && result.results) ? result.results : [];
    this._detachedNodes.clear();
    if (this.getContextRootIds) {
      for (const item of results.filter(item => !item.ok)) {
        for (const record of records) {
          if (String(record.rawId || record.id).replace(/^(entry|tag|graph):/, "") === String(item.nodeId)) this.restoreDetachedNodes([record]);
        }
      }
    }
    return Object.assign({
      ok: results.every((item) => item && item.ok),
      attempted: records.length,
      results
    }, result || {});
  }

  /**
   * Called when editor context changes (e.g. active file/entry changed).
   * Clears temporary detached state.
   *
   * @param {string|number|null} newContextId
   */
  changeContext(newContextId) {
    const finalized = this.finalizeDetachedNodes();
    if (this.getContextRootIds && finalized.ok === false) return false;
    this.contextId = newContextId != null ? newContextId : null;
    this._detachedNodes.clear();
    return true;
  }

  /**
   * Called when editor view closes, unmounts, or plugin is unloaded.
   * Completely disposes session state.
   */
  dispose(options = {}) {
    if (options.finalize !== false) this.finalizeDetachedNodes();
    this._detachedNodes.clear();
    this.adapter = null;
    this.getRenderer = () => null;
    this.onGraphChanged = () => {};
    this.clearInspector = () => {};
    this.finalizeNode = null;
    this.finalizeNodes = null;
  }
}

module.exports = {
  GraphEditingSession
};
