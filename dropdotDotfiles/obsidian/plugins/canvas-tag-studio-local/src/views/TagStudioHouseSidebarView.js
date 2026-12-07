const import_obsidian = require("obsidian");
const import_path = require("path");
const import_fs = require("fs");
const {
  TAGSTUDIO_VAULT_FILE_SENTINEL,
  TAGSTUDIO_DEFAULT_REL_TYPE
} = require("../domain/constants.js");
const {
  finalizeDetachedGraphNodes,
  scheduleGraphNodeRemovalRefresh
} = require("../domain/services/graph/graph-node-removal-service.js");
const { cleanupGeneratedHouseEntries } = require("../domain/services/house/house-entry-avatar-service.js");

const TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE = require("../domain/constants.js").TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE;

class TagStudioHouseSidebarView extends import_obsidian.ItemView {
    constructor(leaf, plugin) {
      super(leaf);
      this.plugin = plugin;
      this.selectedNodeIds = [];
      this.lastContext = null;
      if (this.plugin && typeof this.plugin.installEscapeScopeOnView === "function") {
        this.plugin.installEscapeScopeOnView(this);
      }
    }
    get focusedSelectedNodeIds() {
      return this.selectedNodeIds;
    }
    set focusedSelectedNodeIds(ids) {
      this.selectedNodeIds = Array.isArray(ids) ? ids : (ids ? Array.from(ids) : []);
    }
    getViewType() {
      return TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE;
    }
    getDisplayText() {
      return "House";
    }
    getIcon() {
      return "tags";
    }
    async onOpen() {
      this._sidebarClosed = false;
      this.containerEl.empty();
      this.containerEl.addClass("tagstudio-sidebar");
      this.containerEl.addClass("house-sidebar");
      this.buildUi();
      this.plugin.observeSidebarView?.(this);
      this.renderFromPluginState();
      const viewDoc = this.containerEl.ownerDocument;
      const win = viewDoc.defaultView;
      this._viewEscapeKeydown = (e) => {
        if (e.key !== "Escape") {
          return;
        }
        if (this.plugin && typeof this.plugin.isEscapeHandledByOverlay === "function" && this.plugin.isEscapeHandledByOverlay(e)) {
          return;
        }
        const activeEl = viewDoc.activeElement;
        if (this.containerEl && (this.containerEl.contains(e.target) || this.containerEl.contains(activeEl))) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      };
      this._viewEscapeKeyup = (e) => {
        if (e.key !== "Escape") {
          return;
        }
        if (this.plugin && typeof this.plugin.isEscapeHandledByOverlay === "function" && this.plugin.isEscapeHandledByOverlay(e)) {
          return;
        }
        const activeEl = viewDoc.activeElement;
        if (this.containerEl && (this.containerEl.contains(e.target) || this.containerEl.contains(activeEl))) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      };
      win.addEventListener("keydown", this._viewEscapeKeydown, true);
      win.addEventListener("keyup", this._viewEscapeKeyup, true);
    }
    async onClose() {
      this._sidebarClosed = true;
      this._sidebarReadGeneration = (this._sidebarReadGeneration || 0) + 1;
      this.plugin.sidebarUpdates?.forget(this);
      if (this.containerEl) {
        const win = this.containerEl.ownerDocument.defaultView;
        if (this._viewEscapeKeydown) win.removeEventListener("keydown", this._viewEscapeKeydown, true);
        if (this._viewEscapeKeyup) win.removeEventListener("keyup", this._viewEscapeKeyup, true);
      }
      this._finalizeDetachedGraphStashes();
      if (this.plugin && typeof this.plugin.tagStudioDestroyHierarchyWidgetOnView === "function") {
        this.plugin.tagStudioDestroyHierarchyWidgetOnView(this);
      }
      if (this.plugin && typeof this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView === "function") {
        this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this);
      }
      if (this.plugin) this.plugin.scheduleTagGraphStandaloneCleanup("hierarchy graph close");
    }
    _finalizeDetachedGraphStashes() {
      if (this._hierarchyStash) {
        const result = finalizeDetachedGraphNodes(this.plugin, this._hierarchyStash.detachedNodes || [], { contextId: this._hierarchyStash.contextId });
        scheduleGraphNodeRemovalRefresh(this.plugin, result);
        this._hierarchyStash = null;
      }
      if (this._houseHierarchyStash) {
        const stash = this._houseHierarchyStash;
        const result = finalizeDetachedGraphNodes(this.plugin, stash.detachedNodes || [], { contextId: stash.contextId });
        scheduleGraphNodeRemovalRefresh(this.plugin, result);
        if (Array.isArray(stash.generatedHouseEntries) && stash.generatedHouseEntries.length) {
          void cleanupGeneratedHouseEntries({
            app: this.plugin && this.plugin.app,
            db: this.plugin && this.plugin.db,
            generatedEntries: new Map(stash.generatedHouseEntries)
          });
        }
        this._houseHierarchyStash = null;
      }
    }
    shouldSkipAutoRefresh() {
      const activeEl = this.containerEl.ownerDocument?.activeElement || document.activeElement;
      if (!activeEl || !this.containerEl.contains(activeEl)) {
        return false;
      }
      const tagName = activeEl.tagName;
      return tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT";
    }
    renderFromPluginState(force = false) {
      if (this._sidebarClosed) return;
      if (this.plugin.canRenderSidebarView && !this.plugin.canRenderSidebarView(this, force)) return;
      force ||= this._sidebarForceRender === true;
      this._sidebarForceRender = false;
      if (force) this._sidebarWidgetState = null;
      let activeCanvas = this.plugin.getActiveCanvasContext();
      let targetFile = null;

      const preferredPath = this.plugin.sidebarTargetActive && this.plugin.sidebarTarget
        ? this.plugin.sidebarTarget.canvasPath
        : null;
      if (preferredPath && preferredPath !== TAGSTUDIO_VAULT_FILE_SENTINEL) {
        if (!activeCanvas || !activeCanvas.file || activeCanvas.file.path !== preferredPath) {
          targetFile = this.app.vault.getAbstractFileByPath(preferredPath);
          if (targetFile && targetFile.extension === "canvas") {
            const leaves = this.app.workspace.getLeavesOfType("canvas");
            const leaf = leaves.find((l) => l.view && (l.view.file === targetFile || (l.view.getFile && l.view.getFile() === targetFile)));
            if (leaf && leaf.view && leaf.view.canvas) {
              const view = leaf.view;
              const data = typeof view.canvas.getData === "function" ? view.canvas.getData() : null;
              if (data && Array.isArray(data.nodes)) {
                const nodeIndex = new Map();
                for (const node of data.nodes) nodeIndex.set(node.id, node);
                activeCanvas = { leaf, view, canvas: view.canvas, file: targetFile, data, nodeIndex };
              }
            } else {
              // Canvas tab may have been replaced by the hierarchy graph; still resolve via file.
              activeCanvas = null;
            }
          }
        }
      }

      if (!activeCanvas && this.plugin.sidebarTarget && this.plugin.sidebarTarget.canvasPath !== TAGSTUDIO_VAULT_FILE_SENTINEL) {
        targetFile = this.app.vault.getAbstractFileByPath(this.plugin.sidebarTarget.canvasPath);
        if (targetFile && targetFile.extension === "canvas") {
          const leaves = this.app.workspace.getLeavesOfType("canvas");
          const leaf = leaves.find((l) => l.view && (l.view.file === targetFile || (l.view.getFile && l.view.getFile() === targetFile)));
          if (leaf) {
            const view = leaf.view;
            const data = typeof view.canvas.getData === "function" ? view.canvas.getData() : null;
            if (data && Array.isArray(data.nodes)) {
              const nodeIndex = new Map();
              for (const node of data.nodes) nodeIndex.set(node.id, node);
              activeCanvas = { leaf, view, canvas: view.canvas, file: targetFile, data, nodeIndex };
            }
          }
        }
      }

      if (!activeCanvas && targetFile) {
        // Prefer already-resolved lastContext (e.g. canvas tab replaced by the hierarchy graph).
        if (this.lastContext && this.lastContext.file && this.lastContext.file.path === targetFile.path) {
          activeCanvas = this.lastContext;
        } else if (this.resolvingAsyncCanvasPath !== targetFile.path) {
          this.resolvingAsyncCanvasPath = targetFile.path;
          const readGeneration = this._sidebarReadGeneration = (this._sidebarReadGeneration || 0) + 1;
          this.app.vault.cachedRead(targetFile).then((content) => {
            if (this._sidebarClosed || this.plugin._tagStudioUnloading
              || readGeneration !== this._sidebarReadGeneration
              || this.resolvingAsyncCanvasPath !== targetFile.path) return;
            try {
              const data = JSON.parse(content);
              if (data && Array.isArray(data.nodes)) {
                const nodeIndex = new Map();
                for (const node of data.nodes) nodeIndex.set(node.id, node);
                this.lastContext = { leaf: null, view: null, canvas: null, file: targetFile, data, nodeIndex };
                if (this.resolvingAsyncCanvasPath === targetFile.path) {
                  this.resolvingAsyncCanvasPath = null;
                  this.renderFromPluginState();
                }
              }
            } catch (e) {
            }
          }).catch(error => {
            if (readGeneration !== this._sidebarReadGeneration || this._sidebarClosed) return;
            this.resolvingAsyncCanvasPath = null;
            console.error("Canvas Tag Studio could not read sidebar canvas data:", error);
          });
        }
        if (!activeCanvas && this.resolvingAsyncCanvasPath === targetFile.path) {
          this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this);
          if (typeof this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView === "function") {
            this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this);
          }
          if (this.detailsEl) {
            this.detailsEl.empty();
            this.detailsEl.createDiv({ text: "Loading canvas data...", cls: "tagstudio-empty" });
          }
          return;
        }
      }
      if (activeCanvas) {
        this.lastContext = activeCanvas;
      }

      // Gallery cards can target a vault file directly.  Model that file as a
      // one-node synthetic canvas so the normal Tags and Hierarchy
      // widgets all work without requiring a canvas to be open.
      const vaultTarget = this.plugin.sidebarTarget;
      if (vaultTarget && vaultTarget.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL && vaultTarget.nodeId) {
        const vaultFile = this.app.vault.getAbstractFileByPath(vaultTarget.nodeId);
        if (vaultFile) {
          const vaultNode = {
            id: vaultTarget.nodeId,
            type: vaultFile instanceof import_obsidian.TFolder ? "folder" : "file",
            file: vaultTarget.nodeId,
            displayName: vaultFile.name
          };
          this.lastContext = {
            leaf: null,
            view: null,
            canvas: null,
            file: { path: TAGSTUDIO_VAULT_FILE_SENTINEL, basename: vaultFile.name, name: vaultFile.name },
            data: { nodes: [vaultNode] },
            nodeIndex: new Map([[vaultNode.id, vaultNode]])
          };
        } else {
          // Do not reuse a synthetic context for a file that was renamed or
          // deleted; that stale context can create a phantom Entry.
          this.lastContext = null;
        }
      }

      const pdfPath = this.plugin.getSidebarPdfTagPath();
      if (pdfPath) {
        this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this);
        if (typeof this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView === "function") {
          this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this);
        }
        this.detailsEl.empty();
        this.renderVaultPdfDetails(pdfPath);
        return;
      }
      const context = this.lastContext;
      if (!context) {
        this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this);
        if (typeof this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView === "function") {
          this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this);
        }
        this.detailsEl.empty();
        this.detailsEl.createDiv({
          text: "Open a canvas or PDF file, or select a PDF in the node preview tab.",
          cls: "tagstudio-empty"
        });
        return;
      }

      let selectedNodeIds = context.canvas ? this.plugin.getSelectedNodeIds(context.canvas) : [];
      if (
        (!selectedNodeIds || selectedNodeIds.length === 0) &&
        this.plugin.sidebarTarget &&
        this.plugin.sidebarTarget.canvasPath === context.file.path &&
        this.plugin.sidebarTarget.nodeId &&
        (this.plugin.sidebarTargetActive || context.file.path === TAGSTUDIO_VAULT_FILE_SENTINEL)
      ) {
        selectedNodeIds = [this.plugin.sidebarTarget.nodeId];
      }
      this.selectedNodeIds = selectedNodeIds;

      // Build a content signature to avoid re-rendering (and resetting scroll)
      // when a context notification arrives without a content change.
      const primaryNodeId = selectedNodeIds[0] || "";
      const primaryDetails = primaryNodeId
        ? this.plugin.getEntryDetails(context.file.path, primaryNodeId)
        : null;
      const tagSig = primaryDetails && Array.isArray(primaryDetails.tags)
        ? primaryDetails.tags.map(t => t.id).join(",")
        : "";
      const contentSig = `${context.file.path}|${selectedNodeIds.join("+")}|${tagSig}|${this._sidebarDataRevision || 0}`;

      if (!force && this._lastContentSig === contentSig) {
        // Context-only notifications must not restart graph layout or reset scroll.
        return;
      }
      this._lastContentSig = contentSig;

      // Save the sidebar scroll position before re-rendering.
      const scrollEl = this.containerEl;
      const savedScroll = scrollEl ? scrollEl.scrollTop : 0;

      this.renderSelectedNodeDetails(context);

      // Restore scroll position after the DOM has been updated.
      if (scrollEl && savedScroll > 0) {
        requestAnimationFrame(() => {
          if (scrollEl) scrollEl.scrollTop = savedScroll;
        });
      }
    }
    buildUi() {
      const root = this.containerEl.createDiv({ cls: "tagstudio-sidebar-root house-sidebar-root" });
      this.detailsEl = root.createDiv({ cls: "tagstudio-details" });
      this.statusEl = null;
      this.previewSectionRoot = null;
      this.previewListEl = null;
      this.previewTitleEl = null;
    }
    renderNodeCard(node, containerEl, options = {}) {
      const card = containerEl.createDiv({ cls: "tagstudio-preview-card tagstudio-search-card" });
      if (options.onClick) {
        card.addEventListener("click", options.onClick);
      } else {
        card.addEventListener("click", () => this.plugin.focusNodeById(node.id));
      }
      if (node.type === "file" && this.plugin.canvasNodeIndex.isImageExtension(node.file || "")) {
        const file = this.app.vault.getAbstractFileByPath(node.file);
        if (file) {
          const resourceUrl = this.plugin.tagStudioResourceUrl(this.app.vault, file);
          if (resourceUrl) {
            card.createEl("img", {
              cls: "tagstudio-preview-image",
              attr: { src: resourceUrl, alt: node.file || "preview" }
            });
          } else {
            card.createDiv({ cls: "tagstudio-preview-fallback", text: node.file || "Image preview unavailable" });
          }
        } else {
          card.createDiv({ cls: "tagstudio-preview-fallback", text: node.file || "Missing image file" });
        }
      } else if (node.type === "file" && this.plugin.canvasNodeIndex.isPdfExtension(node.file || "")) {
        card.createDiv({ cls: "tagstudio-preview-fallback", text: node.file || "PDF previews are disabled" });
      } else if (node.type === "file") {
        card.createDiv({ cls: "tagstudio-preview-fallback", text: node.file || "File node" });
      } else if (node.type === "text") {
        const text = String(node.text || "").trim();
        const excerpt = text ? text.slice(0, 120) : "Text node";
        card.createDiv({ cls: "tagstudio-preview-fallback", text: excerpt });
      } else {
        card.createDiv({ cls: "tagstudio-preview-fallback", text: node.type || "node" });
      }
    }
    async getPlaintextPreviewSnippet(node, contextPath) {
      if (!node) {
        return "";
      }
      if (node.type === "text") {
        return String(node.text || "");
      }
      if (node.type === "group") {
        return String(node.label || "");
      }
      if (node.type === "file") {
        const filePath = String(node.file || "").trim();
        if (!filePath) {
          return "";
        }
        if (this.plugin.canvasNodeIndex.isImageExtension(filePath)) {
          return `[Image] ${filePath}`;
        }
        if (this.plugin.canvasNodeIndex.isPdfExtension(filePath)) {
          return `[PDF] ${filePath}`;
        }
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file) {
          return `[Missing file] ${filePath}`;
        }
        const textLike = /\.(md|markdown|txt|json|csv|yaml|yml)$/i.test(filePath);
        if (!textLike) {
          return `[Binary/non-text file] ${filePath}`;
        }
        try {
          return await this.app.vault.cachedRead(file);
        } catch {
          return `[Could not read file] ${filePath}`;
        }
      }
      return String(node.text || "");
    }
    async renderSelectedPreviewCard(node, context, containerEl, sequence) {
      const card = containerEl.createDiv({ cls: "tagstudio-preview-card tagstudio-search-card" });
      card.addEventListener("click", () => this.plugin.focusNodeById(node.id));
      const snippetEl = card.createEl("pre", { cls: "tagstudio-selected-preview-plaintext" });
      snippetEl.setText("Loading preview...");
      const rawText = await this.getPlaintextPreviewSnippet(node, context.file.path);
      if (sequence !== this.previewRenderSequence) {
        return;
      }
      const text = String(rawText || "").replace(/\r\n/g, "\n").trim();
      if (!text) {
        snippetEl.setText("No text content.");
        return;
      }
      const lines = text.split("\n").map((line) => line.trim()).filter((line) => !!line);
      const preview = (lines.length > 0 ? lines : [text]).slice(0, 2).join("\n");
      const maxLen = 320;
      snippetEl.setText(preview.length > maxLen ? `${preview.slice(0, maxLen - 3)}...` : preview);
    }
    async runSearch() {
      // Search functionality removed
    }
    renderPreviewCards(context) {
      if (!this.previewListEl) return;
      this.previewListEl.empty();
      this.previewRenderSequence = (this.previewRenderSequence || 0) + 1;
      const sequence = this.previewRenderSequence;
      const selectedNodes = this.selectedNodeIds.map((id) => context.nodeIndex.get(id)).filter(Boolean);
      const selectionSignature = this.selectedNodeIds.join("|");
      let primaryNode = null;
      if (this.plugin.sidebarTargetActive && this.plugin.sidebarTarget && this.plugin.sidebarTarget.canvasPath === context.file.path) {
        if (selectionSignature !== this.plugin.sidebarTargetSelectionSignature) {
          this.plugin.sidebarTargetActive = false;
        } else {
          primaryNode = context.nodeIndex.get(this.plugin.sidebarTarget.nodeId) || null;
        }
      }
      if (!primaryNode && selectedNodes.length > 0) {
        primaryNode = selectedNodes[0];
      }
      const nodesForPreview = primaryNode ? [primaryNode] : selectedNodes;
      if (!nodesForPreview.length) {
        this.previewListEl.createDiv({ text: "Select one or more nodes on canvas.", cls: "tagstudio-empty" });
        return;
      }
      const renderAll = async () => {
        for (const node of nodesForPreview) {
          if (sequence !== this.previewRenderSequence) {
            return;
          }
          if (this.plugin.sidebarTargetActive) {
            await this.renderSelectedPreviewCard(node, context, this.previewListEl, sequence);
          } else {
            this.renderNodeCard(node, this.previewListEl);
          }
        }
      };
      void renderAll();
    }

    renderNodePreviewWidget(section, context, primaryNode, entryId) {
      const canvasName = (context.file && (context.file.basename || context.file.name))
        || String((context.file && context.file.path) || "").split("/").pop()
        || "canvas";
      section.createDiv({
        text: `Canvas: ${canvasName}`,
        cls: "tagstudio-status",
        attr: { style: "margin-bottom: 6px;" }
      });
      this.previewTitleEl = section.createEl("h4", {
        cls: "tagstudio-section-title",
        attr: { style: "margin-top: 0; display: flex; align-items: center; justify-content: space-between;" }
      });
      this.previewTitleEl.createSpan({
        text: "Path",
      });
      const titleActions = this.previewTitleEl.createSpan({
        attr: { style: "display: flex; gap: 4px; align-items: center;" }
      });
      if (primaryNode && primaryNode.id) {
        const copyBtn = titleActions.createEl("button", {
          text: "Copy ID",
          attr: { title: "Copy Node ID", style: "font-size: 0.7em; padding: 2px 6px; height: auto; cursor: pointer;" }
        });
        copyBtn.addEventListener("click", () => {
          navigator.clipboard.writeText(primaryNode.id).then(() => {
            new import_obsidian.Notice("Copied ID: " + primaryNode.id);
          });
        });
      }
      const filePath = primaryNode && primaryNode.type === "file" ? String(primaryNode.file || "").trim() : "";
      const vaultFile = filePath ? this.app.vault.getAbstractFileByPath(filePath) : null;
      const entry = entryId && this.plugin.db && this.plugin.db.data && (this.plugin.db.data.entries || []).find((item) => String(item.id) === String(entryId));
      const entryFolderPath = entry && entry.properties && String(entry.properties.node_file || "");
      const entryFolder = entryFolderPath && this.app.vault.getAbstractFileByPath(entryFolderPath);
      require("../plugin/open-entry-in-emacs.js").addOpenInEmacsButton(
        titleActions, this, entryId, primaryNode, context,
        message => new import_obsidian.Notice(message)
      );
      if (this.plugin.houseFilesystemVersion >= 2 && entryFolder instanceof import_obsidian.TFolder && typeof this.plugin.openHouseFolderRenameDialog === "function") {
        const renameBtn = titleActions.createEl("button", {
          text: "Rename folder",
          attr: { title: `Rename ${entryFolder.name}`, style: "font-size: 0.7em; padding: 2px 6px; height: auto; cursor: pointer;" }
        });
        renameBtn.addEventListener("click", () => this.plugin.openHouseFolderRenameDialog(entryId, entryFolder.path));
      } else if (vaultFile instanceof import_obsidian.TFile && typeof this.plugin.openHousePathFileRenameDialog === "function") {
        const renameBtn = titleActions.createEl("button", {
          text: "Rename file",
          attr: { title: `Rename ${vaultFile.name}`, style: "font-size: 0.7em; padding: 2px 6px; height: auto; cursor: pointer;" }
        });
        renameBtn.addEventListener("click", () => {
          this.plugin.openHousePathFileRenameDialog(entryId, vaultFile.path);
        });
      }
      this.previewSectionRoot = section;
      this.previewListEl = section.createDiv({ cls: "tagstudio-preview-list", attr: { style: "padding: 8px; background: var(--background-secondary); border-radius: 4px;" } });

      if (!entryId) {
         this.previewListEl.createDiv({ text: "No path available.", cls: "tagstudio-empty" });
         return;
      }

      const { buildGraphPathCandidates, nodeFilePathSegments } = require("../domain/services/graph/graph-path-picker.ts");
      const { buildGraphMoveNodeIndex } = require("../domain/services/graph/graph-move-service.ts");
      let displayPath = nodeFilePathSegments(entry && entry.properties && entry.properties.node_file);

      // Non-filesystem Entries still use the configured relationship chain.
      // House Entries do not: node_file is the canonical folder hierarchy and
      // remains correct even while startup reconciliation repairs stale edges.
      if (!displayPath.length) {
        const state = this.plugin.fullGraphStateSnapshot ? this.plugin.fullGraphStateSnapshot() : (this.plugin.db && typeof this.plugin.db.getFullGraphState === "function" ? this.plugin.db.getFullGraphState() : null);
        if (!state) {
          this.previewListEl.createDiv({ text: "No path available.", cls: "tagstudio-empty" });
          return;
        }

        const breadcrumbRelationTypes = Array.isArray(this.plugin.graphPathBreadcrumbRelationTypes) && this.plugin.graphPathBreadcrumbRelationTypes.length > 0
          ? this.plugin.graphPathBreadcrumbRelationTypes.map(String)
          : ["contains"];

        const propertiesById = new Map();
        const rememberProperties = (record) => {
          if (!record || record.id == null) return;
          propertiesById.set(String(record.id), Object.assign({}, record.properties || {}));
        };
        if (this.plugin.db && this.plugin.db.data) {
          for (const record of this.plugin.db.data.tags || []) rememberProperties(record);
          for (const record of this.plugin.db.data.entries || []) rememberProperties(record);
        }
        for (const record of state.nodes || []) rememberProperties(record);

        const index = buildGraphMoveNodeIndex(this.plugin.db && this.plugin.db.data ? this.plugin.db.data : {}, state);
        const graphMoveNodes = [];
        const seen = new Set();
        for (const matches of index.values()) {
          for (const node of matches) {
            if (seen.has(String(node.id))) continue;
            seen.add(String(node.id));
            graphMoveNodes.push(node);
          }
        }

        const canvasNodesById = new Map();
        if (context.data && Array.isArray(context.data.nodes)) {
          for (const cn of context.data.nodes) canvasNodesById.set(String(cn.id), cn);
        }
        for (const node of graphMoveNodes) {
          const cn = canvasNodesById.get(String(node.id));
          if (cn && this.plugin.canvasNodeIndex && typeof this.plugin.canvasNodeIndex.getNodeTitle === "function") {
            const title = this.plugin.canvasNodeIndex.getNodeTitle(cn);
            if (title && String(node.id) !== title) node.name = title;
          }
        }

        const candidates = buildGraphPathCandidates({
          nodes: graphMoveNodes,
          edges: state.edges || [],
          breadcrumbRelationTypes,
          imageProperty: String(this.plugin.fullGraphImageProperty || ""),
          propertiesById
        });
        const match = candidates.find(c => String(c.id) === String(entryId));
        displayPath = match && Array.isArray(match.path) ? match.path : [];
      }

      if (!displayPath.length) {
        this.previewListEl.createDiv({ text: "No path found.", cls: "tagstudio-empty" });
        return;
      }

      const pathEl = this.previewListEl.createDiv({ cls: "tagstudio-graph-path" });
      pathEl.style.display = "flex";
      pathEl.style.flexWrap = "wrap";
      pathEl.style.alignItems = "center";
      pathEl.style.gap = "4px";

      displayPath.forEach((stepName, index) => {
         const crumb = pathEl.createSpan({ text: stepName });
         crumb.style.fontWeight = index === displayPath.length - 1 ? "bold" : "normal";

         if (index < displayPath.length - 1) {
             pathEl.createSpan({ text: "/", attr: { style: "color: var(--text-muted);" }});
         }
      });
    }

    renderVaultPdfDetails(pdfPath) {
      this.detailsEl.empty();
      this.detailsEl.createDiv({ text: "PDF functionality is disabled in this plugin build.", cls: "tagstudio-empty" });
    }

  renderDraggableWidget(containerEl, widgetId, widgetTitle, renderFn) {
    const section = containerEl.createDiv({
      cls: "tagstudio-draggable-widget",
      attr: { style: "position: relative; display: flex; flex-direction: column;" }
    });
    section.dataset.widgetId = widgetId;
    const savedSize = Number(this.plugin.sidebarWidgetSizes && this.plugin.sidebarWidgetSizes[widgetId]);
    if (widgetId !== "house-graph" && Number.isFinite(savedSize) && savedSize >= 50) {
      section.style.minHeight = `${savedSize}px`;
    }
    const widgetOrder = this.plugin.tagStudioNormalizeHouseSidebarWidgetOrder(this.plugin.houseSidebarWidgetOrder);
    const widgetIndex = widgetOrder.indexOf(widgetId);
    if (widgetIndex !== -1) {
      const laterIds = new Set(widgetOrder.slice(widgetIndex + 1));
      const followingWidget = Array.from(containerEl.children).find((child) => laterIds.has(child.dataset && child.dataset.widgetId));
      if (followingWidget) containerEl.insertBefore(section, followingWidget);
    }
    const header = section.createDiv({ cls: "tagstudio-widget-header" });

    const handle = header.createDiv({
      cls: "tagstudio-drag-handle",
      attr: {
        draggable: "true",
        title: "Drag to reorder widget"
      }
    });
    handle.innerHTML = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M4 5h8v2H4V5zm0 4h8v2H4V9z"/></svg>`;
    const collapseButton = header.createEl("button", {
      cls: "tagstudio-widget-collapse-toggle",
      attr: { type: "button" }
    });
    const titleSpan = header.createEl("span", { text: widgetTitle, cls: "tagstudio-widget-title" });
    if (widgetId === "house-graph") {
      titleSpan.style.cursor = "pointer";
      titleSpan.title = "Click to toggle default sidebar for House cards to Hierarchy";
      titleSpan.addEventListener("mouseenter", () => titleSpan.style.textDecoration = "underline");
      titleSpan.addEventListener("mouseleave", () => titleSpan.style.textDecoration = "none");
      titleSpan.addEventListener("click", async (e) => {
        e.stopPropagation();
        this.plugin.houseCardSidebarMode = this.plugin.houseCardSidebarMode === "hierarchy" ? "house" : "hierarchy";
        await this.plugin.saveSettings();
        const { TAGSTUDIO_PANEL_VIEW_TYPE } = require("./CanvasAndGallerySidebarPanelView.js");
        if (typeof this.plugin.activateSidebarView === "function") {
          this.plugin.activateSidebarView(this.plugin.houseCardSidebarMode === "hierarchy" ? TAGSTUDIO_PANEL_VIEW_TYPE : "tagstudio-house-sidebar");
        }
      });
    }
    const content = section.createDiv({ cls: "tagstudio-widget-content" });
    const resizeHierarchyCanvas = (widgetHeight) => {
      if (widgetId !== "house-graph") return;
      const renderer = (this._houseHierarchyWidgetHost || this._hierarchyWidgetHost) && (this._houseHierarchyWidgetHost || this._hierarchyWidgetHost).renderer;
      const rendererRoot = renderer && (renderer.containerEl || renderer.canvas);
      if (!rendererRoot || !content.contains(rendererRoot)) return;
      const headerHeight = header.getBoundingClientRect().height || 0;
      rendererRoot.style.height = `${Math.max(120, Math.round(widgetHeight - headerHeight - 18))}px`;
      if (typeof renderer.resizeCanvas === "function") renderer.resizeCanvas();
    };
    const setCollapsed = (collapsed, persist = false) => {
      const next = !!collapsed;
      section.classList.toggle("is-collapsed", next);
      const configuredMinHeight = Number(this.plugin.sidebarWidgetSizes && this.plugin.sidebarWidgetSizes[widgetId]);
      section.style.minHeight = next
        ? "0px"
        : (widgetId !== "house-graph" && Number.isFinite(configuredMinHeight) && configuredMinHeight >= 50 ? `${configuredMinHeight}px` : "");
      // Keep the hierarchy canvas in the layout tree while collapsed. Hiding
      // it with display:none shrinks its backing canvas to 0×0, leaving the
      // graph blank after the widget is reopened.
      content.setAttribute("aria-hidden", String(next));
      content.style.pointerEvents = next ? "none" : "";
      collapseButton.setText(next ? "›" : "⌄");
      collapseButton.setAttribute("aria-expanded", String(!next));
      collapseButton.title = next ? `Expand ${widgetTitle}` : `Collapse ${widgetTitle}`;
      if (!next) {
        // Give the collapsed height a frame to clear before measuring and
        // painting the canvas again.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const renderer = (this._houseHierarchyWidgetHost || this._hierarchyWidgetHost) && (this._houseHierarchyWidgetHost || this._hierarchyWidgetHost).renderer;
          const rendererRoot = renderer && (renderer.containerEl || renderer.canvas);
          if (rendererRoot && content.contains(rendererRoot)) {
            if (typeof renderer.resizeCanvas === "function") renderer.resizeCanvas();
            if (typeof renderer.restartSim === "function") renderer.restartSim();
            else if (typeof renderer.render === "function") renderer.render();
          }
        }));
      }
      if (persist) {
        if (!this.plugin.sidebarWidgetCollapsed || typeof this.plugin.sidebarWidgetCollapsed !== "object") {
          this.plugin.sidebarWidgetCollapsed = {};
        }
        this.plugin.sidebarWidgetCollapsed[widgetId] = next;
        void this.plugin.saveSettings();
      }
    };
    collapseButton.addEventListener("click", () => setCollapsed(!section.classList.contains("is-collapsed"), true));

    require("../ui/sidebar-widget-drag.js").installSidebarWidgetDrag(containerEl, {
      getOrder: () => this.plugin.tagStudioNormalizeHouseSidebarWidgetOrder(this.plugin.houseSidebarWidgetOrder),
      setOrder: order => this.plugin.setHouseSidebarWidgetOrder(order),
      restoreOrder: order => { this.plugin.houseSidebarWidgetOrder = order; },
      onError: error => {
        console.error("[TagStudio] Could not save widget order", error);
        new import_obsidian.Notice("Could not save the widget order. The previous layout was restored.");
      }
    });

    renderFn(content, header);
    if (Number.isFinite(savedSize) && savedSize >= 50) resizeHierarchyCanvas(savedSize);
    setCollapsed(!!(this.plugin.sidebarWidgetCollapsed && this.plugin.sidebarWidgetCollapsed[widgetId]));
    const resizeHandle = section.createDiv({
      cls: "tagstudio-resize-handle",
      attr: { title: "Drag to set this widget's minimum height" }
    });
    let startY = 0;
    let startHeight = 0;
    const onMouseMove = (event) => {
      const nextHeight = Math.max(50, startHeight + event.clientY - startY);
      if (widgetId === "house-graph") {
        section.style.minHeight = "";
        resizeHierarchyCanvas(nextHeight);
      } else {
        section.style.minHeight = `${nextHeight}px`;
      }
      if (!this.plugin.sidebarWidgetSizes || typeof this.plugin.sidebarWidgetSizes !== "object") {
        this.plugin.sidebarWidgetSizes = {};
      }
      this.plugin.sidebarWidgetSizes[widgetId] = nextHeight;
    };
    const onMouseUp = async () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      const renderer = (this._houseHierarchyWidgetHost || this._hierarchyWidgetHost) && (this._houseHierarchyWidgetHost || this._hierarchyWidgetHost).renderer;
      const rendererRoot = renderer && (renderer.containerEl || renderer.canvas);
      if (rendererRoot && content.contains(rendererRoot)) {
        if (typeof renderer.resizeCanvas === "function") renderer.resizeCanvas();
        if (typeof renderer.restartSim === "function") renderer.restartSim();
      }
      await this.plugin.saveSettings();
    };
    resizeHandle.addEventListener("mousedown", (event) => {
      event.preventDefault();
      startY = event.clientY;
      startHeight = section.getBoundingClientRect().height;
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    });
    return { section, header, content, setCollapsed };
  }

  setHierarchyWidgetInspector(state, editorView) {
    if (!state) {
      this._hierarchyWidgetInspectorState = null;
      if (this._graphPropertiesWidget && this._graphPropertiesWidget.section) {
        this._graphPropertiesWidget.section.remove();
      }
      this._graphPropertiesWidget = null;
      return;
    }
    this._hierarchyWidgetInspectorState = state;
    const renderInspector = (content) => {
      content.empty();
      this.plugin.tagStudioRenderGraphEditorInspector(content, this.plugin, Object.assign({}, state, { editorView }));
    };
    if (this._graphPropertiesWidget && this._graphPropertiesWidget.section && this._graphPropertiesWidget.section.isConnected) {
      renderInspector(this._graphPropertiesWidget.content);
      return;
    }
    if (!this._widgetRootEl || !this._widgetRootEl.isConnected) return;
    this._graphPropertiesWidget = this.renderDraggableWidget(
      this._widgetRootEl,
      "graph-properties",
      "Properties",
      renderInspector
    );
  }

  renderSelectedNodeDetails(context) {
    const selectedNodes = this.selectedNodeIds.map((id) => context.nodeIndex.get(id)).filter(Boolean);
    const selectionSignature = this.selectedNodeIds.join("|");
    let primaryNode = null;
    const pinActive = this.plugin.sidebarTargetActive && this.plugin.sidebarTarget && this.plugin.sidebarTarget.canvasPath === context.file.path;
    if (pinActive) {
      if (selectionSignature !== this.plugin.sidebarTargetSelectionSignature) {
        this.plugin.sidebarTargetActive = false;
      } else {
        primaryNode = context.nodeIndex.get(this.plugin.sidebarTarget.nodeId) || null;
      }
    }
    if (!primaryNode && selectedNodes.length > 0) {
      primaryNode = selectedNodes[0];
    }
    if (primaryNode) {
      // Only update sidebarTarget when NOT holding an active gallery pin, so gallery
      // clicks don't get immediately overwritten by the canvas's background selection.
      if (!this.plugin.sidebarTargetActive) {
        if (!this.plugin.sidebarTarget || this.plugin.sidebarTarget.canvasPath !== TAGSTUDIO_VAULT_FILE_SENTINEL) {
          this.plugin.sidebarTarget = { canvasPath: context.file.path, nodeId: primaryNode.id };
        }
      }
    }
    const { entryId, canvasCard } = require("../graph/views/canvas-sidebar-root.js")
      .readCanvasSidebarRoot(this.plugin, context.file.path, primaryNode);
    if (require("../domain/services/sidebar-widget-refresh.js").refreshSidebarWidgets(this, context, primaryNode, entryId, "house")) return;
    this._hierarchyWidgetInspectorState = null;
    this._graphPropertiesWidget = null;

    // Stash the hierarchy graph scene before destroying it so pending
    // pin positions (like during create-and-connect) aren't lost on hard reload
    if (this._hierarchyWidgetHost && this._hierarchyWidgetHost.renderer && typeof this.plugin.tagStudioStashHierarchyScene === "function") {
      this._hierarchyStash = this.plugin.tagStudioStashHierarchyScene(this._hierarchyWidgetHost.renderer);
    }
    if (this._houseHierarchyWidgetHost && this._houseHierarchyWidgetHost.renderer && typeof this.plugin.tagStudioStashHouseHierarchyScene === "function") {
      this._houseHierarchyStash = this.plugin.tagStudioStashHouseHierarchyScene(this._houseHierarchyWidgetHost.renderer);
    }
    if (this.plugin && typeof this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView === "function") {
      if (typeof this.plugin.tagStudioDestroyHierarchyWidgetOnView === "function") {
        this.plugin.tagStudioDestroyHierarchyWidgetOnView(this, { preserveDetached: !!this._hierarchyStash });
      }
      this.plugin.tagStudioDestroyHouseHierarchyWidgetOnView(this, {
        cleanupGenerated: !this._houseHierarchyStash,
        preserveDetached: !!this._houseHierarchyStash
      });
    }
    this.detailsEl.empty();
    this.previewListEl = null;
    this.previewTitleEl = null;
    this.previewSectionRoot = null;
    const rootSection = this.detailsEl.createDiv({ cls: "tagstudio-node-section" });
    this._widgetRootEl = rootSection;

    const widgetOrder = this.plugin.tagStudioNormalizeHouseSidebarWidgetOrder(
      this.plugin.houseSidebarWidgetOrder || ["node-preview", "house-graph", "graph-properties"]
    );

    for (const widgetId of widgetOrder) {
      if (widgetId === "graph-properties") continue;
      const widgetTitle = widgetId === "node-preview"
        ? "Path"
        : "House";
      this.renderDraggableWidget(rootSection, widgetId, widgetTitle, (section, widgetHeader) => {
        if (widgetId === "node-preview") {
          this.renderNodePreviewWidget(section, context, primaryNode, entryId);
        } else if (widgetId === "house-graph") {
          if ((entryId || canvasCard) && primaryNode) {
            this.plugin.tagStudioRenderHouseHierarchyGraphWidget(this, section, entryId, context.file.path, primaryNode.id, {
              showTitle: false,
              widgetHeader, canvasCard
            });
          } else {
            section.createDiv({ text: primaryNode ? "House is unavailable for this card." : "Select a canvas node to view the House graph.", cls: "tagstudio-empty" });
          }
        }
      });
    }

    // A helper above consumes the stash when the graph remounts. Anything
    // still stashed here represents an actual widget/context closure.
    this._finalizeDetachedGraphStashes();

  }
}




module.exports = {
  TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
  TagStudioHouseSidebarView
};
