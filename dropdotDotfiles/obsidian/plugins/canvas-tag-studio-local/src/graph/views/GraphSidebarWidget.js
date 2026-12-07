const { sidebarGraphRefreshState, sameSidebarGraphRefreshState } = require("../../domain/sidebar-graph-refresh-state.js");
const { isFocusedConfiguredRelations } = require("../../domain/focused-relation-filter.js");
const { bindConfiguredRelationVariant, updateConfiguredRelationVariant } = require("../../components/ConfiguredRelationVariant.js");
const { getGlobalRelations } = require("../../domain/services/global-relation-rename-service.js");
const import_obsidian = require("obsidian");
const { renameNamedNodeFromEditor, refreshRenamedNodes, saveEntryFromEditor } = require("../../ui/named-node-rename.js");
const { GraphRenderEngine, tagStudioSameEntryId } = require("../render/GraphRenderEngine.js");
const { LiveGraphAdapter } = require("../render/LiveGraphAdapter.js");
const { temporaryRoot, graphRootId, canvasSidebarRootChanged, sameCanvasRootCard,
  remapCanvasRootScene, keepCanvasRootInView } = require("./canvas-sidebar-root.js");
const { GraphEditingSession } = require("../../domain/services/graph/graph-editing-session.js");
const {
  finalizeGraphNodeRemoval,
  removeGraphWidgetNode,
  finalizeDetachedGraphNodes,
  collectEntryConnectedTagIds,
  scheduleGraphNodeRemovalRefresh
} = require("../../domain/services/graph/graph-node-removal-service.js");
const { mountGraphAppearanceMenu } = require("../../components/GraphAppearanceMenu.js");
const { GRAPH_SURFACE_HIERARCHY_WIDGET } = require("../../components/graph-surface-ids.js");
const { entryAvatarSignature } = require("../../domain/utils/entry-avatar.js");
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
// ENTRY HIERARCHY WIDGET — Bloom-style is_a tree scoped to one entry's tags.
// Replaces the old dual-axis (rel + is_a backbone) sidebar widget: no typed
// relationship edges, no axis swap — just the is_a neighborhood of the
// entry's applied tags, rendered with the shared hierarchy layout.
// ═══════════════════════════════════════════════════════════════════════════
class GraphSidebarWidget {
  constructor(plugin, panelView) {
    this.plugin = plugin;
    this.panelView = panelView;
    this.renderer = null;
    this.rootEl = null;
    this.graphWrap = null;
    this.inspectorEl = null;
    this._entryId = null;
    this._canvasPath = "";
    this._nodeId = "";
    this._inspectorState = null;
    this.session = new GraphEditingSession({
      adapter: new LiveGraphAdapter(this.plugin, this),
      getRenderer: () => this.renderer,
      onGraphChanged: () => {
        this._refreshGraph();
        if (this.plugin && typeof this.plugin.refreshSidebarViews === "function") {
          this.plugin.refreshSidebarViews();
        }
      },
      clearInspector: () => this.clearInspector(),
      finalizeNode: (record) => finalizeGraphNodeRemoval(this.plugin, record),
      finalizeNodes: (records) => {
        const result = finalizeDetachedGraphNodes(this.plugin, records, { contextId: this._entryId });
        scheduleGraphNodeRemovalRefresh(this.plugin, result);
        return result;
      },
      contextId: this._entryId
    });
  }

  mount(sectionEl, entryId, canvasPath, nodeId, options = {}) {
    const contextId = entryId ?? options.temporaryCanvasRoot?.id;
    if (this._entryId != null && !tagStudioSameEntryId(this._entryId, entryId)) {
      this.session.changeContext(contextId);
    } else {
      this.session.contextId = contextId;
    }
    this._entryId = entryId;
    this._canvasPath = canvasPath || "";
    this._nodeId = nodeId || "";
    this.session.restoreDetachedNodes(options.detachedNodes || []);
    const entryRecord = this.plugin && this.plugin.db && this.plugin.db.data
      ? (this.plugin.db.data.entries || []).find((entry) => tagStudioSameEntryId(entry && entry.id, entryId))
      : null;
    const entryNodeType = String(entryRecord && entryRecord.node_type || "").toLowerCase();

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
      headerRow.createEl("h5", { text: "Hierarchy", attr: { style: "margin: 0;" } });
    } else if (!hasWidgetHeader) {
      headerRow.style.justifyContent = "flex-end";
    }

    const modeSwitcher = headerRow.createDiv({
      cls: "tagstudio-hierarchy-mode-toggle",
      attr: { role: "group", "aria-label": "Relation view", style: "display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;" }
    });
    if (hasWidgetHeader) modeSwitcher.style.marginLeft = "auto";
    const entryBtn = modeSwitcher.createEl("button", {
      text: "Entry",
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
      surfaceId: GRAPH_SURFACE_HIERARCHY_WIDGET,
      tagGraphSettings: true,
      nodeLabels: () => this.nodeLabels(),
      edgeRelations: () => this.edgeRelations(),
      hiddenNodeLabels: () => this._contentFilters().hiddenNodeLabels,
      hiddenEdgeRelations: () => this._contentFilters().hiddenEdgeRelations,
      onToggleNodeLabel: (label) => void this._toggleContentFilter("node", label),
      focusedRelationLabels: () => this.plugin.getTagGraphIsARelationLabels?.() || [],
      unrestrictedRelations: () => this._contentFilters().unrestrictedRelations,
      onToggleFocusedRelation: (relation) => void this._toggleContentFilter("focused", relation),
      onToggleEdgeRelation: (relation) => void this._toggleContentFilter("edge", relation)
    });
    const updateModeButtons = () => {
      const showingConfigured = this.plugin.sidebarTagGraphMode === "is_a";
      configuredBtn.classList.toggle("mod-cta", showingConfigured);
      otherBtn.classList.toggle("mod-cta", !showingConfigured);
      entryBtn.classList.toggle("mod-cta", showingConfigured && this.plugin.sidebarTagGraphShowEntryNode === true);
      configuredBtn.setAttribute("aria-pressed", String(showingConfigured));
      otherBtn.setAttribute("aria-pressed", String(!showingConfigured));
      entryBtn.setAttribute("aria-pressed", String(this.plugin.sidebarTagGraphShowEntryNode === true));
      entryBtn.style.display = showingConfigured && !isFocusedConfiguredRelations(this.plugin, GRAPH_SURFACE_HIERARCHY_WIDGET) ? "" : "none";
      updateConfiguredRelationVariant(configuredBtn, this._contentFilters());
      otherBtn.title = showingConfigured ? "Show all relation labels not in the configured view." : "Currently showing relation labels not in the configured view.";
      entryBtn.title = this.plugin.sidebarTagGraphShowEntryNode === true
        ? "Hide the Entry node from this view."
        : "Show the Entry node in this view.";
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
      graphMode: this.plugin.sidebarTagGraphMode,
      showEntryNode: this.plugin.sidebarTagGraphShowEntryNode === true,
      preserveStandaloneAppliedTags: ["group", "text", "file"].includes(entryNodeType),
      repelForce: 0,
      centerForce: 0.8,
      restoredPositions: options.restoredPositions || null,
      transform: options.transform || null,
      surfaceId: GRAPH_SURFACE_HIERARCHY_WIDGET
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

  destroy({ preserveDetached = false } = {}) {
    this._lastRefreshState = null;
    if (!preserveDetached) this._reconcileDetachedNodes();
    if (this.session) {
      this.session.dispose({ finalize: !preserveDetached });
    }
    if (typeof this._appearanceCleanup === "function") {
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

  deleteEdge(edgeReference) {
    return this.session.deleteEdge(edgeReference);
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

  _db() {
    return this.plugin && this.plugin.db && this.plugin.db.enabled ? this.plugin.db : null;
  }

  _contentFilters() {
    const all = this.plugin && this.plugin.graphSurfaceContentFilters || {};
    const saved = all[GRAPH_SURFACE_HIERARCHY_WIDGET] || {};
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
      [GRAPH_SURFACE_HIERARCHY_WIDGET]: { ...this._contentFilters(), focusedConfiguredRelations: enabled }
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
    all[GRAPH_SURFACE_HIERARCHY_WIDGET] = Object.assign({}, filters, { [key]: Array.from(next) });
    this.plugin.graphSurfaceContentFilters = all;
    await this.plugin.saveSettings();
    this._refreshGraph();
  }

  nodeLabels() {
    const state = this._db() && typeof this._db().getFullGraphState === "function" && this._db().getFullGraphState();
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

  saveNodeField(tagId, field, value) {
    const db = this._db();
    if (!db) return false;
    if (field === "name") {
      const result = renameNamedNodeFromEditor(this.plugin, { entityType: "tag", rawId: String(tagId).replace(/^tag:/, "") }, value);
      if (!result.ok) return false;
      refreshRenamedNodes(this.plugin);
    } else if (field === "label") {
      db.updateTagLabel(tagId, value);
    }
    this._refreshGraph();
    return true;
  }

  saveNodeProperties(tagId, properties) {
    const db = this._db(); if (!db) return;
    db.updateTagProperties(tagId, properties);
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




  deleteNode(tagId) {
    if (!this.plugin || !this.session) return false;
    const cleanTagId = String(tagId == null ? "" : tagId).replace(/^(entry|tag|graph):/, "");
    if (!cleanTagId) return false;
    const isDetached = this.session.isDetached(cleanTagId);
    const isStandalone = typeof this.plugin.getTagGraphStandaloneNodesForEntry === "function"
      && this.plugin.getTagGraphStandaloneNodesForEntry(this._entryId).some((record) => String(record.id) === cleanTagId);
    const isVisibleTag = !!(this.renderer && (this.renderer.nodes || []).some((node) =>
      node && !node._isEntry && String(node.id).replace(/^(entry|tag|graph):/, "") === cleanTagId
    ));
    const operation = removeGraphWidgetNode(this.plugin, this.session, cleanTagId, {
      canFinalizeWithoutEdges: isDetached || isStandalone || isVisibleTag,
      // The Entry toggle can hide membership while leaving the tag visible.
      removeHiddenEdges: () => {
        const data = this.plugin.db && this.plugin.db.data;
        const isApplied = !!(data && (
          (data.tag_entries || []).some((row) =>
            tagStudioSameEntryId(row && row.entry_id, this._entryId) && String(row && row.tag_id) === cleanTagId
          ) || (data.full_graph && data.full_graph.edges || []).some((row) =>
            row && row.relation_type === "()"
              && tagStudioSameEntryId(row.source_id, this._entryId)
              && String(row.target_id) === cleanTagId
          )
        ));
        if (!isApplied) return { attempted: 0, removed: 0 };
        const removed = !!(this.session.adapter && this.session.adapter.deleteEdgeRecord({
          parent_id: this._entryId,
          child_id: cleanTagId,
          edgeKind: "tagged",
          entry_id: this._entryId
        }));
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

    if (typeof this.plugin.removeTagGraphStandaloneNode === "function") {
      this.plugin.removeTagGraphStandaloneNode(cleanTagId, this._entryId);
    }
    this.session.forgetDetachedNode(cleanTagId);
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

  _graphRefreshState() {
    return sidebarGraphRefreshState(this,
      tagStudioGetEntryTagDefs(this.plugin, this._entryId),
      this._collectEntryHighlightIds(),
      tagStudioEntryAvatarSignature(this.plugin, this._entryId));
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

function tagStudioDestroyHierarchyWidgetOnView(view, options = {}) {
  if (!view) return;
  if (view._hierarchyWidgetHost) {
    view._hierarchyWidgetHost.destroy(options);
    view._hierarchyWidgetHost = null;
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
    contextId: renderer.editorView && renderer.editorView._entryId,
    rootId: graphRootId(renderer),
    canvasCard: renderer.config.canvasCard,
    temporaryCanvasRoot: !!renderer.config.temporaryCanvasRoot,
    keepCanvasRootInView: !!(renderer.config.temporaryCanvasRoot || renderer.config.keepCanvasRootInView),
    canvasPath: renderer.editorView && renderer.editorView._canvasPath || "",
    nodeId: renderer.editorView && renderer.editorView._nodeId || "",
    positions,
    interactionState: require("../../domain/services/graph/graph-interaction-state.js").captureGraphInteractionState(renderer),
    transform: renderer.transform ? Object.assign({}, renderer.transform) : null,
    detachedNodes: renderer.editorView && renderer.editorView.session
      ? renderer.editorView.session.getDetachedNodes()
      : []
  };
}

function tagStudioRenderHierarchyGraphWidget(view, sectionEl, entryId, canvasPath, nodeId, options = {}) {
  if (!view || !sectionEl || (entryId == null && !options.canvasCard)) {
    if (sectionEl) {
      sectionEl.createDiv({ text: "No entry context for hierarchy graph.", cls: "tagstudio-empty" });
    }
    return;
  }
  let stash = view._hierarchyStash || null;
  if (stash && !(options.canvasCard ? sameCanvasRootCard(stash, options.canvasCard) : tagStudioSameEntryId(stash.contextId, entryId))) {
    const finalized = finalizeDetachedGraphNodes(view.plugin, stash.detachedNodes || [], { contextId: stash.contextId });
    scheduleGraphNodeRemovalRefresh(view.plugin, finalized);
    stash = null;
  }
  const prev = view._hierarchyWidgetHost;
  if (!stash && prev?.renderer) {
    const previousScene = tagStudioStashHierarchyScene(prev.renderer);
    if (options.canvasCard ? sameCanvasRootCard(previousScene, options.canvasCard) : tagStudioSameEntryId(prev._entryId, entryId)) {
      stash = previousScene;
    }
  }
  view._hierarchyStash = null; // Consume it
  const temporaryCanvasRoot = temporaryRoot(options.canvasCard, entryId, stash);
  stash = remapCanvasRootScene(stash, entryId ?? temporaryCanvasRoot?.id, false);
  tagStudioDestroyHierarchyWidgetOnView(view, { preserveDetached: !!stash });
  const host = new GraphSidebarWidget(view.plugin, view);
  host.mount(sectionEl, entryId, canvasPath, nodeId, Object.assign({}, options, {
    temporaryCanvasRoot,
    canvasRootTransition: !!(stash && options.canvasCard && stash.temporaryCanvasRoot !== !!temporaryCanvasRoot),
    keepCanvasRootInView: !!options.canvasCard && !temporaryCanvasRoot && keepCanvasRootInView(stash, false),
    restoredPositions: stash ? stash.positions : (options.restoredPositions || null),
    transform: stash ? stash.transform : (options.transform || null),
    interactionState: stash ? stash.interactionState : (options.interactionState || null),
    detachedNodes: stash ? stash.detachedNodes : (options.detachedNodes || [])
  }));
  view._hierarchyWidgetHost = host;
}

const TagStudioHierarchyWidgetHost = GraphSidebarWidget;

module.exports = {
  GraphSidebarWidget,
  TagStudioHierarchyWidgetHost,
  tagStudioGetEntryTagDefs,
  tagStudioDestroyHierarchyWidgetOnView,
  tagStudioStashHierarchyScene,
  tagStudioRenderHierarchyGraphWidget
};
