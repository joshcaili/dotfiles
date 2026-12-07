const { sidebarGraphRefreshState, sameSidebarGraphRefreshState } = require("../../domain/sidebar-graph-refresh-state.js");
const { focusedRelationPredicate, focusedRelationKey, isFocusedConfiguredRelations, withoutEntryNodes } = require("../../domain/focused-relation-filter.js");
const { bindConfiguredRelationVariant, updateConfiguredRelationVariant } = require("../../components/ConfiguredRelationVariant.js");
const { getGlobalRelations } = require("../../domain/services/global-relation-rename-service.js");
const import_obsidian = require("obsidian");
const { renameNamedNodeFromEditor, refreshRenamedNodes, saveEntryFromEditor } = require("../../ui/named-node-rename.js");
const { GraphRenderEngine, tagStudioSameEntryId } = require("../render/GraphRenderEngine.js");
const { FullGraphAdapter } = require("../render/FullGraphAdapter.js");
const { temporaryRoot, graphRootId, canvasSidebarRootChanged, sameCanvasRootCard,
  remapCanvasRootScene, keepCanvasRootInView, materializeGraphRoot } = require("./canvas-sidebar-root.js");
const { GraphEditingSession } = require("../../domain/services/graph/graph-editing-session.js");
const {
  finalizeGraphNodeRemoval,
  removeGraphWidgetNode,
  removeGraphSubtree,
  finalizeDetachedGraphNodes,
  collectEntryConnectedTagIds,
  scheduleGraphNodeRemovalRefresh
} = require("../../domain/services/graph/graph-node-removal-service.js");
const { mountGraphAppearanceMenu } = require("../../components/GraphAppearanceMenu.js");
const { GRAPH_SURFACE_HOUSE_WIDGET } = require("../../components/graph-surface-ids.js");
const { buildSharedFullGraphData } = require("../../domain/full-graph-data.js");
const { buildHouseGraphLayoutData, resolveHouseGraphEntryName } = require("../../domain/house-graph-data.js");
const { relationModePredicate, filterRetainedRelationNodes } = require("../../domain/relation-mode.js");
const { cloneFullGraphState, createFullGraphNode: createSharedFullGraphNode, createFullGraphNodeAndEdge: createSharedFullGraphNodeAndEdge, positionFullGraphNode, reverseFullGraphEdge } = require("../../domain/full-graph-mutations.js");
const { entryAvatarSignature } = require("../../domain/utils/entry-avatar.js");
const { createHouseEntryWithAvatar, cleanupGeneratedHouseEntries } = require("../../domain/services/house/house-entry-avatar-service.js");
const {
  collectHierarchyEntryTagIds,
  getHierarchyEntryTagDefinitions
} = require("../../domain/services/hierarchy-entry-tags.js");

function tagStudioGetEntryTagDefs(plugin, entryId) {
  return getHierarchyEntryTagDefinitions(plugin, entryId);
}

function tagStudioEntryAvatarSignature(plugin, entryId) {
  const entries = plugin && plugin.db && plugin.db.data && plugin.db.data.entries || [];
  const entry = entries.find((item) => tagStudioSameEntryId(item && item.id, entryId));
  return entryAvatarSignature(entry);
}

// ═══════════════════════════════════════════════════════════════════════════
// HOUSE GRAPH WIDGET — Bloom-style tree scoped to one entry's tags.
// ═══════════════════════════════════════════════════════════════════════════
class HouseGraphSidebarWidget {
  constructor(plugin, panelView) {
    this.plugin = plugin;
    this.panelView = panelView;
    this.renderer = null;
    this.rootEl = null;
    this.graphWrap = null;
    this.inspectorEl = null;
    this._appearanceCleanup = null;
    this._focusedSelectedCardId = null;
    this._entryId = null;
    this._canvasPath = "";
    this._nodeId = "";
    this._inspectorState = null;
    this._generatedHouseEntries = new Map();
    this._explicitHouseEntryNodes = new Set();
    this.session = new GraphEditingSession({
      adapter: new FullGraphAdapter(this.plugin, this),
      getRenderer: () => this.renderer,
      onGraphChanged: () => {
        this._refreshGraph();
        if (this.plugin && typeof this.plugin.refreshSidebarViews === "function") this.plugin.refreshSidebarViews();
      },
      clearInspector: () => this.clearInspector(),
      finalizeNode: (record) => finalizeGraphNodeRemoval(this.plugin, record),
      finalizeNodes: (records) => {
        const result = finalizeDetachedGraphNodes(this.plugin, records, { contextId: this._entryId });
        scheduleGraphNodeRemovalRefresh(this.plugin, result);
        return result;
      },
      contextId: this._focusedSelectedCardId || this._entryId
    });
  }

  mount(sectionEl, entryId, canvasPath, nodeId, options = {}) {
    const cardId = options.focusedSelectedCardId != null ? options.focusedSelectedCardId : entryId;
    const contextId = cardId ?? options.temporaryCanvasRoot?.id;
    if (this._focusedSelectedCardId != null && !tagStudioSameEntryId(this._focusedSelectedCardId, cardId)) this.session.changeContext(contextId);
    else this.session.contextId = contextId;
    this._focusedSelectedCardId = cardId;
    this._entryId = cardId;
    this._canvasPath = canvasPath || "";
    this._nodeId = nodeId || "";
    this._generatedHouseEntries = new Map(options.generatedHouseEntries || []);
    this._explicitHouseEntryNodes = new Set(options.explicitHouseNodes || []);
    this.session.restoreDetachedNodes(options.detachedNodes || []);

    const root = sectionEl.createDiv({ cls: "tagstudio-hierarchy-widget-root" });
    this.rootEl = root;
    const hasWidgetHeader = !!options.widgetHeader;
    const headerRow = hasWidgetHeader
      ? options.widgetHeader
      : root.createDiv({ cls: "tagstudio-inline-row" });
    if (hasWidgetHeader) {
      headerRow.classList.add("tagstudio-widget-header--hierarchy");
    } else {
      headerRow.style.justifyContent = "space-between";
      headerRow.style.flexWrap = "wrap";
      headerRow.style.marginBottom = "8px";
    }
    if (options.showTitle !== false && !hasWidgetHeader) {
      headerRow.createEl("h5", { text: "House", attr: { style: "margin: 0;" } });
    } else if (!hasWidgetHeader) {
      headerRow.style.justifyContent = "flex-end";
    }

    const modeSwitcher = headerRow.createDiv({
      cls: "tagstudio-hierarchy-mode-toggle",
      attr: { role: "group", "aria-label": "Relation view", style: "display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;" }
    });
    if (hasWidgetHeader) modeSwitcher.style.marginLeft = "auto";
    const entryBtn = modeSwitcher.createEl("button", {
      text: "Gallery entry",
      attr: { type: "button" }
    });
    const configuredBtn = modeSwitcher.createEl("button", {
      text: "Configured relations",
      attr: { type: "button" }
    });
    const otherBtn = modeSwitcher.createEl("button", {
      text: "Other relations",
      attr: { type: "button" }
    });
    const appearanceHost = modeSwitcher.createDiv({ cls: "tagstudio-appearance-menu-host" });
    this._appearanceCleanup = mountGraphAppearanceMenu(appearanceHost, this.plugin, {
      surfaceId: GRAPH_SURFACE_HOUSE_WIDGET,
      tagGraphSettings: true,
      nodeLabels: () => this.nodeLabels(),
      edgeRelations: () => this.edgeRelations(),
      hiddenNodeLabels: () => this._contentFilters().hiddenNodeLabels,
      hiddenEdgeRelations: () => this._contentFilters().hiddenEdgeRelations,
      onToggleNodeLabel: (label) => void this._toggleContentFilter("node", label),
      focusedRelationLabels: () => this.plugin.getTagGraphIsARelationLabels?.() || [],
      unrestrictedRelations: () => this._contentFilters().unrestrictedRelations,
      onToggleFocusedRelation: (relation) => void this._toggleContentFilter("focused", relation),
      onToggleEdgeRelation: (relation) => void this._toggleContentFilter("edge", relation),
      imageProperties: () => (this.plugin.db && typeof this.plugin.db.collectAllEntryPropertyKeys === "function" ? this.plugin.db.collectAllEntryPropertyKeys() : []),
      useNodeImages: () => this.plugin.fullGraphUseNodeImages === true,
      imageProperty: () => this.plugin.fullGraphImageProperty || "",
      onNodeImagesChange: (enabled, property) => {
        this.plugin.fullGraphUseNodeImages = enabled === true;
        this.plugin.fullGraphImageProperty = String(property || "");
        this.plugin.saveSettings();
        if (this.renderer) {
          this.renderer.config.useNodeImages = this.plugin.fullGraphUseNodeImages;
        }
        this._refreshGraph();
      }
    });
    const updateModeButtons = () => {
      const showingConfigured = this.plugin.sidebarTagGraphMode === "is_a";
      configuredBtn.classList.toggle("mod-cta", showingConfigured);
      otherBtn.classList.toggle("mod-cta", !showingConfigured);
      entryBtn.classList.toggle("mod-cta", showingConfigured && this.plugin.sidebarTagGraphShowEntryNode === true);
      configuredBtn.setAttribute("aria-pressed", String(showingConfigured));
      otherBtn.setAttribute("aria-pressed", String(!showingConfigured));
      entryBtn.setAttribute("aria-pressed", String(this.plugin.sidebarTagGraphShowEntryNode === true));
      entryBtn.style.display = showingConfigured && !isFocusedConfiguredRelations(this.plugin, GRAPH_SURFACE_HOUSE_WIDGET) ? "" : "none";
      updateConfiguredRelationVariant(configuredBtn, this._contentFilters());
      otherBtn.title = showingConfigured ? "Show all relation labels not in the configured view." : "Currently showing relation labels not in the configured view.";
      entryBtn.title = this.plugin.sidebarTagGraphShowEntryNode === true
        ? "Hide the gallery entry from this view."
        : "Show the gallery entry in this view.";
    };
    const refreshGraph = () => this._refreshGraph({ resize: true });
    const setGraphMode = (nextMode) => {
      if (this.plugin.sidebarTagGraphMode === nextMode) return;
      if (this.renderer) this.renderer.config.keepCanvasRootInView = false;
      this.plugin.sidebarTagGraphMode = nextMode;
      this.plugin.saveSettings();
      updateModeButtons();
      refreshGraph();
    };
    bindConfiguredRelationVariant(configuredBtn, this, updateModeButtons, refreshGraph);
    configuredBtn.addEventListener("click", () => setGraphMode("is_a"));
    otherBtn.addEventListener("click", () => setGraphMode("other_relations"));
    entryBtn.addEventListener("click", () => {
      if (this.renderer) this.renderer.config.keepCanvasRootInView = false;
      this.plugin.sidebarTagGraphShowEntryNode = this.plugin.sidebarTagGraphShowEntryNode !== true;
      this.plugin.saveSettings();
      updateModeButtons();
      refreshGraph();
    });
    updateModeButtons();

    this.graphWrap = root.createDiv({ cls: "tagstudio-hierarchy-widget-canvas" });

    this._lastRefreshState = null;
    this.renderer = new GraphRenderEngine(this.graphWrap, this.plugin, this, {
      localTags: tagStudioGetEntryTagDefs(this.plugin, this._entryId),
      highlightNodeIds: this._collectEntryHighlightIds(),
      entryId: this._entryId,
      canvasCard: options.canvasCard,
      temporaryCanvasRoot: options.temporaryCanvasRoot,
      keepCanvasRootInView: options.keepCanvasRootInView,
      canvasRootTransition: options.canvasRootTransition,
      canvasPath: this._canvasPath,
      nodeId: this._nodeId,
      fullGraph: true,
      graphMode: this.plugin.sidebarTagGraphMode,
      showEntryNode: this.plugin.sidebarTagGraphShowEntryNode === true,
      repelForce: 0,
      centerForce: 0.8,
      surfaceId: GRAPH_SURFACE_HOUSE_WIDGET,
      restoredPositions: options.restoredPositions || null,
      transform: options.transform || null,
      houseCameraManuallyMoved: options.houseCameraManuallyMoved === true
    });
    this.renderer.init();
    require("../../domain/services/graph/graph-interaction-state.js").restoreGraphInteractionState(this.renderer, options.interactionState, { inspector: true });
    this._lastRefreshState = this._graphRefreshState();
    if (typeof this.renderer.resizeCanvas === "function") {
      requestAnimationFrame(() => {
        if (this.renderer && typeof this.renderer.resizeCanvas === "function") {
          this.renderer.resizeCanvas();
        }
      });
    }

    if (this.plugin) this.plugin.hierarchyWidgetEditorView = this;
  }

  destroy({ cleanupGenerated = true, preserveDetached = false } = {}) {
    this._lastRefreshState = null;
    if (cleanupGenerated) void this._cleanupGeneratedHouseEntries();
    if (!preserveDetached) this._reconcileDetachedNodes();
    if (this.session) this.session.dispose({ finalize: !preserveDetached });
    if (this._appearanceCleanup) {
      this._appearanceCleanup();
      this._appearanceCleanup = null;
    }
    if (this.renderer) {
      this.renderer.destroy();
      this.renderer = null;
    }
    if (this.plugin && this.plugin.hierarchyWidgetEditorView === this) {
      this.plugin.hierarchyWidgetEditorView = null;
    }
    this.inspectorEl = null;
    this.graphWrap = null;
    this.rootEl = null;
    this._inspectorState = null;
  }

  async _cleanupGeneratedHouseEntries() {
    const db = this._db();
    if (!db || !this._generatedHouseEntries.size) return;
    const result = await cleanupGeneratedHouseEntries({ app: this.plugin && this.plugin.app, db, generatedEntries: this._generatedHouseEntries });
    this._generatedHouseEntries.clear();
    if (result.deletedEntryIds.length && this.plugin) {
      if (typeof this.plugin.refreshSidebarViews === "function") this.plugin.refreshSidebarViews();
      if (typeof this.plugin.refreshFullGraphPages === "function") this.plugin.refreshFullGraphPages();
    }
  }

  _collectEntryHighlightIds() {
    const db = this.plugin && this.plugin.db && this.plugin.db.data;
    return collectHierarchyEntryTagIds(db, this._entryId);
  }

  _showInspector(state) {
    this._inspectorState = state;
    if (this.panelView && typeof this.panelView.setHierarchyWidgetInspector === "function") {
      this.panelView.setHierarchyWidgetInspector(state, this);
      return;
    }
  }

  setNodeInspector(tagDef) {
    this._showInspector({ type: "node", tagDef, editorView: this });
  }

  setFullGraphNodeInspector(node) {
    if (!node) return this.clearInspector();
    if (node.entityType === "entry") {
      const entry = (this.plugin.db && this.plugin.db.data && this.plugin.db.data.entries || []).find((item) => String(item.id) === String(node.rawId));
      this._showInspector({ type: "entry", entry: Object.assign({ entryId: node.rawId, name: node.name, properties: {} }, entry || {}), editorView: this });
      return;
    }
    this._showInspector({ type: "node", tagDef: { id: node.rawId || node.id, name: node.name, label: node.structuralLabel || "Tag", properties: Object.assign({}, node.properties || {}) }, editorView: this });
  }

  setEntryInspector(entry) {
    this._showInspector({ type: "entry", entry, editorView: this });
  }

  setEdgeInspector(parentId, childId, edgeRecord, sourceName, targetName) {
    this._showInspector({
      type: "edge",
      parentId,
      childId,
      edgeRecord,
      sourceName,
      targetName,
      editorView: this
    });
  }

  clearInspector() {
    this._showInspector(null);
  }

  // Compatibility entry point for inspector callers; deletion is owned by the
  // shared editing session rather than by this view.
  deleteEdge(edgeReference) {
    return this.session ? this.session.deleteEdge(edgeReference) : false;
  }

  _db() {
    return this.plugin && this.plugin.db && this.plugin.db.enabled ? this.plugin.db : null;
  }

  _graphState() {
    const db = this._db();
    if (!db || typeof db.getFullGraphState !== "function") return null;
    // LadybugDB exposes a frozen read projection. Mutations must always be
    // applied to an isolated snapshot and committed through setFullGraphState.
    return cloneFullGraphState(db);
  }

  _readGraphState() {
    const db = this._db();
    return db && typeof db.getFullGraphState === "function" ? db.getFullGraphState() : null;
  }

  _readMigratedGraphState() {
    const state = this._readGraphState();
    return state?.migrated_legacy_edges || /\.canvas$/i.test(this._canvasPath || "") ? state : this.migrateLegacyEdges();
  }

  _contentFilters() {
    const all = this.plugin && this.plugin.graphSurfaceContentFilters || {};
    const saved = all[GRAPH_SURFACE_HOUSE_WIDGET] || {};
    return {
      ...saved,
      focusedConfiguredRelations: saved.focusedConfiguredRelations === true,
      unrestrictedRelations: Array.isArray(saved.unrestrictedRelations) ? saved.unrestrictedRelations.map(String) : [],
      hiddenNodeLabels: Array.isArray(saved.hiddenNodeLabels) ? saved.hiddenNodeLabels.map(String) : [],
      hiddenEdgeRelations: Array.isArray(saved.hiddenEdgeRelations) ? saved.hiddenEdgeRelations.map(String) : []
    };
  }

  async _setFocusedConfiguredRelations(enabled) {
    this.plugin.graphSurfaceContentFilters = {
      ...(this.plugin.graphSurfaceContentFilters || {}),
      [GRAPH_SURFACE_HOUSE_WIDGET]: { ...this._contentFilters(), focusedConfiguredRelations: enabled }
    };
    await this.plugin.saveSettings();
  }

  async _toggleContentFilter(kind, value) {
    const filters = this._contentFilters();
    const key = kind === "node" ? "hiddenNodeLabels" : kind === "focused" ? "unrestrictedRelations" : "hiddenEdgeRelations";
    if (kind === "focused") value = String(value).trim().toLowerCase() || "()";
    const next = new Set(kind === "focused" ? filters[key].map(value => String(value).trim().toLowerCase() || "()") : filters[key]);
    next.has(value) ? next.delete(value) : next.add(value);
    const all = Object.assign({}, this.plugin.graphSurfaceContentFilters || {});
    all[GRAPH_SURFACE_HOUSE_WIDGET] = Object.assign({}, filters, { [key]: Array.from(next) });
    this.plugin.graphSurfaceContentFilters = all;
    await this.plugin.saveSettings();
    this._refreshGraph();
  }

  _renderContentFilterControls(panel) {
    const filters = this._contentFilters();
    const addSection = (title, values, hidden, kind) => {
      panel.createEl("strong", { text: title });
      for (const value of values) {
        const row = panel.createEl("label", { cls: "tagstudio-graph-appearance-filter" });
        const input = row.createEl("input", { attr: { type: "checkbox" } });
        input.checked = hidden.has(value);
        row.appendText(` Hide ${value}`);
        input.addEventListener("change", () => void this._toggleContentFilter(kind, value));
      }
    };
    addSection("Hidden node labels", this.nodeLabels(), new Set(filters.hiddenNodeLabels), "node");
    addSection("Hidden edge relations", this.edgeRelations(), new Set(filters.hiddenEdgeRelations), "edge");
  }

  saveNodeField(tagId, field, value) {
    const db = this._db();
    if (!db) return false;
    const cleanId = String(tagId).startsWith("tag:") ? String(tagId).replace("tag:", "") : String(tagId);
    if (field === "name") {
      const rawId = cleanId.replace(/^graph:/, "");
      const entityType = (db.data.tags || []).some((tag) => String(tag.id) === rawId) ? "tag" : "graph";
      const result = renameNamedNodeFromEditor(this.plugin, { entityType, rawId }, value);
      if (!result.ok) return false;
      refreshRenamedNodes(this.plugin);
      this._refreshGraph();
      return true;
    } else if (field === "label") {
      if (typeof db.updateTagLabel === "function") db.updateTagLabel(cleanId, value);
    }
    const state = this._graphState();
    if (state && Array.isArray(state.nodes)) {
      const node = state.nodes.find((n) => String(n.id) === String(tagId) || String(n.id) === cleanId);
      if (node) {
        if (field === "label") node.label = value;
        db.setFullGraphState(state);
      }
    }
    this._refreshGraph();
  }

  saveNodeProperties(tagId, properties) {
    const db = this._db(); if (!db) return;
    const cleanId = String(tagId).startsWith("tag:") ? String(tagId).replace("tag:", "") : String(tagId);
    if (typeof db.updateTagProperties === "function") {
      db.updateTagProperties(cleanId, properties);
    }
    const state = this._graphState();
    if (state && Array.isArray(state.nodes)) {
      const node = state.nodes.find((n) => String(n.id) === String(tagId) || String(n.id) === cleanId);
      if (node) {
        node.properties = Object.assign({}, properties, { name: node.name || node.properties && node.properties.name || "" });
        db.setFullGraphState(state);
      }
    }
    this._refreshGraph();
  }

  saveEntryProperties(entryId, properties, name) {
    const db = this._db(); if (!db) return;
    if (typeof db.updateEntryById === "function") {
      if (!saveEntryFromEditor(this.plugin, entryId, properties, name)) return false;
      this._refreshGraph();
    } else if (typeof db.updateEntryProperties === "function") {
      db.updateEntryProperties(entryId, properties);
      this._refreshGraph();
    }
  }

  saveEdgeField(parentId, childId, field, value) {
    const db = this._db(); if (!db) return;
    const updates = {}; updates[field] = value;
    db.updateTagParentRecord(parentId, childId, updates);
    this._refreshGraph();
  }

  saveEdgeProperties(parentId, childId, properties) {
    const db = this._db(); if (!db) return;
    db.updateTagParentRecord(parentId, childId, { properties });
    this._refreshGraph();
  }

  saveEdgeRecord(parentId, childId, relationType, properties) {
    const db = this._db();
    if (!db) return false;
    const sourceId = String(parentId).replace(/^tag:/, "");
    const targetId = String(childId).replace(/^tag:/, "");
    let updated;
    try {
      updated = db.updateTagParentRecord(sourceId, targetId, { relationType, properties });
    } catch (error) {
      console.error("Canvas Tag Studio failed to save hierarchy edge:", error);
      new import_obsidian.Notice("Could not save this hierarchy edge. See console for details.");
      return false;
    }
    if (!updated) {
      new import_obsidian.Notice("Could not save this hierarchy edge. It may have been removed.");
      return false;
    }
    // A single DB transaction and a single graph refresh prevents the first
    // field save from replacing the inspector while its blur handler is still
    // persisting the other edge fields.
    this._refreshGraph();
    return true;
  }

  swapEdge() {
    const db = this._db();
    const edgeId = this._inspectorState && this._inspectorState.edgeRecord && this._inspectorState.edgeRecord.id;
    if (!db || edgeId == null) return false;
    const state = this._graphState();
    const result = reverseFullGraphEdge(state, edgeId);
    if (!result.ok) {
      if (result.reason === "duplicate") {
        new import_obsidian.Notice("Cannot swap — the reversed edge already exists.");
      }
      return false;
    }
    if (!db.setFullGraphState(state)) return false;
    this.clearInspector();
    this._refreshGraph();
    if (this.plugin && typeof this.plugin.refreshSidebarViews === "function") this.plugin.refreshSidebarViews();
    return true;
  }

  migrateLegacyEdges() {
    const db = this._db();
    if (!db || typeof db.getFullGraphState !== "function") return null;
    const state = this._graphState();
    if (!state) return null;
    if (state.migrated_legacy_edges) return state;

    const data = db.data || {};
    const edges = (state.edges || []).slice();
    const initialEdgeCount = edges.length;
    const exists = new Set(edges.map((edge) => `${edge.source_id}|${edge.target_id}|${edge.relation_type}`));
    const add = (sourceId, targetId, relationType, properties) => {
      const type = String(relationType || "").trim() || "()";
      const key = `${sourceId}|${targetId}|${type}`;
      if (exists.has(key)) return;
      exists.add(key);
      const id = typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `legacy:${edges.length}:${Date.now()}`;
      edges.push({ id, source_id: String(sourceId), target_id: String(targetId), relation_type: type, properties: properties || {} });
    };
    for (const edge of data.full_graph && data.full_graph.edges || []) {
      if (edge.relation_type === "is_a") add(edge.source_id, edge.target_id, edge.relation_type, edge.properties);
      else if (edge.relation_type === "()") add(edge.source_id, edge.target_id, edge.relation_type, edge.properties);
    }
    if (!state.migrated_legacy_edges || edges.length !== initialEdgeCount) {
      state.edges = edges;
      state.migrated_legacy_edges = true;

      db.setFullGraphState(state);
    }
    return state;
  }




  deleteNode(tagId) {
    if (!this.plugin || !this.session) return false;
    const cleanId = String(tagId == null ? "" : tagId).replace(/^(tag|entry|graph):/, "");
    if (!cleanId) return false;
    const explicitIds = [String(tagId), `tag:${cleanId}`, `entry:${cleanId}`, `graph:${cleanId}`];
    const isDetached = explicitIds.some((id) => this.session.isDetached(id));
    const isStandalone = explicitIds.some((id) => this._explicitHouseEntryNodes.has(id));
    const isVisibleTag = !!(this.renderer && (this.renderer.nodes || []).some((node) =>
      node && node.entityType === "tag" && String(node.rawId != null ? node.rawId : node.id).replace(/^tag:/, "") === cleanId
    ));
    const operation = removeGraphWidgetNode(this.plugin, this.session, `tag:${cleanId}`, {
      canFinalizeWithoutEdges: isDetached || isStandalone || isVisibleTag,
      // Gallery Entry can hide membership while the tag remains visible.
      removeHiddenEdges: () => {
        const data = this.plugin.db && this.plugin.db.data;
        const nativeMembership = data && (data.tag_entries || []).find((row) =>
          tagStudioSameEntryId(row && row.entry_id, this._entryId) && String(row && row.tag_id) === cleanId
        );
        const graphMembership = data && (data.full_graph && data.full_graph.edges || []).find((row) =>
          row && row.relation_type === "()"
            && tagStudioSameEntryId(row.source_id, this._entryId)
            && String(row.target_id) === cleanId
        );
        const edgeReference = nativeMembership
          ? {
            parent_id: `entry:${this._entryId}`,
            child_id: `tag:${cleanId}`,
            edgeKind: "entry",
            storageKind: "legacy",
            entry_id: this._entryId
          }
          : graphMembership
            ? Object.assign({}, graphMembership, {
              parent_id: `entry:${this._entryId}`,
              child_id: `tag:${cleanId}`,
              edgeKind: "entry",
              storageKind: "full_graph",
              entry_id: this._entryId
            })
            : null;
        if (!edgeReference) return { attempted: 0, removed: 0 };
        const removed = !!(this.session.adapter && this.session.adapter.deleteEdgeRecord(edgeReference));
        return { attempted: 1, removed: removed ? 1 : 0 };
      }
    });
    if (!operation.ok) {
      if (operation.reason === "definition_delete_failed") {
        new import_obsidian.Notice(operation.edgesRemoved > 0
          ? "The graph connections were removed, but the database node could not be deleted."
          : "The database node could not be deleted; its connections were left intact.");
      } else if (operation.edgesRemoved > 0) {
        new import_obsidian.Notice(`Removed ${operation.edgesRemoved} connection(s), but ${operation.edgesAttempted - operation.edgesRemoved} could not be detached.`);
      } else {
        new import_obsidian.Notice("Could not remove this node's connections. Nothing was deleted.");
      }
      if (operation.edgesRemoved > 0) this._refreshGraph();
      return false;
    }

    for (const id of explicitIds) {
      this._explicitHouseEntryNodes.delete(id);
      this.session.forgetDetachedNode(id);
    }
    this.clearInspector();
    this._refreshGraph();
    if (typeof this.plugin.refreshSidebarViews === "function") this.plugin.refreshSidebarViews();
    if (typeof this.plugin.refreshFullGraphPages === "function") this.plugin.refreshFullGraphPages();
    return true;
  }

  _reconcileDetachedNodes() {
    const data = this.plugin && this.plugin.db && this.plugin.db.data;
    if (this.session && data) {
      this.session.reconcileConnectedNodes(collectEntryConnectedTagIds(data, this._entryId));
    }
  }

  buildFullGraphData() {
    const db = this.plugin && this.plugin.db;
    const data = db && db.data;
    if (!data) return {nodes: [], edges: []};

    let fullGraphData = {nodes: [], edges: []};
    if (db && typeof db.getFullGraphState === "function") {
       const state = this._readMigratedGraphState();
       fullGraphData = buildSharedFullGraphData({
         data, state,
         imageProperty: this.plugin.fullGraphImageProperty || ""
       });
    }
    
    // Display stored names only. Filename defaults are assigned at creation;
    // clearing any Entry name must remove its label rather than show its path.
    // The stored Entry -> Entry edges remain the hierarchy.
    const canvasContext = this.plugin && typeof this.plugin.getActiveCanvasContext === "function"
      ? this.plugin.getActiveCanvasContext() : null;
    const entriesById = new Map((data.entries || []).map((entry) => [String(entry.id), entry]));
    for (const node of fullGraphData.nodes) {
      if (node.entityType !== "entry") continue;
      const entry = entriesById.get(String(node.rawId));
      const canvasNode = canvasContext && entry && canvasContext.file && canvasContext.file.path === entry.canvas_path
        ? canvasContext.nodeIndex && canvasContext.nodeIndex.get(String(entry.node_id)) : null;
      node.name = resolveHouseGraphEntryName(entry, canvasNode, node.name);
    }

    const configuredRelationLabels = this.plugin && typeof this.plugin.getTagGraphIsARelationLabels === "function"
      ? this.plugin.getTagGraphIsARelationLabels() : [];
    const membershipGraph = fullGraphData;
    const filters = this._contentFilters();
    const focusedVariant = isFocusedConfiguredRelations(this.plugin, GRAPH_SURFACE_HOUSE_WIDGET);
    const relevantEdge = focusedVariant ? focusedRelationPredicate({
      graph: fullGraphData,
      focusedNodeId: `entry:${this._focusedSelectedCardId || this._entryId}`,
      configuredRelationLabels, unrestrictedRelations: filters.unrestrictedRelations
    }) : () => true;
    const hiddenLabels = new Set(filters.hiddenNodeLabels);
    const hiddenRelations = new Set(filters.hiddenEdgeRelations.map(focusedRelationKey));
    const visibleNodes = fullGraphData.nodes.filter(node => node.labels.some(label => !hiddenLabels.has(label)));
    const visibleIds = new Set(visibleNodes.map(node => String(node.id)));
    fullGraphData = {
      nodes: visibleNodes,
      edges: fullGraphData.edges.filter(edge => relevantEdge(edge) &&
        !hiddenRelations.has(focusedRelationKey(edge.relationType)) &&
        visibleIds.has(String(edge.source.id)) && visibleIds.has(String(edge.target.id)))
    };
    const projection = buildHouseGraphLayoutData({
      graph: fullGraphData,
      membershipGraph: focusedVariant ? membershipGraph : null,
      focusedConfiguredRelations: focusedVariant,
      focusedSelectedCardId: this._focusedSelectedCardId || this._entryId,
      entryId: this._focusedSelectedCardId || this._entryId,
      graphMode: this.plugin && this.plugin.sidebarTagGraphMode,
      showGalleryEntry: this.plugin && this.plugin.sidebarTagGraphShowEntryNode === true,
      configuredRelationLabels
    });

    // The session owns temporary detached components. Keep their internal
    // edges so an edited branch remains available until it is reconnected.
    const connectedIds = new Set(projection.nodes.map((node) => String(node.id)));
    this.session.reconcileConnectedNodes(connectedIds);
    // Retain every editing-session orphan, matching the original graph-widget
    // lifecycle: refreshes/remounts keep it available until it is reconnected,
    // explicitly removed, or the editing context ends.
    const matchesRelation = relationModePredicate(configuredRelationLabels, this.plugin.sidebarTagGraphMode);
    const detached = filterRetainedRelationNodes(this.session.getDetachedComponents(), fullGraphData.edges, matchesRelation);
    const visibleNodeIds = new Set([...connectedIds, ...detached.keys()]);
    const nodes = fullGraphData.nodes.filter((node) => visibleNodeIds.has(String(node.id)));
    for (const node of nodes) {
      const retained = detached.get(String(node.id));
      if (!retained || !retained.position) continue;
      node.x = retained.position.x;
      node.y = retained.position.y;
      node.vx = 0;
      node.vy = 0;
      node.pinned = true;
      node._isNew = false;
    }
    const matchesMode = (edge) => matchesRelation(edge.relationType);
    const edges = fullGraphData.edges.filter((edge) => matchesMode(edge) &&
      visibleNodeIds.has(String(edge.source.id)) && visibleNodeIds.has(String(edge.target.id)) &&
      (projection.edges.includes(edge) || detached.has(String(edge.source.id)) || detached.has(String(edge.target.id)))
    );
    return focusedVariant ? withoutEntryNodes({ nodes, edges }) : { nodes, edges };
  }

  nodeLabels() {
    const state = this._db() && this._db().getFullGraphState();
    return Array.from(new Set([
      "Tag",
      "Entry",
      ...((state && state.labels) || []),
      ...((state && state.nodes) || []).flatMap((node) => node.labels || [])
    ])).sort((a, b) => a.localeCompare(b));
  }

  edgeRelations() {
    return getGlobalRelations(this._db()?.data || {}).map((group) => group.name);
  }

  visibleNodeLabels() {
    const hidden = new Set(this._contentFilters().hiddenNodeLabels);
    return this.nodeLabels().filter((label) => !hidden.has(label));
  }

  async setFullGraphCreateLabelType(label) {
    if (!this.visibleNodeLabels().includes(label)) return false;
    this.plugin.fullGraphCreateLabelType = label;
    await this.plugin.saveSettings();
    return true;
  }

  async createFullGraphNode(label, name, position = null, options = {}) {
    const db = this._db(); if (!db) return null;
    if (label === "Entry" && options.houseEntry && options.houseEntry.existingEntryId) {
      const entryId = String(options.houseEntry.existingEntryId);
      const record = (db.data.entries || []).find((entry) => String(entry && entry.id) === entryId);
      if (!record) return null;
      const nodeId = `entry:${entryId}`;
      this._explicitHouseEntryNodes.add(nodeId);
      this.session.retainDetachedNode(nodeId, position, record.name || name);
      this._refreshGraph();
      positionFullGraphNode(this.renderer, nodeId, position);
      return record;
    }
    if (label === "Entry" && options.houseEntry && Array.isArray(options.houseEntry.segments)) {
      return this._createHouseEntryPath(options.houseEntry, position);
    }
    if (label === "Entry" && db.runGraphEditBatch) return this._createHouseEntryPath({ segments: [name] }, position);
    let created;
    if (label === "Entry") {
      this.plugin._houseFilesystemWatcherMutationDepth = (this.plugin._houseFilesystemWatcherMutationDepth || 0) + 1;
      try {
        created = await createHouseEntryWithAvatar({ app: this.plugin.app, db, housePath: this.plugin.housePath, iconsPath: this.plugin.houseFilesystemVersion >= 2 ? this.plugin.iconsPath : null, name });
      } finally {
        this.plugin._houseFilesystemWatcherMutationDepth--;
      }
    } else {
      created = createSharedFullGraphNode(db, label, name, options);
    }
    if (!created) return null;
    if (created.generatedImagePath) this._generatedHouseEntries.set(String(created.record.id), created.generatedImagePath);
    this._explicitHouseEntryNodes.add(created.nodeId);
    this.session.retainDetachedNode(created.nodeId, position, created.name || name);
    this._refreshGraph();
    positionFullGraphNode(this.renderer, created.nodeId, position);
    return created.record;
  }

  async _createHouseEntryPath(pathSpec, position, connection = null) {
    const sourceDb = this._db();
    const { createGraphEditDraft, commitGraphEditDraft } = require("../../domain/services/graph/graph-edit-preparation.js");
    const db = sourceDb?.runGraphEditBatch ? createGraphEditDraft(sourceDb, true) : sourceDb;
    const segments = (pathSpec && pathSpec.segments || []).map((item) => String(item || "").trim()).filter(Boolean);
    if (!db || !segments.length) return null;
    const beforeState = cloneFullGraphState(db);
    if (!beforeState) return null;
    const generated = new Map();
    const canvasConnection = connection?.source?._temporaryCanvasRoot;
    let parentId = pathSpec && pathSpec.parentEntryId != null ? String(pathSpec.parentEntryId) : null;
    let last = null;
    // Keep queued icon imports behind the full draft commit, not just each
    // individual asset write: the Entry is invisible until the draft saves.
    this.plugin._houseFilesystemWatcherMutationDepth = (this.plugin._houseFilesystemWatcherMutationDepth || 0) + 1;
    try {
      for (const segment of segments) {
        const created = await createHouseEntryWithAvatar({ app: this.plugin.app, db, housePath: this.plugin.housePath, iconsPath: this.plugin.houseFilesystemVersion >= 2 ? this.plugin.iconsPath : null, name: segment });
        generated.set(String(created.record.id), created.generatedImagePath);
        if (parentId != null && !this._createHouseRelationEdge(parentId, created.record.id, "contains", db)) {
          throw new Error("Could not create House path relationship.");
        }
        parentId = String(created.record.id);
        last = created;
      }
      let sourceId;
      if (connection && last) {
        const source = connection.source?._temporaryCanvasRoot ? materializeGraphRoot(this.renderer, db.data, connection.source) : connection.source;
        sourceId = source ? String(source.rawId ?? source.id) : connection.sourceId;
        if (sourceId != null && !this._createHouseRelationEdge(sourceId, last.record.id, connection.relationType, db)) {
          throw new Error("Could not connect the new House path.");
        }
      }
      if (db !== sourceDb) {
        const history = require("../../domain/services/graph/graph-history-service.js");
        if (canvasConnection) {
          history.runGraphOperation(this.plugin, "Connect Canvas Entry to House path", () =>
            history.withCanvasConnectionHistory(this.plugin, sourceId, () => commitGraphEditDraft(sourceDb, db, true)));
        } else history.withoutGraphHistory(() => commitGraphEditDraft(sourceDb, db, true));
      }
    } catch (error) {
      db.setFullGraphState(beforeState);
      await cleanupGeneratedHouseEntries({ app: this.plugin.app, db, generatedEntries: generated });
      throw error;
    } finally {
      this.plugin._houseFilesystemWatcherMutationDepth--;
    }
    for (const [entryId, imagePath] of generated) {
      if (!canvasConnection) this._generatedHouseEntries.set(entryId, imagePath);
      this._explicitHouseEntryNodes.add(`entry:${entryId}`);
      this.session.retainDetachedNode(`entry:${entryId}`, position, last && last.record && last.record.name || "Entry");
    }
    this._refreshGraph();
    for (const entryId of generated.keys()) positionFullGraphNode(this.renderer, `entry:${entryId}`, position);
    return last && last.record;
  }

  _createHouseContainsEdge(parentId, childId) {
    return this._createHouseRelationEdge(parentId, childId, "contains");
  }

  _createHouseRelationEdge(parentId, childId, relationType, db = this._db()) {
    const state = cloneFullGraphState(db);
    if (!state) return false;
    const type = String(relationType || "()").trim() || "()";
    const hasEdge = (state.edges || []).some((edge) =>
      String(edge.source_id) === String(parentId) &&
      String(edge.target_id) === String(childId) &&
      String(edge.relation_type || "()").trim() === type
    );
    if (hasEdge) return true;
    const edgeId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `edge:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    state.edges.push({ id: edgeId, source_id: String(parentId), target_id: String(childId), relation_type: type, properties: {} });

    return !!db.setFullGraphState(state);
  }

  createFullGraphEdge(source, target, relationType) {
    relationType = String(relationType || "").trim() || "()";
    const db = this._db(); if (!db) return;
    if (source._temporaryCanvasRoot || target._temporaryCanvasRoot) {
      const saved = db.runGraphEditBatch("Connect Canvas Entry", staged => {
        const from = source._temporaryCanvasRoot ? materializeGraphRoot(this.renderer, staged.data, source) : source;
        const to = materializeGraphRoot(this.renderer, staged.data, target);
        return this._createHouseRelationEdge(String(from.rawId ?? from.id), String(to.rawId ?? to.id), relationType, staged);
      });
      if (saved) this._refreshGraph();
      return saved;
    }
    const state = this._graphState();
    if (!state) return false;
    const sourceId = String(source.rawId || source.id);
    const targetId = String(target.rawId || target.id);
    const edgeId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `edge:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    state.edges.push({ id: edgeId, source_id: sourceId, target_id: targetId, relation_type: relationType, properties: {} });

    if (!db.setFullGraphState(state)) return false;
    this._refreshGraph();
    return true;
  }

  async createFullGraphNodeAndEdge(source, label, name, relationType, options = {}) {
    if (label === "Entry" && options.houseEntry?.existingEntryId) {
      const db = this._db();
      const entryId = String(options.houseEntry.existingEntryId);
      const record = db?.data.entries.find(entry => String(entry.id) === entryId);
      if (!record) return null;
      const target = { rawId: entryId, id: `entry:${entryId}` };
      const connect = staged => {
        const from = source._temporaryCanvasRoot ? materializeGraphRoot(this.renderer, staged.data, source) : source;
        return this._createHouseRelationEdge(String(from.rawId || from.id), entryId, relationType, staged);
      };
      const saved = db.runGraphEditBatch ? db.runGraphEditBatch("Connect House entry", connect) : connect(db);
      if (!saved) return null;
      this._explicitHouseEntryNodes.add(target.id);
      this.session.retainDetachedNode(target.id, options.position, record.name || name);
      if (!db.runGraphEditBatch || db._lastGraphEditChanged) this._refreshGraph();
      positionFullGraphNode(this.renderer, target.id, options.position);
      return target;
    }
    if (label !== "Entry") {
      const created = createSharedFullGraphNodeAndEdge(this._db(), source, label, name, relationType, {
        ...options, resolveSource: data => materializeGraphRoot(this.renderer, data, source)
      });
      if (!created) return null;
      this._explicitHouseEntryNodes.add(created.nodeId);
      this.session.retainDetachedNode(created.nodeId, options.position, created.name);
      this._refreshGraph();
      positionFullGraphNode(this.renderer, created.nodeId, options.position);
      return { id: created.nodeId, rawId: created.record.id };
    }
    if (label === "Entry" && !options.houseEntry?.existingEntryId && this._db()?.runGraphEditBatch) {
      const created = await this._createHouseEntryPath(options.houseEntry?.segments ? options.houseEntry : { segments: [name] }, options.position || null,
        { source, relationType });
      return created ? { rawId: created.id, id: `entry:${created.id}` } : null;
    }
    const isHousePath = label === "Entry" && options.houseEntry && Array.isArray(options.houseEntry.segments);
    const created = isHousePath
      ? await this._createHouseEntryPath(options.houseEntry, options.position || null, {
        sourceId: String(source.rawId || source.id), relationType
      })
      : await this.createFullGraphNode(label, name, options.position || null, options);
    if (!created) return null;
    const nativeKey = (type, id) => `${type}:${id}`;
    const graphKey = (id) => `graph:${id}`;
    const targetId = label === "Tag" ? nativeKey("tag", created.id) : label === "Entry" ? nativeKey("entry", created.id) : graphKey(created.id);
    // Since we filtered to connected components, the new node is instantly added when the edge is created.
    // Wait, createFullGraphEdge just adds it to fullGraph, then calls refreshGraph.
    // We can simulate target for createFullGraphEdge:
    const target = { rawId: created.id, id: targetId };
    if (!isHousePath) this.createFullGraphEdge(source, target, relationType);
    return target; 
  }

  deleteFullGraphNode(nodeId) {
    const node = this.renderer && this.renderer.nodes && this.renderer.nodes.find((item) => String(item.id) === String(nodeId) || String(item.rawId) === String(nodeId));
    if (!node) return;
    const db = this._db();
    if (!db) return;
    if (node.entityType === "tag") {
      return this.deleteNode(node.id);
    }
    const result = removeGraphSubtree(this.plugin, this.session, node);
    if (!result.ok) { new import_obsidian.Notice("Could not remove this subtree completely."); return false; }
    this.clearInspector();
    this._refreshGraph();
    if (this.plugin && typeof this.plugin.refreshSidebarViews === "function") {
      this.plugin.refreshSidebarViews();
    }
    if (this.plugin && typeof this.plugin.refreshFullGraphPages === "function") {
      this.plugin.refreshFullGraphPages();
    }
  }

  _graphRefreshState() {
    return sidebarGraphRefreshState(this,
      tagStudioGetEntryTagDefs(this.plugin, this._entryId),
      this._collectEntryHighlightIds(),
      tagStudioEntryAvatarSignature(this.plugin, this._focusedSelectedCardId ?? this._entryId));
  }

  _refreshGraph({ resize = false } = {}) {
    // The panel remounts a changed root using the current scene and selection.
    if (this.renderer?._suspended || canvasSidebarRootChanged(this)) {
      this.plugin.refreshSidebarViews?.();
      return;
    }
    if (!this.renderer) return;
    // A failed rebuild must remain retryable, including a forced rebuild.
    this._lastRefreshState = null;
    this._reconcileDetachedNodes();
    this.renderer.config.localTags = tagStudioGetEntryTagDefs(this.plugin, this._entryId);
    this.renderer.config.highlightNodeIds = this._collectEntryHighlightIds();
    this.renderer.config.graphMode = this.plugin.sidebarTagGraphMode;
    this.renderer.config.showEntryNode = this.plugin.sidebarTagGraphShowEntryNode === true;
    this.renderer.initData();
    if (resize) this.renderer.resizeCanvas?.();
    if (typeof this.renderer.restartSim === "function") this.renderer.restartSim();
    else this.renderer.render();
    this._lastRefreshState = this._graphRefreshState();
  }

  refresh(force = false) {
    if (this.renderer?._suspended) {
      this.plugin.refreshSidebarViews?.(force);
      return;
    }
    if (!this.renderer) return;
    if (!force && sameSidebarGraphRefreshState(this._lastRefreshState, this._graphRefreshState())) return;
    this._refreshGraph();
  }
}

function tagStudioDestroyHouseHierarchyWidgetOnView(view, options = {}) {
  if (!view) return;
  if (view._houseHierarchyWidgetHost) {
    view._houseHierarchyWidgetHost.destroy(options);
    view._houseHierarchyWidgetHost = null;
  }
}

function tagStudioStashHierarchyScene(renderer) {
  if (!renderer) return null;
  const positions = new Map();
  const remember = (id, pos) => {
    if (id == null || !pos) return;
    const isPinned = pos.pinned !== undefined ? !!pos.pinned : true;
    const rec = { x: pos.x, y: pos.y, vx: pos.vx || 0, vy: pos.vy || 0, pinned: isPinned };
    positions.set(String(id), rec);
    const num = Number(id);
    if (Number.isFinite(num)) positions.set(num, rec);
  };
  for (const n of renderer.nodes || []) {
    if (!n) continue;
    remember(n.id, n);
  }
  if (renderer._pendingPinPositions) {
    for (const [id, pos] of renderer._pendingPinPositions.entries()) {
      remember(id, { x: pos.x, y: pos.y, vx: 0, vy: 0, pinned: true });
    }
  }
  return {
    contextId: renderer.editorView && (renderer.editorView._focusedSelectedCardId || renderer.editorView._entryId),
    rootId: graphRootId(renderer),
    canvasCard: renderer.config.canvasCard,
    temporaryCanvasRoot: !!renderer.config.temporaryCanvasRoot,
    keepCanvasRootInView: !!(renderer.config.temporaryCanvasRoot || renderer.config.keepCanvasRootInView),
    canvasPath: renderer.editorView && renderer.editorView._canvasPath || "",
    nodeId: renderer.editorView && renderer.editorView._nodeId || "",
    positions,
    interactionState: require("../../domain/services/graph/graph-interaction-state.js").captureGraphInteractionState(renderer),
    transform: renderer.transform ? Object.assign({}, renderer.transform) : null,
    houseCameraManuallyMoved: renderer.houseCameraManuallyMoved === true,
    detachedNodes: renderer.editorView && renderer.editorView.session
      ? renderer.editorView.session.getDetachedNodes()
      : [],
    generatedHouseEntries: renderer.editorView && renderer.editorView._generatedHouseEntries
      ? [...renderer.editorView._generatedHouseEntries.entries()]
      : [],
    explicitHouseNodes: renderer.editorView && renderer.editorView._explicitHouseEntryNodes
      ? [...renderer.editorView._explicitHouseEntryNodes]
      : []
  };
}

function tagStudioRenderHouseHierarchyGraphWidget(view, sectionEl, entryId, canvasPath, nodeId, options = {}) {
  if (!view || !sectionEl || (entryId == null && !options.canvasCard)) {
    if (sectionEl) {
      sectionEl.createDiv({ text: "No entry context for house graph.", cls: "tagstudio-empty" });
    }
    return;
  }
  let stash = view._houseHierarchyStash || null;
  const cardId = options.focusedSelectedCardId != null ? options.focusedSelectedCardId : entryId;
  if (stash && !(options.canvasCard ? sameCanvasRootCard(stash, options.canvasCard) : tagStudioSameEntryId(stash.contextId, cardId))) {
    const finalized = finalizeDetachedGraphNodes(view.plugin, stash.detachedNodes || [], { contextId: stash.contextId });
    scheduleGraphNodeRemovalRefresh(view.plugin, finalized);
    if (Array.isArray(stash.generatedHouseEntries) && stash.generatedHouseEntries.length) {
      void cleanupGeneratedHouseEntries({
        app: view.plugin && view.plugin.app,
        db: view.plugin && view.plugin.db,
        generatedEntries: new Map(stash.generatedHouseEntries)
      });
    }
    stash = null;
  }
  const prev = view._houseHierarchyWidgetHost;
  if (!stash && prev?.renderer) {
    const previousScene = tagStudioStashHierarchyScene(prev.renderer);
    if (options.canvasCard ? sameCanvasRootCard(previousScene, options.canvasCard)
      : tagStudioSameEntryId(prev._focusedSelectedCardId || prev._entryId, cardId)) {
      stash = previousScene;
    }
  }
  view._houseHierarchyStash = null; // Consume it
  const temporaryCanvasRoot = temporaryRoot(options.canvasCard, cardId, stash);
  stash = remapCanvasRootScene(stash, cardId ?? temporaryCanvasRoot?.id, true);
  tagStudioDestroyHouseHierarchyWidgetOnView(view, { cleanupGenerated: !stash, preserveDetached: !!stash });
  const host = new HouseGraphSidebarWidget(view.plugin, view);
  host.mount(sectionEl, entryId, canvasPath, nodeId, Object.assign({}, options, {
    temporaryCanvasRoot,
    canvasRootTransition: !!(stash && options.canvasCard && stash.temporaryCanvasRoot !== !!temporaryCanvasRoot),
    keepCanvasRootInView: !!options.canvasCard && !temporaryCanvasRoot && keepCanvasRootInView(stash, true),
    restoredPositions: stash ? stash.positions : (options.restoredPositions || null),
    transform: stash ? stash.transform : (options.transform || null),
    interactionState: stash ? stash.interactionState : (options.interactionState || null),
    houseCameraManuallyMoved: stash ? stash.houseCameraManuallyMoved : (options.houseCameraManuallyMoved === true),
    detachedNodes: stash ? stash.detachedNodes : (options.detachedNodes || []),
    generatedHouseEntries: stash ? stash.generatedHouseEntries : (options.generatedHouseEntries || []),
    explicitHouseNodes: stash ? stash.explicitHouseNodes : (options.explicitHouseNodes || [])
  }));
  view._houseHierarchyWidgetHost = host;
}

const TagStudioHouseHierarchyWidgetHost = HouseGraphSidebarWidget;

module.exports = {
  HouseGraphSidebarWidget,
  TagStudioHouseHierarchyWidgetHost,
  tagStudioGetEntryTagDefs,
  tagStudioDestroyHouseHierarchyWidgetOnView,
  tagStudioStashHierarchyScene,
  tagStudioRenderHouseHierarchyGraphWidget
};
