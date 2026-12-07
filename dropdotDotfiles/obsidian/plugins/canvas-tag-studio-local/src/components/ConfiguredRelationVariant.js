// Both sidebars share the relation mode, but remember their variant separately.
function bindConfiguredRelationVariant(button, widget, updateButtons, refreshGraph) {
  button.addEventListener("contextmenu", event => {
    event.preventDefault();
    widget.plugin.sidebarTagGraphMode = "is_a";
    void widget._setFocusedConfiguredRelations(!widget._contentFilters().focusedConfiguredRelations);
    updateButtons();
    refreshGraph();
  });
}

function updateConfiguredRelationVariant(button, filters) {
  button.textContent = filters.focusedConfiguredRelations
    ? "Configured relations · Focused" : "Configured relations";
  button.title = "Show configured relations. Right-click to toggle the focused-entry filter.";
}

module.exports = { bindConfiguredRelationVariant, updateConfiguredRelationVariant };
