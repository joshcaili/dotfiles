const { GraphEditController } = require("../interaction/GraphEditController.js");
const { GraphInteractionController } = require("../interaction/GraphInteractionController.js");
const { focusedRelationPredicate, focusedRelationKey, isFocusedConfiguredRelations, isEntryGraphNode, isFolderTagParentEdge } = require("../../domain/focused-relation-filter.js");
const import_obsidian = require("obsidian");
const crypto = require("crypto");
const { EDGE_COLORS_CHANGED, resolveEdgeColor } = require("../../domain/utils/graph-edge-color.js");
const {
  TAGSTUDIO_DEFAULT_ISA_LABEL
} = require("../../domain/constants.js");
const { LiveGraphAdapter, tagStudioSameEntryId } = require("./LiveGraphAdapter.js");
const { TagCommandPaletteModal } = require("../../modals/suggest-modals.js");
const { resolveGraphNodeImageUrl } = require("../../domain/utils/graph-node-image.js");
const { normalizeEntryAvatar, entryAvatarFromProperties } = require("../../domain/utils/entry-avatar.js");
const { relationModePredicate, filterRetainedRelationNodes } = require("../../domain/relation-mode.js");
const { graphRelationName } = require("../../domain/services/global-relation-rename-service.js");
const { GRAPH_SURFACE_HOUSE_WIDGET, GRAPH_SURFACE_HIERARCHY_WIDGET, GRAPH_SURFACE_HIERARCHY_SUPERSET } = require("../../components/graph-surface-ids.js");
const { buildEntryPathCandidates, scoreGraphPathQuery } = require("../../domain/services/graph/graph-path-picker.ts");
const { promptForGraphPathCandidate } = require("../../modals/graph-path-picker.ts");

const { tagStudioNewGraphId, tagStudioNormalizeRelType, tagStudioEffectiveGraphRelationLabel, tagStudioNormalizeTagEntryLabel, tagStudioNormalizeGlobalTagAddEdgeLabel, tagStudioFormatGlobalTagAddEdgeLabel, tagStudioNormalizeGlobalTagAddEdgeReturnMode } = require("../relation-labels.js");

const OFFSCREEN_IMAGE_LIMIT = 64;
const OFFSCREEN_IMAGE_BYTES = 32 * 1024 * 1024;

class GraphRenderEngine {

      constructor(containerEl, plugin, editorView, config = {}) {
        this.initializeEditorState(editorView, config);
        this.adapter = config.adapter || new LiveGraphAdapter(plugin, editorView);
        this.containerEl = containerEl;
        this.plugin = plugin;
        this.surfaceId = (config && config.surfaceId) || null;
        let saved = {};
        if (this.surfaceId) {
          try {
            const { graphAppearanceForSurface } = require("../../components/GraphAppearanceMenu.js");
            saved = graphAppearanceForSurface(plugin, this.surfaceId);
          } catch (_) {}
        } else if (plugin && plugin.tagGraphSettings) {
          saved = plugin.tagGraphSettings;
        }
        this.config = Object.assign({
          localTags: null,
          // Array of tag definitions if local mode
          highlightNodeIds: /* @__PURE__ */ new Set(),
          weightMode: saved.weightMode || "total",
          nodeSize: typeof saved.nodeSize === "number" ? saved.nodeSize : 1,
          nodeTextSize: typeof saved.nodeTextSize === "number" ? saved.nodeTextSize : 1,
          lineThickness: typeof saved.lineThickness === "number" ? saved.lineThickness : 1,
          arrowSize: typeof saved.arrowSize === "number" ? saved.arrowSize : 1,
          nodeSpacing: typeof saved.nodeSpacing === "number" ? saved.nodeSpacing : 1,
          relationLabelSize: typeof saved.relationLabelSize === "number" ? saved.relationLabelSize : 1,
          defaultZoom: typeof saved.defaultZoom === "number" ? saved.defaultZoom : 1,
          nodeShape: ["circle", "rounded-rect", "rect"].includes(saved.nodeShape) ? saved.nodeShape : "circle",
          textFadeThreshold: typeof saved.textFadeThreshold === "number" ? saved.textFadeThreshold : 0.3,
          centerForce: typeof saved.centerForce === "number" ? saved.centerForce : 0.05,
          repelForce: typeof saved.repelForce === "number" ? saved.repelForce : 1e3,
          linkForce: typeof saved.linkForce === "number" ? saved.linkForce : 0,
          orientation: saved.orientation === "left-right" ? "left-right" : "top-down",
          levelSpacing: typeof saved.levelSpacing === "number" ? saved.levelSpacing : 150,
          zoomSensitivity: typeof saved.zoomSensitivity === "number" ? saved.zoomSensitivity : 2e-3,
          minScreenNodeRadius: typeof saved.minScreenNodeRadius === "number" ? saved.minScreenNodeRadius : 8,
          showEntryNode: false
        }, config);
        this.nodes = [];
        this.edges = [];
        this.animationFrameId = null;
        this.draggedNode = null;
        const initialScale = typeof this.config.defaultZoom === "number" && this.config.defaultZoom > 0
          ? Math.max(0.1, this.config.defaultZoom)
          : 1;
        this.transform = (config && config.transform) ? Object.assign({}, config.transform) : { x: 0, y: 0, scale: initialScale };
        this.houseCameraManuallyMoved = config.houseCameraManuallyMoved === true
          || !!(config.canvasRootTransition && config.transform);
        this.isDraggingView = false;
        this.lastMousePos = { x: 0, y: 0 };
        this.initializedCenter = !!(config && config.transform);
        this.connectionFocusId = null;
        this.dragMoved = false;
        this.mouseDownPos = { x: 0, y: 0 };
        this.dataSignature = null;
        this.snapAllNext = false;
        this.nodeImageCache = new Map();
        this._nodeImageClock = 0;
        this._destroyed = false;
      }
      init() {
        this.containerEl.empty();
        this.graphContainer = this.containerEl.createDiv({
          cls: "tagstudio-custom-graph-container",
          attr: { style: "width: 100%; height: 100%; position: relative; background-color: var(--background-primary); overflow: hidden;" }
        });
        this.canvas = this.graphContainer.createEl("canvas");
        this.canvas.style.display = "block";
        this.ctx = this.canvas.getContext("2d");
        this.resizeObserver = new ResizeObserver(() => {
          this.resizeCanvas();
        });
        this.resizeObserver.observe(this.graphContainer);
        this._onAppearanceChanged = (evt) => {
          if (!evt || !evt.detail) return;
          const detail = evt.detail;
          if (detail.surfaceId && this.surfaceId && detail.surfaceId !== this.surfaceId) return;
          const settings = detail.settings || detail;
          this.applyAppearanceSettings(settings);
        };
        window.addEventListener("tagstudio:graph-appearance-changed", this._onAppearanceChanged);
        this._onEdgeColorsChanged = () => this.render();
        window.addEventListener(EDGE_COLORS_CHANGED, this._onEdgeColorsChanged);
        this.initData();
        this.resizeCanvas();
        this.initInteraction();
        this.startSimulation();
      }
      applyAppearanceSettings(settings = {}) {
        const prevNodeSpacing = this.config.nodeSpacing;
        const prevLevelSpacing = this.config.levelSpacing;
        this.config.nodeSize = typeof settings.nodeSize === "number" ? settings.nodeSize : this.config.nodeSize;
        this.config.nodeTextSize = typeof settings.nodeTextSize === "number" ? settings.nodeTextSize : this.config.nodeTextSize;
        this.config.arrowSize = typeof settings.arrowSize === "number" ? settings.arrowSize : this.config.arrowSize;
        this.config.lineThickness = typeof settings.lineThickness === "number" ? settings.lineThickness : this.config.lineThickness;
        this.config.relationLabelSize = typeof settings.relationLabelSize === "number" ? settings.relationLabelSize : this.config.relationLabelSize;
        this.config.nodeSpacing = typeof settings.nodeSpacing === "number" ? settings.nodeSpacing : this.config.nodeSpacing;
        this.config.levelSpacing = typeof settings.levelSpacing === "number" ? settings.levelSpacing : this.config.levelSpacing;
        this.config.nodeShape = ["circle", "rounded-rect", "rect"].includes(settings.nodeShape) ? settings.nodeShape : this.config.nodeShape;
        if (typeof settings.defaultZoom === "number" && settings.defaultZoom !== this.config.defaultZoom) {
          this.config.defaultZoom = settings.defaultZoom;
          this.transform.scale = Math.max(0.1, settings.defaultZoom);
          if (this._isHouseGraph() && !this.houseCameraManuallyMoved) this.centerView();
          if (typeof this.updateZoomIndicator === "function") this.updateZoomIndicator();
        }
        if (this._suspended) {
          this._resumeLayoutDirty = true;
          return;
        }
        if (this.config.nodeSpacing !== prevNodeSpacing || this.config.levelSpacing !== prevLevelSpacing) {
          this.calculateLayout();
          if (!this.animationFrameId) {
            this.startSimulation();
          }
        }
        if (this.render) {
          this.render();
        }
      }
      getNodeAt(mouseX, mouseY) {
        const simX = (mouseX - this.transform.x) / this.transform.scale;
        const simY = (mouseY - this.transform.y) / this.transform.scale;
        for (const node of this.nodes) {
          if (node._layoutOnly) continue;
          const dx = simX - node.x;
          const dy = simY - node.y;
          const hitR = this.getHitRadius(node);
          if (dx * dx + dy * dy < hitR * hitR) {
            return node;
          }
        }
        return null;
      }
      getMinScreenNodeRadius() {
        return typeof this.config.minScreenNodeRadius === "number" ? this.config.minScreenNodeRadius : 8;
      }
      getDrawRadius(node) {
        if (!node) {
          return 6;
        }
        const base = node.radius || (node._isEntry ? 8 : 6);
        const factor = typeof this.config.nodeSize === "number" ? this.config.nodeSize : 1;
        const scale = this.transform && this.transform.scale ? this.transform.scale : 1;
        const minScreen = this.getMinScreenNodeRadius();
        // Label room is a world-space minimum, never a screen-space multiplier.
        // Zooming out must shrink nodes regardless of text-size preferences.
        const labelRadius = node._isEntry ? 0 : 28;
        return Math.max(base * factor, minScreen / scale, labelRadius);
      }
      getHitRadius(node) {
        const drawR = this.getDrawRadius(node);
        const scale = this.transform && this.transform.scale ? this.transform.scale : 1;
        return drawR + 5 / scale;
      }
      destroyCanvas() {
        this._destroyed = true;
        this._edgeInsertionSession = null;
        if (this._onEdgeColorsChanged) {
          window.removeEventListener(EDGE_COLORS_CHANGED, this._onEdgeColorsChanged);
          this._onEdgeColorsChanged = null;
        }
        if (this._onAppearanceChanged) {
          window.removeEventListener("tagstudio:graph-appearance-changed", this._onAppearanceChanged);
          this._onAppearanceChanged = null;
        }
        if (this._onWindowMouseUp) {
          window.removeEventListener("mouseup", this._onWindowMouseUp);
          this._onWindowMouseUp = null;
        }
        if (this._onWindowBlur) {
          window.removeEventListener("blur", this._onWindowBlur);
          this._onWindowBlur = null;
        }
        if (this.animationFrameId != null) {
          cancelAnimationFrame(this.animationFrameId);
        }
        this.animationFrameId = null;
        if (this.resizeObserver) {
          this.resizeObserver.disconnect();
        }
        this.resizeObserver = null;
        this.clearNodeImages();
        if (this.canvas) this.canvas.width = this.canvas.height = 0;
        this.ctx = null;
        this.canvas = null;
        this.graphContainer = null;
        this.containerEl?.empty();
      }
      resizeCanvas() {
        if (this._suspended) return;
        if (!this.graphContainer) return;
        const rect = this.graphContainer.getBoundingClientRect();
        if (this.canvas.width === rect.width && this.canvas.height === rect.height) return;
        this.canvas.width = rect.width;
        this.canvas.height = rect.height;
        if (this.nodes.length > 0 && rect.width > 0 && rect.height > 0) {
          this.snapAllNext = true;
          this.calculateLayout();
          if (!this.initializedCenter || ((this._isHouseGraph() || this._isFocusedConfiguredRelations()) && !this.houseCameraManuallyMoved)) {
            this.centerView();
            this.initializedCenter = true;
          }
        }
        if (this.restartSim) {
          this.restartSim();
        } else if (this.render) {
          this.render();
        }
      }
      // nodeIds centers matching nodes at a readable zoom; fit frames their bounds.
      // Omitting nodeIds with fit frames the whole graph. No options preserves
      // legacy camera behavior for other graph surfaces.
      centerView(options) {
        if (!this.canvas || this.nodes.length === 0) return;
        const focusedVariant = this._isFocusedConfiguredRelations();
        if (!options && this._isHouseGraph() && !focusedVariant && !this.config.temporaryCanvasRoot) {
          const focusedId = this.editorView && (this.editorView._focusedSelectedCardId || this.editorView._entryId)
            || this.config.entryId;
          const anchor = this.nodes.find((node) => node.entityType === "entry" &&
            tagStudioSameEntryId(node.rawId != null ? node.rawId : String(node.id).replace(/^entry:/, ""), focusedId));
          if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return;
          const zoom = this.config.defaultZoom;
          this.transform.scale = typeof zoom === "number" && zoom > 0 ? Math.max(0.1, zoom) : 1;
          this.transform.x = this.canvas.width / 2 - anchor.x * this.transform.scale;
          this.transform.y = this.canvas.height * 0.15 - anchor.y * this.transform.scale;
          return;
        }
        let targetNodes = focusedVariant
          ? this.nodes.filter(node => (!isEntryGraphNode(node) || node._temporaryCanvasRoot) && !node._layoutOnly)
          : this.nodes.filter((n) => this.config.highlightNodeIds && this.config.highlightNodeIds.has(n.id));
        if (!focusedVariant && targetNodes.length === 0) targetNodes = this.nodes;
        if (options) {
          const ids = options.nodeIds == null ? null : new Set(options.nodeIds);
          targetNodes = ids ? this.nodes.filter(node => ids.has(node.id)) : this.nodes;
        }
        targetNodes = targetNodes.filter(node => Number.isFinite(node.x) && Number.isFinite(node.y));
        if (this.canvas.width <= 0 || this.canvas.height <= 0) return;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const node of targetNodes) {
          if (node.x < minX) minX = node.x;
          if (node.x > maxX) maxX = node.x;
          if (node.y < minY) minY = node.y;
          if (node.y > maxY) maxY = node.y;
        }
        if (minX === Infinity) return;
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const w = Math.max(maxX - minX, 50) + 150;
        const h = Math.max(maxY - minY, 50) + 150;
        const scaleX = this.canvas.width / w;
        const scaleY = this.canvas.height / h;
        const targetScale = Math.min(scaleX, scaleY, 1.2);
        const effectiveScale = focusedVariant ? Math.min(targetScale, this.config.defaultZoom > 0 ? this.config.defaultZoom : 1.2)
          : typeof this.config.defaultZoom === "number" && this.config.defaultZoom > 0
          ? Math.max(0.1, this.config.defaultZoom)
          : Math.max(0.1, targetScale);
        const defaultZoom = Number.isFinite(this.config.defaultZoom) && this.config.defaultZoom > 0 ? this.config.defaultZoom : 1;
        const scale = options
          ? options.fit ? targetScale : targetNodes.length === 1 ? defaultZoom : Math.min(targetScale, defaultZoom)
          : effectiveScale;
        this.transform.scale = scale;
        this.transform.x = this.canvas.width / 2 - cx * this.transform.scale;
        this.transform.y = this.canvas.height / 2 - cy * this.transform.scale;
        if (options) this.initializedCenter = true;
      }
      buildGraphData() {
        if (this.config.fullGraph && this.editorView && typeof this.editorView.buildFullGraphData === "function") {
          const graph = this.editorView.buildFullGraphData();
          this.nodes = graph.nodes; this.edges = graph.edges;
          this.parentToChildren = new Map(); this.childToParents = new Map();
          for (const edge of this.edges) { if (!this.parentToChildren.has(edge.source.id)) this.parentToChildren.set(edge.source.id, new Set()); if (!this.childToParents.has(edge.target.id)) this.childToParents.set(edge.target.id, new Set()); this.parentToChildren.get(edge.source.id).add(edge.target.id); this.childToParents.get(edge.target.id).add(edge.source.id); }
          this.calculateLevels(); this.calculateLayout(); return;
        }
        const dbData = this.plugin && this.plugin.db && this.plugin.db.data ? this.plugin.db.data : {};
        const legacyParents = (dbData.tag_parents || []).map(p => ({
          id: `native:parent:${p.parent_id}:${p.child_id}`,
          source_id: p.parent_id, target_id: p.child_id, relation_type: "is_a",
          properties: Object.assign({
            relationType: p.relationType !== undefined ? p.relationType : p.label
          }, p.properties || {}),
          storageKind: "native"
        }));
        const legacyEntries = (dbData.tag_entries || []).map(t => ({
          id: `native:tagged:${t.entry_id}:${t.tag_id}`,
          source_id: t.entry_id, target_id: t.tag_id, relation_type: "()",
          properties: Object.assign({}, t.properties || {}, {
            relationType: t.relationType !== undefined ? t.relationType : t.label,
            direction: t.direction
          }),
          storageKind: "native"
        }));
        const nativeParentPairs = new Set(legacyParents.map((row) => `${String(row.source_id)}\u0000${String(row.target_id)}`));
        const nativeEntryPairs = new Set(legacyEntries.map((row) => `${String(row.source_id)}\u0000${String(row.target_id)}`));
        const compatibilityEdges = (dbData.full_graph?.edges || []).filter((row) => {
          const key = `${String(row && row.source_id)}\u0000${String(row && row.target_id)}`;
          if (row && row.relation_type === "is_a" && nativeParentPairs.has(key)) return false;
          if (row && row.relation_type === "()" && nativeEntryPairs.has(key)) return false;
          return true;
        }).map((row) => Object.assign({}, row, { storageKind: "full_graph" }));
        const combinedGraphEdges = [...compatibilityEdges, ...legacyParents, ...legacyEntries];

        if (this.config.fullGraph) {
          const data = dbData;
          const hiddenLabels = new Set(this.config.hiddenNodeLabels || []);
          const hiddenRelations = new Set(this.config.hiddenEdgeRelations || []);
          const nodeMap = new Map();
          const nodes = [];
          const addNode = (kind, record, name) => {
            const structuralLabel = kind === "entry" ? "Entry" : "Tag";
            if (hiddenLabels.has(structuralLabel)) return null;
            const id = `${kind}:${record.id}`;
            const node = { id, rawId: String(record.id), entityType: kind, structuralLabel, name: kind === "entry" ? String(record.name || "").trim() : name || String(record.id), x: (Math.random() - .5) * 400, y: (Math.random() - .5) * 400, vx: 0, vy: 0, radius: 6, weight: 0, _isNew: true, pinned: false };
            if (kind === "entry") {
              node._isEntry = true;
              node.avatar = normalizeEntryAvatar(record.avatar) || entryAvatarFromProperties(record.properties);
            }
            nodeMap.set(`${kind}:${record.id}`, node); nodes.push(node); return node;
          };
          for (const tag of data?.tags || []) addNode("tag", tag, tag.name);
          for (const entry of data?.entries || []) addNode("entry", entry, entry.name);
          const edges = [];
          const addEdge = (sourceKey, targetKey, relationType, edgeKind, record) => {
            const normalized = edgeKind === "tagged" ? tagStudioNormalizeTagEntryLabel(relationType) : (relationType == null ? TAGSTUDIO_DEFAULT_ISA_LABEL : relationType);
            if (hiddenRelations.has(normalized)) return;
            const source = nodeMap.get(sourceKey), target = nodeMap.get(targetKey);
            if (source && target) edges.push(Object.assign({ source, target, relationType: normalized, edgeKind }, record || {}));
          };
          for (const row of combinedGraphEdges.filter(e => e.relation_type === "is_a")) addEdge(`tag:${row.source_id}`, `tag:${row.target_id}`, row.properties?.relationType !== undefined ? row.properties.relationType : row.properties?.label, "is_a", row);
          for (const row of combinedGraphEdges.filter(e => e.relation_type === "()")) {
            const incoming = row.properties?.direction === "incoming";
            addEdge(incoming ? `tag:${row.target_id}` : `entry:${row.source_id}`,
              incoming ? `entry:${row.source_id}` : `tag:${row.target_id}`,
              row.properties?.relationType !== undefined ? row.properties.relationType : row.properties?.label, "tagged", row);
          }
          this.nodes = nodes; this.edges = edges; this.parentToChildren = new Map(); this.childToParents = new Map();
          for (const edge of edges) { if (!this.parentToChildren.has(edge.source.id)) this.parentToChildren.set(edge.source.id, new Set()); if (!this.childToParents.has(edge.target.id)) this.childToParents.set(edge.target.id, new Set()); this.parentToChildren.get(edge.source.id).add(edge.target.id); this.childToParents.get(edge.target.id).add(edge.source.id); }
          this.calculateLevels(); this.calculateLayout(); return;
        }
        const allTagDefs = dbData.tags || [];
        const tagDefinitionIds = new Set(allTagDefs.map((tag) => String(tag && tag.id)));
        let rawTags = allTagDefs;
        let rawParents = [];
        const mode = this.config.graphMode || "is_a";
        const focusedVariant = this._isFocusedConfiguredRelations();
        const showEntryNode = mode === "is_a" && !focusedVariant && this.config.showEntryNode === true;
        const entryId = this.config.entryId;
        const standaloneContext = entryId ?? this.config.temporaryCanvasRoot?.id;
        const standaloneNodes = this.plugin && typeof this.plugin.getTagGraphStandaloneNodesForEntry === "function"
          ? this.plugin.getTagGraphStandaloneNodesForEntry(standaloneContext) : [];
        const sessionDetached = (this.editorView && this.editorView.session && typeof this.editorView.session.getDetachedNodes === "function")
          ? this.editorView.session.getDetachedNodes()
          : [];
        const standaloneTagIds = new Set([
          ...standaloneNodes.map((record) => String(record.id)),
          ...sessionDetached.map((record) => String(record.id))
        ]);
        const standalonePositions = new Map();
        for (const record of standaloneNodes) {
          if (record && record.id != null) standalonePositions.set(String(record.id), record.position);
        }
        for (const record of sessionDetached) {
          if (record && record.id != null && record.position) standalonePositions.set(String(record.id), record.position);
        }
        const allParents = [];
        for (const parent of combinedGraphEdges.filter(e => e.relation_type === "is_a")) {
          const rawLabel = parent.properties?.relationType !== undefined ? parent.properties.relationType : parent.properties?.label;
          allParents.push(Object.assign({}, parent, {
            parent_id: String(parent.source_id),
            child_id: String(parent.target_id),
            edgeKind: "is_a",
            relationType: rawLabel == null ? TAGSTUDIO_DEFAULT_ISA_LABEL : rawLabel,
            label: rawLabel == null ? TAGSTUDIO_DEFAULT_ISA_LABEL : rawLabel,
            effectiveLabel: tagStudioEffectiveGraphRelationLabel(rawLabel, true)
          }));
        }
        // Full-graph tag relationships are filtered by the configured-relation
        // setting below. They must all be projected here; previously only
        // `is_a` plus the special `hasInstance` relationship reached the view.
        for (const edge of compatibilityEdges) {
          if (!edge || edge.relation_type === "is_a" || edge.relation_type === "()") continue;
          const sourceId = String(edge.source_id || "").replace(/^tag:/, "");
          const targetId = String(edge.target_id || "").replace(/^tag:/, "");
          if (!tagDefinitionIds.has(sourceId) || !tagDefinitionIds.has(targetId)) continue;
          const rawLabel = edge.properties?.relationType !== undefined
            ? edge.properties.relationType
            : edge.properties?.label !== undefined ? edge.properties.label : edge.relation_type;
          allParents.push({ ...edge,
            parent_id: sourceId,
            child_id: targetId,
            edgeKind: "full_graph", storageKind: "full_graph",
            relationType: rawLabel, label: rawLabel,
            effectiveLabel: tagStudioEffectiveGraphRelationLabel(rawLabel, false)
          });
        }
        let entryNode = null;
        if (entryId != null) {
          const dbEntries = dbData.entries || [];
          const entryRecord = dbEntries.find((e2) => tagStudioSameEntryId(e2.id, entryId));
          // Entry nodes use their persisted identity.  They are ordinary graph
          // nodes, not a synthetic applied-tag root.
          const entryNodeId = String(entryRecord && entryRecord.id || entryId);
          const entryLabel = String(entryRecord && entryRecord.name || "").trim();
          entryNode = {
            id: entryNodeId,
            rawId: String(entryRecord && entryRecord.id || entryId),
            entityType: "entry",
            name: entryLabel,
            _isEntry: true,
            properties: Object.assign({}, entryRecord && entryRecord.properties || {}),
            avatar: normalizeEntryAvatar(entryRecord && entryRecord.avatar)
              || entryAvatarFromProperties(entryRecord && entryRecord.properties)
          };
          for (const tagEntry of combinedGraphEdges.filter(e => e.relation_type === "()")) {
            if (tagStudioSameEntryId(tagEntry.source_id, entryId)) {
              const rawLabel = tagEntry.properties?.relationType !== undefined ? tagEntry.properties.relationType : tagEntry.properties?.label;
              const isIncoming = tagEntry.properties?.direction === "incoming";
              const parent_id = isIncoming ? String(tagEntry.target_id) : entryNodeId;
              const child_id = isIncoming ? entryNodeId : String(tagEntry.target_id);
              allParents.push({
                ...tagEntry,
                parent_id: parent_id,
                child_id: child_id,
                relationType: tagStudioNormalizeTagEntryLabel(rawLabel),
                label: tagStudioNormalizeTagEntryLabel(rawLabel),
                edgeKind: "tagged",
                entry_id: entryNode.rawId,
                effectiveLabel: tagStudioNormalizeTagEntryLabel(rawLabel)
              });
            }
          }
          const tagIds = tagDefinitionIds;
          const nativeEntryTagIds = new Set(combinedGraphEdges
            .filter((row) => row.relation_type === "()" && tagStudioSameEntryId(row.source_id, entryId))
            .map((row) => String(row.target_id)));
          const fullGraph = dbData.full_graph;
          for (const graphEdge of fullGraph && Array.isArray(fullGraph.edges) ? fullGraph.edges : []) {
            const sourceId = String(graphEdge && graphEdge.source_id || "");
            const targetId = String(graphEdge && graphEdge.target_id || "");
            const sourceIsEntry = tagStudioSameEntryId(sourceId, entryId);
            const targetIsEntry = tagStudioSameEntryId(targetId, entryId);
            if (!(sourceIsEntry && tagIds.has(targetId)) && !(targetIsEntry && tagIds.has(sourceId))) continue;
            const connectedTagId = sourceIsEntry ? targetId : sourceId;
            if (nativeEntryTagIds.has(connectedTagId)) continue;
            const rawLabel = graphEdge.relation_type !== undefined ? graphEdge.relation_type : graphEdge.relationType;
            const relationType = tagStudioNormalizeTagEntryLabel(rawLabel);
            allParents.push({
              id: graphEdge.id,
              parent_id: sourceIsEntry ? entryNodeId : sourceId,
              child_id: targetIsEntry ? entryNodeId : targetId,
              relationType,
              label: relationType,
              edgeKind: "full_graph",
              storageKind: "full_graph",
              entry_id: entryNode.rawId,
              properties: Object.assign({}, graphEdge.properties || {}),
              effectiveLabel: relationType
            });
          }
        }
        const isARelationLabels = this.plugin && typeof this.plugin.getTagGraphIsARelationLabels === "function"
          ? this.plugin.getTagGraphIsARelationLabels() : [];
        const matchesRelation = relationModePredicate(isARelationLabels, mode);
        const standaloneAllowed = filterRetainedRelationNodes(new Map([...standaloneTagIds].map((id) => [id, true])),
          allParents.map((parent) => ({ source: { id: parent.parent_id }, target: { id: parent.child_id }, relationType: parent.effectiveLabel })), matchesRelation);
        for (const id of standaloneTagIds) if (!standaloneAllowed.has(id)) standaloneTagIds.delete(id);
        const matchingEntryTagIds = new Set();
        for (const parent of allParents) {
          if (!entryNode || !matchesRelation(parent.effectiveLabel)) continue;
          if (String(parent.parent_id) === String(entryNode.id)) matchingEntryTagIds.add(String(parent.child_id));
          if (String(parent.child_id) === String(entryNode.id)) matchingEntryTagIds.add(String(parent.parent_id));
        }
        const surfaceFilters = this.plugin?.graphSurfaceContentFilters?.[this.config.surfaceId] || {};
        const relevanceNodes = new Map(allTagDefs.map(tag => [String(tag.id), { ...tag, id: String(tag.id), entityType: "tag" }]));
        if (entryNode) relevanceNodes.set(String(entryNode.id), entryNode);
        const relevanceEdges = allParents.map(parent => ({
          source: relevanceNodes.get(String(parent.parent_id)), target: relevanceNodes.get(String(parent.child_id)),
          relationType: parent.effectiveLabel
        }));
        const relevantEdge = focusedVariant ? focusedRelationPredicate({
          graph: { nodes: [...relevanceNodes.values()], edges: relevanceEdges },
          focusedNodeId: entryNode?.id, configuredRelationLabels: isARelationLabels,
          unrestrictedRelations: surfaceFilters.unrestrictedRelations || []
        }) : () => true;
        const hiddenRelations = new Set((surfaceFilters.hiddenEdgeRelations || []).map(focusedRelationKey));
        rawParents = allParents.filter((parent, index) => {
          if (!relevantEdge(relevanceEdges[index]) || hiddenRelations.has(focusedRelationKey(parent.effectiveLabel))) return false;
          const touchesEntry = entryNode && (String(parent.parent_id) === String(entryNode.id) || String(parent.child_id) === String(entryNode.id));
          if (touchesEntry) {
            if (mode === "is_a" && !showEntryNode) return false;
          }
          return matchesRelation(parent.effectiveLabel);
        });
        // Relation views should show only the endpoints of their visible
        // edges. Without this, a tag connected solely by an edge filtered out
        // for the active view appears as an isolated floating node.
        const visibleTagIds = new Set();
        for (const parent of rawParents) {
          if (!entryNode || String(parent.parent_id) !== String(entryNode.id)) visibleTagIds.add(String(parent.parent_id));
          if (!entryNode || String(parent.child_id) !== String(entryNode.id)) visibleTagIds.add(String(parent.child_id));
        }
        rawTags = rawTags.filter((tag) => visibleTagIds.has(String(tag.id)));
        if (entryNode) {
          const hasVisibleEntryEdge = rawParents.some((parent) => parent.parent_id === entryNode.id || parent.child_id === entryNode.id);
          if (mode !== "is_a" || showEntryNode || hasVisibleEntryEdge) rawTags = [...rawTags, entryNode];
        }
        // A configured relation view with no matching edges should be empty rather
        // than showing entry-applied tags as disconnected nodes.  The Entry
        // toggle is an intentional exception: it still shows the Entry node
        // even when that entry has not yet been assigned a tag.
        if (mode === "is_a" && rawParents.length === 0) rawTags = showEntryNode && entryNode ? [entryNode] : [];
        // A standalone selection is a committed tag but intentionally not an
        // entry assignment.  Add it back after relation-mode filtering so it
        // remains visible through graph refreshes and sidebar remounts.
        if (standaloneTagIds.size) {
          const present = new Set(rawTags.map((tag) => String(tag.id)));
          for (const tag of allTagDefs) {
            if (standaloneTagIds.has(String(tag.id)) && !present.has(String(tag.id))) {
              rawTags.push(tag);
              present.add(String(tag.id));
            }
          }
        }
        const hiddenLabels = new Set(surfaceFilters.hiddenNodeLabels || []);
        rawTags = rawTags.filter(tag => !(focusedVariant && isEntryGraphNode(tag)) && !hiddenLabels.has(tag._isEntry ? "Entry" : "Tag"));
        const displayedIds = new Set(rawTags.map(tag => String(tag.id)));
        rawParents = rawParents.filter(parent => displayedIds.has(String(parent.parent_id)) && displayedIds.has(String(parent.child_id)));
        const rawEntries = combinedGraphEdges.filter((edge) => edge.relation_type === "()");
        // Entry-scoped widgets must always seed their local graph from the
        // persisted UUID joins.  Do not rely on a stale localTags projection
        // after a database refresh or widget remount.
        if (this.config.entryId != null) {
          const appliedTagIds = new Set(
            rawEntries
              .filter((row) => tagStudioSameEntryId(row.source_id, this.config.entryId))
              .map((row) => String(row.target_id))
          );
          const localTagIds = new Set([...appliedTagIds, ...standaloneTagIds]);
          if (localTagIds.size) {
            this.config.localTags = allTagDefs.filter((tag) => localTagIds.has(String(tag.id)));
            if (!(this.config.highlightNodeIds instanceof Set)) this.config.highlightNodeIds = new Set();
            for (const tagId of appliedTagIds) this.config.highlightNodeIds.add(tagId);
          }
        }
        rawTags = rawTags.map((tag) => Object.assign({}, tag, { id: String(tag.id) }));
        const positionMode = focusedVariant ? "is_a_focused" : mode;
        if (!this._modePositions) this._modePositions = /* @__PURE__ */ new Map();
        if (this._lastGraphMode && this._lastGraphMode !== positionMode && Array.isArray(this.nodes)) {
          const lastModePos = /* @__PURE__ */ new Map();
          for (const n of this.nodes) {
            lastModePos.set(n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy, pinned: n.pinned });
          }
          this._modePositions.set(this._lastGraphMode, lastModePos);
        }
        const oldPositions = /* @__PURE__ */ new Map();
        if (this._lastGraphMode !== positionMode) {
          const sourcePositions = this._modePositions.get(positionMode) || /* @__PURE__ */ new Map();
          for (const [id, pos] of sourcePositions.entries()) {
            oldPositions.set(id, pos);
          }
        } else {
          if (Array.isArray(this.nodes)) {
            for (const n of this.nodes) {
              oldPositions.set(n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy, pinned: n.pinned });
            }
          }
        }
        this._lastGraphMode = positionMode;
        if (this.config.restoredPositions && typeof this.config.restoredPositions.entries === "function") {
          for (const [id, pos] of this.config.restoredPositions.entries()) {
            oldPositions.set(String(id), pos);
            const num = Number(id);
            if (Number.isFinite(num)) oldPositions.set(num, pos);
          }
        }
        this.parentToChildren = /* @__PURE__ */ new Map();
        this.childToParents = /* @__PURE__ */ new Map();
        const localBranchChildren = new Map();
        for (const p of rawParents) {
          p.parent_id = String(p.parent_id);
          p.child_id = String(p.child_id);
          if (!this.parentToChildren.has(p.parent_id)) this.parentToChildren.set(p.parent_id, /* @__PURE__ */ new Set());
          this.parentToChildren.get(p.parent_id).add(p.child_id);
          if (!this.childToParents.has(p.child_id)) this.childToParents.set(p.child_id, /* @__PURE__ */ new Set());
          this.childToParents.get(p.child_id).add(p.parent_id);
          if (!isFolderTagParentEdge(relevanceNodes.get(p.parent_id), relevanceNodes.get(p.child_id), p.effectiveLabel)) {
            if (!localBranchChildren.has(p.parent_id)) localBranchChildren.set(p.parent_id, new Set());
            localBranchChildren.get(p.parent_id).add(p.child_id);
          }
        }
        if (this.config.localTags) {
          const allowedNodeIds = /* @__PURE__ */ new Set();
          const localTagIds = this.config.localTags.map((t) => String(t.id));
          for (const id of localTagIds) {
            if (!allowedNodeIds.has(id)) {
              allowedNodeIds.add(id);
            }
            this.config.highlightNodeIds.add(id);
            const queue = [id];
            while (queue.length > 0) {
              const curr = queue.shift();
              const parents = this.childToParents.get(curr);
              if (parents) {
                for (const pid of parents) {
                  if (!allowedNodeIds.has(pid)) {
                    allowedNodeIds.add(pid);
                    queue.push(pid);
                  }
                }
              }
              const children = localBranchChildren.get(curr);
              if (children) {
                for (const cid of children) {
                  if (!allowedNodeIds.has(cid)) {
                    allowedNodeIds.add(cid);
                    queue.push(cid);
                  }
                }
              }
            }
          }
          rawTags = rawTags.filter((t) => t._isEntry || allowedNodeIds.has(String(t.id)));

          // Keep direct applied tags when the Entry is hidden, but only if
          // their membership label belongs to the active relation mode.
          if (this.config.preserveStandaloneAppliedTags === true) {
            const presentIds = new Set(rawTags.map((tag) => String(tag.id)));
            for (const localTag of this.config.localTags) {
              const localId = String(localTag.id);
              if (!matchingEntryTagIds.has(localId) && !standaloneTagIds.has(localId)) continue;
              if (!presentIds.has(localId)) {
                rawTags.push(localTag);
                presentIds.add(localId);
              }
            }
          }
        }
        rawTags = rawTags.filter(tag => !(focusedVariant && isEntryGraphNode(tag)) && !hiddenLabels.has(tag._isEntry ? "Entry" : "Tag"));
        const nodeMap = /* @__PURE__ */ new Map();
        this.nodes = rawTags.map((t) => {
          const standalonePosition = standalonePositions.get(String(t.id));
          const pendingPin = this._pendingPinPositions ? (this._pendingPinPositions.get(String(t.id)) || this._pendingPinPositions.get(Number(t.id)) || this._pendingPinPositions.get(t.id)) : null;
          const restoredPos = this.config.restoredPositions
            ? (this.config.restoredPositions.get(String(t.id)) || this.config.restoredPositions.get(Number(t.id)) || this.config.restoredPositions.get(t.id))
            : null;
          const old = pendingPin || standalonePosition || restoredPos || oldPositions.get(String(t.id)) || oldPositions.get(Number(t.id)) || oldPositions.get(t.id);
          const isPinned = pendingPin ? true : (standalonePosition ? true : (restoredPos && restoredPos.pinned !== undefined ? !!restoredPos.pinned : (old && old.pinned !== undefined ? !!old.pinned : false)));
          const n = {
            id: t.id,
            name: t.name,
            x: old ? old.x : (Math.random() - 0.5) * 400,
            y: old ? old.y : (Math.random() - 0.5) * 400,
            vx: old && Number.isFinite(old.vx) ? old.vx : 0,
            vy: old && Number.isFinite(old.vy) ? old.vy : 0,
            radius: 6,
            weight: 0,
            _isNew: !old,
            _isEntry: !!t._isEntry,
            rawId: t.rawId != null ? String(t.rawId) : (t._isEntry ? String(t.id) : undefined),
            entityType: t.entityType || (t._isEntry ? "entry" : undefined),
            properties: Object.assign({}, t.properties || {}),
            avatar: t._isEntry
              ? (normalizeEntryAvatar(t.avatar) || entryAvatarFromProperties(t.properties))
              : null,
            pinned: isPinned,
            hasPreset: !!(t.hasPreset || t.preset || t.properties && (t.properties.preset || t.properties.__preset))
          };
          nodeMap.set(String(t.id), n);
          const num = Number(t.id);
          if (Number.isFinite(num)) nodeMap.set(num, n);
          return n;
        });
        this.edges = rawParents.map((p) => {
          const sourceNode = nodeMap.get(String(p.parent_id)) || nodeMap.get(p.parent_id);
          const targetNode = nodeMap.get(String(p.child_id)) || nodeMap.get(p.child_id);
          return Object.assign({
            source: sourceNode,
            target: targetNode,
            relationType: p.relationType
          }, p);
        }).filter((e2) => e2.source && e2.target);
        this.calculateLevels();
        this.calculateLayout();
      }
      calculateLevels() {
        this.nodeLevels = new Map();
        const byId = new Map(this.nodes.map(node => [node.id, node]));
        const roots = [], unconnected = [];
        for (const node of this.nodes) {
          const hasParents = [...(this.childToParents.get(node.id) || [])].some(id => byId.has(id));
          const hasChildren = [...(this.parentToChildren.get(node.id) || [])].some(id => byId.has(id));
          if (!hasParents) (hasChildren ? roots : unconnected).push(node);
        }
        if (!roots.length && this.nodes.length && !unconnected.length) roots.push(this.nodes[0]);
        let maxLevel = 0;
        const queue = roots.map(node => ({ node, level: 0 }));
        for (let index = 0; index < queue.length; index++) {
          const { node, level } = queue[index];
          if (this.nodeLevels.has(node.id)) continue;
          maxLevel = Math.max(maxLevel, level);
          this.nodeLevels.set(node.id, level);
          for (const id of this.parentToChildren.get(node.id) || []) {
            if (byId.has(id)) queue.push({ node: byId.get(id), level: level + 1 });
          }
        }
        this.maxLevel = maxLevel;
        for (const node of unconnected) this.nodeLevels.set(node.id, 0);
      }
      calculateParentCentricLayout(levelSpacing) {
        const spacing = typeof this.config.nodeSpacing === "number" ? Math.max(0.05, this.config.nodeSpacing) : 1;
        const minimumWidth = 120 * spacing;
        const byId = new Map(this.nodes.map(node => [node.id, node]));
        const visited = new Set();
        // Explicit frames preserve the shared hierarchy layout without a call
        // stack depth limit when parentof components contain long chains.
        const calculateWidth = id => {
          const first = byId.get(id);
          if (!first || visited.has(id)) return first?.subtreeWidth || minimumWidth;
          const stack = [{ node: first, children: [...(this.parentToChildren.get(id) || [])], index: 0, width: 0 }];
          visited.add(id);
          while (stack.length) {
            const frame = stack[stack.length - 1];
            if (frame.index < frame.children.length) {
              const childId = frame.children[frame.index++], child = byId.get(childId);
              if (!child || visited.has(childId)) frame.width += child?.subtreeWidth || minimumWidth;
              else {
                visited.add(childId);
                stack.push({ node: child, children: [...(this.parentToChildren.get(childId) || [])], index: 0, width: 0 });
              }
            } else {
              frame.node.subtreeWidth = Math.max(minimumWidth, frame.width);
              stack.pop();
              if (stack.length) stack[stack.length - 1].width += frame.node.subtreeWidth;
            }
          }
          return first.subtreeWidth;
        };
        const roots = this.nodes.filter(node => (this.nodeLevels.get(node.id) || 0) === 0);
        const totalWidth = roots.reduce((width, node) => width + calculateWidth(node.id), 0);
        const positioned = new Set();
        let startSpread = -totalWidth / 2;
        for (const root of roots) {
          const stack = [{ node: root, spread: startSpread, depth: 0 }];
          startSpread += root.subtreeWidth || minimumWidth;
          while (stack.length) {
            const { node, spread, depth } = stack.pop();
            if (positioned.has(node.id)) continue;
            positioned.add(node.id);
            const center = spread + node.subtreeWidth / 2;
            const offset = depth - (this.maxLevel + 1) * levelSpacing / 2;
            node.targetX = this.config.orientation === "left-right" ? offset : center;
            node.targetY = this.config.orientation === "left-right" ? center : offset;
            let nextSpread = spread;
            const children = [];
            for (const id of this.parentToChildren.get(node.id) || []) {
              const child = byId.get(id);
              if (!child) continue;
              children.push({ node: child, spread: nextSpread, depth: depth + levelSpacing });
              nextSpread += child.subtreeWidth || minimumWidth;
            }
            for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
          }
        }
        for (const node of this.nodes) {
          if (node.targetX === undefined) {
            node.targetX = (Math.random() - 0.5) * 400;
            node.targetY = (Math.random() - 0.5) * 400;
          }
        }
      }
      calculateLayout() {
        for (const node of this.nodes) {
          node.weight = 0;
          node.radius = node._isEntry ? 8 : 6;
        }
        const levelFactor = typeof this.config.levelSpacing === "number" ? this.config.levelSpacing : 1;
        const baseLevelSpacing = levelFactor > 10 ? levelFactor : 150 * levelFactor;
        this.calculateParentCentricLayout(baseLevelSpacing);
        for (const node of this.nodes) {
          if (node.pinned) {
            node.targetX = node.x;
            node.targetY = node.y;
            node._isNew = false;
            continue;
          }
          if (node._isNew || this.snapAllNext) {
            node.x = node.targetX;
            node.y = node.targetY;
          }
          if (this.config.staticLayout) node.vx = node.vy = 0;
          node._isNew = false;
        }
        this.snapAllNext = false;
      }
      startSimulation() {
        if (this._suspended || this.animationFrameId != null) return;
        if (this.config.staticLayout) { this.render(); return; }
        const damping = 0.7;
        const maxVelocity = 15;
        const tick = () => {
          if (this._suspended) { this.animationFrameId = null; return; }
          const centerForce = typeof this.config.centerForce === "number" ? this.config.centerForce : 0.05;
          const repulsion = typeof this.config.repelForce === "number" ? this.config.repelForce : 1e3;
          const linkForce = typeof this.config.linkForce === "number" ? this.config.linkForce : 0;
          for (const node of this.nodes) {
            if (node.pinned) continue;
            if (node.targetX !== void 0 && node.targetY !== void 0) {
              const dx = node.targetX - node.x;
              const dy = node.targetY - node.y;
              node.vx += dx * centerForce;
              node.vy += dy * centerForce;
            }
          }
          if (repulsion !== 0) {
            for (let i = 0; i < this.nodes.length; i++) {
              for (let j = i + 1; j < this.nodes.length; j++) {
                const n1 = this.nodes[i];
                const n2 = this.nodes[j];
                let dx = n1.x - n2.x;
                let dy = n1.y - n2.y;
                if (dx === 0 && dy === 0) {
                  dx = Math.random() - 0.5;
                  dy = Math.random() - 0.5;
                }
                const distSq = dx * dx + dy * dy;
                if (distSq < 1e4) {
                  const dist = Math.sqrt(distSq);
                  const force = Math.min(repulsion / (distSq + 1), 10);
                  const fx = dx / dist * force;
                  const fy = dy / dist * force;
                  if (!n1.pinned) {
                    n1.vx += fx;
                    n1.vy += fy;
                  }
                  if (!n2.pinned) {
                    n2.vx -= fx;
                    n2.vy -= fy;
                  }
                }
              }
            }
          }
          if (linkForce > 0) {
            for (const edge of this.edges) {
              const dx = edge.target.x - edge.source.x;
              const dy = edge.target.y - edge.source.y;
              if (!edge.source.pinned) {
                edge.source.vx += dx * linkForce;
                edge.source.vy += dy * linkForce;
              }
              if (!edge.target.pinned) {
                edge.target.vx -= dx * linkForce;
                edge.target.vy -= dy * linkForce;
              }
            }
          }
          let maxDisplacement = 0;
          for (const node of this.nodes) {
            if (node !== this.draggedNode && !node.pinned) {
              const speedSq = node.vx * node.vx + node.vy * node.vy;
              if (speedSq > maxVelocity * maxVelocity) {
                const speed = Math.sqrt(speedSq);
                node.vx = node.vx / speed * maxVelocity;
                node.vy = node.vy / speed * maxVelocity;
              }
              node.vx *= damping;
              node.vy *= damping;
              if (Math.abs(node.vx) > 0.01 || Math.abs(node.vy) > 0.01) {
                node.x += node.vx;
                node.y += node.vy;
                const disp = Math.abs(node.vx) + Math.abs(node.vy);
                if (disp > maxDisplacement) maxDisplacement = disp;
              }
            }
          }
          this.render();
          if (maxDisplacement > 0.1 || this.draggedNode) {
            this.animationFrameId = requestAnimationFrame(tick);
          } else {
            this.animationFrameId = null;
          }
        };
        this.animationFrameId = requestAnimationFrame(tick);
      }
      drawGraph() {
        if (this._destroyed || !this.ctx || !this.canvas) return;
        this._prepareNodeImages();
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        const computedStyle = getComputedStyle(document.body);
        const nodeColor = computedStyle.getPropertyValue("--graph-node").trim() || "#a882ff";
        const lineColor = computedStyle.getPropertyValue("--graph-line").trim() || "#555555";
        const textNormal = computedStyle.getPropertyValue("--text-normal").trim() || "#ffffff";
        const nodeHoverColor = computedStyle.getPropertyValue("--interactive-accent").trim() || "#ff00ff";
        const appliedTagColor = nodeHoverColor;
        this.ctx.save();
        this.ctx.translate(this.transform.x, this.transform.y);
        this.ctx.scale(this.transform.scale, this.transform.scale);
        const lineThickness = typeof this.config.lineThickness === "number" ? this.config.lineThickness : 1;
        const fadeThreshold = typeof this.config.textFadeThreshold === "number" ? this.config.textFadeThreshold : 0.3;
        let focusNode = null;
        let connectedNodes = null;
        if (this.connectionFocusId) {
          focusNode = this.nodes.find((n) => n.id === this.connectionFocusId) || null;
          if (focusNode) {
            connectedNodes = /* @__PURE__ */ new Set([focusNode]);
            for (const edge of this.edges) {
              if (edge.source === focusNode) connectedNodes.add(edge.target);
              else if (edge.target === focusNode) connectedNodes.add(edge.source);
            }
          } else {
            this.connectionFocusId = null;
          }
        }
        const focusActive = !!connectedNodes;
        const dimAlpha = 0.12;
        const isEdgeFocused = (edge) => focusNode && (edge.source === focusNode || edge.target === focusNode);
        this.ctx.strokeStyle = lineColor;
        this.ctx.lineWidth = (1.5 * lineThickness) / this.transform.scale;
        this.ctx.globalAlpha = focusActive ? dimAlpha : 1;
        this.ctx.beginPath();
        for (const edge of this.edges) {
          if (edge.source._layoutOnly || edge.target._layoutOnly) continue;
          if (focusActive && isEdgeFocused(edge)) continue;
          if (!focusActive && this.hoveredNode && (edge.source === this.hoveredNode || edge.target === this.hoveredNode)) {
            continue;
          }
          this.ctx.beginPath();
          this.ctx.strokeStyle = resolveEdgeColor(edge, this.plugin?.graphEdgeColors, computedStyle, lineColor);
          this.ctx.moveTo(edge.source.x, edge.source.y);
          this.ctx.lineTo(edge.target.x, edge.target.y);
          this.ctx.stroke();
        }
        this.ctx.globalAlpha = 1;
        const emphasizeNode = focusActive ? focusNode : this.hoveredNode;
        if (emphasizeNode) {
          this.ctx.strokeStyle = nodeHoverColor;
          this.ctx.lineWidth = (3 * lineThickness) / this.transform.scale;
          this.ctx.beginPath();
          for (const edge of this.edges) {
            if (edge.source._layoutOnly || edge.target._layoutOnly) continue;
            if (edge.source === emphasizeNode || edge.target === emphasizeNode) {
              this.ctx.moveTo(edge.source.x, edge.source.y);
              this.ctx.lineTo(edge.target.x, edge.target.y);
            }
          }
          this.ctx.stroke();
        }
        const highlightNodeIds = this.config.highlightNodeIds instanceof Set ? this.config.highlightNodeIds : /* @__PURE__ */ new Set();
        for (const node of this.nodes) {
          if (node._layoutOnly) continue;
          const isApplied = highlightNodeIds.has(node.id);
          const dimmed = focusActive && !connectedNodes.has(node);
          this.ctx.globalAlpha = dimmed ? dimAlpha : 1;
          const drawRadius = this.getDrawRadius(node);
          const nodeImage = this._getNodeImage(node);
          const isRoot = this._isRootNode(node);
          if (nodeImage) {
            this._drawNodeImage(nodeImage, node.x, node.y, drawRadius, node.avatar || null);
            if (isRoot || node === focusNode || node === this.hoveredNode || isApplied) {
              this.ctx.save();
              this.ctx.beginPath();
              const shape = node.avatar ? (node.avatar.shape === "circle" ? "circle" : "rect") : (this.config.nodeShape || "circle");
              if (shape === "rounded-rect" && typeof this.ctx.roundRect === "function") {
                this.ctx.roundRect(node.x - drawRadius, node.y - drawRadius, drawRadius * 2, drawRadius * 2, drawRadius * 0.4);
              } else if (shape === "rect") {
                this.ctx.rect(node.x - drawRadius, node.y - drawRadius, drawRadius * 2, drawRadius * 2);
              } else {
                this.ctx.arc(node.x, node.y, drawRadius, 0, 2 * Math.PI);
              }
              if (node === focusNode || node === this.hoveredNode) {
                this.ctx.strokeStyle = nodeHoverColor;
                this.ctx.lineWidth = (isRoot ? 2.5 : 2) / this.transform.scale;
                if (isRoot) {
                  this.ctx.shadowColor = nodeHoverColor;
                  this.ctx.shadowBlur = node === focusNode ? 16 : 12;
                }
              } else if (isApplied) {
                this.ctx.strokeStyle = appliedTagColor;
                this.ctx.lineWidth = 2 / this.transform.scale;
              } else if (isRoot) {
                this.ctx.strokeStyle = "#1abc9c";
                this.ctx.lineWidth = 2.5 / this.transform.scale;
                this.ctx.shadowColor = "#1abc9c";
                this.ctx.shadowBlur = 10;
              }
              this.ctx.stroke();
              this.ctx.restore();
            }
            continue;
          }
          if (node._isEntry) {
            const entryColor = node === focusNode ? nodeHoverColor : node === this.hoveredNode ? nodeHoverColor : "#1abc9c";
            this.ctx.shadowColor = entryColor;
            this.ctx.shadowBlur = node === focusNode ? 16 : 12;
            this.ctx.fillStyle = entryColor;
            this.ctx.strokeStyle = "#fff";
            this.ctx.lineWidth = 1.5 / this.transform.scale;
            const r = drawRadius * 1.4;
            this.ctx.beginPath();
            this.ctx.moveTo(node.x, node.y - r);
            this.ctx.lineTo(node.x + r, node.y);
            this.ctx.lineTo(node.x, node.y + r);
            this.ctx.lineTo(node.x - r, node.y);
            this.ctx.closePath();
            if (node._temporaryCanvasRoot) {
              this.ctx.save();
              this.ctx.strokeStyle = entryColor;
              this.ctx.lineCap = "round";
              this.ctx.setLineDash([0, 3 / this.transform.scale]);
              this.ctx.stroke();
              this.ctx.restore();
            } else {
              this.ctx.fill();
              this.ctx.stroke();
            }
          } else {
            this.ctx.beginPath();
            const shape = this.config.nodeShape || "circle";
            if (shape === "rounded-rect" && typeof this.ctx.roundRect === "function") {
              this.ctx.roundRect(node.x - drawRadius, node.y - drawRadius, drawRadius * 2, drawRadius * 2, drawRadius * 0.4);
            } else if (shape === "rect") {
              this.ctx.rect(node.x - drawRadius, node.y - drawRadius, drawRadius * 2, drawRadius * 2);
            } else {
              this.ctx.arc(node.x, node.y, drawRadius, 0, 2 * Math.PI);
            }
            if (node === focusNode) {
              this.ctx.shadowColor = nodeHoverColor;
              this.ctx.shadowBlur = 14;
              this.ctx.fillStyle = nodeHoverColor;
            } else if (isApplied) {
              this.ctx.shadowColor = appliedTagColor;
              this.ctx.shadowBlur = 10;
              this.ctx.fillStyle = appliedTagColor;
            } else {
              this.ctx.shadowBlur = 0;
              const isConnected = focusActive && connectedNodes.has(node);
              this.ctx.fillStyle = node === this.hoveredNode || isConnected ? nodeHoverColor : nodeColor;
            }
            this.ctx.fill();
          }
        }
        this.ctx.shadowBlur = 0;
        this.ctx.globalAlpha = 1;
        let hoverVisibleNodes = /* @__PURE__ */ new Set();
        if (this.transform.scale <= fadeThreshold && this.hoveredNode) {
          hoverVisibleNodes.add(this.hoveredNode);
          let currentLevel = [this.hoveredNode];
          let depth = this.plugin.tagGraphHoverDepth !== void 0 ? this.plugin.tagGraphHoverDepth : 1;
          if (depth >= 5) depth = 9999;
          for (let i = 0; i < depth; i++) {
            let nextLevel = [];
            for (const node of currentLevel) {
              for (const edge of this.edges) {
                let neighbor = null;
                if (edge.source === node) neighbor = edge.target;
                else if (edge.target === node) neighbor = edge.source;
                if (neighbor && !hoverVisibleNodes.has(neighbor)) {
                  hoverVisibleNodes.add(neighbor);
                  nextLevel.push(neighbor);
                }
              }
            }
            if (nextLevel.length === 0) break;
            currentLevel = nextLevel;
          }
        }
        const nodeTextScale = typeof this.config.nodeTextSize === "number" ? this.config.nodeTextSize : 1;
        const showEntryLabels = this._isHouseGraph() || this.config.showEntryLabels === true;
        if (focusActive) {
          this.ctx.textAlign = "center";
          for (const node of connectedNodes) {
            if (node._temporaryCanvasRoot || (node._isEntry && !showEntryLabels)) continue;
            const drawRadius = this.getDrawRadius(node);
            if (node === focusNode) {
              this.ctx.fillStyle = nodeHoverColor;
            } else {
              this.ctx.fillStyle = textNormal;
            }
            let fontStr = `${(12 * nodeTextScale) / this.transform.scale}px sans-serif`;
            if (node === focusNode) fontStr = `bold ${fontStr}`;
            if (node.hasPreset) fontStr = `italic ${fontStr}`;
            this.ctx.font = fontStr;
            const textY = node.y + drawRadius + (14 * nodeTextScale) / this.transform.scale;
            if (!node._isEntry) this._drawInsideNodeLabel(node, drawRadius, nodeTextScale);
            else this.ctx.fillText(node.name || "", node.x, textY);
            if (node._isEntry && node.hasPreset) {
              const metrics = this.ctx.measureText(node.name || "");
              const textWidth = metrics.width;
              this.ctx.beginPath();
              this.ctx.moveTo(node.x - textWidth / 2, textY + 2 / this.transform.scale);
              this.ctx.lineTo(node.x + textWidth / 2, textY + 2 / this.transform.scale);
              this.ctx.strokeStyle = this.ctx.fillStyle;
              this.ctx.lineWidth = 1 / this.transform.scale;
              this.ctx.stroke();
            }
          }
        } else if (this.transform.scale > fadeThreshold || this.hoveredNode) {
          this.ctx.textAlign = "center";
          for (const node of this.nodes) {
            if (node._temporaryCanvasRoot || (node._isEntry && !showEntryLabels)) continue;
            const isApplied = highlightNodeIds.has(node.id);
            const drawRadius = this.getDrawRadius(node);
            if (this.transform.scale > fadeThreshold || isApplied || hoverVisibleNodes.has(node)) {
              if (isApplied) {
                this.ctx.fillStyle = appliedTagColor;
              } else {
                this.ctx.fillStyle = textNormal;
              }
              let fontStr = `${(12 * nodeTextScale) / this.transform.scale}px sans-serif`;
              if (isApplied) fontStr = `bold ${fontStr}`;
              if (node.hasPreset) fontStr = `italic ${fontStr}`;
              this.ctx.font = fontStr;
              const textY = node.y + drawRadius + (14 * nodeTextScale) / this.transform.scale;
              if (!node._isEntry) this._drawInsideNodeLabel(node, drawRadius, nodeTextScale);
              else this.ctx.fillText(node.name || "", node.x, textY);
              if (node._isEntry && node.hasPreset) {
                const metrics = this.ctx.measureText(node.name || "");
                const textWidth = metrics.width;
                this.ctx.beginPath();
                this.ctx.moveTo(node.x - textWidth / 2, textY + 2 / this.transform.scale);
                this.ctx.lineTo(node.x + textWidth / 2, textY + 2 / this.transform.scale);
                this.ctx.strokeStyle = this.ctx.fillStyle;
                this.ctx.lineWidth = 1 / this.transform.scale;
                this.ctx.stroke();
              }
            }
          }
        }
        this.ctx.restore();
      }

      _isRootNode(node) {
        if (!node) return false;
        if (node._temporaryCanvasRoot) return true;
        const currentEntryId = this.entryId != null ? this.entryId : (this.config && this.config.entryId);
        if (currentEntryId != null) {
          const cleanCurrent = String(currentEntryId);
          const cleanRaw = node.rawId != null ? String(node.rawId) : null;
          const cleanId = node.id != null ? String(node.id) : null;
          if (cleanRaw != null && tagStudioSameEntryId(cleanRaw, cleanCurrent)) return true;
          if (cleanId != null && tagStudioSameEntryId(cleanId, cleanCurrent)) return true;
          return false;
        }
        if (this.config && this.config.fullGraph) return false;
        return !!node._isEntry;
      }

      _nodeImageUrl(node) {
        if (!node) return null;
        const avatar = node.avatar && node.avatar.imagePath ? node.avatar : null;
        if (!avatar && !this.config.fullGraph) return null;
        if (!avatar && (!this.config.useNodeImages || node.imageReference == null)) return null;
        return resolveGraphNodeImageUrl(avatar ? avatar.imagePath : node.imageReference, this.plugin && this.plugin.app && this.plugin.app.vault, this.plugin && this.plugin.app && this.plugin.app.metadataCache);
      }

      _prepareNodeImages() {
        if (!this.nodeImageCache) return;
        const scene = new Set(), candidates = new Map();
        const urls = this._nodeImageUrls = new WeakMap();
        const width = this.canvas?.width || 0, height = this.canvas?.height || 0;
        const scale = this.transform.scale;
        for (const node of this.nodes) {
          if (node._layoutOnly) continue;
          const url = this._nodeImageUrl(node);
          if (!url) continue;
          scene.add(url);
          const x = node.x * scale + this.transform.x, y = node.y * scale + this.transform.y;
          const radius = this.getDrawRadius(node) * scale;
          const dx = Math.max(-x - radius, x - radius - width, 0);
          const dy = Math.max(-y - radius, y - radius - height, 0);
          const visible = width > 0 && height > 0 && dx === 0 && dy === 0;
          const loadable = width > 0 && height > 0 && dx <= width && dy <= height;
          if (!loadable) continue;
          urls.set(node, url);
          const previous = candidates.get(url);
          const distance = dx * dx + dy * dy;
          if (!previous || visible || distance < previous.distance) {
            candidates.set(url, { visible: visible || previous?.visible === true, distance });
          }
        }
        // Preload at most one viewport beyond each edge. Prefer the nearest
        // offscreen references so a large scene cannot continually reload evictions.
        const requests = this._nodeImageRequests = new Set();
        const visibleUrls = this._nodeImageVisible = new Set();
        const offscreen = [];
        for (const [url, candidate] of candidates) {
          if (candidate.visible) { requests.add(url); visibleUrls.add(url); }
          else offscreen.push([url, candidate.distance]);
        }
        offscreen.sort((a, b) => a[1] - b[1]);
        for (const [url] of offscreen.slice(0, OFFSCREEN_IMAGE_LIMIT)) requests.add(url);
        for (const [url, record] of this.nodeImageCache) {
          if (!scene.has(url)) {
            this._releaseNodeImage(record);
            this.nodeImageCache.delete(url);
          } else record.visible = visibleUrls.has(url);
        }
        const reserved = [...requests].filter(url => !visibleUrls.has(url) && !this.nodeImageCache.has(url)).length;
        this._trimNodeImages(reserved);
      }

      _releaseNodeImage(record) {
        const image = record.image;
        record.image = null;
        record.loaded = false;
        if (!image) return;
        image.onload = null;
        image.onerror = null;
        if (typeof image.removeAttribute === "function") image.removeAttribute("src");
        else image.src = "";
      }

      _trimNodeImages(reserved = 0) {
        const offscreen = [...this.nodeImageCache].filter(([, record]) => !record.visible)
          .sort((a, b) => Number(this._nodeImageRequests?.has(a[0])) - Number(this._nodeImageRequests?.has(b[0]))
            || a[1].lastUsed - b[1].lastUsed);
        while (offscreen.length + reserved > OFFSCREEN_IMAGE_LIMIT) {
          const [url, record] = offscreen.shift();
          this._releaseNodeImage(record);
          this.nodeImageCache.delete(url);
        }
        let bytes = offscreen.reduce((total, [, record]) => total + (record.image ? record.bytes : 0), 0);
        for (const [, record] of offscreen) {
          if (bytes <= OFFSCREEN_IMAGE_BYTES) break;
          if (!record.image || !record.bytes) continue;
          bytes -= record.bytes;
          // Keep the small size estimate until count eviction, preventing an
          // oversized offscreen reference from loading again on every frame.
          this._releaseNodeImage(record);
        }
        this._nodeImageOffscreenBytes = bytes;
      }

      _getNodeImage(node) {
        if (this._destroyed || typeof Image === "undefined") return null;
        const url = this._nodeImageUrls?.get(node);
        if (!url || !this._nodeImageRequests?.has(url)) return null;
        let record = this.nodeImageCache.get(url);
        if (!record) {
          record = { image: null, loaded: false, failed: false, bytes: 0, lastUsed: 0,
            visible: false };
          this.nodeImageCache.set(url, record);
        }
        record.visible = this._nodeImageVisible.has(url);
        record.lastUsed = ++this._nodeImageClock;
        if (!record.image && !record.failed) {
          if (!record.visible && record.bytes > 0) {
            if ((this._nodeImageOffscreenBytes || 0) + record.bytes > OFFSCREEN_IMAGE_BYTES) return null;
          }
          const image = new Image();
          record.image = image;
          if (!record.visible) this._nodeImageOffscreenBytes = (this._nodeImageOffscreenBytes || 0) + record.bytes;
          const active = () => !this._destroyed && this.nodeImageCache.get(url) === record && record.image === image;
          image.onload = () => {
            if (!active()) return;
            record.loaded = true;
            record.bytes = (image.naturalWidth || image.width || 0) * (image.naturalHeight || image.height || 0) * 4;
            if (!record.visible) this._trimNodeImages();
            if (record.visible && this.canvas) this.render();
          };
          image.onerror = () => {
            if (!active()) return;
            record.failed = true;
            this._releaseNodeImage(record);
            if (record.visible && this.canvas) this.render();
          };
          image.src = url;
        }
        return record.loaded && !record.failed ? record.image : null;
      }

      clearNodeImages() {
        for (const record of this.nodeImageCache?.values() || []) this._releaseNodeImage(record);
        this.nodeImageCache?.clear();
        this._nodeImageRequests = null;
        this._nodeImageVisible = null;
        this._nodeImageUrls = null;
        this._nodeImageOffscreenBytes = 0;
      }

      invalidateNodeImage(reference) {
        const url = resolveGraphNodeImageUrl(reference, this.plugin && this.plugin.app && this.plugin.app.vault, this.plugin && this.plugin.app && this.plugin.app.metadataCache);
        const record = url && this.nodeImageCache.get(url);
        if (record) {
          this._releaseNodeImage(record);
          this.nodeImageCache.delete(url);
        }
      }

      _drawInsideNodeLabel(node, radius, textScale) {
        const ctx = this.ctx;
        const scale = this.transform.scale;
        const fontSize = 12 * textScale / scale;
        ctx.font = `${node.hasPreset ? "italic " : ""}${ctx.font.includes("bold") ? "bold " : ""}${fontSize}px sans-serif`;
        const text = String(node.name || "").replace(/\s+/g, " ").trim();
        if (!text) return;
        // Prefer the node's interior width, with a readable minimum for small
        // nodes. Keep every character rather than truncating lengthy names.
        const maxWidth = Math.max(radius * 1.6, fontSize * 6);
        const lines = [];
        let remaining = text;
        while (remaining) {
          let length = 0;
          for (const char of remaining) {
            if (ctx.measureText(remaining.slice(0, length) + char).width > maxWidth) break;
            length += char.length;
          }
          if (!length) length = [...remaining][0].length;
          if (length < remaining.length) {
            const space = remaining.slice(0, length + 1).lastIndexOf(" ");
            if (space > 0) length = space;
          }
          lines.push(remaining.slice(0, length).trimEnd());
          remaining = remaining.slice(length).trimStart();
        }
        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
        const outlineWidth = Math.min(2.5 / scale, fontSize * 0.2);
        ctx.lineWidth = outlineWidth;
        ctx.lineJoin = "round";
        for (let i = 0; i < lines.length; i++) {
          const y = node.y + (i - (lines.length - 1) / 2) * fontSize * 1.15;
          ctx.strokeText(lines[i], node.x, y);
          ctx.fillText(lines[i], node.x, y);
          if (node.hasPreset) {
            const width = ctx.measureText(lines[i]).width;
            ctx.beginPath();
            ctx.moveTo(node.x - width / 2, y + fontSize * 0.5);
            ctx.lineTo(node.x + width / 2, y + fontSize * 0.5);
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = Math.min(1 / scale, fontSize * 0.08);
            ctx.stroke();
            ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
            ctx.lineWidth = outlineWidth;
          }
        }
        ctx.restore();
      }
      _drawNodeImage(image, x, y, radius, avatar = null) {
        const sourceWidth = image.naturalWidth || image.width;
        const sourceHeight = image.naturalHeight || image.height;
        if (!sourceWidth || !sourceHeight) return;
        const crop = avatar && avatar.crop || { x: 0, y: 0, width: 1, height: 1 };
        const sourceX = sourceWidth * crop.x;
        const sourceY = sourceHeight * crop.y;
        const cropWidth = sourceWidth * crop.width;
        const cropHeight = sourceHeight * crop.height;
        this.ctx.save();
        this.ctx.beginPath();
        const shape = avatar ? (avatar.shape === "circle" ? "circle" : "rect") : (this.config.nodeShape || "circle");
        if (shape === "rounded-rect" && typeof this.ctx.roundRect === "function") {
          this.ctx.roundRect(x - radius, y - radius, radius * 2, radius * 2, radius * 0.4);
        } else if (shape === "rect") {
          this.ctx.rect(x - radius, y - radius, radius * 2, radius * 2);
        } else {
          this.ctx.arc(x, y, radius, 0, 2 * Math.PI);
        }
        this.ctx.clip();
        this.ctx.drawImage(image, sourceX, sourceY, cropWidth, cropHeight, x - radius, y - radius, radius * 2, radius * 2);
        this.ctx.restore();
      }

  initializeEditorState(editorView, config) {
    this.editorView = editorView;
    this.selectedNode = null;
    this.selectedEdge = null;
    this.hoveredEdge = null;
    this._edgeInsertionSession = null;
    // Entry context (set for sidebar widget / entry-focus graph) enables presets.
    this.entryId = config.entryId != null ? config.entryId : null;
    this.canvasPath = config.canvasPath || "";
    this.nodeId = config.nodeId || "";
    // Modified-click multi-select and create-and-connect handle state.
    this.selectedNodeIds = new Set();
    this._connectDrag = null;
    this._handleHoverNode = null;
    this._pendingPinPositions = new Map();
    this._createdTagIds = new Set();
    this._createdHierarchyEdgeKeys = new Set();
    this._emptyCanvasClick = null;
    this._groupDragAnchor = null;
  }

  initInteraction(...args) {
    return new GraphInteractionController(this).initInteraction(...args);
  }

  _getInsertionEdgeAt(mx, my) {
    if (this.getNodeAt(mx, my) || this._getHandleAt(mx, my)) return null;
    for (const edge of this.edges) {
      if (!edge.source || !edge.target || edge.source._layoutOnly || edge.target._layoutOnly) continue;
      const x = (edge.source.x + edge.target.x) / 2 * this.transform.scale + this.transform.x;
      const y = (edge.source.y + edge.target.y) / 2 * this.transform.scale + this.transform.y;
      if ((mx - x) ** 2 + (my - y) ** 2 <= 100) return edge;
    }
    return null;
  }

  _drawInsertionTarget(style) {
    const edge = this.hoveredEdge;
    if (!edge || !this.edges.includes(edge) || edge.source._layoutOnly || edge.target._layoutOnly) return;
    const x = (edge.source.x + edge.target.x) / 2, y = (edge.source.y + edge.target.y) / 2;
    const scale = this.transform.scale;
    if (this.getNodeAt(x * scale + this.transform.x, y * scale + this.transform.y)
      || this._getHandleAt(x * scale + this.transform.x, y * scale + this.transform.y)) return;
    this.ctx.save();
    this.ctx.beginPath(); this.ctx.arc(x, y, 10 / scale, 0, Math.PI * 2);
    this.ctx.fillStyle = style.getPropertyValue("--background-primary").trim() || "#222";
    this.ctx.fill();
    this.ctx.strokeStyle = style.getPropertyValue("--interactive-accent").trim() || "#888";
    this.ctx.lineWidth = 1.5 / scale; this.ctx.stroke();
    this.ctx.beginPath();
    this.ctx.moveTo(x - 4 / scale, y); this.ctx.lineTo(x + 4 / scale, y);
    this.ctx.moveTo(x, y - 4 / scale); this.ctx.lineTo(x, y + 4 / scale);
    this.ctx.stroke(); this.ctx.restore();
  }

  _beginEdgeInsertion(...args) {
    return new GraphInteractionController(this)._beginEdgeInsertion(...args);
  }

  _handleRemoveKey(...args) {
    return new GraphInteractionController(this)._handleRemoveKey(...args);
  }

  getEdgeAt(mouseX, mouseY) {
    const simX = (mouseX - this.transform.x) / this.transform.scale;
    const simY = (mouseY - this.transform.y) / this.transform.scale;
    const threshold = 8 / this.transform.scale;
    for (const edge of this.edges) {
      if (!edge.source || !edge.target || edge.source._layoutOnly || edge.target._layoutOnly) continue;
      const ax = edge.source.x, ay = edge.source.y;
      const bx = edge.target.x, by = edge.target.y;
      const abx = bx - ax, aby = by - ay;
      const lenSq = abx * abx + aby * aby;
      if (lenSq === 0) continue;
      let t = ((simX - ax) * abx + (simY - ay) * aby) / lenSq;
      t = Math.max(0, Math.min(1, t));
      const px = ax + t * abx - simX, py = ay + t * aby - simY;
      if (px * px + py * py < threshold * threshold) return edge;
    }
    return null;
  }

  // ─── Coordinate helpers ────────────────────────────────────────────────
  _screenToSim(mx, my) {
    return { x: (mx - this.transform.x) / this.transform.scale, y: (my - this.transform.y) / this.transform.scale };
  }

  _cancelPendingEmptyCanvasClick(...args) {
    return new GraphInteractionController(this)._cancelPendingEmptyCanvasClick(...args);
  }

  _finishEmptyCanvasSingleClick(...args) {
    return new GraphInteractionController(this)._finishEmptyCanvasSingleClick(...args);
  }

  _handleEmptyCanvasClick(...args) {
    return new GraphInteractionController(this)._handleEmptyCanvasClick(...args);
  }

  _nodeToScreen(node) {
    return { x: node.x * this.transform.scale + this.transform.x, y: node.y * this.transform.scale + this.transform.y };
  }

  // ─── N/E/S/W connect handles (create-and-connect) ─────────────────────
  _getHandlePositions(node) {
    if (!node) return [];
    const r = this.getDrawRadius(node);
    const gap = 8 / (this.transform.scale || 1);
    const d = r + gap;
    return [
      { dir: "n", x: node.x, y: node.y - d },
      { dir: "e", x: node.x + d, y: node.y },
      { dir: "s", x: node.x, y: node.y + d },
      { dir: "w", x: node.x - d, y: node.y }
    ];
  }

  _nodesForHandleHit(simX, simY) {
    const candidates = [];
    const push = (n) => { if (n && !n._layoutOnly && !candidates.includes(n)) candidates.push(n); };
    push(this.hoveredNode);
    push(this._handleHoverNode);
    push(this.selectedNode);
    if (this._connectDrag && this._connectDrag.source) push(this._connectDrag.source);
    for (const id of this.selectedNodeIds || []) {
      push((this.nodes || []).find((n) => n && n.id === id));
    }
    const nearPad = 24 / (this.transform.scale || 1);
    for (const node of this.nodes || []) {
      if (!node || node._layoutOnly) continue;
      const dx = simX - node.x, dy = simY - node.y;
      const near = this.getDrawRadius(node) + nearPad;
      if (dx * dx + dy * dy <= near * near) push(node);
    }
    return candidates;
  }

  _getHandleAt(mx, my) {
    const sim = this._screenToSim(mx, my);
    const hitR = 6 / (this.transform.scale || 1);
    const hitR2 = hitR * hitR;
    for (const node of this._nodesForHandleHit(sim.x, sim.y)) {
      const nodeR = this.getDrawRadius(node);
      const dxNode = sim.x - node.x, dyNode = sim.y - node.y;
      const distToNodeSq = dxNode * dxNode + dyNode * dyNode;
      for (const h of this._getHandlePositions(node)) {
        const dx = sim.x - h.x, dy = sim.y - h.y;
        const distToHandleSq = dx * dx + dy * dy;
        if (distToHandleSq <= hitR2) {
          if (distToNodeSq <= nodeR * nodeR) {
            continue;
          }
          return { node, dir: h.dir, x: h.x, y: h.y };
        }
      }
    }
    return null;
  }

  _isFocusedConfiguredRelations() {
    return isFocusedConfiguredRelations(this.plugin, this.config.surfaceId, this.config.graphMode);
  }

  _updateFocusedCameraContext() {
    const focused = this._isFocusedConfiguredRelations();
    const entryId = this.editorView?._focusedSelectedCardId ?? this.editorView?._entryId ?? this.config.entryId;
    const context = focused ? String(entryId) : null;
    const previous = this._focusedCameraContext;
    this._focusedCameraContext = context;
    if (!focused || previous === context || (previous === undefined && this.config.transform)) return;
    // Entering this variant or changing Entry reframes even after manual pan.
    this.houseCameraManuallyMoved = false;
    this.centerView();
  }

  _isHouseGraph() {
    return this.config.surfaceId === "house-widget" ||
      this.config.surfaceId === GRAPH_SURFACE_HOUSE_WIDGET ||
      (this.editorView && this.editorView.constructor && (this.editorView.constructor.name === "HouseGraphSidebarWidget" || this.editorView._isHouseGraphWidget));
  }

  _finishConnectDrag(...args) {
    return new GraphEditController(this)._finishConnectDrag(...args);
  }

  _getKnownRelTypes(...args) {
    return new GraphEditController(this)._getKnownRelTypes(...args);
  }

  _promptEdgeType(...args) {
    return new GraphEditController(this)._promptEdgeType(...args);
  }

  _chooseGraphPalette(...args) {
    return new GraphEditController(this)._chooseGraphPalette(...args);
  }

  _getSharedGraphEdgeLabel(...args) {
    return new GraphEditController(this)._getSharedGraphEdgeLabel(...args);
  }

  _getSharedGraphEdgeDisplayLabel(...args) {
    return new GraphEditController(this)._getSharedGraphEdgeDisplayLabel(...args);
  }

  _getSharedGraphEdgeChoices(...args) {
    return new GraphEditController(this)._getSharedGraphEdgeChoices(...args);
  }

  _usesAutomaticSharedGraphEdgeReturn(...args) {
    return new GraphEditController(this)._usesAutomaticSharedGraphEdgeReturn(...args);
  }

  async _chooseSharedGraphEdge(...args) {
    return new GraphEditController(this)._chooseSharedGraphEdge(...args);
  }

  async _resolveTagSelection(...args) {
    return new GraphEditController(this)._resolveTagSelection(...args);
  }

  async _chooseNewTagPreset(...args) {
    return new GraphEditController(this)._chooseNewTagPreset(...args);
  }

  async _chooseExistingTagPreset(...args) {
    return new GraphEditController(this)._chooseExistingTagPreset(...args);
  }

  async _chooseEdgeType(...args) {
    return new GraphEditController(this)._chooseEdgeType(...args);
  }

  _beginTagSelection(...args) {
    return new GraphEditController(this)._beginTagSelection(...args);
  }

  _beginCreateAndConnect(...args) {
    return new GraphEditController(this)._beginCreateAndConnect(...args);
  }

  _beginCreateStandalone(...args) {
    return new GraphEditController(this)._beginCreateStandalone(...args);
  }

  _getNodeLabelChoices(...args) {
    return new GraphEditController(this)._getNodeLabelChoices(...args);
  }

  async _chooseNodeLabelType(...args) {
    return new GraphEditController(this)._chooseNodeLabelType(...args);
  }

  async _resolveFullGraphNodeSelection(...args) {
    return new GraphEditController(this)._resolveFullGraphNodeSelection(...args);
  }

  async _resolveHouseEntrySelection(...args) {
    return new GraphEditController(this)._resolveHouseEntrySelection(...args);
  }

  _beginFullGraphNodeCreation(...args) {
    return new GraphEditController(this)._beginFullGraphNodeCreation(...args);
  }

  async _proceedToEdgeType(...args) {
    return new GraphEditController(this)._proceedToEdgeType(...args);
  }

  commitStandaloneSelection(...args) {
    return new GraphEditController(this).commitStandaloneSelection(...args);
  }

  _createTagInstanceAndEdge(...args) {
    return new GraphEditController(this)._createTagInstanceAndEdge(...args);
  }

  _paintConnectHandles(ctx, accentColor) {
    const nodesToShow = new Set();
    const add = (n) => { if (n && !n._layoutOnly) nodesToShow.add(n); };
    add(this.hoveredNode);
    add(this._handleHoverNode);
    add(this.selectedNode);
    if (this._connectDrag && this._connectDrag.source) add(this._connectDrag.source);
    for (const id of this.selectedNodeIds || []) {
      add((this.nodes || []).find((n) => n && n.id === id));
    }
    const hr = 4 / (this.transform.scale || 1);
    for (const node of nodesToShow) {
      for (const h of this._getHandlePositions(node)) {
        ctx.beginPath();
        ctx.arc(h.x, h.y, hr, 0, 2 * Math.PI);
        ctx.fillStyle = accentColor;
        ctx.globalAlpha = 0.95;
        ctx.fill();
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 1.25 / (this.transform.scale || 1);
        ctx.globalAlpha = 0.9;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    if (this._connectDrag && this._connectDrag.source && this._connectDrag.currentSim) {
      const s = this._connectDrag.source;
      const t = this._connectDrag.currentSim;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(t.x, t.y);
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 2 / (this.transform.scale || 1);
      ctx.setLineDash([5 / (this.transform.scale || 1), 4 / (this.transform.scale || 1)]);
      ctx.globalAlpha = 0.85;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
  }

  // ─── Focused / Selected node state ──────────────────────────────────────
  get focusedSelectedNode() {
    return this.selectedNode;
  }
  set focusedSelectedNode(val) {
    this.selectedNode = val;
  }

  get focusedSelectedNodeIds() {
    return this.selectedNodeIds;
  }
  set focusedSelectedNodeIds(val) {
    this.selectedNodeIds = val instanceof Set ? val : new Set(val || []);
  }

  setFocusedSelectedNode(node) {
    return this._selectNode(node);
  }

  setFocusedSelectedNodeIds(ids) {
    return this._setSelectedNodeIds(ids);
  }

  _setSelectedNodeIds(ids) {
    this.selectedNodeIds = ids instanceof Set ? ids : new Set(ids || []);
    if (this.selectedNodeIds.size === 1) {
      const only = this.nodes.find((n) => this.selectedNodeIds.has(n.id));
      if (only) {
        this._selectNode(only);
        return;
      }
    }
    this.render();
  }

  _toggleNodeInSelection(node) {
    if (!node) return;
    const next = new Set(this.selectedNodeIds);
    if (next.has(node.id)) next.delete(node.id);
    else next.add(node.id);
    this._setSelectedNodeIds(next);
    if (next.size === 1) {
      const only = this.nodes.find((n) => next.has(n.id));
      if (only) this._selectNode(only);
    } else if (this.editorView && typeof this.editorView.clearInspector === "function" && next.size !== 1) {
      this.editorView.clearInspector();
    }
  }

  clearSelection() {
    this.selectedNode = null;
    this.selectedEdge = null;
    this._setSelectedNodeIds(new Set());
    if (this.editorView) this.editorView.clearInspector();
  }

  _selectNode(node) {
    if (node?._temporaryCanvasRoot) {
      this.selectedNode = node;
      this.selectedEdge = null;
      this.selectedNodeIds = new Set([node.id]);
      this.render();
      const { canvasPath, node: card } = this.config.temporaryCanvasRoot;
      this.editorView?.setEntryInspector?.({ name: "", properties: {}, canvas_path: canvasPath,
        node_id: card.id, node_type: card.type, temporaryCanvasRoot: true });
      return;
    }
    if (this.config.fullGraph && this.editorView && typeof this.editorView.setFullGraphNodeInspector === "function") {
      this.selectedNode = node; this.selectedEdge = null; this.selectedNodeIds = new Set([node.id]); this.render(); this.editorView.setFullGraphNodeInspector(node); return;
    }
    this.selectedNode = node;
    this.selectedEdge = null;
    if (node && !this.selectedNodeIds.has(node.id) && this.selectedNodeIds.size <= 1) {
      this.selectedNodeIds = new Set([node.id]);
    }
    this.render();
    if (!this.editorView || !this.plugin || !this.plugin.db) return;
    if (String(node.id).startsWith("entry:") || node.entityType === "entry") {
      const entryId = node.rawId != null
        ? String(node.rawId)
        : (String(node.id).startsWith("entry:") ? String(node.id).replace("entry:", "") : String(node.id));
      const entryRaw = (this.plugin.db.data.entries || []).find((e) => String(e.id) === entryId || String(e.node_id) === entryId);
      const p = Object.assign({}, (entryRaw && entryRaw.properties) || node.properties || {});
      delete p["<id>"]; delete p["_id"]; delete p.id;
      const entryState = {
        ...(entryRaw || {}),
        id: (entryRaw && entryRaw.id) || entryId,
        entryId: (entryRaw && entryRaw.id) || entryId,
        nodeId: (entryRaw && entryRaw.node_id) || entryId,
        // An empty stored name is intentional, not a missing display label.
        // Inspector values must never inherit IDs from graph projections.
        name: entryRaw ? String(entryRaw.name == null ? "" : entryRaw.name) : "",
        properties: p,
        avatar: normalizeEntryAvatar(entryRaw && entryRaw.avatar)
          || entryAvatarFromProperties(entryRaw && entryRaw.properties)
          || normalizeEntryAvatar(node.avatar)
      };
      if (typeof this.editorView.setEntryInspector === "function") {
        this.editorView.setEntryInspector(entryState);
      }
      return;
    }
    const rawTagId = node.rawId != null
      ? String(node.rawId)
      : (String(node.id).startsWith("tag:") ? String(node.id).replace("tag:", "") : String(node.id));
    // Same-named instances are different records. A name match must never
    // redirect an instance's inspector (or its Remove action) to a preset.
    const tagRaw = (this.plugin.db.data.tags || []).find((t) => String(t.id) === rawTagId || String(t.id) === String(node.id));
    if (tagRaw) {
      const selectedTag = typeof this.plugin.getTagDefinitionById === "function"
        ? (this.plugin.getTagDefinitionById(tagRaw.id) || tagRaw)
        : tagRaw;
      // The embedded DB exposes db.data as a frozen post-COMMIT projection.
      // Inspector edits keep their own transient copy; saving is routed through
      // the DB-first methods below rather than mutating a projection record.
      const p = Object.assign({}, selectedTag.properties || node.properties || {});
      delete p["<id>"]; delete p["_id"]; delete p.id;
      const tagDef = Object.assign({}, selectedTag, {
        id: String(selectedTag.id),
        properties: p
      });
      if (typeof this.editorView.setNodeInspector === "function") {
        this.editorView.setNodeInspector(tagDef);
      }
    } else {
      const p = Object.assign({}, node.properties || {});
      delete p["<id>"]; delete p["_id"]; delete p.id;
      const tagDef = {
        id: rawTagId,
        name: node.name || node.label || rawTagId,
        label: node.label || node.entityType || "Tag",
        properties: p
      };
      if (typeof this.editorView.setNodeInspector === "function") {
        this.editorView.setNodeInspector(tagDef);
      }
    }
  }

  _selectEdge(edge) {
    if (this.config.fullGraph && this.editorView && typeof this.editorView.setFullGraphEdgeInspector === "function") {
      this.selectedNode = null; this.selectedEdge = edge; this.render(); this.editorView.setFullGraphEdgeInspector(edge); return;
    }
    this.selectedNode = null;
    this.selectedEdge = edge;
    this.render();
    if (!this.editorView || !this.plugin || !this.plugin.db) return;
    const isTypedRelation = edge.edgeKind === "instance_attr" || edge.edgeKind === "permanent_attr";
    const data = this.plugin.db.data || {};
    const sourceId = String(edge.source.rawId != null ? edge.source.rawId : edge.source.id).replace(/^(tag|entry|graph):/, "");
    const targetId = String(edge.target.rawId != null ? edge.target.rawId : edge.target.id).replace(/^(tag|entry|graph):/, "");
    let storedRecord = null;
    if (edge.storageKind === "full_graph") {
      const record = (data.full_graph?.edges || []).find((row) => String(row.id) === String(edge.id));
      if (record) storedRecord = Object.assign({}, record, {
        parent_id: sourceId,
        child_id: targetId,
        relationType: graphRelationName(record),
        storageKind: "full_graph"
      });
    } else if (!edge.edgeKind || edge.edgeKind === "is_a" || (edge.edgeKind === "global" && edge.storageKind === "legacy")) {
      const native = (data.tag_parents || []).find((row) =>
        String(row && row.parent_id) === sourceId && String(row && row.child_id) === targetId
      );
      const compat = !native && (data.full_graph?.edges || []).find((row) =>
        row.relation_type === "is_a" && String(row.source_id) === sourceId && String(row.target_id) === targetId
      );
      if (native) {
        storedRecord = Object.assign({}, native, {
          parent_id: String(native.parent_id),
          child_id: String(native.child_id),
          relationType: native.relationType !== undefined ? native.relationType : native.label,
          storageKind: "native"
        });
      } else if (compat) {
        storedRecord = Object.assign({}, compat, {
          parent_id: String(compat.source_id),
          child_id: String(compat.target_id),
          relationType: graphRelationName(compat),
          storageKind: "full_graph"
        });
      }
    } else if (edge.edgeKind === "tagged" || (edge.edgeKind === "entry" && edge.storageKind === "legacy")) {
      const entryId = edge.entry_id != null ? String(edge.entry_id)
        : edge.source.entityType === "entry" ? sourceId : targetId;
      const native = (data.tag_entries || []).find((row) =>
        tagStudioSameEntryId(row && row.entry_id, entryId) &&
        (String(row && row.tag_id) === targetId || String(row && row.tag_id) === sourceId)
      );
      const compat = !native && (data.full_graph?.edges || []).find((row) =>
        row.relation_type === "()" && tagStudioSameEntryId(row.source_id, entryId) &&
        (String(row.target_id) === targetId || String(row.target_id) === sourceId)
      );
      if (native) {
        const incoming = native.direction === "incoming";
        storedRecord = Object.assign({}, native, {
          parent_id: incoming ? String(native.tag_id) : String(native.entry_id),
          child_id: incoming ? String(native.entry_id) : String(native.tag_id),
          relationType: native.relationType !== undefined ? native.relationType : native.label,
          entry_id: String(native.entry_id),
          storageKind: "native"
        });
      } else if (compat) {
        storedRecord = Object.assign({}, compat, {
          parent_id: sourceId,
          child_id: targetId,
          relationType: graphRelationName(compat),
          entry_id: entryId,
          storageKind: "full_graph"
        });
      }
    }
    const rec = isTypedRelation
      ? { id: edge.id, parent_id: sourceId, child_id: targetId, relationType: edge.relationType, properties: {}, edgeKind: edge.edgeKind, entry_id: edge.entry_id, storageKind: edge.storageKind }
      : storedRecord
        ? Object.assign({ id: edge.id }, storedRecord, { properties: Object.assign({}, storedRecord.properties || {}), edgeKind: edge.edgeKind || "is_a", storageKind: storedRecord.storageKind || edge.storageKind })
        : { id: edge.id, parent_id: sourceId, child_id: targetId, relationType: edge.relationType || TAGSTUDIO_DEFAULT_ISA_LABEL, properties: {}, edgeKind: edge.edgeKind || "derived", entry_id: edge.entry_id, storageKind: edge.storageKind };
    this.editorView.setEdgeInspector(
      sourceId, targetId, rec,
      edge.source.name || edge.source.id,
      edge.target.name || edge.target.id
    );
  }

  _createEdgeWithLabel(...args) {
    return new GraphEditController(this)._createEdgeWithLabel(...args);
  }

  _persistEdgeWithLabel(...args) {
    return new GraphEditController(this)._persistEdgeWithLabel(...args);
  }

  _keepNodeFocus(source) {
    require("../../domain/services/graph/graph-interaction-state.js").keepGraphNodeFocus(this, source);
  }

  // Only sidebar owners opt into suspension. Keep scene/session state intact.
  setSuspended(suspended) {
    if (!!this._suspended === suspended) return;
    this._suspended = suspended;
    if (suspended) {
      if (this.animationFrameId != null) cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    } else {
      this.resizeCanvas();
      if (this._resumeLayoutDirty) {
        this._resumeLayoutDirty = false;
        this.calculateLayout();
      }
      this.render();
      this.startSimulation();
    }
  }

  render() {
    if (this._destroyed || this._suspended || !this.ctx || !this.canvas) return;
    if ((this._isHouseGraph() || this._isFocusedConfiguredRelations()) && this.initializedCenter && !this.houseCameraManuallyMoved) this.centerView();
    this.drawGraph();
    if (!this.ctx || !this.canvas) return;
    const ctx = this.ctx;
    const cs = getComputedStyle(document.body);
    const accentColor = cs.getPropertyValue("--interactive-accent").trim() || "#7c6ef8";
    const textNormal = cs.getPropertyValue("--text-normal").trim() || "#ffffff";
    const lineColor = cs.getPropertyValue("--graph-line").trim() || "#555555";
    const lineThickness = typeof this.config.lineThickness === "number" ? this.config.lineThickness : 1;


    ctx.save();
    ctx.translate(this.transform.x, this.transform.y);
    ctx.scale(this.transform.scale, this.transform.scale);

    for (const edge of this.edges) {
      if (!edge.source || !edge.target || edge.source._layoutOnly || edge.target._layoutOnly) continue;
      
      const ax = edge.source.x, ay = edge.source.y;
      const bx = edge.target.x, by = edge.target.y;
      
      const edgeColor = resolveEdgeColor(edge, this.plugin?.graphEdgeColors, cs, lineColor);

      const emx = (ax + bx) / 2, emy = (ay + by) / 2;
      const angle = Math.atan2(by - ay, bx - ax);
      const arrowSize = typeof this.config.arrowSize === "number" ? this.config.arrowSize : 1;
      const aLen = (6 * arrowSize) / this.transform.scale;
      const isSel = this.selectedEdge === edge;

      ctx.save();
      ctx.translate(emx, emy);
      ctx.rotate(angle);
      ctx.beginPath();
      ctx.moveTo(aLen, 0);
      ctx.lineTo(-aLen * 0.6, -aLen * 0.5);
      ctx.lineTo(-aLen * 0.6, aLen * 0.5);
      ctx.closePath();
      ctx.fillStyle = isSel ? accentColor : edgeColor;
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.restore();

      const relationLabelSize = typeof this.config.relationLabelSize === "number" ? this.config.relationLabelSize : 1;
      const basePx = Math.max(3, 11 * relationLabelSize);
      const fontSize = basePx / this.transform.scale;
      ctx.font = `${fontSize}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = isSel ? accentColor : textNormal;
      const edgeLabel = edge.edgeKind === "tagged"
        ? tagStudioNormalizeTagEntryLabel(edge.relationType)
        : (edge.relationType == null && (edge.edgeKind === "is_a" || !edge.edgeKind)) ? TAGSTUDIO_DEFAULT_ISA_LABEL : (edge.relationType || "");

      if (edgeLabel) {
        let textAngle = angle;
        if (textAngle > Math.PI / 2 || textAngle < -Math.PI / 2) {
          textAngle += Math.PI;
        }
        ctx.save();
        ctx.translate(emx, emy);
        ctx.rotate(textAngle);
        ctx.globalAlpha = 0.9;
        const textOffset = Math.max(2 / this.transform.scale, aLen * 0.5 + 2 / this.transform.scale);
        ctx.fillText(edgeLabel, 0, -textOffset);
        ctx.restore();
      }
      ctx.globalAlpha = 1;

      if (isSel) {
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = ((1.5 * lineThickness) + 2) / this.transform.scale;
        ctx.globalAlpha = 0.45;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    // Multi-select rings
    for (const node of this.nodes || []) {
      if (node._layoutOnly) continue;
      if (!this.selectedNodeIds.has(node.id)) continue;
      const r = this.getDrawRadius(node);
      ctx.beginPath();
      ctx.arc(node.x, node.y, r + 4 / this.transform.scale, 0, 2 * Math.PI);
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 2 / this.transform.scale;
      ctx.globalAlpha = this.selectedNode === node ? 1 : 0.55;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    if (this.selectedNode && !this.selectedNode._layoutOnly && !this.selectedNodeIds.has(this.selectedNode.id)) {
      const n = this.selectedNode;
      const r = this.getDrawRadius(n);
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4 / this.transform.scale, 0, 2 * Math.PI);
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 2 / this.transform.scale;
      ctx.shadowColor = accentColor;
      ctx.shadowBlur = 8;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    this._paintConnectHandles(ctx, accentColor);
    
    // Use the same resolver for the final overlay, without covering interaction highlights.
    for (const edge of this.edges || []) {
      if (!edge.source || !edge.target || edge.source._layoutOnly || edge.target._layoutOnly) continue;
      const focusId = this.connectionFocusId || this.hoveredNode?.id;
      if (this.selectedEdge === edge || (focusId && (edge.source.id === focusId || edge.target.id === focusId))) continue;
      const color = resolveEdgeColor(edge, this.plugin?.graphEdgeColors, cs, lineColor);
      ctx.strokeStyle = color;
      ctx.lineWidth = (1.5 * lineThickness) / this.transform.scale;
      ctx.globalAlpha = this.connectionFocusId ? 0.12 : 0.72;
      ctx.beginPath();
      ctx.moveTo(edge.source.x, edge.source.y);
      ctx.lineTo(edge.target.x, edge.target.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    this._drawInsertionTarget(cs);
    ctx.restore();
  }

  syncEdgeData() {
    if (!this.plugin || !this.plugin.db) return;
    const data = this.plugin.db.data || {};
    const fullGraphEdgesById = new Map((data.full_graph?.edges || []).map((row) => [String(row.id), row]));
    const compatParents = (data.full_graph?.edges || []).filter((row) => row.relation_type === "is_a");
    const compatEntries = (data.full_graph?.edges || []).filter((row) => row.relation_type === "()");
    for (const edge of this.edges) {
      if (!edge.source || !edge.target) continue;
      // Explicit graph edges own their labels. Native membership/hierarchy
      // rows at the same endpoints can still carry an older fallback label.
      if (edge.storageKind === "full_graph") {
        const stored = fullGraphEdgesById.get(String(edge.id));
        if (stored) {
          edge.relationType = graphRelationName(stored);
          edge.properties = Object.assign({}, stored.properties || {});
        }
        continue;
      }
      const entryNode = edge.source.entityType === "entry" || edge.source._isEntry
        ? edge.source
        : edge.target.entityType === "entry" || edge.target._isEntry ? edge.target : null;
      if (entryNode) {
        const tagNode = entryNode === edge.source ? edge.target : edge.source;
        const entryIdStr = String(entryNode.rawId != null ? entryNode.rawId : entryNode.id).replace(/^entry:/, "");
        const tagIdStr = String(tagNode.rawId != null ? tagNode.rawId : tagNode.id).replace(/^tag:/, "");
        const rec = (data.tag_entries || []).find((row) =>
          tagStudioSameEntryId(row && row.entry_id, entryIdStr) && String(row && row.tag_id) === tagIdStr
        );
        const compat = !rec && compatEntries.find((row) =>
          tagStudioSameEntryId(row.source_id, entryIdStr) && String(row.target_id) === tagIdStr
        );
        const stored = rec || compat;
        if (stored) {
          const rawType = rec
            ? (rec.relationType !== undefined ? rec.relationType : rec.label)
            : (compat.properties?.relationType !== undefined ? compat.properties.relationType : compat.properties?.label);
          edge.relationType = tagStudioNormalizeTagEntryLabel(rawType);
          edge.properties = Object.assign({}, stored.properties || {});
        }
      } else {
        const sourceId = String(edge.source.rawId != null ? edge.source.rawId : edge.source.id).replace(/^tag:/, "");
        const targetId = String(edge.target.rawId != null ? edge.target.rawId : edge.target.id).replace(/^tag:/, "");
        const rec = (data.tag_parents || []).find(
          (row) => String(row && row.parent_id) === sourceId && String(row && row.child_id) === targetId
        );
        const compat = !rec && compatParents.find(
          (row) => String(row.source_id) === sourceId && String(row.target_id) === targetId
        );
        const stored = rec || compat;
        if (stored) {
          const rawType = rec
            ? (rec.relationType !== undefined ? rec.relationType : rec.label)
            : (compat.properties?.relationType !== undefined ? compat.properties.relationType : compat.properties?.label);
          edge.relationType = rawType == null ? TAGSTUDIO_DEFAULT_ISA_LABEL : rawType;
          edge.properties = Object.assign({}, stored.properties || {});
        }
      }
    }
  }

  deleteNode(tagId) {
    if (this.config.fullGraph && this.editorView && typeof this.editorView.deleteFullGraphNode === "function") return this.editorView.deleteFullGraphNode(tagId);
    if (!this.plugin || !this.plugin.db) return;
    if (this.editorView && typeof this.editorView.deleteNode === "function") {
      this.editorView.deleteNode(tagId);
    }
  }

  initData() {
    const { captureGraphInteractionState, restoreGraphInteractionState } = require("../../domain/services/graph/graph-interaction-state.js");
    const interaction = captureGraphInteractionState(this);
    const oldDraggedId = this.draggedNode ? this.draggedNode.id : null;
    const oldHoveredId = this.hoveredNode ? this.hoveredNode.id : null;
    const oldConnectSourceId = (this._connectDrag && this._connectDrag.source) ? this._connectDrag.source.id : null;

    const root = this.config.temporaryCanvasRoot;
    const temporaryId = root && (this.config.fullGraph ? `entry:${root.id}` : root.id);
    const previousRoot = root && (this.nodes.find(node => node.id === temporaryId) || this.config.restoredPositions?.get?.(temporaryId));
    const persistedId = this.config.entryId == null ? null : String(this.config.entryId);
    const restorePersistedRoot = !root && persistedId != null && (this.config.canvasRootTransition || this.config.keepCanvasRootInView);
    const persistedNodeId = restorePersistedRoot ? (this.config.fullGraph ? `entry:${persistedId}` : persistedId) : null;
    const persistedPosition = persistedNodeId && (this.nodes.find(node => node.id === persistedNodeId)
      || this.config.restoredPositions?.get(persistedNodeId));
    const hasDetached = !!(this.editorView?.session?.getDetachedNodes?.().length
      || (root && this.plugin?.getTagGraphStandaloneNodesForEntry?.(root.id)?.length));
    if (root && !hasDetached) {
      this.nodes = [];
      this.edges = [];
      this.parentToChildren = new Map();
      this.childToParents = new Map();
      this.nodeLevels = new Map();
    } else this.adapter.initData(this);
    if (root) {
      this.nodes.push({ x: 0, y: 0, targetX: 0, targetY: 0, vx: 0, vy: 0,
        ...previousRoot, pinned: true, id: temporaryId, rawId: root.id, name: root.title,
        radius: 8, weight: 0, entityType: "entry", _isEntry: true, _temporaryCanvasRoot: true });
    }
    if (restorePersistedRoot) {
      const current = this.nodes.find(node => node.id === persistedNodeId);
      if (current) {
        if (this.config.keepCanvasRootInView) current._layoutOnly = false;
        if (persistedPosition) {
          const { x, y, pinned } = persistedPosition;
          Object.assign(current, { x, y, pinned, targetX: x, targetY: y, vx: 0, vy: 0 });
        }
      } else if (this.config.keepCanvasRootInView) {
        const entry = this.plugin.db.data.entries.find(record => String(record.id) === persistedId);
        if (entry) {
          const position = persistedPosition;
          this.nodes.push({ x: 0, y: 0, vx: 0, vy: 0, ...position, targetX: position?.x ?? 0, targetY: position?.y ?? 0,
            pinned: true, radius: 8, weight: 0, id: persistedNodeId, rawId: persistedId, name: entry.name, entityType: "entry", _isEntry: true,
            avatar: normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties) });
        }
      }
    }
    for (const node of this.nodes) {
      const pin = this._pendingPinPositions?.get(String(node.id));
      if (pin) Object.assign(node, pin, { pinned: true, targetX: pin.x, targetY: pin.y, vx: 0, vy: 0 });
    }
    this.hoveredEdge = null;
    this._updateFocusedCameraContext();

    if (oldDraggedId) {
      this.draggedNode = this.nodes.find(n => n.id === oldDraggedId) || null;
      if (this.draggedNode) {
        this.draggedNode.pinned = true;
      }
    }
    if (oldHoveredId) {
      this.hoveredNode = this.nodes.find(n => n.id === oldHoveredId) || null;
    }
    if (oldConnectSourceId && this._connectDrag) {
      this._connectDrag.source = this.nodes.find(n => n.id === oldConnectSourceId) || null;
      if (!this._connectDrag.source) {
        this._connectDrag = null;
      }
    }
    restoreGraphInteractionState(this, interaction);
    this._prepareNodeImages();
  }

  destroy() {
    this._edgeInsertionSession = null;
    this.plugin?.subtreeCutPasteRenderers?.delete(this);
    this._cancelPendingEmptyCanvasClick();
    this._connectDrag = null;
    this.destroyCanvas();
    this.nodes = [];
    this.edges = [];
    this.selectedNode = this.selectedEdge = this.hoveredNode = this.hoveredEdge = this.draggedNode = null;
    this._handleHoverNode = this._groupDragAnchor = null;
    for (const key of ["parentToChildren", "childToParents", "nodeLevels", "_modePositions", "_pendingPinPositions", "selectedNodeIds", "_createdTagIds", "_createdHierarchyEdgeKeys"]) this[key]?.clear();
    this.config.localTags = null;
    this.config.restoredPositions = null;
    this.config.highlightNodeIds = new Set();
  }
}

const TagStudioGraphEditorRenderer = GraphRenderEngine;

module.exports = {
  GraphRenderEngine,
  TagStudioGraphEditorRenderer,
  tagStudioNewGraphId,
  tagStudioNormalizeRelType,
  tagStudioEffectiveGraphRelationLabel,
  tagStudioNormalizeTagEntryLabel,
  tagStudioNormalizeGlobalTagAddEdgeLabel,
  tagStudioFormatGlobalTagAddEdgeLabel,
  tagStudioNormalizeGlobalTagAddEdgeReturnMode,
  tagStudioSameEntryId
};
