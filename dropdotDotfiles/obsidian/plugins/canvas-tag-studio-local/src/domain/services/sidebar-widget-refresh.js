const { captureGraphInteractionState, restoreGraphInteractionState } = require("./graph/graph-interaction-state.js");

// Data edits keep the preview, widget controls and renderer alive. Context,
// content and settings changes still use the view's full lifecycle path.
function refreshSidebarWidgets(view, context, primaryNode, entryId, kind) {
  const plugin = view.plugin, db = plugin.db;
  const entry = (db?.data?.entries || []).find(entry => String(entry.id) === String(entryId));
  const state = {
    db, connection: db?._lbugConn,
    signature: JSON.stringify([kind, context.file.path, primaryNode, entryId, view.selectedNodeIds,
      kind === "house" ? plugin.houseSidebarWidgetOrder : plugin.sidebarWidgetOrder,
      plugin.sidebarWidgetSizes, plugin.sidebarWidgetCollapsed, plugin.sidebarTagGraphMode,
      plugin.sidebarTagGraphShowEntryNode, plugin.houseCardSidebarMode, plugin.housePath, plugin.iconsPath,
      plugin.fullGraphImageProperty, plugin.graphSurfaceContentFilters, plugin.tagGraphIsARelationLabels,
      entry?.name, entry?.node_type, entry?.avatar, entry?.properties?.node_file])
  };
  const previous = view._sidebarWidgetState;
  view._sidebarWidgetState = state;
  const host = kind === "house" ? view._houseHierarchyWidgetHost : view._hierarchyWidgetHost;
  if (!previous || previous.db !== state.db || previous.connection !== state.connection
    || previous.signature !== state.signature || view._sidebarForceRender || !primaryNode || !host?.renderer
    || !view._widgetRootEl?.isConnected || !host.rootEl?.isConnected) return false;
  const interaction = captureGraphInteractionState(host.renderer);
  host.refresh();
  restoreGraphInteractionState(host.renderer, interaction, { inspector: true });
  if ((interaction.selectedNodeId || interaction.selectedEdge) && !host.renderer.selectedNode && !host.renderer.selectedEdge) host.clearInspector?.();
  return true;
}

module.exports = { refreshSidebarWidgets };
