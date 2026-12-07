/** Storage adapter for the HouseGraph's full_graph records. */
const {
  tagStudioGraphEndpoint,
  tagStudioHasEntryTag,
  tagStudioHasTagParent
} = require("./LiveGraphAdapter.js");

class FullGraphAdapter {
  constructor(plugin, editorView) {
    this.plugin = plugin;
    this.editorView = editorView;
  }


  initData(renderer) { renderer.buildGraphData(); }

  createEdgeWithLabel(renderer, source, target, relationType) {
    return this.editorView.createFullGraphEdge(source, target, renderer.config.fixedRelationType || relationType);
  }

  deleteEdgeRecord(edgeReference) {
    const db = this.plugin && this.plugin.db;
    if (!db) return false;
    if (edgeReference && typeof edgeReference === "object"
      && (edgeReference.storageKind === "legacy" || edgeReference.storageKind === "native")) {
      const source = tagStudioGraphEndpoint(edgeReference.source != null ? edgeReference.source : edgeReference.parent_id);
      const target = tagStudioGraphEndpoint(edgeReference.target != null ? edgeReference.target : edgeReference.child_id);
      if (!source.id || !target.id) return false;

      const knownEntries = new Set((db.data && db.data.entries || []).map((entry) => String(entry && entry.id)));
      const explicitEntry = tagStudioGraphEndpoint(edgeReference.entry_id);
      const sourceIsEntry = source.type === "entry" || knownEntries.has(source.id)
        || (explicitEntry.id != null && source.id === explicitEntry.id);
      const targetIsEntry = target.type === "entry" || knownEntries.has(target.id)
        || (explicitEntry.id != null && target.id === explicitEntry.id);
      if (sourceIsEntry || targetIsEntry || edgeReference.edgeKind === "entry" || edgeReference.edgeKind === "tagged") {
        if (sourceIsEntry === targetIsEntry) return false;
        const entry = sourceIsEntry ? source : target;
        const tag = sourceIsEntry ? target : source;
        if (tag.type === "entry" || typeof db.removeTagFromEntry !== "function"
          || !tagStudioHasEntryTag(db.data, entry.id, tag.id)) return false;
        db.removeTagFromEntry(entry.id, tag.id);
        return !tagStudioHasEntryTag(db.data, entry.id, tag.id);
      }

      if (typeof db.removeTagParent !== "function" || !tagStudioHasTagParent(db.data, source.id, target.id)) return false;
      db.removeTagParent(source.id, target.id);
      return !tagStudioHasTagParent(db.data, source.id, target.id);
    }

    const edgeId = edgeReference && typeof edgeReference === "object"
      ? edgeReference.id
      : edgeReference;
    if (edgeId == null || typeof db.setFullGraphState !== "function") return false;
    const state = this.editorView && typeof this.editorView._graphState === "function"
      ? this.editorView._graphState()
      : this.editorView && typeof this.editorView.graphState === "function" ? this.editorView.graphState() : null;
    if (!state || !Array.isArray(state.edges)) return false;
    const before = state.edges.length;
    state.edges = state.edges.filter((edge) => String(edge.id) !== String(edgeId));
    if (state.edges.length === before) return false;
    return !!db.setFullGraphState(state);
  }
}

module.exports = { FullGraphAdapter };
