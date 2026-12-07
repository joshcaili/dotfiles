const { activeGraphRenderers } = require('./global-tag-add-service.js');
const { captureInsertionEdge } = require('./graph/graph-edge-insertion.js');
const { clone, equal, createScopedPatch } = require('./graph/graph-clipboard-patch.js');
const { isAutomaticInstanceLink } = require('./instance-general-link-service.js');
const { runGraphOperation } = require('./graph/graph-history-service.js');

/** Null means no selected edge: the command should continue with the tag chooser. */
function changeSelectedEdgeRelation(plugin, relationType) {
  const renderers = activeGraphRenderers(plugin.app?.workspace, plugin.hierarchyWidgetEditorView);
  const focused = renderers.find(renderer => {
    const active = renderer.canvas?.ownerDocument?.activeElement;
    return active && (active === renderer.canvas || renderer.containerEl?.contains?.(active));
  });
  const renderer = focused || renderers.find(item => item.selectedEdge);
  if (!renderer?.selectedEdge) return null;
  const edge = renderer.selectedEdge;
  const fail = message => ({ ok: false, message });
  if (!plugin.db?.enabled || !renderer.edges?.includes(edge)) return fail('The selected edge is no longer available. Select it again.');
  const ref = captureInsertionEdge(plugin.db.data, edge);
  if (!ref) return fail('Could not identify the selected edge. Select it again.');
  if (isAutomaticInstanceLink(ref.row)) return fail('This generated relationship cannot be edited independently.');
  const relation = String(relationType || '').trim() || '()';
  try {
    return runGraphOperation(plugin, 'Change selected edge relation', () => {
      const before = plugin.db.data, next = clone(before);
      const graph = ['full_graph', 'full_graph_state'].includes(ref.bucket);
      const rows = graph ? next[ref.bucket]?.edges : next[ref.bucket];
      const row = rows?.find(candidate => equal(candidate, ref.row));
      if (!row) return fail('The selected edge changed. Select it again.');
      if (graph) {
        if (['is_a', '()'].includes(row.relation_type)) {
          row.properties = { ...row.properties, relationType: relation };
          if (Object.hasOwn(row.properties, 'label')) row.properties.label = relation;
        } else {
          row.relation_type = relation;
          if (row.properties && Object.hasOwn(row.properties, 'relationType')) row.properties.relationType = relation;
          if (row.properties && Object.hasOwn(row.properties, 'label')) row.properties.label = relation;
        }
      } else if (['tag_parents', 'tag_entries'].includes(ref.bucket)) {
        row.relationType = relation;
        if (Object.hasOwn(row, 'label')) row.label = relation;
      } else row.rel_type = relation;
      if (!graph && row.properties) {
        if (Object.hasOwn(row.properties, 'relationType')) row.properties.relationType = relation;
        if (Object.hasOwn(row.properties, 'label')) row.properties.label = relation;
      }
      const patch = createScopedPatch(before, next);
      if (patch.length && !plugin.db.applyGraphHistoryPatch(patch)) return fail('Could not save the selected edge relation.');
      const view = renderer.editorView;
      if (typeof view?._refreshGraph === 'function') view._refreshGraph();
      else if (typeof view?.refresh === 'function') view.refresh();
      else renderer.initData();
      const updated = renderer.edges.find(candidate => graph
        ? String(candidate.id) === String(edge.id)
        : String(candidate.source?.id) === String(edge.source?.id)
          && String(candidate.target?.id) === String(edge.target?.id) && candidate.relationType === relation);
      if (updated) renderer._selectEdge(updated);
      else { renderer.selectedEdge = null; view?.clearInspector?.(); }
      plugin.refreshSidebarViews?.();
      return { ok: true };
    });
  } catch (error) {
    console.error('Could not change selected edge relation:', error);
    return fail('Could not save the selected edge relation.');
  }
}

module.exports = { changeSelectedEdgeRelation };
