const { randomUUID } = require("crypto");
const { CARD_TYPES, isCanvasPath, stageCanvasRoot } = require("../../domain/services/graph/canvas-entry-lifecycle.js");
const { findCanvasEntry } = require("../../domain/utils/entry-vault-path.js");

function readCanvasSidebarRoot(plugin, canvasPath, node) {
  if (!node) return { entryId: null, canvasCard: null };
  if (!isCanvasPath(canvasPath)) {
    return { canvasCard: null, entryId: plugin.ensureEntryForNode(canvasPath, node, plugin.canvasNodeIndex.getNodeTitle(node)) };
  }
  const eligible = plugin.db?.enabled && !plugin.isIgnoredCanvasNode?.(canvasPath, node) && CARD_TYPES.has(node.type);
  return {
    canvasCard: eligible ? { canvasPath, node, title: plugin.canvasNodeIndex.getNodeTitle(node),
      db: plugin.db, connection: plugin.db._lbugConn, path: plugin.db.jsonPath, housePath: plugin.housePath } : null,
    entryId: eligible ? findCanvasEntry(plugin.db.data?.entries || [], canvasPath, node.id)?.id ?? null : null
  };
}

function temporaryRoot(canvasCard, entryId, stash) {
  if (!canvasCard || entryId != null) return null;
  return { ...canvasCard, id: String(stash?.rootId ?? randomUUID()) };
}

function graphRootId(renderer) {
  return renderer.config.temporaryCanvasRoot?.id ?? renderer.config.entryId;
}

function canvasSidebarRootChanged(view) {
  if (!view.panelView || !isCanvasPath(view._canvasPath) || !view._nodeId) return false;
  const entry = findCanvasEntry(view.plugin.db?.data?.entries || [], view._canvasPath, view._nodeId);
  return String(entry?.id ?? "") !== String(view._entryId ?? "");
}

function sameCanvasRootCard(stash, canvasCard) {
  return !!(stash && canvasCard && stash.canvasPath === canvasCard.canvasPath
    && String(stash.nodeId) === String(canvasCard.node.id)
    && stash.canvasCard?.db === canvasCard.db
    && stash.canvasCard?.connection === canvasCard.connection);
}

function keepCanvasRootInView(stash, fullGraph) {
  if (stash?.rootId == null || !stash.keepCanvasRootInView) return false;
  const id = fullGraph ? `entry:${stash.rootId}` : String(stash.rootId);
  const selection = stash.interactionState;
  return selection?.selectedNodeId === id || selection?.connectionFocusId === id
    || selection?.selectedNodeIds?.some(nodeId => String(nodeId) === id);
}

function remapCanvasRootScene(stash, nextId, fullGraph) {
  if (!stash || stash.rootId == null || nextId == null || String(stash.rootId) === String(nextId)) return stash;
  const before = fullGraph ? `entry:${stash.rootId}` : String(stash.rootId);
  const after = fullGraph ? `entry:${nextId}` : String(nextId);
  const mapId = id => String(id) === before ? after : id;
  const positions = new Map(stash.positions);
  if (positions.has(before)) positions.set(after, positions.get(before));
  const interaction = stash.interactionState;
  return { ...stash, rootId: nextId, positions, interactionState: interaction && { ...interaction,
    scope: { ...interaction.scope, context: nextId },
    selectedNodeId: mapId(interaction.selectedNodeId), selectedNodeIds: interaction.selectedNodeIds.map(mapId),
    connectionFocusId: mapId(interaction.connectionFocusId), selectedEdge: interaction.selectedEdge && {
      ...interaction.selectedEdge, sourceId: mapId(interaction.selectedEdge.sourceId), targetId: mapId(interaction.selectedEdge.targetId)
    } } };
}

function materializeGraphRoot(renderer, data, node) {
  if (!node?._temporaryCanvasRoot) return node;
  const root = renderer.config.temporaryCanvasRoot;
  const plugin = renderer.plugin;
  const context = renderer.editorView?.panelView?.lastContext;
  if (!root || renderer._destroyed || plugin.db !== root.db || plugin.db._lbugConn !== root.connection
    || plugin.db.jsonPath !== root.path || plugin.db._closed || (context && context.file?.path !== root.canvasPath)) {
    throw new Error("The selected Canvas card is no longer available.");
  }
  const nodes = context?.canvas?.nodes ?? context?.nodeIndex;
  const current = nodes?.get?.(String(root.node.id));
  const card = current?.getData?.() ?? current ?? root.node;
  if ((typeof nodes?.get === "function" && !current) || !CARD_TYPES.has(card.type)
    || plugin.isIgnoredCanvasNode?.(root.canvasPath, card)) {
    throw new Error("The selected Canvas card is no longer available.");
  }
  const id = stageCanvasRoot(data, { ...root, node: card });
  return { ...node, id: renderer.config.fullGraph ? `entry:${id}` : id, rawId: id, _temporaryCanvasRoot: false };
}

function editTemporaryCanvasRoot(view, label, edit) {
  const renderer = view?.renderer;
  if (!renderer || !renderer.config.temporaryCanvasRoot) return false;
  const plugin = renderer.plugin;
  const saved = plugin.db.runGraphEditBatch(label, staged => {
    const entry = materializeGraphRoot(renderer, staged.data, { _temporaryCanvasRoot: true });
    return edit(staged, entry.rawId);
  });
  if (saved && saved.ok !== false) {
    plugin.refreshSidebarViews?.();
    plugin.refreshFullGraphPages?.();
    plugin.scheduleGalleryRefresh?.({ reason: "attachments" });
    return saved;
  }
  return false;
}

function saveTemporaryCanvasRoot(view, name, properties) {
  if (!name && !Object.keys(properties).length) return true;
  return !!editTemporaryCanvasRoot(view, "Save Canvas Entry properties", (db, id) => name
    ? db.renameNamedNode({ entityType: "entry", rawId: id }, name, { properties })
    : db.updateEntryById(id, { properties }));
}

module.exports = { readCanvasSidebarRoot, temporaryRoot, graphRootId, canvasSidebarRootChanged, sameCanvasRootCard, keepCanvasRootInView, remapCanvasRootScene,
  materializeGraphRoot, editTemporaryCanvasRoot, saveTemporaryCanvasRoot };
