// Compare inexpensive graph inputs without constructing the graph itself.
const sortedSet = values => [...new Set(Array.from(values || [], String))].sort();

function sidebarGraphRefreshState(widget, localTags, highlightIds, avatarSignature) {
  const plugin = widget.plugin;
  const filters = widget._contentFilters();
  return {
    renderer: widget.renderer,
    db: plugin.db,
    data: plugin.db?.data,
    signature: JSON.stringify([
      widget._entryId, widget._focusedSelectedCardId ?? widget._entryId,
      widget._canvasPath, widget._nodeId,
      plugin.sidebarTagGraphMode, plugin.sidebarTagGraphShowEntryNode === true,
      filters.focusedConfiguredRelations,
      sortedSet(filters.unrestrictedRelations), sortedSet(filters.hiddenNodeLabels),
      sortedSet(filters.hiddenEdgeRelations),
      sortedSet(plugin.getTagGraphIsARelationLabels?.()),
      localTags.map(tag => [String(tag.id), tag.name]).sort((a, b) => a[0].localeCompare(b[0])),
      sortedSet(highlightIds), avatarSignature, plugin.fullGraphImageProperty || "",
      widget.panelView?._sidebarDataRevision || 0
    ])
  };
}

function sameSidebarGraphRefreshState(previous, next) {
  return !!previous && previous.renderer === next.renderer && previous.db === next.db
    && previous.data === next.data && previous.signature === next.signature;
}

module.exports = { sidebarGraphRefreshState, sameSidebarGraphRefreshState };
