const { Notice } = require("obsidian");
const { randomUUID } = require("crypto");
const { GraphPage } = require("./GraphPage.js");
const { GraphRenderEngine } = require("../render/GraphRenderEngine.js");
const { FullGraphAdapter } = require("../render/FullGraphAdapter.js");
const { GraphEditingSession } = require("../../domain/services/graph/graph-editing-session.js");
const { finalizeDetachedGraphNodes, finalizeGraphNodeRemoval, removeGraphWidgetNode, removeGraphSubtree } = require("../../domain/services/graph/graph-node-removal-service.js");
const { createFullGraphNode, createFullGraphNodeAndEdge, positionFullGraphNode, reverseFullGraphEdge, updateFullGraphEdge } = require("../../domain/full-graph-mutations.js");
const { hierarchyRelationLabels, PARENTOF_RELATION, parentOfGraph, matchParentOfRoots, parentOfComponent } = require("../../domain/services/parentof-graph.js");
const { TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE } = require("../../domain/constants.js");
const { GRAPH_SURFACE_HIERARCHY_SUPERSET } = require("../../components/graph-surface-ids.js");

class HierarchySupersetPage extends GraphPage {
  constructor(leaf, plugin) {
    super(leaf, plugin);
    this.fixedRelationType = PARENTOF_RELATION;
    this.nameQuery = ""; this.presetQuery = "";
    this.submittedQuery = { name: "", preset: "" };
    this.rootIds = new Set();
    this.preferences = { hiddenNodeLabels: [], useNodeImages: false, imageProperty: "", additionalRelationTypes: [] };
    this.createLabelType = "Tag";
    this._searchGeneration = 0;
    this.searchFields = {};
    this._mountNameSearch = el => this.mountSearchField(el, "name");
    this._mountPresetSearch = el => this.mountSearchField(el, "preset");
    this.setupSession();
  }
  getViewType() { return TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE; }
  getDisplayText() { return "Hierarchy / Superset Editor"; }
  setupSession() {
    this.session = new GraphEditingSession({
      adapter: new FullGraphAdapter(this.plugin, this),
      getRenderer: () => this.renderer,
      getContextRootIds: () => this.rootIds,
      clearInspector: () => this.clearInspector(),
      onGraphChanged: () => { this.refresh(); this.plugin.refreshSidebarViews?.(); this.plugin.refreshFullGraphPages?.(); },
      finalizeNode: record => finalizeGraphNodeRemoval(this.plugin, record),
      finalizeNodes: records => finalizeDetachedGraphNodes(this.plugin, records),
      contextId: `superset:${this._searchGeneration}`
    });
    if (this.renderer) this.renderer.adapter = this.session.adapter;
  }
  sourceGraph() {
    return parentOfGraph(this.plugin.db?.data || {}, this.readGraphState(), this.preferences.imageProperty, this.relationTypes());
  }
  buildFullGraphData() {
    const source = this.sourceGraph();
    const connected = parentOfComponent(source, this.rootIds, this.relationTypes());
    this.session.reconcileConnectedNodes(connected.nodes.map(node => node.id));
    // Detached branches stay editable until another submitted search or close.
    const retained = this.session.getDetachedComponents();
    const graph = parentOfComponent(source, [...this.rootIds, ...retained.keys()], this.relationTypes());
    const hidden = new Set(this.preferences.hiddenNodeLabels);
    graph.nodes = graph.nodes.filter(node => node.labels.some(label => !hidden.has(label)));
    const visible = new Set(graph.nodes.map(node => node.id));
    graph.edges = graph.edges.filter(edge => visible.has(edge.source.id) && visible.has(edge.target.id));
    const previous = new Map((this.renderer?.nodes || []).map(node => [node.id, node]));
    for (const node of graph.nodes) {
      const old = previous.get(node.id), saved = retained.get(node.id)?.position || this._restoredPositions?.get(node.id);
      if (old) Object.assign(node, { x: old.x, y: old.y, vx: old.vx, vy: old.vy, pinned: old.pinned, _isNew: false });
      else if (saved) Object.assign(node, saved, { vx: 0, vy: 0, _isNew: false });
      const pending = this.renderer?._pendingPinPositions?.get(node.id);
      if (pending) Object.assign(node, pending, { pinned: true });
    }
    return graph;
  }
  submitQuery() {
    const generation = this._searchGeneration + 1;
    if (this.session.changeContext(`superset:${generation}`) === false) {
      new Notice("Could not finalize disconnected nodes. The current search remains open.");
      return false;
    }
    this._searchGeneration = generation;
    this.submittedQuery = { name: this.nameQuery.trim(), preset: this.presetQuery.trim() };
    this.rootIds = new Set(matchParentOfRoots(this.sourceGraph(), this.submittedQuery.name, this.submittedQuery.preset));
    this.clearInspector();
    this.renderer?.clearSelection();
    if (this.renderer) this.renderer.snapAllNext = true;
    this.refresh();
    if (this.renderer) {
      this.renderer.config.highlightNodeIds = new Set();
      this.renderer.centerView({ nodeIds: this.rootIds });
      this.renderer.render();
    }
    this.app.workspace.requestSaveLayout?.();
    return true;
  }
  fitAll() {
    if (!this.renderer?.nodes.length) return;
    this.renderer.centerView({ fit: true });
    this.renderer.render();
    this.app.workspace.requestSaveLayout?.();
  }
  mountGraph(el) {
    this.renderer = new GraphRenderEngine(el, this.plugin, this, {
      fullGraph: true, graphMode: "all", surfaceId: GRAPH_SURFACE_HIERARCHY_SUPERSET, staticLayout: true,
      fixedRelationType: PARENTOF_RELATION, allowEntryConnections: true, useTagPresetPicker: true, showEntryLabels: true,
      useNodeImages: this.preferences.useNodeImages, adapter: this.session.adapter,
      ...(this._restoredTransform ? { transform: this._restoredTransform } : {})
    });
    this.renderer.init();
    this.renderUi();
    return () => { this.renderer?.destroy(); this.renderer = null; };
  }
  mountAppearance(el) {
    const { mountGraphAppearanceMenu } = require("../../components/GraphAppearanceMenu.js");
    return mountGraphAppearanceMenu(el, this.plugin, {
      surfaceId: GRAPH_SURFACE_HIERARCHY_SUPERSET,
      nodeLabels: () => this.nodeLabels(),
      hiddenNodeLabels: () => this.preferences.hiddenNodeLabels,
      onToggleNodeLabel: label => void this.toggleNodeLabel(label),
      colorRelations: () => this.relationTypes(),
      renderExtraSections: panel => {
        const relationsLabel = panel.createEl("label", { text: "Additional hierarchy relations" });
        panel.createDiv({ text: "Display these comma-separated relation labels and their connected nodes alongside parentof.", cls: "setting-item-description" });
        const relations = relationsLabel.createEl("input", { attr: { type: "text", "aria-label": "Additional hierarchy relations", placeholder: "contains, hasInstance" } });
        relations.value = this.relationTypes().filter(type => type !== PARENTOF_RELATION).join(", ");
        relations.addEventListener("change", () => this.setHierarchyRelations(relations.value));
        const row = panel.createEl("label", { cls: "tagstudio-graph-filter-item" });
        const images = row.createEl("input", { attr: { type: "checkbox" } });
        images.checked = this.preferences.useNodeImages;
        row.appendText(" Show node images");
        images.addEventListener("change", () => this.setNodeImages(images.checked, this.preferences.imageProperty));
        const field = panel.createEl("input", { attr: { type: "text", placeholder: "Image property", "aria-label": "Image property" } });
        field.value = this.preferences.imageProperty;
        field.addEventListener("change", () => this.setNodeImages(this.preferences.useNodeImages, field.value));
      }
    });
  }
  visibleNodeLabels() { return this.nodeLabels().filter(label => !this.preferences.hiddenNodeLabels.includes(label)); }
  async setFullGraphCreateLabelType(label) { this.createLabelType = String(label || "Tag"); this.renderUi(); this.app.workspace.requestSaveLayout?.(); return true; }
  relationTypes() { return hierarchyRelationLabels(this.preferences.additionalRelationTypes); }
  setHierarchyRelations(value) {
    this.preferences.additionalRelationTypes = hierarchyRelationLabels(value).filter(type => type !== PARENTOF_RELATION);
    this.refresh();
    this.app.workspace.requestSaveLayout?.();
  }
  async setFullGraphEdgeType() { return false; }
  async toggleNodeLabel(label) {
    const hidden = new Set(this.preferences.hiddenNodeLabels); hidden.has(label) ? hidden.delete(label) : hidden.add(label);
    this.preferences.hiddenNodeLabels = [...hidden]; this.refresh(); this.app.workspace.requestSaveLayout?.();
  }
  async setNodeImages(enabled, property) {
    this.preferences.useNodeImages = enabled === true; this.preferences.imageProperty = String(property || "");
    if (this.renderer) this.renderer.config.useNodeImages = enabled === true;
    this.refresh(); this.app.workspace.requestSaveLayout?.();
  }
  async openFullGraphContextMenu() {
    const picked = await this.renderer?._chooseGraphPalette(this.nodeLabels(), {
      placeholder: "Choose node label", allowCreate: true,
      instructions: [{ command: "Enter", purpose: "Choose label" }, { command: "Shift+Enter", purpose: "Create label" }]
    });
    const label = String(picked?.value || "").trim();
    if (label) { if (!this.nodeLabels().includes(label)) await this.addFullGraphLabel(label); else await this.setFullGraphCreateLabelType(label); }
  }
  refresh() {
    super.refresh();
    if (this.selectedNode && !this.renderer?.nodes.some(node => node.id === this.selectedNode.id)
      || this.selectedEdge && !this.renderer?.edges.some(edge => edge.id === this.selectedEdge.id)) this.clearInspector();
    if (this._reactHost) this.renderUi();
  }
  mountSearchField(el, field) {
    const { mountCodeMirrorSearchInput } = require("../../ui/search/CodeMirrorSearchInput.js");
    const { supersetSearchCompletions } = require("../../ui/search/superset-search-completions.js");
    const { prepareFuzzySearch } = require("obsidian");
    const controller = mountCodeMirrorSearchInput(el, {
      app: this.plugin.app, value: this[`${field}Query`], autoFocus: false,
      ariaLabel: field === "name" ? "Search node name" : "Search preset property",
      placeholder: field === "name" ? "Exact name" : "Exact preset",
      quickCompletionDigits: true,
      onChange: value => { this[`${field}Query`] = value; this.app.workspace.requestSaveLayout?.(); },
      onSubmit: () => this.submitQuery(),
      onFieldSwitch: () => this.searchFields[field === "name" ? "preset" : "name"]?.focus(),
      completionSource: context => {
        const text = context.state.doc.toString();
        if (!text.trim() && !context.explicit) return null;
        const options = supersetSearchCompletions(this.sourceGraph(), field, text, prepareFuzzySearch);
        return options.length ? { from: 0, to: context.state.doc.length, filter: false, options } : null;
      }
    });
    this.searchFields[field] = controller;
    if (field === "name") controller.focus();
    return () => {
      controller.destroy();
      if (this.searchFields[field] === controller) delete this.searchFields[field];
    };
  }
  syncSearchFields() {
    for (const field of ["name", "preset"]) this.searchFields[field]?.setValue(this[`${field}Query`]);
  }
  saveNodeProperties(id, properties) {
    const node = this.selectedNode;
    if (node?.entityType !== "tag") return super.saveNodeProperties(id, properties);
    const { tagPreset } = require("../../domain/services/preset-tag-duplicate-service.js");
    const preset = tagPreset({ properties });
    const saved = this.plugin.updateTagDefinitionById(node.rawId, { properties, preset });
    if (!saved) { new Notice("Could not save node properties."); return false; }
    node.properties = properties;
    node.preset = preset;
    this.refresh();
    this.plugin.refreshSidebarViews?.();
    this.plugin.refreshFullGraphPages?.();
    return true;
  }
  async copyGraphAsText() {
    if (!this.renderer?.nodes.length) return false;
    const { formatGraphPlaintext } = require("../../domain/services/graph/graph-plaintext.js");
    const text = formatGraphPlaintext(this.renderer.nodes, this.renderer.edges);
    try {
      await navigator.clipboard.writeText(text);
      new Notice("Copied current graph as text.");
      return true;
    } catch (_) {
      new Notice("Could not copy the graph to the clipboard.");
      return false;
    }
  }
  renderUi() {
    if (!this._reactHost) return;
    const React = require("react");
    const { GraphPageUI } = require("../../components/GraphPageUI.tsx");
    const toolbar = React.createElement(React.Fragment, null,
      React.createElement("div", { className: "tagstudio-superset-search" }, React.createElement("span", null, "Name"),
        React.createElement(require("../../components/ItemViewReactHost.tsx").ImperativeHost, { mount: this._mountNameSearch, className: "tagstudio-superset-search-editor" })),
      React.createElement("div", { className: "tagstudio-superset-search" }, React.createElement("span", null, "Preset"),
        React.createElement(require("../../components/ItemViewReactHost.tsx").ImperativeHost, { mount: this._mountPresetSearch, className: "tagstudio-superset-search-editor" })),
      React.createElement("button", { className: "mod-cta", onClick: () => this.submitQuery() }, "Search"),
      React.createElement("button", { type: "button", disabled: !this.renderer?.nodes.length,
        onClick: () => this.fitAll(), title: "Fit all displayed nodes in view" }, "Fit all"),
      React.createElement("button", { type: "button", disabled: !this.renderer?.nodes.length,
        onClick: () => void this.copyGraphAsText(), title: "Copy displayed nodes and directed relations as plaintext" }, "Copy as text"),
      React.createElement("button", { onClick: () => void this.openFullGraphContextMenu(), title: "Choose node creation label" }, `:${this.createLabelType}`),
      React.createElement("span", { className: "tagstudio-full-graph-active-types" }, "parentof"),
      React.createElement(require("../../components/ItemViewReactHost.tsx").ImperativeHost, { mount: this._mountAppearance, className: "tagstudio-appearance-mount" }),
      React.createElement("span", { className: "tagstudio-superset-search-hint" }, "Tab / Shift+Tab: switch fields · ↑/↓: suggestions · Enter: accept / search.")
    );
    const hasQuery = this.submittedQuery.name || this.submittedQuery.preset;
    this._reactHost.render(React.createElement(GraphPageUI, {
      toolbar, mountSearch: this._mountSearch, mountGraph: this._mountGraph, onWorkspaceMount: this._mountWorkspace,
      emptyMessage: this.renderer?.nodes.length ? "" : hasQuery ? "No matching nodes." : "Search by Name or Preset to open a hierarchy.",
      nodeLabels: [], edgeRelations: [], hiddenNodeLabels: [], hiddenEdgeRelations: [], imageProperties: [],
      useNodeImages: this.preferences.useNodeImages, imageProperty: this.preferences.imageProperty,
      onToggleNodeLabel: () => {}, onToggleEdgeRelation: () => {}, onNodeImagesChange: () => {}, onSubmitSearch: () => this.submitQuery()
    }));
  }
  createFullGraphEdge(source, target) {
    const relationType = PARENTOF_RELATION;
    if (!source || !target || source.id === target.id) return false;
    const existing = this.sourceGraph().edges.some(edge => edge.source.id === source.id && edge.target.id === target.id && String(edge.relationType).trim().toLocaleLowerCase() === relationType.toLocaleLowerCase());
    if (existing) return false;
    const state = this.graphState();
    state.edges.push({ id: randomUUID(), source_id: String(source.rawId || source.id), target_id: String(target.rawId || target.id), relation_type: relationType, properties: {} });
    if (!this.saveGraphState(state)) { new Notice("Could not save hierarchy connection."); return false; }
    this.refresh(); return true;
  }
  createFullGraphNode(label, name, position = null, options = {}) {
    const created = createFullGraphNode(this.plugin.db, label, name, options);
    if (!created) return null;
    const node = this.sourceGraph().nodes.find(node => node.id === created.nodeId);
    this.session.retainDetachedNode(created.nodeId, position, name, node);
    if (this.plugin.db._lastGraphEditChanged !== false) this.refresh();
    positionFullGraphNode(this.renderer, created.nodeId, position);
    return created.record;
  }
  createFullGraphNodeAndEdge(source, label, name, relationType, options = {}) {
    const created = createFullGraphNodeAndEdge(this.plugin.db, source, label, name, PARENTOF_RELATION, options);
    if (!created) return null;
    this.refresh();
    positionFullGraphNode(this.renderer, created.nodeId, options.position);
    return this.renderer?.nodes.find(node => node.id === created.nodeId) || { id: created.nodeId, rawId: created.record.id };
  }
  deleteEdge(reference) { return this.session.deleteEdge(reference); }
  removeEdge() { return this.selectedEdge ? this.deleteEdge(this.selectedEdge) : false; }
  deleteNode(id) {
    const node = this.renderer?.nodes.find(node => String(node.id) === String(id) || String(node.rawId) === String(id));
    if (!node) return false;
    if (node.entityType === "tag") {
      const result = removeGraphWidgetNode(this.plugin, this.session, node.id, { canFinalizeWithoutEdges: true });
      if (!result.ok) { new Notice("Could not remove this node completely."); this.refresh(); return false; }
      this.rootIds.delete(node.id); this.session.forgetDetachedNode(node.id);
    } else {
      const result = removeGraphSubtree(this.plugin, this.session, node);
      if (!result.ok) { new Notice("Could not remove this subtree completely."); return false; }
      this.rootIds.delete(node.id); this.session.forgetDetachedNode(node.id);
    }
    this.clearInspector(); this.refresh(); return true;
  }
  deleteFullGraphNode(id) { return this.deleteNode(id); }
  swapEdge() {
    const edge = this.selectedEdge;
    if (!edge) return false;
    if (edge.storageKind === "legacy") {
      const db = this.plugin.db;
      const ok = edge.edgeKind === "entry" ? db.swapEntryTagDirection(edge.source.entityType === "entry" ? edge.source.rawId : edge.target.rawId, edge.source.entityType === "tag" ? edge.source.rawId : edge.target.rawId)
        : db.swapTagParent(edge.source.rawId, edge.target.rawId);
      if (ok) { this.clearInspector(); this.refresh(); } return !!ok;
    }
    const state = this.graphState(), result = reverseFullGraphEdge(state, edge.id);
    if (!result.ok || !this.saveGraphState(state)) { new Notice("Could not reverse this connection."); return false; }
    this.clearInspector(); this.refresh(); return true;
  }
  saveEdgeRecord(parentId, childId, relationType, properties) {
    const edge = this.selectedEdge; if (!edge) return false;
    const savedRelation = edge.relationType;
    let saved;
    if (edge.storageKind === "legacy") {
      saved = edge.edgeKind === "entry" ? this.plugin.db.updateEntryTagRecord(edge.source.entityType === "entry" ? edge.source.rawId : edge.target.rawId, edge.source.entityType === "tag" ? edge.source.rawId : edge.target.rawId, { relationType: savedRelation, properties })
        : this.plugin.db.updateTagParentRecord(edge.source.rawId, edge.target.rawId, { relationType: savedRelation, properties });
    } else {
      const state = this.graphState();
      saved = updateFullGraphEdge(state, edge.id, savedRelation, properties).ok && this.saveGraphState(state);
    }
    if (saved) { edge.properties = properties; this.refresh(); } return !!saved;
  }
  saveEdgeField(parent, child, field) { return field === "relationType" ? false : super.saveEdgeField(parent, child, field); }
  saveEdgeProperties(parent, child, properties) { return this.saveEdgeRecord(parent, child, PARENTOF_RELATION, properties); }
  captureHistoryState() { return { roots: [...this.rootIds] }; }
  restoreHistoryState(state) { if (state?.roots) this.rootIds = new Set(state.roots); }
  getState() {
    return { name: this.nameQuery, preset: this.presetQuery, submittedQuery: this.submittedQuery, roots: [...this.rootIds],
      preferences: this.preferences, createLabelType: this.createLabelType,
      transform: this.renderer?.transform, positions: (this.renderer?.nodes || []).map(node => [node.id, { x: node.x, y: node.y, pinned: node.pinned }]) };
  }
  async setState(state = {}, result) {
    this.nameQuery = String(state.name || ""); this.presetQuery = String(state.preset || "");
    this.syncSearchFields();
    this.submittedQuery = state.submittedQuery || { name: "", preset: "" };
    this.preferences = { ...this.preferences, ...state.preferences };
    this.preferences.additionalRelationTypes = hierarchyRelationLabels(this.preferences.additionalRelationTypes).filter(type => type !== PARENTOF_RELATION);
    this.createLabelType = String(state.createLabelType || "Tag");
    this.rootIds = Array.isArray(state.roots) ? new Set(state.roots)
      : new Set(matchParentOfRoots(this.sourceGraph(), this.submittedQuery.name, this.submittedQuery.preset));
    this._restoredTransform = state.transform; this._restoredPositions = new Map(state.positions || []);
    this.refresh();
    if (this.renderer && state.transform) Object.assign(this.renderer.transform, state.transform);
    await super.setState(state, result);
  }
  renderFromPluginState() {
    this.refresh();
  }
}
module.exports = { HierarchySupersetPage };
