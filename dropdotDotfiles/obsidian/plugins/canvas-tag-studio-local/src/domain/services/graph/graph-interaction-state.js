function graphScope(renderer) {
  const db = renderer.plugin?.db;
  return { db, connection: db?._lbugConn,
    context: renderer.editorView?.session?.contextId ?? renderer.editorView?._entryId ?? renderer.config?.entryId,
    surface: renderer.config?.surfaceId };
}

function captureGraphInteractionState(renderer) {
  const edge = renderer.selectedEdge;
  return {
    scope: graphScope(renderer),
    selectedNodeId: renderer.selectedNode?.id ?? null,
    selectedNodeIds: [...(renderer.selectedNodeIds || [])],
    selectedEdge: edge ? { id: edge.id, sourceId: edge.source?.id, targetId: edge.target?.id,
      relationType: edge.relationType, storageKind: edge.storageKind, edgeKind: edge.edgeKind } : null,
    connectionFocusId: renderer.connectionFocusId ?? null,
    keyboardFocused: !!renderer.canvas && renderer.canvas.ownerDocument?.activeElement === renderer.canvas
  };
}

function restoreGraphInteractionState(renderer, state, { inspector = false, keyboard = true } = {}) {
  if (!state) return false;
  const scope = graphScope(renderer);
  if (state.scope && Object.keys(scope).some(key => scope[key] !== state.scope[key])) return false;
  const nodes = new Map((renderer.nodes || []).map(node => [String(node.id), node]));
  const findNode = id => id == null ? null : nodes.get(String(id)) || null;
  const selected = new Set((state.selectedNodeIds || []).map(findNode).filter(Boolean).map(node => node.id));
  renderer.selectedNode = findNode(state.selectedNodeId);
  renderer.selectedNodeIds = selected;
  const savedEdge = state.selectedEdge;
  renderer.selectedEdge = savedEdge ? (renderer.edges || []).find(edge =>
    (savedEdge.id == null || edge.id === savedEdge.id) && String(edge.source?.id) === String(savedEdge.sourceId)
    && String(edge.target?.id) === String(savedEdge.targetId) && edge.relationType === savedEdge.relationType
    && edge.storageKind === savedEdge.storageKind && edge.edgeKind === savedEdge.edgeKind) || null : null;
  renderer.connectionFocusId = findNode(state.connectionFocusId)?.id ?? null;
  if (inspector) {
    if (renderer.selectedNode) renderer._selectNode?.(renderer.selectedNode);
    else if (renderer.selectedEdge) renderer._selectEdge?.(renderer.selectedEdge);
    // Full-graph inspectors select a single node; remounting must retain the
    // complete selection so a repeated bulk shortcut uses the same targets.
    renderer.selectedNodeIds = selected;
    renderer.render?.();
  }
  if (keyboard && state.keyboardFocused && renderer.canvas?.isConnected) {
    const doc = renderer.canvas.ownerDocument, active = doc?.activeElement;
    // Return focus after a remount/modal only when no other control owns it.
    if (!active || active === renderer.canvas || active === doc.body || active === doc.documentElement) {
      renderer.canvas.focus({ preventScroll: true });
    }
  }
  return true;
}

function keepGraphNodeFocus(renderer, source) {
  const state = captureGraphInteractionState(renderer);
  if (state.selectedNodeId == null && source) {
    const node = (renderer.nodes || []).find(item => String(item.id) === String(source.id)
      || (source.rawId != null && String(item.rawId) === String(source.rawId)));
    if (node) {
      state.selectedNodeId = node.id;
      if (!state.selectedNodeIds.length) state.selectedNodeIds = [node.id];
    }
  }
  state.selectedEdge = null;
  state.keyboardFocused = true;
  restoreGraphInteractionState(renderer, state, { inspector: true });
}

module.exports = { captureGraphInteractionState, restoreGraphInteractionState, keepGraphNodeFocus };
