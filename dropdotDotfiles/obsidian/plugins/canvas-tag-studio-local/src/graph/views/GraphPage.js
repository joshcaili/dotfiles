const { CREATED_AT_KEY, preserveNodeCreatedAt } = require("../../domain/node-created-at.js");
const { getGlobalRelations } = require("../../domain/services/global-relation-rename-service.js");
const { isInstanceLink } = require("../../domain/services/instance-general-link-service.js");
const { renameNamedNodeFromEditor, refreshRenamedNodes, saveEntryFromEditor } = require("../../ui/named-node-rename.js");
const { ItemView, Notice } = require("obsidian");
const { GraphRenderEngine } = require("../render/GraphRenderEngine.js");
const { buildSharedFullGraphData } = require("../../domain/full-graph-data.js");
const { createFullGraphNode: createSharedFullGraphNode, createFullGraphNodeAndEdge: createSharedFullGraphNodeAndEdge, positionFullGraphNode } = require("../../domain/full-graph-mutations.js");
const { TAGSTUDIO_FULL_GRAPH_VIEW_TYPE } = require("../../domain/constants.js");
const { GRAPH_SURFACE_ALL_TAG } = require("../../components/graph-surface-ids.js");
const { mountCodeMirrorSearchInput } = require("../../ui/search/CodeMirrorSearchInput.js");
const { parseQueryGraphEntry, parseQueryGraphTag } = require("../../query-parser.js");
const { parseQueryLanguage, evaluateEntryQuery, isRawCypherQuery } = require("../../domain/services/query-language.js");
const nativeKey = (kind, id) => `${kind}:${id}`;
const graphKey = (id) => `graph:${id}`;
const clean = (value) => String(value == null ? "" : value).trim();

class GraphPage extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    const { GraphEditingSession } = require("../../domain/services/graph/graph-editing-session.js");
    const { finalizeDetachedGraphNodes } = require("../../domain/services/graph/graph-node-removal-service.js");
    this.session = new GraphEditingSession({
      getRenderer: () => this.renderer,
      finalizeNodes: (records) => finalizeDetachedGraphNodes(plugin, records)
    });
    this.renderer = null;
    this.search = null;
    this._reactHost = null;
    this.inspectorEl = null;
    this.inspectorPanelEl = null;
    this.selectedNode = null;
    this.selectedEdge = null;
    this._mountSearch = (el) => this.mountSearch(el);
    this._mountGraph = (el) => this.mountGraph(el);
    this._mountAppearance = (el) => this.mountAppearance(el);
    this._mountWorkspace = ({ bodyEl, inspectorPanelEl, inspectorEl, resizerEl }) => {
      this.inspectorPanelEl = inspectorPanelEl;
      this.inspectorEl = inspectorEl;
      const cleanupResize = this.makeInspectorPanelResizable(inspectorPanelEl, resizerEl, bodyEl);
      this.clearInspector();
      return () => {
        if (typeof cleanupResize === "function") cleanupResize();
        if (this.inspectorEl === inspectorEl) this.inspectorEl = null;
        if (this.inspectorPanelEl === inspectorPanelEl) this.inspectorPanelEl = null;
      };
    };
  }
  getViewType() { return TAGSTUDIO_FULL_GRAPH_VIEW_TYPE; }
  getDisplayText() { return "Full Graph"; }
  getIcon() { return "git-fork"; }
  readGraphState() {
    return this.plugin.db.getFullGraphState ? this.plugin.db.getFullGraphState() : { labels: ["Tag", "Entry"], nodes: [], edges: [], migrated_legacy_edges: false };
  }
  graphState() {
    // LadybugDB intentionally freezes its read projection. GraphPage state is
    // updated transactionally, so always work on an isolated mutable snapshot.
    return JSON.parse(JSON.stringify(this.readGraphState()));
  }
  readMigratedGraphState() {
    const state = this.readGraphState();
    return state.migrated_legacy_edges ? state : this.migrateLegacyEdges();
  }
  saveGraphState(state) { return this.plugin.db.setFullGraphState ? this.plugin.db.setFullGraphState(state) : false; }
  _isContainsEdge(edge) { return String(edge && edge.relation_type || "").trim().toLowerCase() === "contains"; }
  _cleanupOrphanedContains(state) {
    const data = this.plugin.db && this.plugin.db.data || {};
    const roots = new Set((data.entries || []).map((entry) => String(entry.id)));
    const adjacency = new Map();
    const containmentNodes = new Set();
    for (const edge of state.edges || []) {
      if (!this._isContainsEdge(edge)) continue;
      const source = String(edge.source_id), target = String(edge.target_id);
      containmentNodes.add(source); containmentNodes.add(target);
      if (!adjacency.has(source)) adjacency.set(source, []);
      adjacency.get(source).push(target);
    }
    const reachable = new Set(roots), pending = [...roots];
    while (pending.length) {
      const id = pending.shift();
      for (const target of adjacency.get(id) || []) {
        if (!reachable.has(target)) { reachable.add(target); pending.push(target); }
      }
    }
    const orphaned = new Set([...containmentNodes].filter((id) => !roots.has(id) && !reachable.has(id)));
    if (!orphaned.size) return { deletedIds: new Set(), orphaned };
    const protectedIds = new Set();
    for (const edge of state.edges || []) {
      if (this._isContainsEdge(edge) || isInstanceLink(edge)) continue;
      const source = String(edge.source_id), target = String(edge.target_id);
      if (orphaned.has(source) && !orphaned.has(target)) protectedIds.add(source);
      if (orphaned.has(target) && !orphaned.has(source)) protectedIds.add(target);
    }
    const deletedIds = new Set([...orphaned].filter((id) => !protectedIds.has(id)));
    // Detached containment edges are never useful once their source or target
    // is outside Entry reachability, even when a node is retained by another relation.
    state.edges = (state.edges || []).filter((edge) => {
      const source = String(edge.source_id), target = String(edge.target_id);
      if (this._isContainsEdge(edge) && (orphaned.has(source) || orphaned.has(target))) return false;
      return !deletedIds.has(source) && !deletedIds.has(target);
    });
    state.nodes = (state.nodes || []).filter((node) => !deletedIds.has(String(node.id)));
    return { deletedIds, orphaned };
  }
  _persistContainmentCleanup(state, cleanup) {
    if (this.plugin.db.runGraphEditBatch) return this.plugin.db.runGraphEditBatch("Remove orphaned contains nodes", staged => {
      if (!staged.setFullGraphState(state)) return false;
      const tagIds = new Set(staged.data.tags.map(tag => String(tag.id)));
      const entryIds = new Set(staged.data.entries.map(entry => String(entry.id)));
      for (const id of cleanup.deletedIds || []) {
        if (tagIds.has(id)) staged.deleteTagDefinitionById(id);
        else if (entryIds.has(id)) staged.deleteEntryById(id);
      }
      return true;
    });
    if (!this.saveGraphState(state)) return false;
    const data = this.plugin.db && this.plugin.db.data || {};
    const tagIds = new Set((data.tags || []).map((tag) => String(tag.id)));
    const entryIds = new Set((data.entries || []).map((entry) => String(entry.id)));
    for (const id of cleanup.deletedIds || []) {
      if (tagIds.has(id) && typeof this.plugin.deleteTagDefinitionById === "function") this.plugin.deleteTagDefinitionById(id);
      else if (entryIds.has(id) && this.plugin.db && typeof this.plugin.db.deleteEntryById === "function") this.plugin.db.deleteEntryById(id);
    }
    return true;
  }
  migrateLegacyEdges() {
    const state = this.graphState(); if (state.migrated_legacy_edges) return state;
    const data = this.plugin.db.data || {}, edges = state.edges.slice(), exists = new Set(edges.map((e) => `${e.source_id}|${e.target_id}|${e.relation_type}`));
    const newId = () => typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : (require("crypto").randomUUID ? require("crypto").randomUUID() : `legacy:${edges.length}:${Date.now()}`);
    const add = (source_id, target_id, relation_type, properties) => { const type = clean(relation_type) || "()"; const key = `${source_id}|${target_id}|${type}`; if (!exists.has(key)) { exists.add(key); edges.push({ id: newId(), source_id: String(source_id), target_id: String(target_id), relation_type: type, properties: properties || {} }); } };
    for (const edge of data.full_graph && data.full_graph.edges || []) {
      if (edge.relation_type === "is_a") add(edge.source_id, edge.target_id, edge.relation_type, edge.properties);
      else if (edge.relation_type === "()") add(edge.source_id, edge.target_id, edge.relation_type, edge.properties);
    }
    state.edges = edges; state.migrated_legacy_edges = true; this.saveGraphState(state); return state;
  }
  nodeLabels() { const state = this.readGraphState(); return Array.from(new Set(["Tag", "Entry", ...(state.labels || []), ...(state.nodes || []).flatMap((node) => node.labels || [])])).sort((a, b) => a.localeCompare(b)); }
  edgeRelations() { return getGlobalRelations(this.plugin.db?.data || {}).map((group) => group.name); }
  visibleNodeLabels() { const hidden = new Set(this.plugin.fullGraphHiddenNodeLabels || []); return this.nodeLabels().filter((label) => !hidden.has(label)); }
  imagePropertyKeys() {
    const keys = new Set();
    for (const node of this.buildFullGraphData().nodes) {
      for (const key of Object.keys(node.properties || {})) {
        if (!key.startsWith("__tagstudio_")) keys.add(key);
      }
    }
    return Array.from(keys).sort((a, b) => a.localeCompare(b));
  }
  async setFullGraphCreateLabelType(label) { if (!this.visibleNodeLabels().includes(label)) return false; this.plugin.fullGraphCreateLabelType = label; await this.plugin.saveSettings(); return true; }
  async setFullGraphEdgeType(type) { this.plugin.fullGraphCreateEdgeType = clean(type); await this.plugin.saveSettings(); return true; }
  async addFullGraphLabel(label) { label = clean(label); if (!label) return false; const state = this.graphState(); state.labels = Array.from(new Set([...(state.labels || []), label])); this.saveGraphState(state); await this.setFullGraphCreateLabelType(label); this.renderUi(); return true; }
  buildFullGraphData() {
    const graph = buildSharedFullGraphData({
      data: this.plugin.db.data || {}, state: this.readMigratedGraphState(),
      hiddenNodeLabels: this.plugin.fullGraphHiddenNodeLabels || [],
      hiddenEdgeRelations: this.plugin.fullGraphHiddenEdgeRelations || [],
      imageProperty: this.plugin.fullGraphImageProperty || ""
    });
    // Reconnection to anything outside the retained component ends orphan ownership.
    const retainedIds = new Set(this.session.getDetachedNodes().map(record => String(record.rawId || record.id).replace(/^(entry|tag|graph):/, "")));
    const connected = new Set();
    let changed = true;
    while (changed) {
      changed = false;
      for (const edge of this.plugin.db.getFullGraphState().edges || []) {
        if (isInstanceLink(edge)) continue;
        const a = String(edge.source_id), b = String(edge.target_id);
        for (const [inside, outside] of [[a, b], [b, a]]) {
          if (retainedIds.has(inside) && !connected.has(inside) && (!retainedIds.has(outside) || connected.has(outside))) {
            connected.add(inside); changed = true;
          }
        }
      }
    }
    this.session.reconcileConnectedNodes(connected);
    const retained = this.session.getDetachedComponents();
    for (const node of graph.nodes) {
      const record = retained.get(String(node.id));
      if (record?.position) Object.assign(node, record.position, { vx: 0, vy: 0, pinned: true });
    }
    return graph;
  }
  openFullGraphContextMenu() {
    if (!this.renderer) return;
    const activeLabel = this.plugin.fullGraphCreateLabelType || "Tag";
    const activeEdge = this.plugin.fullGraphCreateEdgeType || "()";
    this.renderer._chooseGraphPalette(["Choose Label", "Choose edge type"], { placeholder: `GraphPage — :${activeLabel} → ${activeEdge}`, allowCreate: false, instructions: [{ command: "Enter", purpose: "Open picker" }, { command: "Esc", purpose: "Cancel" }] }).then(async (choice) => {
      if (!choice || !choice.value) return;
      const labels = choice.value === "Choose Label" ? this.visibleNodeLabels() : this.edgeRelations();
      const isLabel = choice.value === "Choose Label";
      const result = await this.renderer._chooseGraphPalette(labels, {
        placeholder: isLabel ? `Choose Neo4j label — active :${activeLabel}, edge: ${activeEdge}` : `Choose edge type — label: :${activeLabel}, active: ${activeEdge}`,
        allowCreate: true,
        instructions: [{ command: "Enter", purpose: "Use selected type" }, { command: "Shift+Enter", purpose: isLabel ? "Create new label" : "Use typed relation name" }, { command: "Esc", purpose: "Cancel" }]
      });
      const value = clean(result && result.value); if (!value) return;
      if (isLabel) { if (!(this.nodeLabels()).includes(value)) await this.addFullGraphLabel(value); else await this.setFullGraphCreateLabelType(value); }
      else await this.setFullGraphEdgeType(value);
      this.refresh(); this.renderUi();
    });
  }
  mountSearch(el) { this.search = mountCodeMirrorSearchInput(el, { placeholder: "Search or write cypher queries", onSubmit: () => this.submitQuery(), app: this.plugin.app }); return () => { if (this.search) this.search.destroy(); this.search = null; }; }
  mountGraph(el) { this.renderer = new GraphRenderEngine(el, this.plugin, this, { fullGraph: true, graphMode: "all", useNodeImages: this.plugin.fullGraphUseNodeImages === true, surfaceId: GRAPH_SURFACE_ALL_TAG }); this.renderer.init(); return () => { if (this.renderer) this.renderer.destroy(); this.renderer = null; }; }
  mountAppearance(el) {
    const { mountGraphAppearanceMenu } = require("../../components/GraphAppearanceMenu.js");
    return mountGraphAppearanceMenu(el, this.plugin, {
      surfaceId: GRAPH_SURFACE_ALL_TAG,
      nodeLabels: () => this.nodeLabels(),
      edgeRelations: () => this.edgeRelations(),
      hiddenNodeLabels: () => this.plugin.fullGraphHiddenNodeLabels || [],
      hiddenEdgeRelations: () => this.plugin.fullGraphHiddenEdgeRelations || [],
      onToggleNodeLabel: (label) => void this.toggleNodeLabel(label),
      onToggleEdgeRelation: (relation) => void this.toggleEdgeRelation(relation),
      imageProperties: () => this.imagePropertyKeys(),
      useNodeImages: () => this.plugin.fullGraphUseNodeImages === true,
      imageProperty: () => this.plugin.fullGraphImageProperty || "",
      onNodeImagesChange: (enabled, property) => void this.setNodeImages(enabled, property)
    });
  }
  
  showInspectorPanel() {
    if (this.inspectorPanelEl) this.inspectorPanelEl.style.display = "flex";
  }
  clearInspector() {
    this.selectedNode = null;
    this.selectedEdge = null;
    if (this.inspectorEl) this.inspectorEl.empty();
    if (this.inspectorPanelEl) this.inspectorPanelEl.style.display = "none";
  }
  makeInspectorPanelResizable(panelEl, handleEl, boundaryEl) {
    if (!panelEl || !handleEl || !boundaryEl) return () => {};
    let active = null;
    const onPointerMove = (event) => {
      if (!active) return;
      const boundary = boundaryEl.getBoundingClientRect();
      const currentX = event.clientX;
      const newWidth = active.startWidth - (currentX - active.startX);
      const clampedWidth = Math.max(200, Math.min(newWidth, boundary.width * 0.8));
      panelEl.style.width = `${clampedWidth}px`;
      panelEl.style.flex = `0 0 ${clampedWidth}px`;
    };
    const onPointerUp = () => {
      active = null;
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerUp);
      handleEl.removeClass("is-resizing");
    };
    const onPointerDown = (event) => {
      if (event.button !== 0) return;
      active = { startX: event.clientX, startWidth: panelEl.getBoundingClientRect().width };
      document.addEventListener("pointermove", onPointerMove);
      document.addEventListener("pointerup", onPointerUp);
      document.addEventListener("pointercancel", onPointerUp);
      handleEl.addClass("is-resizing");
      event.preventDefault();
    };
    handleEl.addEventListener("pointerdown", onPointerDown);
    return () => {
      onPointerUp();
      handleEl.removeEventListener("pointerdown", onPointerDown);
    };
  }

  renderInspector() {
    if (!this.inspectorEl || !this.plugin || typeof this.plugin.tagStudioRenderGraphEditorInspector !== "function") return;
    this.inspectorEl.empty();
    if (this.selectedNode) {
      const node = this.selectedNode;
      if (node.entityType === "tag") {
        const rawTag = (this.plugin.db && this.plugin.db.data && this.plugin.db.data.tags || []).find((t) => String(t.id) === String(node.rawId)) || node;
        const customProps = Object.assign({}, rawTag.properties || node.properties || {});
        delete customProps.id; delete customProps["<id>"]; delete customProps["_id"];
        const tagDef = Object.assign({}, rawTag, {
          id: rawTag.id || node.rawId,
          name: rawTag.name || node.name,
          label: rawTag.label !== undefined ? rawTag.label : (node.label || (node.labels && node.labels.join(", ")) || "Tag"),
          properties: customProps
        });
        this.plugin.tagStudioRenderGraphEditorInspector(this.inspectorEl, this.plugin, { type: "node", tagDef, editorView: this });
      } else if (node.entityType === "entry") {
        const rawEntry = (this.plugin.db && this.plugin.db.data && this.plugin.db.data.entries || []).find((e) => String(e.id) === String(node.rawId)) || node;
        const customProps = Object.assign({}, rawEntry.properties || node.properties || {});
        delete customProps.id; delete customProps["<id>"]; delete customProps["_id"];
        this.plugin.tagStudioRenderGraphEditorInspector(this.inspectorEl, this.plugin, {
          type: "entry",
          entry: Object.assign({ entryId: node.rawId, nodeId: node.node_id, name: node.name, properties: customProps }, rawEntry),
          editorView: this
        });
      } else {
        const state = this.graphState();
        const item = (state.nodes || []).find((x) => String(x.id) === String(node.rawId)) || node;
        const labels = item.labels || node.labels || [];
        const nodeName = item.name || (item.properties && item.properties.name) || node.name || "";
        const customProps = Object.assign({}, item.properties || node.properties || {});
        delete customProps.name;
        delete customProps.id;
        delete customProps["<id>"];
        delete customProps["_id"];
        const tagDef = {
          id: node.rawId || node.id,
          name: nodeName,
          label: (labels && labels.length) ? labels.join(", ") : (node.label || "Tag"),
          properties: customProps
        };
        this.plugin.tagStudioRenderGraphEditorInspector(this.inspectorEl, this.plugin, { type: "node", tagDef, editorView: this });
      }
    } else if (this.selectedEdge) {
      const source = this.selectedEdge.source || {};
      const target = this.selectedEdge.target || {};
      this.plugin.tagStudioRenderGraphEditorInspector(this.inspectorEl, this.plugin, {
        type: "edge",
        edgeRecord: this.selectedEdge,
        parentId: source.rawId || source.id || source,
        childId: target.rawId || target.id || target,
        sourceName: source.name || String(source.rawId || source.id || ""),
        targetName: target.name || String(target.rawId || target.id || ""),
        editorView: this
      });
    }
  }
  async submitQuery() {
    const queryStr = this.search ? this.search.view.state.doc.toString() : "";

    // Clear: remove all search highlights and redraw.
    if (!queryStr.trim()) {
      if (this.renderer) {
        this.renderer.config.highlightNodeIds = new Set();
        this.renderer.drawGraph();
      }
      this._graphSearchActive = false;
      return;
    }

    try {
      if (!isRawCypherQuery(queryStr)) {
        const entries = evaluateEntryQuery(this.plugin.db && this.plugin.db.data, parseQueryLanguage(queryStr));
        const highlightIds = new Set(entries.map((entry) => nativeKey("entry", entry.id)));
        if (this.renderer) {
          this.renderer.config.highlightNodeIds = highlightIds;
          this.renderer.drawGraph();
        }
        this._graphSearchActive = true;
        const count = highlightIds.size;
        new Notice(count > 0 ? `Graph search: ${count} node${count !== 1 ? "s" : ""} matched.` : "Graph search: no matches.");
        return;
      }

      const entryCypher = parseQueryGraphEntry(queryStr);
      const tagCypher = parseQueryGraphTag(queryStr);
      console.log("[GraphPage] Graph search (Entry branch):", entryCypher);
      console.log("[GraphPage] Graph search (Tag branch):", tagCypher);

      if (!this.plugin.db || !this.plugin.db.enabled) {
        new Notice("Database not available for graph search.");
        return;
      }

      let hits = [];
      const db = this.plugin.db;
      if (db && db._lbugConn) {
        // Direct execution against KùzuDB connection to bypass _lbugSearch filtering and wrappers
        let entryHits = [];
        let tagHits = [];
        
        if (entryCypher) {
           try {
               const res = await db._lbugConn.query(entryCypher);
               if (res && res.isSuccess()) {
                   const rows = await res.getAllObjects();
                   entryHits = rows || [];
               } else {
                   console.error("Entry search failed natively:", res ? res.getErrorMessage() : "Unknown error");
               }
           } catch (e) {
               console.error("Entry search threw:", e);
           }
        }
        
        if (tagCypher) {
           try {
               const res = await db._lbugConn.query(tagCypher);
               if (res && res.isSuccess()) {
                   const rows = await res.getAllObjects();
                   tagHits = rows || [];
               } else {
                   console.error("Tag search failed natively:", res ? res.getErrorMessage() : "Unknown error");
               }
           } catch (e) {
               console.error("Tag search threw:", e);
           }
        }
        hits = [...entryHits, ...tagHits];
      } else if (db && typeof db.searchEntriesLive === "function") {
        // Fallback for Neo4j or older DB modes
        let entryHits = [];
        let tagHits = [];
        if (entryCypher) {
           entryHits = await db.searchEntriesLive(null, "cypher:" + entryCypher).catch(e => {
               console.error("Entry search failed:", e);
               return [];
           });
        }
        if (tagCypher) {
           tagHits = await db.searchEntriesLive(null, "cypher:" + tagCypher).catch(e => {
               console.error("Tag search failed:", e);
               return [];
           });
        }
        hits = [...(entryHits || []), ...(tagHits || [])];
      }

      if (!hits || hits.length === 0) {
        // If both failed or just returned 0
        new Notice("Graph search: no matches.");
        if (this.renderer) {
            this.renderer.config.highlightNodeIds = new Set();
            this.renderer.drawGraph();
        }
        this._graphSearchActive = true;
        return;
      }

      // Map DB result rows to renderer node IDs.
      const highlightIds = new Set();
      for (const row of hits) {
        if (!row) continue;
        const entityType = row.canvas_path;
        const rawId = row.node_id != null ? String(row.node_id) : null;

        if (entityType === "tag" && rawId) {
          highlightIds.add(nativeKey("tag", rawId));
        } else if (entityType === "entry" && rawId) {
          highlightIds.add(nativeKey("entry", rawId));
        } else if (row.canvas_path && row.node_id) {
          // Fallback mapping via node_id
          const matched = this.renderer && this.renderer.nodes
            ? this.renderer.nodes.find((n) => String(n.rawId) === String(row.node_id) || String(n.id) === String(row.node_id))
            : null;
          if (matched) highlightIds.add(matched.id);
        }
      }

      if (this.renderer) {
        this.renderer.config.highlightNodeIds = highlightIds;
        this.renderer.drawGraph();
      }
      this._graphSearchActive = true;

      const count = highlightIds.size;
      new Notice(count > 0 ? `Graph search: ${count} node${count !== 1 ? "s" : ""} matched.` : "Graph search: no matches.");

    } catch (e) {
      console.error("[GraphPage] Graph search error:", e);
      new Notice("Graph Query Error: " + e.message);
    }
  }
  refresh() { if (this.renderer) { this.renderer.initData(); this.renderer.restartSim(); } }
  async toggleNodeLabel(label) { const next = new Set(this.plugin.fullGraphHiddenNodeLabels || []); next.has(label) ? next.delete(label) : next.add(label); this.plugin.fullGraphHiddenNodeLabels = Array.from(next); await this.plugin.saveSettings(); this.refresh(); this.renderUi(); }
  async toggleEdgeRelation(label) { const next = new Set(this.plugin.fullGraphHiddenEdgeRelations || []); next.has(label) ? next.delete(label) : next.add(label); this.plugin.fullGraphHiddenEdgeRelations = Array.from(next); await this.plugin.saveSettings(); this.refresh(); this.renderUi(); }
  async setNodeImages(enabled, property) {
    this.plugin.fullGraphUseNodeImages = enabled === true;
    this.plugin.fullGraphImageProperty = String(property || "");
    await this.plugin.saveSettings();
    if (this.renderer) this.renderer.config.useNodeImages = this.plugin.fullGraphUseNodeImages;
    this.refresh();
    this.renderUi();
  }
  renderUi() {
    const React = require("react");
    const { GraphPageUI } = require("../../components/GraphPageUI.tsx");
    this._reactHost.render(React.createElement(GraphPageUI, {
      mountSearch: this._mountSearch,
      mountGraph: this._mountGraph,
      mountAppearance: this._mountAppearance,
      onWorkspaceMount: this._mountWorkspace,
      nodeLabels: this.nodeLabels(),
      edgeRelations: this.edgeRelations(),
      hiddenNodeLabels: this.plugin.fullGraphHiddenNodeLabels || [],
      hiddenEdgeRelations: this.plugin.fullGraphHiddenEdgeRelations || [],
      imageProperties: this.imagePropertyKeys(),
      useNodeImages: this.plugin.fullGraphUseNodeImages === true,
      imageProperty: this.plugin.fullGraphImageProperty || "",
      activeLabel: this.plugin.fullGraphCreateLabelType,
      activeEdge: this.plugin.fullGraphCreateEdgeType,
      onToggleNodeLabel: (x) => void this.toggleNodeLabel(x),
      onToggleEdgeRelation: (x) => void this.toggleEdgeRelation(x),
      onNodeImagesChange: (enabled, property) => void this.setNodeImages(enabled, property),
      onSubmitSearch: () => this.submitQuery()
    }));
  }
  async onOpen() {
    const { ReactItemViewHost } = require("../../components/ItemViewReactHost.tsx");
    this._reactHost = new ReactItemViewHost(this.containerEl.children[1] || this.containerEl);
    this._mountSearch = (el) => this.mountSearch(el);
    this._mountGraph = (el) => this.mountGraph(el);
    this._mountAppearance = (el) => this.mountAppearance(el);
    this.renderUi();
  }
  async onClose() {
    this.session.dispose();
    if (this._reactHost) this._reactHost.unmount();
    this._reactHost = null;
    if (this.renderer) {
      this.renderer.destroy();
      this.renderer = null;
    }
  }
  renderFromPluginState() { this.refresh(); }
  setFullGraphNodeInspector(node) {
    this.selectedNode = node;
    this.selectedEdge = null;
    this.showInspectorPanel();
    this.renderInspector();
  }
  setFullGraphEdgeInspector(edge) {
    this.selectedEdge = edge;
    this.selectedNode = null;
    this.showInspectorPanel();
    this.renderInspector();
  }
  
  deleteNode(nodeId) {
    return this.deleteFullGraphNode(nodeId);
  }

  removeEdge(parentId, childId) {
    const state = this.graphState();
    let removedContains = false;
    let removedEdges = [];
    if (this.selectedEdge) {
      const selected = state.edges.find((edge) => String(edge.id) === String(this.selectedEdge.id));
      removedContains = this._isContainsEdge(selected);
      if (selected) removedEdges = [selected];
      state.edges = state.edges.filter((x) => String(x.id) !== String(this.selectedEdge.id));
    } else {
      const pid = String(parentId);
      const cid = String(childId);
      removedEdges = state.edges.filter((edge) => String(edge.source_id) === pid && String(edge.target_id) === cid);
      removedContains = removedEdges.some((edge) => this._isContainsEdge(edge));
      state.edges = state.edges.filter((x) => !(String(x.source_id) === pid && String(x.target_id) === cid));
    }
    if (!this.saveGraphState(state)) return;
    if (removedContains) {
      const db = this.plugin.db, data = db && db.data || {};
      for (const edge of removedEdges.filter((item) => this._isContainsEdge(item))) {
        const source = String(edge.source_id), target = String(edge.target_id);
        const entryRow = ((data.full_graph && data.full_graph.edges) || []).find((edge) => String(edge.source_id) === source && String(edge.target_id) === target && edge.relation_type === "()" && String(edge.properties?.relationType ?? "").trim().toLowerCase() === "contains");
        const parentRow = ((data.full_graph && data.full_graph.edges) || []).find((edge) => String(edge.source_id) === source && String(edge.target_id) === target && edge.relation_type === "is_a" && String(edge.properties?.relationType ?? "").trim().toLowerCase() === "contains");
        if (entryRow && typeof db.removeTagFromEntry === "function") db.removeTagFromEntry(entryRow.source_id, entryRow.target_id);
        if (parentRow && typeof db.removeTagParent === "function") db.removeTagParent(parentRow.source_id, parentRow.target_id);
      }
      if (typeof this.plugin.cleanupOrphanedContains === "function") this.plugin.cleanupOrphanedContains(removedEdges.map((edge) => edge.target_id));
    }
    this.clearInspector();
    this.refresh();
  }

  swapEdge(parentId, childId) {
    if (!this.selectedEdge) return;
    const state = this.graphState();
    const edge = state.edges.find((x) => String(x.id) === String(this.selectedEdge.id));
    if (edge) {
      const wasContains = this._isContainsEdge(edge);
      const src = edge.source_id;
      edge.source_id = edge.target_id;
      edge.target_id = src;
      const cleanup = wasContains ? this._cleanupOrphanedContains(state) : null;
      if (cleanup ? !this._persistContainmentCleanup(state, cleanup) : !this.saveGraphState(state)) return;
      this.refresh();
      this.renderInspector();
    }
  }
  
  saveNodeField(id, field, value) {
    if (field === CREATED_AT_KEY) return false;
    if (field === "name") {
      if (!this.selectedNode) return false;
      const result = renameNamedNodeFromEditor(this.plugin, {
        entityType: this.selectedNode.entityType,
        rawId: this.selectedNode.rawId
      }, value);
      if (!result.ok) return false;
      this.selectedNode.name = result.name;
      refreshRenamedNodes(this.plugin);
      this.refresh();
      return true;
    }
    if (this.selectedNode && this.selectedNode.entityType === "tag") {
      if (field === "label") {
        if (this.plugin.db && typeof this.plugin.db.updateTagLabel === "function") {
          this.plugin.db.updateTagLabel(this.selectedNode.rawId, value);
        }
        if (typeof this.plugin.updateTagDefinitionById === "function") {
          this.plugin.updateTagDefinitionById(this.selectedNode.rawId, { label: value });
        }
        const rawLabels = String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
        this.selectedNode.label = value;
        this.selectedNode.labels = rawLabels.length ? rawLabels : ["Tag"];
        this.selectedNode.structuralLabel = this.selectedNode.labels[0];
      } else {
        this.plugin.updateTagDefinitionById(this.selectedNode.rawId, { [field]: value });
      }
    } else if (!this.selectedNode || this.selectedNode.entityType !== "entry") {
      const state = this.graphState();
      const item = state.nodes.find((x) => String(x.id) === String(id) || (this.selectedNode && String(x.id) === this.selectedNode.rawId));
      if (item) {
        if (field === "label") {
          const rawLabels = String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
          item.labels = rawLabels.length ? rawLabels : ["Tag"];
          item.properties = Object.assign({}, item.properties || {});
          delete item.properties.label;
          if (this.selectedNode) {
            this.selectedNode.label = value;
            this.selectedNode.labels = item.labels;
            this.selectedNode.structuralLabel = item.labels[0];
          }
        } else {
          item.properties = Object.assign({}, item.properties || {}, { [field]: value });
        }
        this.saveGraphState(state);
      }
    }
    this.refresh();
  }
  
  saveNodeProperties(id, properties) {
    if (this.selectedNode && this.selectedNode.entityType === "tag") {
      this.plugin.updateTagDefinitionById(this.selectedNode.rawId, { properties });
      if (this.selectedNode) this.selectedNode.properties = properties;
    } else if (this.selectedNode && this.selectedNode.entityType === "entry") {
      this.plugin.db.updateEntryById(this.selectedNode.rawId, { properties });
      if (this.selectedNode) this.selectedNode.properties = properties;
    } else {
      const state = this.graphState();
      const item = state.nodes.find((x) => String(x.id) === String(id) || (this.selectedNode && String(x.id) === this.selectedNode.rawId));
      if (item) {
        const existingName = item.name || (item.properties && item.properties.name) || (this.selectedNode && this.selectedNode.name) || "";
        const cleanProps = Object.assign({}, properties || {});
        delete cleanProps.id;
        delete cleanProps["<id>"];
        delete cleanProps["_id"];
        if (existingName && !cleanProps.name) {
          cleanProps.name = existingName;
        }
        item.properties = preserveNodeCreatedAt(item.properties, cleanProps);
        if (cleanProps.name) {
          item.name = cleanProps.name;
          if (this.selectedNode) this.selectedNode.name = cleanProps.name;
        }
        if (this.selectedNode) this.selectedNode.properties = cleanProps;
        this.saveGraphState(state);
      }
    }
    this.refresh();
  }
  
  saveEntryProperties(id, properties, name) {
    const entryId = String(id || "");
    if (!saveEntryFromEditor(this.plugin, entryId, properties, name)) return false;
    if (this.selectedNode && this.selectedNode.entityType === "entry" && String(this.selectedNode.rawId) === entryId) {
      this.selectedNode.properties = properties;
      if (name != null) this.selectedNode.name = String(name).trim();
    }
    this.refresh();
    return true;
  }
  
  saveEdgeRecord(parentId, childId, relationType, customProps) {
    const state = this.graphState();
    const item = state.edges.find((x) => (this.selectedEdge && String(x.id) === String(this.selectedEdge.id)) || (String(x.source_id) === String(parentId) && String(x.target_id) === String(childId)));
    if (item) {
      const wasContains = this._isContainsEdge(item);
      item.relation_type = clean(relationType);
      const cleanProps = Object.assign({}, customProps || {});
      delete cleanProps.id; delete cleanProps["<id>"]; delete cleanProps["_id"];
      item.properties = preserveNodeCreatedAt(item.properties, cleanProps);

      if (this.selectedEdge) {
        this.selectedEdge.relationType = item.relation_type;
        this.selectedEdge.relation_type = item.relation_type;
        this.selectedEdge.properties = item.properties;
      }
      const cleanup = wasContains && !this._isContainsEdge(item) ? this._cleanupOrphanedContains(state) : null;
      if (cleanup ? !this._persistContainmentCleanup(state, cleanup) : !this.saveGraphState(state)) return false;
    }
    this.refresh();
    return true;
  }
  
  saveEdgeField(parentId, childId, field, value) {
    const state = this.graphState();
    const item = state.edges.find((x) => (this.selectedEdge && String(x.id) === String(this.selectedEdge.id)) || (String(x.source_id) === String(parentId) && String(x.target_id) === String(childId)));
    if (item) {
      if (field === "relationType") {
        const wasContains = this._isContainsEdge(item);
        item.relation_type = clean(value);

        if (this.selectedEdge) {
          this.selectedEdge.relationType = item.relation_type;
          this.selectedEdge.relation_type = item.relation_type;
        }
        const cleanup = wasContains && !this._isContainsEdge(item) ? this._cleanupOrphanedContains(state) : null;
        if (cleanup ? !this._persistContainmentCleanup(state, cleanup) : !this.saveGraphState(state)) return false;
      } else {
        this.saveGraphState(state);
      }
    }
    this.refresh();
  }
  
  saveEdgeProperties(parentId, childId, properties) {
    const state = this.graphState();
    const item = state.edges.find((x) => (this.selectedEdge && String(x.id) === String(this.selectedEdge.id)) || (String(x.source_id) === String(parentId) && String(x.target_id) === String(childId)));
    if (item) {
      const cleanProps = Object.assign({}, properties || {});
      delete cleanProps.id; delete cleanProps["<id>"]; delete cleanProps["_id"];
      item.properties = preserveNodeCreatedAt(item.properties, cleanProps);
      if (this.selectedEdge) this.selectedEdge.properties = cleanProps;
      this.saveGraphState(state);
    }
    this.refresh();
  }
  createFullGraphEdge(source, target, relationType) {
    relationType = clean(relationType) || "()";
    const state = this.graphState();
    const sourceId = String(source.rawId || source.id);
    const targetId = String(target.rawId || target.id);
    const edgeId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : (require("crypto").randomUUID ? require("crypto").randomUUID() : `edge:${Date.now()}:${Math.random().toString(36).slice(2)}`);
    state.edges.push({ id: edgeId, source_id: sourceId, target_id: targetId, relation_type: relationType, properties: {} });

    this.saveGraphState(state);
    this.refresh();
  }
  createFullGraphNode(label, name, position = null) {
    const created = createSharedFullGraphNode(this.plugin.db, label, name);
    if (!created) return null;
    if (this.plugin.db._lastGraphEditChanged !== false) this.refresh();
    positionFullGraphNode(this.renderer, created.nodeId, position);
    return created.record;
  }
  createFullGraphNodeAndEdge(source, label, name, relationType, options = {}) {
    const created = createSharedFullGraphNodeAndEdge(this.plugin.db, source, label, name, relationType, options);
    if (!created) return null;
    this.refresh();
    positionFullGraphNode(this.renderer, created.nodeId, options.position);
    return this.renderer?.nodes.find(node => node.id === created.nodeId) || { id: created.nodeId, rawId: created.record.id };
  }
  deleteFullGraphNode(nodeId) {
    const node = this.renderer?.nodes.find(item => String(item.id) === String(nodeId) || String(item.rawId) === String(nodeId));
    if (!node) return false;
    const { removeGraphSubtree } = require("../../domain/services/graph/graph-node-removal-service.js");
    const result = removeGraphSubtree(this.plugin, this.session, node);
    if (!result.ok) { new Notice("Could not remove this subtree completely."); return false; }
    this.clearInspector();
    this.refresh();
    return true;
  }
}
module.exports = { GraphPage };
