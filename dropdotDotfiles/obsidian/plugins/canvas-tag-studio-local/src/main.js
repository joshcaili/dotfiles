const {
  TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
  TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
  TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
  TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
  TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
  TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE,
  TAGSTUDIO_FULL_GRAPH_VIEW_TYPE,
  TAGSTUDIO_PRESET_ENTRY_ID,
  TAGSTUDIO_VAULT_FILE_SENTINEL,
  TAGSTUDIO_DEFAULT_REL_TYPE,
  TAGSTUDIO_DEFAULT_ISA_LABEL
} = require("./domain/constants.js");
const { loadSettings } = require("./plugin/settings/load-settings.js");
const { registerTagStudioStyles } = require("./plugin/register-styles.js");
const { GlobalTagAddController } = require("./plugin/commands/GlobalTagAddController.js");
const { SettingsController } = require("./plugin/settings/SettingsController.js");
const { GalleryNavigationController } = require("./plugin/gallery/GalleryNavigationController.js");
const { SavedCommandController } = require("./plugin/commands/SavedCommandController.js");
const { PresetController } = require("./plugin/presets/PresetController.js");
const { HouseSyncController } = require("./plugin/house/HouseSyncController.js");
const { HousePathController } = require("./plugin/house/HousePathController.js");
const { CanvasFilterSettingTab } = require("./views/CanvasFilterSettingTab.js");

const { isInstanceLink } = require("./domain/services/instance-general-link-service.js");

const { placeholder } = require("@codemirror/view");
const { history } = require("@codemirror/commands");
const { createFlashFields, routeFlashKey } = require("./ui/flash-fields.js");
const { CardGalleryView, TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE } = require("./views/CardGalleryView.js");
const { TagStudioHouseSidebarView } = require("./views/TagStudioHouseSidebarView.js");

const { normalizeFamilyIdentityRules: tagStudioNormalizeFamilyIdentityRules } = require("./domain/services/family-rules-service");

const { buildNamedGraphNodes } = require("./domain/named-graph-nodes.js");
const { syncGalleryFileEntries } = require("./domain/services/gallery/gallery-file-entry-sync-service.js");
const { renameNamedNodeFromEditor, refreshRenamedNodes } = require("./ui/named-node-rename.js");
const { tagStudioSameEntryId } = require("./domain/utils/relation-utils.js");
const { normalizeEntryAvatar } = require("./domain/utils/entry-avatar.js");
const { houseFolderPathForIcon, normalizeHouseIconPath } = require("./domain/utils/house-icon-path.js");
const { deleteEntryAndHouseAvatar } = require("./domain/services/house/house-entry-avatar-service.js");
const { finalizeDetachedGraphNodes, isTagConnected } = require("./domain/services/graph/graph-node-removal-service.js");

const { buildHouseFilesystemMigrationPlan } = require("./domain/services/house/house-filesystem-migration-service.js");
const { buildHouseMigrationCleanupPlan, buildMissingHouseImageReport } = require("./domain/services/house/house-migration-cleanup-service.js");

const { createHouseFolderMoveCorrelator } = require("./domain/services/house/house-folder-move-correlator.js");
const { createHouseIconCreateQueue } = require("./domain/services/house/house-icon-create-queue.js");

const {
  getSingleSelectedGalleryDescriptor,
  findGalleryImageEntry,
  findHouseFolderEntry,
  focusedImageEntryEligibility,
  entryHasAvatar,
  entryHasPersistedAvatarProperties,
  focusedImageMatchesExpected
} = require("./domain/utils/house-image-avatar.js");
const { normalizeTagName } = require("./domain/services/tag-service");
const { registerTagStudioCommands, registerTagStudioSecondaryCommands } = require("./plugin/register-commands.js");

const { syncSavedPreviewGalleryCommands } = require("./plugin/saved-preview-gallery-commands.js");
const { syncSavedAddTagCommands } = require("./plugin/saved-add-tag-commands.js");
const { syncSavedAddRelationCommands } = require("./plugin/saved-add-relation-commands.js");
const { activeGraphRenderers, getSelectedGraphTagTargets, selectedRendererNodes } = require("./domain/services/global-tag-add-service.js");
const {
  registerCanvasSelectionMonitor,
  registerTagStudioEvents,
  registerGlobalSearchAndEscapeEvents,
} = require("./plugin/register-events.js");
const { getSidebarUpdates } = require("./plugin/sidebar-updates.js");
const { registerTagStudioViews } = require("./plugin/register-views.js");
const { GraphPage } = require("./graph/views/GraphPage.js");
const { HierarchySupersetPage } = require("./graph/views/HierarchySupersetPage.js");

const { isPathInGalleryFolder, isPathInGalleryFolderCaseInsensitive } = require("./gallery/gallery-path.js");

const { getGalleryMediaKind } = require("./gallery/gallery-media.js");

const { isHouseGalleryTarget } = require("./gallery/gallery-sidebar-routing.js");
const { GROUP_LABEL_HOVER_AREA_DEFAULTS } = require("./gallery/gallery-group-labels.js");
const { resolveHouseGalleryMoveTargets } = require("./domain/house-gallery-move-targets.js");

const { TagSelectionModal, SyncDirectionModal, TagCommandPaletteModal } = require("./modals/suggest-modals.js");
const { SimpleTextInputModal } = require("./modals/react-modals.js");


var import_obsidian = require("obsidian");

var import_tagstudio_panel_view;

const {
  tagStudioNormalizeRelType,
  tagStudioNormalizeIsaLabel,
  tagStudioNormalizeSharedTagRelationLabels,
  tagStudioParseGraphRelationLabels,
  tagStudioFormatGraphRelationLabels,
  tagStudioNormalizeTagEntryLabel
} = require("./domain/relation-labels.js");

const { tagStudioNormalizeHouseSidebarWidgetOrder, tagStudioNormalizeSidebarWidgetOrder } = require("./domain/sidebar-widget-order.js");

const { tagStudioResourceUrl } = require("./ui/media.js");

const { TagAutocompleteController } = require("./ui/autocomplete/TagAutocompleteController.js");
const { enableLadybugDbWrapper, getTagStudioDbClass, getTagStudioDbLoadError } = require("./domain/db/db-loader.js");
const import_canvas_node_index = require("./plugin/canvas-node-index.js");
import_tagstudio_panel_view = require("./views/CanvasAndGallerySidebarPanelView.js");

class CanvasFilterPlugin extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.quickLookLeaf = null;
    // A single leaf reused by gallery right-click actions.  Keeping this
    // reference prevents a new split/tab from being created for every card.
    this.galleryOpenLeaf = null;
    this.galleryMultiSelectModifier = "primary";
    this.canvasSidebarBehavior = "onSelect";
    this.canvasSidebarOpenTabs = new WeakMap();
    this.gallerySelectionOwner = null;
    this.focusedGalleryCard = null;
    this.db = null;

    this.lastCanvasLeaf = null;
    this.previewPdfTagPath = null;
    this.sidebarTarget = null;
    this.sidebarTargetActive = false;
    this.sidebarTargetSelectionSignature = "";
    this.sidebarRefreshTimer = null;
    this._pendingHousePathRenameTransactions = new Map();
    this._housePathRenameEventGuards = new Map();
    this._housePathRenameInFlight = new Set();
    this._suppressedHouseFolderRenames = new Set();
    this._houseFilesystemWatcherMutationDepth = 0;
    this._houseFilesystemBulkMutationDepth = 0;
    this._suppressedHouseIconRenames = new Set();
    this._houseFolderMoveCorrelator = createHouseFolderMoveCorrelator();
    this._houseIconCreateQueue = createHouseIconCreateQueue({
      handle: (iconPath) => this._handleQueuedHouseIconCreate(iconPath),
      onError: (error) => console.error("Canvas Tag Studio could not attach a new House icon:", error)
    });
    this._houseCliTransactionService = null;
    this._houseCliTransactionServiceDb = null;
    this._houseCliTransactionServiceHousePath = "";
    this._houseCliTransactionServiceIconsPath = "";
    this._pendingHouseImagePaths = new Set();
    this._houseImageEntrySyncTimer = null;
    this._houseImageEntrySyncPromise = null;
    this._houseStartupReconcileTimer = null;
    this._houseStartupReconcilePromise = null;
    this._houseStartupReconcilePending = false;
    // Standalone graph nodes deliberately do not create entry assignments.
    // Keep their committed tag id and canvas position at plugin scope so an
    // entry graph can rebuild without losing the temporary placement.
    this.tagGraphStandaloneNodes = new Map();
    this._tagGraphStandaloneCleanupTimer = null;
    this._tagGraphStandaloneModalDepth = 0;
    this._tagGraphStandaloneCleanupPending = false;

    this.nodeBrowserLivePreview = false;
    this.universalBrowserSortMode = "name";
    this.universalBrowserSortReverse = false;
    this.sidebarTagGraphMode = 'is_a';
    // The Entry node is optional context in the configured relation view.
    // Its edges still obey that view's configured-label filter.
    this.sidebarTagGraphShowEntryNode = false;
    this.canvasBrowserLivePreview = true;
    this.ignoredPaths = [];
    this.ignoredTags = [];
    this.collapsedSettingsSectionIds = [];
    this.sidebarWidgetOrder = ["node-preview", "hierarchy-graph", "graph-properties"];
    this.houseSidebarWidgetOrder = ["node-preview", "house-graph", "graph-properties"];
    this.sidebarWidgetSizes = {};
    this.sidebarWidgetCollapsed = {};
    this.tagPresets = [];
    this.tagPresetValues = [];
    this.sharedTagRelationLabels = [TAGSTUDIO_DEFAULT_ISA_LABEL];
    this.tagGraphIsARelationLabels = "";
    this.familyIdentityRules = {};
    // Reused by repeated Global: Add tag runs. Empty is the unlabeled `()`
    // edge, whether the selected target is an Entry, Tag, or custom graph node.
    this.globalTagAddEntryEdgeLabel = "";
    this.globalTagAddEdgePickerReturnMode = "manual";
    this.savedAddTagCommands = [];
    this.savedAddRelationCommands = [];
    this.savedPreviewGalleries = [];
    this._savedPreviewGalleryCommandIds = new Set();
    this._savedAddRelationCommandIds = new Set();
    this.gallerySearchFavorites = [];
    this.galleryLastSearchQuery = "";
    this._savedAddTagCommandIds = new Set();
    this.hierarchyWidgetEditorView = null;
    this.nodeBrowserLastSearchQuery = "";
    this.nodeBrowserLastSearchScope = "current";
    this.searchHotKey = "/";
    this.galleryPath = "";
    this.housePath = "";
    this.iconsPath = "icons";
    this.newHouseIconDestinationName = "";
    this.houseFilesystemVersion = 1;
    this.houseMigrationCleanupPrepared = false;
    this.showCanvasMediaFileNodes = true;
    this.groupLabelHoverAreaWidth = GROUP_LABEL_HOVER_AREA_DEFAULTS.width;
    this.groupLabelHoverAreaHeight = GROUP_LABEL_HOVER_AREA_DEFAULTS.height;
    this._galleryRefreshTimer = null;
    this.tagGraphHoverDepth = 1;
    this.tagGraphSettings = {
      weightMode: "total",
      nodeSize: 1,
      lineThickness: 1,
      arrowSize: 1,
      textFadeThreshold: 0.3,
      centerForce: 0.05,
      repelForce: 1000,
      linkForce: 0,
      orientation: "top-down",
      levelSpacing: 150,
      zoomSensitivity: 0.002,
      minScreenNodeRadius: 8
    };
    this.graphEdgeColors = {};
    // Appearance groups: { [groupId]: { name: string, settings: AppearanceSnapshot } }
    this.appearanceGroups = {};
    // Which group each graph surface belongs to: { [surfaceId]: groupId | null }
    this.graphSurfaceGroups = {};
    // Content filters belong to a graph surface, never to another surface's
    // appearance or filter settings.
    this.graphSurfaceContentFilters = {};
    this.fullGraphHiddenNodeLabels = [];
    this.fullGraphHiddenEdgeRelations = [];
    this.fullGraphCreateLabelType = "Tag";
    this.fullGraphCreateEdgeType = "()";
    this.fullGraphUseNodeImages = false;
    this.fullGraphImageProperty = "";
    this.graphPropertyColumnRatios = { property: 0.3, value: 0.43, type: 0.27 };
    this.graphPathBreadcrumbRelationTypes = [];
    this.ifActiveViewIsCanvas = (commandFn) => (checking) => {
      const context = this.getActiveCanvasContext();
      if (!context) {
        if (checking) {
          return false;
        }
        return;
      }
      if (checking) {
        return true;
      }
      return commandFn(context.canvas, context.data);
    };
  }

  _tagGraphStandaloneNodeKey(tagId, entryId) {
    return `${entryId == null ? "" : String(entryId)}\u0000${String(tagId)}`;
  }

  registerTagGraphStandaloneNode(tagId, options = {}) {
    if (tagId == null) return null;
    const position = options.position || {};
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return null;
    const record = {
      id: String(tagId),
      entryId: options.entryId == null ? null : String(options.entryId),
      position: { x: position.x, y: position.y },
      ownsTag: !!options.ownsTag
    };
    this.tagGraphStandaloneNodes.set(this._tagGraphStandaloneNodeKey(record.id, record.entryId), record);
    return record;
  }

  getTagGraphStandaloneNodesForEntry(entryId) {
    const scoped = entryId != null;
    return Array.from(this.tagGraphStandaloneNodes.values()).filter((record) => {
      return !scoped || tagStudioSameEntryId(record.entryId, entryId);
    });
  }

  removeTagGraphStandaloneNode(tagId, entryId) {
    if (tagId == null) return false;
    if (arguments.length > 1) {
      return this.tagGraphStandaloneNodes.delete(this._tagGraphStandaloneNodeKey(tagId, entryId));
    }
    let removed = false;
    for (const [key, record] of this.tagGraphStandaloneNodes) {
      if (record.id === String(tagId)) {
        this.tagGraphStandaloneNodes.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  deferTagGraphStandaloneCleanup() {
    this._tagGraphStandaloneModalDepth += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._tagGraphStandaloneModalDepth = Math.max(0, this._tagGraphStandaloneModalDepth - 1);
      if (this._tagGraphStandaloneModalDepth === 0 && this._tagGraphStandaloneCleanupPending) {
        this._tagGraphStandaloneCleanupPending = false;
        this.scheduleTagGraphStandaloneCleanup("deferred graph close");
      }
    };
  }

  scheduleTagGraphStandaloneCleanup(_reason) {
    if (!this.tagGraphStandaloneNodes || this.tagGraphStandaloneNodes.size === 0) return;
    if (this._tagGraphStandaloneModalDepth > 0) {
      this._tagGraphStandaloneCleanupPending = true;
      return;
    }
    if (this._tagGraphStandaloneCleanupTimer) {
      globalThis.clearTimeout(this._tagGraphStandaloneCleanupTimer);
    }
    this._tagGraphStandaloneCleanupTimer = globalThis.setTimeout(() => {
      this._tagGraphStandaloneCleanupTimer = null;
      this.cleanupTagGraphStandaloneNodes();
    }, 0);
  }

  hasTagGraphStandaloneDirectRelation(tagId) {
    const data = this.db && this.db.data;
    return !!data && isTagConnected(data, tagId);
  }

  cleanupTagGraphStandaloneNodes(options = {}) {
    if (!this.tagGraphStandaloneNodes || this.tagGraphStandaloneNodes.size === 0) return;
    if (this._tagGraphStandaloneModalDepth > 0 && options.force !== true) return;
    let sceneChanged = false;
    const detached = [];
    for (const [key, record] of this.tagGraphStandaloneNodes) {
      // Reconnection consumes the temporary placement without deleting the
      // database definition. Remaining standalone nodes are finalized using
      // the same instance/preset policy as explicit widget removal.
      if (this.hasTagGraphStandaloneDirectRelation(record.id)) {
        this.tagGraphStandaloneNodes.delete(key);
        sceneChanged = true;
        continue;
      }
      detached.push({
        id: `tag:${record.id}`,
        rawId: record.id,
        entityType: "tag",
        position: record.position || null
      });
    }
    const finalized = finalizeDetachedGraphNodes(this, detached);
    if (finalized.definitionDeleted > 0) sceneChanged = true;
    for (const result of finalized.results) {
      if (result.ok && (result.alreadyDeleted || result.definitionRetained)) {
        this.removeTagGraphStandaloneNode(result.nodeId);
        sceneChanged = true;
      }
    }
    if (sceneChanged && !this._tagStudioUnloading) {
      this.refreshSidebarViews();
      if (typeof this.refreshFullGraphPages === "function") this.refreshFullGraphPages();
    }
  }

  getActiveCanvasContext() {
    const context = (0, import_canvas_node_index.getActiveCanvasContext)(this.app, import_obsidian.ItemView);
    if (context) {
      this.lastCanvasLeaf = context.view.leaf || this.lastCanvasLeaf;
      return {
        ...context,
        nodeIndex: (0, import_canvas_node_index.indexNodes)(context.data)
      };
    }

    const canvasLeaves = this.app.workspace.getLeavesOfType("canvas");
    if (!canvasLeaves || canvasLeaves.length === 0) {
      return null;
    }

    let leaf = null;
    if (this.lastCanvasLeaf && canvasLeaves.includes(this.lastCanvasLeaf)) {
      leaf = this.lastCanvasLeaf;
    } else {
      leaf = canvasLeaves[0];
    }
    if (!leaf || !leaf.view || !leaf.view.canvas) {
      return null;
    }

    const view = leaf.view;
    const file = typeof view.getFile === "function" ? view.getFile() : view.file;
    if (!file || file.extension !== "canvas") {
      return null;
    }

    const data = view.canvas.getData();
    if (!data || !Array.isArray(data.nodes)) {
      return null;
    }

    this.lastCanvasLeaf = leaf;
    return {
      view,
      canvas: view.canvas,
      data,
      file,
      nodeIndex: (0, import_canvas_node_index.indexNodes)(data)
    };
  }
  getSelectedNodeIds(canvas) {
    return (0, import_canvas_node_index.getSelectedNodeIds)(canvas);
  }
  normalizeVaultPath(path2) {
    const raw = String(path2 || "").trim().replace(/\\/g, "/");
    if (!raw) {
      return "";
    }
    const noLead = raw.replace(/^\/+/, "");
    const cleaned = noLead.split("/").filter((part) => part && part !== ".").join("/");
    return cleaned;
  }
  _ensureHouseCliTransactionService(...args) {
    return new HousePathController(this)._ensureHouseCliTransactionService(...args);
  }

  async handleHouseCliRequest(...args) {
    return new HousePathController(this).handleHouseCliRequest(...args);
  }

  shouldSuppressHouseCliFilesystemEvent(...args) {
    return new HousePathController(this).shouldSuppressHouseCliFilesystemEvent(...args);
  }

  _housePathRenameKey(...args) {
    return new HousePathController(this)._housePathRenameKey(...args);
  }

  beginHousePathRenameTransaction(...args) {
    return new HousePathController(this).beginHousePathRenameTransaction(...args);
  }

  suppressHousePathRenameEvent(...args) {
    return new HousePathController(this).suppressHousePathRenameEvent(...args);
  }

  finishHousePathRenameTransaction(...args) {
    return new HousePathController(this).finishHousePathRenameTransaction(...args);
  }

  remapHousePathUiTargetsBatch(...args) {
    return new HousePathController(this).remapHousePathUiTargetsBatch(...args);
  }

  remapHousePathUiTargets(...args) {
    return new HousePathController(this).remapHousePathUiTargets(...args);
  }

  openHousePathFileRenameDialog(...args) {
    return new HousePathController(this).openHousePathFileRenameDialog(...args);
  }

  openHouseFolderRenameDialog(...args) {
    return new HousePathController(this).openHouseFolderRenameDialog(...args);
  }

  async renameHousePathFile(...args) {
    return new HousePathController(this).renameHousePathFile(...args);
  }

  normalizeIgnoredPaths(paths) {
    if (!Array.isArray(paths)) {
      return [];
    }
    return Array.from(new Set(paths.map((path2) => this.normalizeVaultPath(path2)).filter((x) => !!x))).sort((a, b) => a.localeCompare(b));
  }
  normalizeTagName(tagValue) {
    return String(tagValue || "").trim().toLowerCase();
  }
  normalizeIgnoredTags(tags) {
    if (!Array.isArray(tags)) {
      return [];
    }
    return Array.from(new Set(tags.map((tag) => this.normalizeTagName(tag)).filter((x) => !!x))).sort((a, b) => a.localeCompare(b));
  }
  getIgnoredPaths() {
    return this.normalizeIgnoredPaths(this.ignoredPaths || []);
  }
  getIgnoredTags() {
    return this.normalizeIgnoredTags(this.ignoredTags || []);
  }
  isIgnoredTagName(tagName) {
    const normalized = this.normalizeTagName(tagName);
    if (!normalized) {
      return false;
    }
    return this.getIgnoredTags().includes(normalized);
  }
  isIgnoredVaultPath(path2) {
    if (!path2 || path2 === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      return false;
    }
    const normalized = this.normalizeVaultPath(path2);
    if (!normalized) {
      return false;
    }
    const rules = this.getIgnoredPaths();
    for (const rule of rules) {
      if (normalized === rule || normalized.startsWith(`${rule}/`)) {
        return true;
      }
    }
    return false;
  }
  isIgnoredCanvasNode(canvasPath, node) {
    if (this.isIgnoredVaultPath(canvasPath)) {
      return true;
    }
    if (!node || node.type !== "file") {
      return false;
    }
    return this.isIgnoredVaultPath(node.file || "");
  }
  async setIgnoredPaths(paths) {
    this.ignoredPaths = this.normalizeIgnoredPaths(paths);
    await this.saveSettings();
    this.refreshSidebarViews();
    this.scheduleGalleryRefresh();
  }
  async setIgnoredTags(tags) {
    this.ignoredTags = this.normalizeIgnoredTags(tags);
    await this.saveSettings();
    this.refreshSidebarViews();
    this.scheduleGalleryRefresh();
  }
  entryHasIgnoredTag(canvasPath, nodeId) {
    const ignored = this.getIgnoredTags();
    if (!ignored.length) {
      return false;
    }
    const details = this.getEntryDetails(canvasPath, nodeId);
    if (!details || !Array.isArray(details.tags) || !details.tags.length) {
      return false;
    }
    const ignoredSet = new Set(ignored);
    for (const tag of details.tags) {
      const name = this.normalizeTagName(tag && tag.name ? tag.name : "");
      if (name && ignoredSet.has(name)) {
        return true;
      }
      if (tag && Array.isArray(tag.aliases)) {
        for (const alias of tag.aliases) {
          const aliasName = this.normalizeTagName(alias);
          if (aliasName && ignoredSet.has(aliasName)) {
            return true;
          }
        }
      }
    }
    return false;
  }
  async addIgnoredPaths(paths) {
    const merged = [...this.getIgnoredPaths(), ...this.normalizeIgnoredPaths(paths)];
    await this.setIgnoredPaths(merged);
  }
  async removeIgnoredPaths(paths) {
    const removeSet = new Set(this.normalizeIgnoredPaths(paths));
    const next = this.getIgnoredPaths().filter((x) => !removeSet.has(x));
    await this.setIgnoredPaths(next);
  }
  ensureEntryForNode(canvasPath, node, displayName) {
    if (!this.db || !this.db.enabled) {
      return null;
    }
    if (canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL && node) {
      const resolvedHouseEntryId = this.resolveFolderBackedHouseEntryId(node.file || node.id);
      if (resolvedHouseEntryId !== undefined) return resolvedHouseEntryId;
    }
    if (this.isIgnoredCanvasNode(canvasPath, node)) {
      return null;
    }
    return this.db.ensureEntryForNode(canvasPath, { ...node, displayName });
  }
  // A folder-backed House gallery card is an icon file whose Entry is the
  // mirrored House folder, even when the saved version flag is stale.
  // Return undefined for ordinary vault files and null
  // for an unassigned/mismatched House icon so callers never create a second
  // icon-file Entry as a fallback.
  resolveFolderBackedHouseEntryId(iconPath) {
    const path = this.normalizeVaultPath(iconPath);
    const entry = findHouseFolderEntry(
      this.db && this.db.data && this.db.data.entries,
      path,
      this.housePath,
      this.iconsPath || "icons",
      TAGSTUDIO_VAULT_FILE_SENTINEL
    );
    if (entry) return String(entry.id);
    // Existing folder/avatar mappings remain authoritative if the saved
    // filesystem version is stale. Only the unmatched-icon policy is versioned.
    if (this.houseFilesystemVersion < 2) return undefined;
    return isPathInGalleryFolderCaseInsensitive(path, this.iconsPath || "icons") ? null : undefined;
  }
  async resolveFocusedHouseGalleryImage() {
    const gallery = this.gallerySelectionOwner;
    const descriptor = getSingleSelectedGalleryDescriptor(gallery);
    const target = descriptor && descriptor.target;
    if (!target || !this.app || !this.app.vault) return { ok: false, reason: "no_focus" };
    let imagePath = "";
    let sourceNode = null;
    if (target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      imagePath = String(target.nodeId || "");
      sourceNode = { id: imagePath, type: "file", file: imagePath, displayName: imagePath.split("/").pop() };
    } else {
      const canvas = this.app.vault.getAbstractFileByPath(target.canvasPath);
      if (!canvas) return { ok: false, reason: "ineligible_image" };
      try {
        const data = JSON.parse(await this.app.vault.read(canvas));
        sourceNode = (data.nodes || []).find((node) => String(node.id) === String(target.nodeId)) || null;
      } catch (_) { return { ok: false, reason: "ineligible_image" }; }
      if (!sourceNode || sourceNode.type !== "file" || !sourceNode.file) return { ok: false, reason: "ineligible_image" };
      const imageFile = this.app.metadataCache && this.app.metadataCache.getFirstLinkpathDest
        ? this.app.metadataCache.getFirstLinkpathDest(sourceNode.file, target.canvasPath) : null;
      imagePath = imageFile && imageFile.path || "";
    }
    const imageFile = imagePath && this.app.vault.getAbstractFileByPath(imagePath);
    if (!imageFile || getGalleryMediaKind(imageFile) !== "image" || !normalizeHouseIconPath(imagePath, this.iconsPath || "icons")) {
      return { ok: false, reason: "ineligible_image" };
    }
    const imageUrl = this.app.vault.getResourcePath(imageFile);
    if (!imageUrl) return { ok: false, reason: "image_resolution_failure" };
    const entry = findHouseFolderEntry(
      this.db && this.db.data && this.db.data.entries,
      imagePath,
      this.housePath,
      this.iconsPath || "icons",
      TAGSTUDIO_VAULT_FILE_SENTINEL
    )
      || findGalleryImageEntry(this.db && this.db.data && this.db.data.entries, target, imagePath, TAGSTUDIO_VAULT_FILE_SENTINEL);
    return { ok: true, focused: {
      target,
      selectionKey: String(descriptor.key || ""),
      imagePath,
      sourceNode,
      imageUrl,
      entryId: entry ? String(entry.id) : null
    } };
  }
  async getFocusedHouseGalleryImage() {
    const result = await this.resolveFocusedHouseGalleryImage();
    return result.ok ? result.focused : null;
  }
  invalidateGraphNodeImageCaches(imagePath) {
    const renderers = new Set();
    for (const leaf of this.app.workspace.getLeavesOfType(TAGSTUDIO_FULL_GRAPH_VIEW_TYPE).concat(this.app.workspace.getLeavesOfType(TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE))) {
      if (leaf.view && leaf.view.renderer) renderers.add(leaf.view.renderer);
    }
    if (this.hierarchyWidgetEditorView && this.hierarchyWidgetEditorView.renderer) {
      renderers.add(this.hierarchyWidgetEditorView.renderer);
    }
    const sidebarTypes = [
      import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE,
      TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
      TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
      TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE
    ];
    for (const type of sidebarTypes) {
      for (const leaf of this.app.workspace.getLeavesOfType(type)) {
        const view = leaf && leaf.view;
        for (const key of ["_hierarchyWidgetHost", "_houseHierarchyWidgetHost"]) {
          const host = view && view[key];
          if (host && host.renderer) renderers.add(host.renderer);
        }
      }
    }
    for (const renderer of renderers) {
      if (!imagePath && typeof renderer.clearNodeImages === "function") {
        renderer.clearNodeImages();
      } else if (typeof renderer.invalidateNodeImage === "function") {
        renderer.invalidateNodeImage(imagePath);
      }
    }
  }
  async assignFocusedImageAvatarToEntry(entryId, avatar, expectedFocus = {}) {
    if (!this.db || !this.db.enabled) return { ok: false, reason: "persistence_failure" };
    if (!avatar || typeof avatar !== "object") return { ok: false, reason: "image_resolution_failure" };
    const focusResult = await this.resolveFocusedHouseGalleryImage();
    if (!focusResult.ok) return focusResult;
    const focused = focusResult.focused;
    const eligibility = focusedImageEntryEligibility(entryId, focused);
    if (!eligibility.ok) return eligibility;
    if (!focusedImageMatchesExpected(focused, expectedFocus)) {
      return { ok: false, reason: "focus_changed" };
    }
    const avatarRecord = normalizeEntryAvatar(Object.assign({ imagePath: focused.imagePath }, avatar));
    if (!avatarRecord) return { ok: false, reason: "image_resolution_failure" };
    if (typeof this.db.updateEntryAvatar !== "function") {
      console.error("Canvas Tag Studio cannot save an Entry avatar because the active database adapter is stale.");
      return { ok: false, reason: "persistence_failure" };
    }
    const saved = this.db.updateEntryAvatar(entryId, avatarRecord);
    if (!saved) return { ok: false, reason: "persistence_failure" };
    const projectedEntry = (this.db.data.entries || []).find((entry) => String(entry.id) === String(entryId));
    if (!projectedEntry
      || !entryHasAvatar(projectedEntry, avatarRecord)
      || !entryHasPersistedAvatarProperties(projectedEntry, avatarRecord)) {
      return { ok: false, reason: "persistence_failure" };
    }
    this.invalidateGraphNodeImageCaches(focused.imagePath);
    if (typeof this.refreshFullGraphPages === "function") this.refreshFullGraphPages();
    if (typeof this.refreshSidebarViews === "function") this.refreshSidebarViews(true);
    return { ok: true, entry: projectedEntry, avatar: avatarRecord };
  }
  getEntryDetails(canvasPath, nodeId) {
    if (!this.db || !this.db.enabled) {
      return null;
    }
    let resolvedNodeId = nodeId;
    if (canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      const entry = findHouseFolderEntry(
        this.db && this.db.data && this.db.data.entries,
        nodeId,
        this.housePath,
        this.iconsPath || "icons",
        TAGSTUDIO_VAULT_FILE_SENTINEL
      );
      resolvedNodeId = entry && entry.properties && entry.properties.node_file
        || (this.houseFilesystemVersion >= 2
          ? houseFolderPathForIcon(nodeId, this.housePath, this.iconsPath || "icons") : null)
        || nodeId;
    }
    return this.db.getEntryDetails(canvasPath, resolvedNodeId);
  }
  isCanvasActiveLeaf() {
    const leaf = this.app.workspace.activeLeaf;
    return !!(leaf && leaf.view && typeof leaf.view.getViewType === "function" && leaf.view.getViewType() === "canvas");
  }
  getSidebarPdfTagPath() {
    return null;
  }
  ensureEntryForVaultPdf(vaultPath) {
    const file = this.app.vault.getAbstractFileByPath(vaultPath);
    if (!file) return null;
    const suffix = file instanceof import_obsidian.TFolder ? "folder" : "file";
    return this.ensureEntryForVaultFile(vaultPath, suffix);
  }
  ensureEntryForVaultFile(vaultPath, suffix = "file") {
    if (!this.db || !this.db.enabled || typeof this.db.ensureVaultFileEntry !== "function") {
      return null;
    }
    const p = this.normalizeVaultPath(vaultPath);
    if (!p || this.isIgnoredVaultPath(p)) {
      return null;
    }
    const resolvedHouseEntryId = this.resolveFolderBackedHouseEntryId(p);
    if (resolvedHouseEntryId !== undefined) return resolvedHouseEntryId;
    const safeSuffix = String(suffix || "file").toLowerCase();
    return this.db.ensureVaultFileEntry(p, safeSuffix);
  }
  queueHouseImageEntry(...args) {
    return new HouseSyncController(this).queueHouseImageEntry(...args);
  }

  syncGalleryFileEntries(...args) {
    return new HouseSyncController(this).syncGalleryFileEntries(...args);
  }

  scheduleGalleryEntrySync(...args) {
    return new HouseSyncController(this).scheduleGalleryEntrySync(...args);
  }

  async flushHouseImageEntryQueue(...args) {
    return new HouseSyncController(this).flushHouseImageEntryQueue(...args);
  }

  async reconcileHouseImageEntries(...args) {
    return new HouseSyncController(this).reconcileHouseImageEntries(...args);
  }

  buildHouseFilesystemMigrationPlan(...args) {
    return new HouseSyncController(this).buildHouseFilesystemMigrationPlan(...args);
  }

  buildHouseMigrationCleanupPlan(...args) {
    return new HouseSyncController(this).buildHouseMigrationCleanupPlan(...args);
  }

  buildMissingHouseImageReport(...args) {
    return new HouseSyncController(this).buildMissingHouseImageReport(...args);
  }

  async writeHouseMigrationMissingImageReport(...args) {
    return new HouseSyncController(this).writeHouseMigrationMissingImageReport(...args);
  }

  async applyReviewedHouseMigrationReport(...args) {
    return new HouseSyncController(this).applyReviewedHouseMigrationReport(...args);
  }

  async prepareHouseMigrationCleanup(...args) {
    return new HouseSyncController(this).prepareHouseMigrationCleanup(...args);
  }

  async ensureHouseIconsTemplate(...args) {
    return new HouseSyncController(this).ensureHouseIconsTemplate(...args);
  }

  async migrateHouseFilesystem(...args) {
    return new HouseSyncController(this).migrateHouseFilesystem(...args);
  }

  async ensureHouseGalleryTargetEntry(...args) {
    return new HouseSyncController(this).ensureHouseGalleryTargetEntry(...args);
  }

  isCurrentHouseGalleryAvatar(...args) {
    return new HouseSyncController(this).isCurrentHouseGalleryAvatar(...args);
  }

  houseFolderPathForIcon(...args) {
    return new HouseSyncController(this).houseFolderPathForIcon(...args);
  }

  async repairHouseIconsFromClone(...args) {
    return new HouseSyncController(this).repairHouseIconsFromClone(...args);
  }

  async reconcileHouseImageEntriesAtStartup(...args) {
    return new HouseSyncController(this).reconcileHouseImageEntriesAtStartup(...args);
  }

  scheduleHouseStartupReconciliation(...args) {
    return new HouseSyncController(this).scheduleHouseStartupReconciliation(...args);
  }

  _houseFolderEventSignature(...args) {
    return new HouseSyncController(this)._houseFolderEventSignature(...args);
  }

  async handleHouseFolderCreate(...args) {
    return new HouseSyncController(this).handleHouseFolderCreate(...args);
  }

  async _performHouseFolderCreate(...args) {
    return new HouseSyncController(this)._performHouseFolderCreate(...args);
  }

  notifyHouseIconConflicts(...args) {
    return new HouseSyncController(this).notifyHouseIconConflicts(...args);
  }

  queueHouseIconCreate(...args) {
    return new HouseSyncController(this).queueHouseIconCreate(...args);
  }

  async _handleQueuedHouseIconCreate(...args) {
    return new HouseSyncController(this)._handleQueuedHouseIconCreate(...args);
  }

  async handleHouseIconCreate(...args) {
    return new HouseSyncController(this).handleHouseIconCreate(...args);
  }

  async _tryResolveHouseFolderMove(...args) {
    return new HouseSyncController(this)._tryResolveHouseFolderMove(...args);
  }

  async _rollbackHouseFolderAfterIconCollision(...args) {
    return new HouseSyncController(this)._rollbackHouseFolderAfterIconCollision(...args);
  }

  async handleHouseFolderRename(...args) {
    return new HouseSyncController(this).handleHouseFolderRename(...args);
  }

  async handleHouseFolderDelete(...args) {
    return new HouseSyncController(this).handleHouseFolderDelete(...args);
  }

  async _performHouseFolderDelete(...args) {
    return new HouseSyncController(this)._performHouseFolderDelete(...args);
  }

  addToCanvasJumplistFromEntryId(entryId) {
    if (!this.db || !this.db.data || !this.db.data.entries) {
      return;
    }
    const cn = this.db.data.entries.find((x) => x.id === entryId);
    if (cn && cn.canvas_path && cn.node_id && cn.canvas_path !== TAGSTUDIO_VAULT_FILE_SENTINEL) {
      this.addToCanvasJumplist(cn.canvas_path, cn.node_id);
    }
  }
  addTagToEntry(entryId, tagName) {
    if (!this.db || !this.db.enabled) {
      return null;
    }
    if (tagName.includes(":")) {
      new import_obsidian.Notice("Tags cannot contain colons (:).");
      return null;
    }
    const result = this.db.addTagToEntry(entryId, tagName);
    if (result) {
      this.addToCanvasJumplistFromEntryId(entryId);
    }
    return result;
  }
  upsertTagDefinition(tagName, options) {
    if (!this.db || !this.db.enabled || typeof this.db.upsertTagDefinition !== "function") {
      return null;
    }
    return this.db.upsertTagDefinition(tagName, options || {});
  }
  mergeDuplicatePresetTags() {
    if (!this.db || !this.db.enabled || typeof this.db.mergeDuplicatePresetTags !== "function") {
      return { groups: [], merged: 0, unavailable: true };
    }
    const result = this.db.mergeDuplicatePresetTags();
    if (result && result.merged) this.refreshSidebarViews();
    return result;
  }
  getEntityAttributeTree(canvasPath, nodeId) {
    if (!this.db || !this.db.enabled || typeof this.db.getEntityAttributeTree !== "function") {
      return [];
    }
    return this.db.getEntityAttributeTree(canvasPath, nodeId);
  }

  getKnownRelTypes() {
    if (!this.db || !this.db.enabled || typeof this.db.getKnownRelTypes !== "function") {
      return [TAGSTUDIO_DEFAULT_REL_TYPE];
    }
    return this.db.getKnownRelTypes();
  }
  getFamilyRelationPolicy() {
    return {
      sharedTagRelationLabels: tagStudioNormalizeSharedTagRelationLabels(this.sharedTagRelationLabels),
      familyIdentityRules: tagStudioNormalizeFamilyIdentityRules(this.familyIdentityRules)
    };
  }
  getSharedTagRelationLabels() {
    return this.getFamilyRelationPolicy().sharedTagRelationLabels;
  }
  getTagGraphIsARelationLabels() {
    return tagStudioParseGraphRelationLabels(this.tagGraphIsARelationLabels);
  }
  async setTagGraphIsARelationLabels(value) {
    this.tagGraphIsARelationLabels = tagStudioFormatGraphRelationLabels(value);
    await this.saveSettings();
    this.refreshSidebarViews();
  }
  async setFamilyRelationPolicy(labels, identityRules) {
    this.sharedTagRelationLabels = tagStudioNormalizeSharedTagRelationLabels(labels);
    this.familyIdentityRules = tagStudioNormalizeFamilyIdentityRules(identityRules);
    await this.saveSettings();
    if (this.db && this.db.enabled && typeof this.db.configureFamilyRelations === "function") {
      try {
        this.db.configureFamilyRelations(this.getFamilyRelationPolicy());
      } catch (error) {
        console.error("Canvas Tag Studio failed to reconcile family relations:", error);
        new import_obsidian.Notice("Could not reconcile shared family relations. See console for details.");
      }
    }
    this.refreshSidebarViews();
  }

  moveInstanceAttribute(entryId, attributeId, fromSubjectId, toSubjectId, beforeAttributeId = null) {
    if (!this.db || !this.db.enabled || typeof this.db.moveInstanceAttribute !== "function") {
      return false;
    }
    const ok = this.db.moveInstanceAttribute(entryId, attributeId, fromSubjectId, toSubjectId, beforeAttributeId);
    if (ok) {
      this.addToCanvasJumplistFromEntryId(entryId);
    }
    return ok;
  }
  movePermanentAttribute(attributeId, fromSubjectId, toSubjectId, beforeAttributeId = null, entryId = null) {
    if (!this.db || !this.db.enabled || typeof this.db.movePermanentAttribute !== "function") {
      return false;
    }
    return this.db.movePermanentAttribute(attributeId, fromSubjectId, toSubjectId, beforeAttributeId, entryId);
  }
  promoteAttributeToTopLevel(entryId, attributeId, fromSubjectId, scope = "instance") {
    if (!this.db || !this.db.enabled || typeof this.db.promoteAttributeToTopLevel !== "function") {
      return false;
    }
    const ok = this.db.promoteAttributeToTopLevel(entryId, attributeId, fromSubjectId, scope);
    if (ok) {
      this.addToCanvasJumplistFromEntryId(entryId);
    }
    return ok;
  }
  isTagShownInAttributes(entryId, tagId) {
    if (!this.db || !this.db.enabled || typeof this.db.isTagShownInAttributes !== "function") {
      return false;
    }
    return this.db.isTagShownInAttributes(entryId, tagId);
  }
  toggleTagShownInAttributes(entryId, tagId) {
    if (!this.db || !this.db.enabled || typeof this.db.setTagShownInAttributes !== "function") {
      return false;
    }
    const next = !this.db.isTagShownInAttributes(entryId, tagId);
    this.db.setTagShownInAttributes(entryId, tagId, next);
    this.addToCanvasJumplistFromEntryId(entryId);
    return next;
  }
  getTagDefinition(tagName) {
    if (!this.db || !this.db.enabled || typeof this.db.getTagDefinition !== "function") {
      return null;
    }
    return this.db.getTagDefinition(tagName);
  }
  getTagDefinitionById(tagId) {
    if (!this.db || !this.db.enabled || typeof this.db.getTagDefinitionById !== "function") {
      return null;
    }
    return this.db.getTagDefinitionById(tagId);
  }
  updateTagDefinitionById(tagId, options) {
    if (!this.db || !this.db.enabled || typeof this.db.updateTagDefinitionById !== "function") {
      return null;
    }
    return this.db.updateTagDefinitionById(tagId, options || {});
  }
  getConfiguredTagPresetValues() {
    return Array.from(new Set(
      (Array.isArray(this.tagPresetValues) ? this.tagPresetValues : [])
        .map((preset) => String(preset || "").trim())
        .filter(Boolean)
    ));
  }
  promptForNewTagPresetChoice(newTagName, onChoose, onCancel) {
    const presetValues = this.getConfiguredTagPresetValues();
    const choices = [
      { kind: "plain", label: "Create plain tag", preset: null },
      ...presetValues.map((preset) => ({
        kind: "preset",
        label: `Create with preset: ${preset}`,
        preset
      }))
    ];
    new TagCommandPaletteModal(this.app, choices, (choice) => {
      // Selecting a configured option supplies its object.  Shift+Enter on a
      // typed value supplies that string instead, which creates a distinct
      // preset for this new tag without writing or applying a Settings value.
      let presetName = null;
      if (choice && typeof choice === "object") {
        presetName = choice.kind === "preset" ? String(choice.preset || "").trim() : null;
      } else {
        presetName = String(choice || "").trim() || null;
      }
      if (typeof onChoose === "function") {
        onChoose(presetName);
      }
    }, {
      placeholder: `Choose a preset, or type a new one for "${newTagName}"…`,
      allowCreate: true,
      displayFn: (choice) => choice && choice.label ? choice.label : "",
      instructions: [
        { command: "Enter", purpose: "Create tag with selected option" },
        { command: "Shift+Enter", purpose: "Create tag with typed new preset" },
        { command: "Esc", purpose: "Cancel" }
      ],
      onCancel: () => { if (typeof onCancel === "function") onCancel(); }
    }).open();
  }
  promptForNewTagRelationships(newTagName, callback, options = {}) {
    return new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (callback) callback();
        resolve();
      };

      const openRelationshipPicker = (presetName = null) => {
        const relationshipOptions = [
          `[Skip] Create '${newTagName}' without is-a links`,
          `[Is-a parent] Assign a broader (is-a parent) tag of '${newTagName}'`,
          `[Is-a child] Assign a narrower (is-a child) tag of '${newTagName}'`
        ];
        new TagCommandPaletteModal(this.app, relationshipOptions, async (selectedOption) => {
          if (!selectedOption || selectedOption.startsWith("[Skip]")) {
            finish();
            return;
          }

          const added = [];
          const tagOptions = presetName ? { preset: presetName } : {};
          if (selectedOption.startsWith("[Is-a parent]") || selectedOption.startsWith("[Parent]")) {
            const openParentPicker = () => {
              const existingTags = this.getExistingTagNames().filter(t => t !== newTagName && !added.includes(t));
              new TagCommandPaletteModal(this.app, existingTags, async (parentTag) => {
                if (parentTag) {
                  this.upsertTagDefinition(newTagName, { ...tagOptions, parent_names: [parentTag] });
                  added.push(parentTag);
                  new import_obsidian.Notice(`Added '${parentTag}' as is-a parent of '${newTagName}'. Select another or press Esc to finish.`);
                  this.refreshSidebarViews();
                  window.setTimeout(() => openParentPicker(), 0);
                } else {
                  finish();
                }
              }, { placeholder: `Select a broader (is-a parent) tag for '${newTagName}' (Esc to finish)...`, allowCreate: true, onCancel: () => finish() }).open();
            };
            window.setTimeout(() => openParentPicker(), 50);
          } else if (selectedOption.startsWith("[Is-a child]") || selectedOption.startsWith("[Child]")) {
            const openChildPicker = () => {
              const existingTags = this.getExistingTagNames().filter(t => t !== newTagName && !added.includes(t));
              new TagCommandPaletteModal(this.app, existingTags, async (childTag) => {
                if (childTag) {
                  this.upsertTagDefinition(newTagName, { ...tagOptions, child_names: [childTag] });
                  added.push(childTag);
                  new import_obsidian.Notice(`Added '${childTag}' as is-a child of '${newTagName}'. Select another or press Esc to finish.`);
                  this.refreshSidebarViews();
                  window.setTimeout(() => openChildPicker(), 0);
                } else {
                  finish();
                }
              }, { placeholder: `Select a narrower (is-a child) tag for '${newTagName}' (Esc to finish)...`, allowCreate: true, onCancel: () => finish() }).open();
            };
            window.setTimeout(() => openChildPicker(), 50);
          }
        }, { placeholder: `Select an is-a hierarchy option for new tag '${newTagName}'...`, onCancel: () => finish() }).open();
      };

      if (!options.choosePreset) {
        openRelationshipPicker();
        return;
      }
      this.promptForNewTagPresetChoice(newTagName, (presetName) => {
        if (presetName && !this.upsertTagDefinition(newTagName, { preset: presetName })) {
          new import_obsidian.Notice(`Failed to create '${newTagName}' with preset '${presetName}'.`);
          finish();
          return;
        }
        window.setTimeout(() => openRelationshipPicker(presetName), 0);
      }, finish);
    });
  }
  async getCanvasTagNames(canvasPath) {
    if (!this.db || !this.db.enabled) {
      return [];
    }
    const nodes = await this.getCanvasNodes(canvasPath);
    const names = /* @__PURE__ */ new Set();
    for (const node of nodes) {
      if (!node || !node.id)
        continue;
      const details = this.getEntryDetails(canvasPath, node.id);
      if (details && details.tags) {
        for (const tag of details.tags) {
          if (tag && tag.name) {
            names.add(tag.name);
          }
        }
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }
  openBrowseTagsByMetaTag() {}
  openNodeNameEditor(name, onSubmit) {
    new SimpleTextInputModal(this.app, {
      title: `Rename node "${name}"`,
      placeholder: "Enter new node name",
      initialValue: name,
      allowSlashes: true,
      onSubmit
    }).open();
  }
  openTagEditor(selectedTag) {
    const selectedNode = selectedTag && typeof selectedTag === "object" ? selectedTag : null;
    let tagDef = selectedNode
      ? this.getTagDefinitionById(selectedNode.rawId || selectedNode.id)
      : this.getTagDefinition(selectedTag);
    if (!tagDef && !selectedNode) {
      tagDef = this.upsertTagDefinition(selectedTag, {});
    }
    if (!tagDef) {
      new import_obsidian.Notice("Tag not found or could not be created.");
      return;
    }
    // Keep this editor limited to operations that have a complete, working
    // edit flow. Other tag metadata remains preserved in the graph, but is
    // intentionally not exposed here as a dead-end menu item.
    const editOptions = ["Name", "Is-a Parents", "Is-a Children", "Delete", "Delete all database data."];
    new TagSelectionModal(this.app, editOptions, (selectedOption) => {
      if (selectedOption === "Name") {
        const openNameEditor = () => {
          this.openNodeNameEditor(tagDef.name, async (newName) => {
              if (newName && newName !== tagDef.name) {
                this.renameGraphNode({ entityType: "tag", rawId: String(tagDef.id), name: tagDef.name }, newName);
              }
            });
        };
        openNameEditor();
      } else if (selectedOption === "Is-a Parents" || selectedOption === "Parent Tags") {
        const newParents = [...tagDef.parent_names || []];
        const openParentsEditor = () => {
          const allTags = this.getTagAutocompleteItems().filter(t => t !== tagDef.name);
          const currentParents = allTags.filter(t => newParents.includes(t));
          const otherTags = allTags.filter(t => !newParents.includes(t));
          
          const suggestions = [
            ...currentParents.map(t => ({ name: t, isCurrent: true })),
            ...otherTags.map(t => ({ name: t, isCurrent: false }))
          ];

          new TagCommandPaletteModal(this.app, suggestions, async (item, meta) => {
            const tagName = typeof item === "string" ? item.trim() : item.name.trim();
            if (!tagName) return;

            if (newParents.includes(tagName)) {
              const idx = newParents.indexOf(tagName);
              newParents.splice(idx, 1);
              new import_obsidian.Notice(`Removed is-a parent "${tagName}".`);
            } else {
              newParents.push(tagName);
              newParents.sort((a, b) => a.localeCompare(b));
              new import_obsidian.Notice(`Added is-a parent "${tagName}".`);
            }
            window.setTimeout(() => openParentsEditor(), 0);
          }, {
            placeholder: "Select broader is-a parents (Enter to toggle)",
            displayFn: (item) => typeof item === "string" ? item : (item.isCurrent ? `[REMOVE] ${item.name}` : item.name),
            instructions: [
              { command: "Enter", purpose: "Toggle is-a parent" },
              { command: "Shift+Enter", purpose: "Create new parent and add" },
              { command: "Esc", purpose: "Save and finish" }
            ],
            allowCreate: true,
            onCancel: async () => {
              const updated = this.updateTagDefinitionById(tagDef.id, { parent_names: newParents, parent_mode: "replace" });
              if (updated) {
                new import_obsidian.Notice(`Is-a parents updated for "${tagDef.name}".`);
                this.refreshSidebarViews();
              } else {
                new import_obsidian.Notice("Failed to update is-a parents.");
              }
            }
          }).open();
        };
        openParentsEditor();
      } else if (selectedOption === "Is-a Children" || selectedOption === "Child Tags") {
        const newChildren = [...tagDef.child_names || []];
        const openChildrenEditor = () => {
          const allTags = this.getTagAutocompleteItems().filter(t => t !== tagDef.name);
          const currentChildren = allTags.filter(t => newChildren.includes(t));
          const otherTags = allTags.filter(t => !newChildren.includes(t));
          
          const suggestions = [
            ...currentChildren.map(t => ({ name: t, isCurrent: true })),
            ...otherTags.map(t => ({ name: t, isCurrent: false }))
          ];

          new TagCommandPaletteModal(this.app, suggestions, async (item, meta) => {
            const tagName = typeof item === "string" ? item.trim() : item.name.trim();
            if (!tagName) return;

            if (newChildren.includes(tagName)) {
              const idx = newChildren.indexOf(tagName);
              newChildren.splice(idx, 1);
              new import_obsidian.Notice(`Removed is-a child "${tagName}".`);
            } else {
              newChildren.push(tagName);
              newChildren.sort((a, b) => a.localeCompare(b));
              new import_obsidian.Notice(`Added is-a child "${tagName}".`);
            }
            window.setTimeout(() => openChildrenEditor(), 0);
          }, {
            placeholder: "Select narrower is-a children (Enter to toggle)",
            displayFn: (item) => typeof item === "string" ? item : (item.isCurrent ? `[REMOVE] ${item.name}` : item.name),
            instructions: [
              { command: "Enter", purpose: "Toggle is-a child" },
              { command: "Shift+Enter", purpose: "Create new child and add" },
              { command: "Esc", purpose: "Save and finish" }
            ],
            allowCreate: true,
            onCancel: async () => {
              const updated = this.updateTagDefinitionById(tagDef.id, { child_names: newChildren, child_mode: "replace" });
              if (updated) {
                new import_obsidian.Notice(`Is-a children updated for "${tagDef.name}".`);
                this.refreshSidebarViews();
              } else {
                new import_obsidian.Notice("Failed to update is-a children.");
              }
            }
          }).open();
        };
        openChildrenEditor();
      } else if (selectedOption === "Delete") {
        // A tag name can have several graph definitions (for example, a plain
        // tag and one or more preset-specific tags).  Do not silently resolve
        // the name back to just one of those definitions.
        const matchingTags = (this.db && this.db.data && Array.isArray(this.db.data.tags)
          ? this.db.data.tags
          : [tagDef]
        ).filter((tag) => String(tag && tag.name || "").toLowerCase() === String(tagDef.name || "").toLowerCase());
        const presetFor = (tag) => tag && (tag.preset || (tag.properties && (tag.properties.preset || tag.properties.__preset))) || "";
        const plainTag = matchingTags.find((tag) => !presetFor(tag));
        const deleteTags = (tags, description) => {
          const confirmed = typeof globalThis.confirm === "function"
            ? globalThis.confirm(`${description} This removes the tag and all of its graph relationships.`)
            : true;
          if (!confirmed) return;
          const deleted = this.db.runGraphEditBatch
            ? this.db.runGraphEditBatch("Delete Tag variants", staged => tags.map(tag => staged.deleteTagDefinitionById(tag.id)).filter(Boolean))
            : require("./domain/services/graph/graph-history-service.js").runGraphOperation(this, "Delete Tag variants", () => tags.map((tag) => this.deleteTagDefinitionById(tag.id)).filter(Boolean));
          if (deleted.length) {
            new import_obsidian.Notice(`Deleted ${deleted.length} tag ${deleted.length === 1 ? "variant" : "variants"} named \"${tagDef.name}\".`);
            this.refreshSidebarViews();
          } else {
            new import_obsidian.Notice("Failed to delete tag.");
          }
        };
        const deleteOptions = [];
        if (plainTag) deleteOptions.push(`Delete plain \"${tagDef.name}\"`);
        deleteOptions.push(`Delete all \"${tagDef.name}\" variants (${matchingTags.length})`);
        if (matchingTags.length > 1) deleteOptions.push("Choose a variant…");

        new TagSelectionModal(this.app, deleteOptions, (deleteOption) => {
          if (deleteOption.startsWith("Delete plain")) {
            deleteTags([plainTag], `Delete plain tag \"${tagDef.name}\"?`);
          } else if (deleteOption.startsWith("Delete all")) {
            deleteTags(matchingTags, `Delete all ${matchingTags.length} variants of \"${tagDef.name}\"?`);
          } else if (deleteOption === "Choose a variant…") {
            const labels = new Map();
            const variantOptions = matchingTags.map((tag) => {
              const preset = presetFor(tag);
              const baseLabel = preset ? `#${tag.name} (preset: ${preset})` : `#${tag.name} (plain)`;
              const count = labels.get(baseLabel) || 0;
              labels.set(baseLabel, count + 1);
              const label = count ? `${baseLabel} [${tag.id}]` : baseLabel;
              return { label, tag };
            });
            new TagSelectionModal(this.app, variantOptions.map((option) => option.label), (label) => {
              const option = variantOptions.find((item) => item.label === label);
              if (option) deleteTags([option.tag], `Delete ${label}?`);
            }).open();
          }
        }).open();
      } else if (selectedOption === "Delete all database data.") {
        const confirmed = typeof globalThis.confirm === "function"
          ? globalThis.confirm("Are you sure you want to permanently clear the active database’s tags, entries, relationships, fields, metadata, and full graph?")
          : true;
        if (!confirmed) return;

        if (this.db) {
          this.db.data = typeof this.db._defaultData === "function" ? this.db._defaultData() : {};
          if (typeof this.db._save === 'function') this.db._save();
          this.refreshSidebarViews();
          new import_obsidian.Notice("All database data has been permanently deleted.");
        }
      }
    }).open();
  }
  async openHierarchySupersetPage() {
    let leaf = this.app.workspace.getLeavesOfType(TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      if (!leaf) return;
      await leaf.setViewState({ type: TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE, active: true, state: {} });
    }
    this.app.workspace.revealLeaf(leaf);
  }
  async openFullGraphPage() {
    let leaf = this.app.workspace.getLeavesOfType(TAGSTUDIO_FULL_GRAPH_VIEW_TYPE)[0];
    if (!leaf) leaf = this.app.workspace.getLeaf("tab") || this.app.workspace.getLeaf(false);
    if (!leaf) return null;
    await leaf.setViewState({ type: TAGSTUDIO_FULL_GRAPH_VIEW_TYPE, active: true, state: {} });
    this.app.workspace.revealLeaf(leaf);
    return leaf.view;
  }
  async handleUnusedRelationTypesRemoved(names, sourceDb) {
    if (this._tagStudioUnloading || this.db !== sourceDb) return;
    const { deleteRelationSettingsPatch, relationName } = require("./domain/services/global-relation-rename-service.js");
    const used = new Set(this.getGlobalRelations().map((group) => relationName(group.name).toLowerCase()));
    const removed = names.filter((name) => !used.has(relationName(name).toLowerCase()));
    if (!removed.length) return;
    for (const name of removed) Object.assign(this, deleteRelationSettingsPatch(this, name));
    window.dispatchEvent(new CustomEvent(require("./domain/utils/graph-edge-color.js").EDGE_COLORS_CHANGED));
    try {
      if (typeof this.db.configureFamilyRelations === "function" && !this.db.acceptUnusedFamilyRelationPolicy?.(this.getFamilyRelationPolicy())) this.db.configureFamilyRelations(this.getFamilyRelationPolicy());
      await this.saveSettings();
      this.syncSavedAddTagCommands();
      this.syncSavedAddRelationCommands();
    } catch (error) {
      console.error("Canvas Tag Studio failed to save unused relation settings:", error);
      new import_obsidian.Notice("Unused relation definitions were removed, but updated relation settings could not be saved.");
    }
    this.refreshSidebarViews(true);
    this.refreshFullGraphPages();
    const quoted = removed.map((name) => `“${name}”`).join(", ");
    new import_obsidian.Notice(removed.length === 1
      ? `Removed unused relation ${quoted} from the database: its last connection was removed.`
      : `Removed unused relations ${quoted} from the database: their last connections were removed.`);
  }
  getGlobalRelations() {
    const { getGlobalRelations } = require("./domain/services/global-relation-rename-service.js");
    return getGlobalRelations(this.db && this.db.data || {});
  }
  openGlobalRelationEditor(relation) {
    new TagCommandPaletteModal(this.app, ["Name", "Delete"], (action) => {
      if (action === "Name") this.openGlobalRelationNameEditor(relation);
      else if (action === "Delete") this.confirmGlobalRelationDelete(relation);
    }, {
      placeholder: `Edit relation "${relation.name}" across all connections...`,
      instructions: [{ command: "Enter", purpose: "Choose edit action" }],
      allowCreate: false
    }).open();
  }
  openGlobalRelationNameEditor(relation) {
    new SimpleTextInputModal(this.app, {
      title: `Rename relation "${relation.name}" across all connections`,
      initialValue: relation.name,
      placeholder: "Enter new relation name",
      emptyMessage: "Relation name cannot be empty.",
      allowSlashes: true,
      onSubmit: (name) => this.renameGlobalRelation(relation.name, name)
    }).open();
  }
  confirmGlobalRelationDelete(relation) {
    const selected = this.getGlobalRelations().find((group) => group.name.toLowerCase() === relation.name.toLowerCase());
    if (!selected) {
      new import_obsidian.Notice("This relation no longer exists. Nothing was deleted.");
      return;
    }
    const deleteOption = `Delete all ${selected.count} connection${selected.count === 1 ? "" : "s"}`;
    new TagCommandPaletteModal(this.app, ["Cancel", deleteOption], (action) => {
      if (action === deleteOption) return this.deleteGlobalRelation(selected.name);
    }, {
      placeholder: `Permanently delete relation "${selected.name}" and all its connections? Nodes will be kept.`,
      instructions: [{ command: "Enter", purpose: "Confirm selected action" }, { command: "Esc", purpose: "Cancel" }],
      allowCreate: false
    }).open();
  }
  async deleteGlobalRelation(name) {
    const { deleteRelationSettingsPatch } = require("./domain/services/global-relation-rename-service.js");
    let result;
    try {
      result = this.db && typeof this.db.deleteGlobalRelation === "function"
        ? this.db.deleteGlobalRelation(name) : { ok: false, reason: "unavailable" };
    } catch (error) {
      console.error("Canvas Tag Studio failed to delete relations:", error);
      new import_obsidian.Notice("Could not delete relation connections.");
      return false;
    }
    if (!result.ok) {
      new import_obsidian.Notice(result.reason === "managed" ? "HasInstance is a system-managed relation and cannot be globally deleted."
        : result.reason === "missing" ? "This relation no longer exists. Nothing was deleted." : "Relation database is not ready.");
      return false;
    }
    Object.assign(this, deleteRelationSettingsPatch(this, name));
    window.dispatchEvent(new CustomEvent(require("./domain/utils/graph-edge-color.js").EDGE_COLORS_CHANGED));
    try {
      if (typeof this.db.configureFamilyRelations === "function") this.db.configureFamilyRelations(this.getFamilyRelationPolicy());
      await this.saveSettings();
      this.syncSavedAddTagCommands();
      this.syncSavedAddRelationCommands();
    } catch (error) {
      console.error("Canvas Tag Studio failed to save deleted relation settings:", error);
      new import_obsidian.Notice("Connections were deleted, but updated relation settings could not be saved.");
    }
    this.refreshSidebarViews(true);
    this.refreshFullGraphPages();
    new import_obsidian.Notice(`Deleted relation "${result.name}" and ${result.count} connection${result.count === 1 ? "" : "s"}.`);
    return true;
  }
  async renameGlobalRelation(oldName, name) {
    const { relationSettingsPatch } = require("./domain/services/global-relation-rename-service.js");
    let result;
    try {
      result = this.db && typeof this.db.renameGlobalRelation === "function"
        ? this.db.renameGlobalRelation(oldName, name) : { ok: false, reason: "unavailable" };
    } catch (error) {
      console.error("Canvas Tag Studio failed to rename relations:", error);
      new import_obsidian.Notice("Could not save relation names.");
      return false;
    }
    if (!result.ok) {
      new import_obsidian.Notice(result.reason === "collision" ? "A relation with that name already exists. No names were changed."
        : result.reason === "empty" ? "Relation name cannot be empty."
        : result.reason === "missing" ? "This relation no longer exists. No names were changed."
        : result.reason === "managed" ? "HasInstance is a system-managed relation and cannot be globally renamed." : "Relation database is not ready.");
      return false;
    }
    Object.assign(this, relationSettingsPatch(this, oldName, result.name));
    window.dispatchEvent(new CustomEvent(require("./domain/utils/graph-edge-color.js").EDGE_COLORS_CHANGED));
    try {
      if (typeof this.db.configureFamilyRelations === "function") this.db.configureFamilyRelations(this.getFamilyRelationPolicy());
      await this.saveSettings();
      this.syncSavedAddRelationCommands();
    } catch (error) {
      console.error("Canvas Tag Studio failed to save renamed relation settings:", error);
      new import_obsidian.Notice("Relation names were saved, but updated relation settings could not be saved.");
    }
    this.refreshSidebarViews(true);
    this.refreshFullGraphPages();
    new import_obsidian.Notice(`Renamed relation "${oldName}" to "${result.name}" on ${result.count} connection${result.count === 1 ? "" : "s"}.`);
    return true;
  }
  getNamedGraphNodes() {
    const data = this.db && this.db.data ? this.db.data : {};
    const state = this.db && typeof this.db.getFullGraphState === "function"
      ? this.db.getFullGraphState()
      : (data.full_graph || {});
    return buildNamedGraphNodes(data, state);
  }
  fullGraphStateSnapshot() {
    const state = this.db && typeof this.db.getFullGraphState === "function" ? this.db.getFullGraphState() : null;
    return state ? JSON.parse(JSON.stringify(state)) : null;
  }
  async openGraphNodeEditor(node) {
    if (!node) return;
    if (node.entityType === "tag") {
      this.openTagEditor(node);
      return;
    }
    const editOptions = ["Name", "Is-a Parents", "Is-a Children", "Delete", "Delete all database data."];
    new TagSelectionModal(this.app, editOptions, (selectedOption) => {
      if (selectedOption === "Name") {
        this.openNodeNameEditor(String(node.name), (name) => this.renameGraphNode(node, name));
      } else if (selectedOption === "Is-a Parents") {
        this.openGraphNodeRelationshipEditor(node, "parent");
      } else if (selectedOption === "Is-a Children") {
        this.openGraphNodeRelationshipEditor(node, "child");
      } else if (selectedOption === "Delete") {
        void this.deleteGraphNode(node);
      } else if (selectedOption === "Delete all database data.") {
        const confirmed = typeof globalThis.confirm === "function"
          ? globalThis.confirm("Are you sure you want to permanently clear the active database’s tags, entries, relationships, fields, metadata, and full graph?")
          : true;
        if (!confirmed) return;

        if (this.db) {
          this.db.data = typeof this.db._defaultData === "function" ? this.db._defaultData() : {};
          if (typeof this.db._save === 'function') this.db._save();
          this.refreshSidebarViews();
          new import_obsidian.Notice("All database data has been permanently deleted.");
        }
      }
    }).open();
  }
  refreshFullGraphPages() {
    if (this._tagStudioUnloading || this._fullGraphRefreshFrame != null) return;
    const refresh = () => {
      this._fullGraphRefreshFrame = null;
      if (this._tagStudioUnloading) return;
      for (const leaf of this.app.workspace.getLeavesOfType(TAGSTUDIO_FULL_GRAPH_VIEW_TYPE).concat(this.app.workspace.getLeavesOfType(TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE))) {
        if (leaf.view && typeof leaf.view.renderFromPluginState === "function") leaf.view.renderFromPluginState();
      }
    };
    if (typeof requestAnimationFrame === "function") this._fullGraphRefreshFrame = requestAnimationFrame(refresh);
    else refresh();
  }
  showInstanceLinkNotice(message) {
    new import_obsidian.Notice(message);
  }
  renameGraphNode(node, name) {
    const nextName = String(name == null ? "" : name).trim();
    const result = renameNamedNodeFromEditor(this, { entityType: node.entityType, rawId: node.rawId }, nextName);
    if (!result.ok) return false;
    node.name = result.name;
    refreshRenamedNodes(this);
    new import_obsidian.Notice(`Node renamed to "${result.name}".`);
    return true;
  }
  openGraphNodeRelationshipEditor(node, direction) {
    const state = this.fullGraphStateSnapshot();
    if (!state) return;
    const nodeId = String(node.rawId);
    const candidates = this.getNamedGraphNodes().filter((candidate) => String(candidate.id) !== String(node.id));
    const currentIds = new Set((state.edges || [])
      .filter((edge) => String(edge.relation_type || "") === TAGSTUDIO_DEFAULT_ISA_LABEL)
      .filter((edge) => direction === "parent" ? String(edge.target_id) === nodeId : String(edge.source_id) === nodeId)
      .map((edge) => String(direction === "parent" ? edge.source_id : edge.target_id)));
    const choices = candidates.map((candidate) => ({ candidate, isCurrent: currentIds.has(String(candidate.rawId)) }));
    const reopen = () => this.openGraphNodeRelationshipEditor(node, direction);
    new TagCommandPaletteModal(this.app, choices, (choice) => {
      const otherId = String(choice.candidate.rawId);
      const sourceId = direction === "parent" ? otherId : nodeId;
      const targetId = direction === "parent" ? nodeId : otherId;
      const index = (state.edges || []).findIndex((edge) => String(edge.relation_type || "") === TAGSTUDIO_DEFAULT_ISA_LABEL && String(edge.source_id) === sourceId && String(edge.target_id) === targetId);
      if (index >= 0) state.edges.splice(index, 1);
      else state.edges.push({ id: `is_a:${Date.now()}:${Math.random().toString(36).slice(2)}`, source_id: sourceId, target_id: targetId, relation_type: TAGSTUDIO_DEFAULT_ISA_LABEL, properties: {} });

      if (!this.db.setFullGraphState(state)) {
        new import_obsidian.Notice("Failed to update is-a relationship.");
        return;
      }
      this.refreshFullGraphPages();
      window.setTimeout(reopen, 0);
    }, {
      placeholder: direction === "parent" ? "Select broader is-a parents (Enter to toggle)" : "Select narrower is-a children (Enter to toggle)",
      displayFn: (choice) => `${choice.isCurrent ? "[REMOVE] " : ""}${choice.candidate.name} — :${choice.candidate.labels.join(":") || "()"}`,
      instructions: [{ command: "Enter", purpose: direction === "parent" ? "Toggle is-a parent" : "Toggle is-a child" }, { command: "Esc", purpose: "Save and finish" }],
      allowCreate: false
    }).open();
  }
  async deleteGraphNode(node) {
    const confirmed = typeof globalThis.confirm === "function" ? globalThis.confirm(`Delete node "${node.name}" and its graph relationships?`) : true;
    if (!confirmed) return;
    const state = this.fullGraphStateSnapshot();
    if (!state) return;
    const nodeId = String(node.rawId);
    const originalCount = (state.nodes || []).length;
    state.nodes = (state.nodes || []).filter((item) => String(item.id) !== nodeId);
    if (state.nodes.length === originalCount && node.entityType !== "entry") {
      new import_obsidian.Notice("Could not find the selected node.");
      return;
    }
    state.edges = (state.edges || []).filter((edge) => String(edge.source_id) !== nodeId && String(edge.target_id) !== nodeId);
    if (node.entityType !== "entry" && !this.db.setFullGraphState(state)) {
      new import_obsidian.Notice("Failed to delete node.");
      return;
    }
    if (node.entityType === "entry" && this.db && typeof this.db.deleteEntryById === "function") {
      this._houseFilesystemWatcherMutationDepth++;
      this._houseFilesystemBulkMutationDepth++;
      let removed;
      try {
        removed = await deleteEntryAndHouseAvatar({
          app: this.app, db: this.db, entryId: node.rawId, housePath: this.housePath,
          iconsPath: this.houseFilesystemVersion >= 2 ? this.iconsPath : this.housePath
        });
      } finally {
        this._houseFilesystemWatcherMutationDepth--;
        this._houseFilesystemBulkMutationDepth--;
      }
      if (!removed.deleted) {
        new import_obsidian.Notice("Failed to delete node.");
        return;
      }
    }
    this.refreshSidebarViews();
    this.refreshFullGraphPages();
    new import_obsidian.Notice(`Deleted node "${node.name}".`);
  }
  deleteTagDefinitionById(tagId) {
    if (!this.db || !this.db.enabled || typeof this.db.deleteTagDefinitionById !== "function") {
      return null;
    }
    const deleted = this.db.deleteTagDefinitionById(tagId);
    if (deleted) {
      this.refreshSidebarViews();
    }
    return deleted;
  }
  cleanupOrphanedContains(seedIds = [], removedPairs = []) {
    if (!this.db || !this.db.enabled || !this.db.data) return false;
    if (this.db.runGraphEditBatch && !this.db._graphEditBaseline) {
      const result = this.db.runGraphEditBatch("Remove orphaned contains nodes", staged => {
        const host = Object.create(this);
        host.db = staged;
        host.refreshFullGraphPages = host.refreshSidebarViews = () => {};
        host.deleteTagDefinitionById = id => staged.deleteTagDefinitionById(id);
        return host.cleanupOrphanedContains(seedIds, removedPairs);
      });
      if (this.db._lastGraphEditChanged) { this.refreshFullGraphPages(); this.refreshSidebarViews(); }
      return result;
    }
    const data = JSON.parse(JSON.stringify(this.db.data));
    const isContains = (value) => String(value == null ? "" : value).trim().toLowerCase() === "contains";
    const edges = [];
    for (const edge of data.full_graph && data.full_graph.edges || []) {
      if (isInstanceLink(edge)) continue;
      if (edge.relation_type === "is_a") edges.push({ source: String(edge.source_id), target: String(edge.target_id), contains: isContains(edge.properties?.relationType), native: "parent", row: { parent_id: edge.source_id, child_id: edge.target_id } });
      else if (edge.relation_type === "()") edges.push({ source: String(edge.source_id), target: String(edge.target_id), contains: isContains(edge.properties?.relationType), native: "entry", row: { entry_id: edge.source_id, tag_id: edge.target_id } });
    }
    const fullState = this.fullGraphStateSnapshot ? this.fullGraphStateSnapshot() : null;
    let fullStateChanged = false;
    if (fullState && removedPairs.length) {
      const before = (fullState.edges || []).length;
      fullState.edges = (fullState.edges || []).filter((edge) => !removedPairs.some((pair) => String(edge.source_id) === String(pair.source) && String(edge.target_id) === String(pair.target) && isContains(edge.relation_type)));
      fullStateChanged = fullState.edges.length !== before;
    }
    for (const row of fullState && fullState.edges || []) if (!isInstanceLink(row)) edges.push({ source: String(row.source_id), target: String(row.target_id), contains: isContains(row.relation_type), native: "full", row });
    const addReference = (source, target) => edges.push({ source: String(source), target: String(target), contains: false, native: "reference" });
    for (const row of data.tag_compositions || []) if (!isInstanceLink(row)) addReference(row.subject_id, row.attribute_id);
    for (const row of data.tag_permanent_attributes || []) if (!isInstanceLink(row)) addReference(row.subject_id, row.attribute_id);
    for (const row of data.tag_entry_attribute_flags || []) addReference(row.entry_id, row.tag_id);
    const roots = new Set((data.entries || []).map((entry) => String(entry.id)));
    const adjacency = new Map(), containmentNodes = new Set((seedIds || []).map(String));
    for (const edge of edges) {
      if (!edge.contains) continue;
      containmentNodes.add(edge.source); containmentNodes.add(edge.target);
      if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
      adjacency.get(edge.source).push(edge.target);
    }
    const reachable = new Set(roots), pending = [...roots];
    while (pending.length) {
      const id = pending.shift();
      for (const target of adjacency.get(id) || []) if (!reachable.has(target)) { reachable.add(target); pending.push(target); }
    }
    const orphaned = new Set([...containmentNodes].filter((id) => !roots.has(id) && !reachable.has(id)));
    if (!orphaned.size) {
      if (fullStateChanged && typeof this.db.setFullGraphState === "function") this.db.setFullGraphState(fullState);
      return fullStateChanged;
    }
    const protectedIds = new Set();
    for (const edge of edges) {
      if (edge.contains) continue;
      if (orphaned.has(edge.source) && !orphaned.has(edge.target)) protectedIds.add(edge.source);
      if (orphaned.has(edge.target) && !orphaned.has(edge.source)) protectedIds.add(edge.target);
    }
    const deletedIds = new Set([...orphaned].filter((id) => !protectedIds.has(id)));
    for (const edge of edges) {
      if (!edge.contains || (!orphaned.has(edge.source) && !orphaned.has(edge.target))) continue;
      if (edge.native === "parent" && typeof this.db.removeTagParent === "function") this.db.removeTagParent(edge.row.parent_id, edge.row.child_id);
      else if (edge.native === "entry" && typeof this.db.removeTagFromEntry === "function") this.db.removeTagFromEntry(edge.row.entry_id, edge.row.tag_id);
    }
    if (fullState) {
      fullState.edges = (fullState.edges || []).filter((edge) => {
        const source = String(edge.source_id), target = String(edge.target_id);
        if (isContains(edge.relation_type) && (orphaned.has(source) || orphaned.has(target))) return false;
        return !deletedIds.has(source) && !deletedIds.has(target);
      });
      fullState.nodes = (fullState.nodes || []).filter((node) => !deletedIds.has(String(node.id)));
      if (typeof this.db.setFullGraphState === "function") this.db.setFullGraphState(fullState);
    }
    const tagIds = new Set((data.tags || []).map((tag) => String(tag.id)));
    for (const id of deletedIds) if (tagIds.has(id)) this.deleteTagDefinitionById(id);
    this.refreshFullGraphPages();
    this.refreshSidebarViews();
    return true;
  }
  removeTagFromEntry(entryId, tagId) {
    if (!this.db || !this.db.enabled || typeof this.db.removeTagFromEntry !== "function") {
      return;
    }
    if (this.db.runGraphEditBatch && !this.db._graphEditBaseline) {
      const result = this.db.runGraphEditBatch("Remove tag from entry", staged => {
        const host = Object.create(this);
        host.db = staged;
        host.refreshFullGraphPages = host.refreshSidebarViews = host.addToCanvasJumplistFromEntryId = () => {};
        host.deleteTagDefinitionById = id => staged.deleteTagDefinitionById(id);
        return host.removeTagFromEntry(entryId, tagId);
      });
      if (this.db._lastGraphEditChanged) {
        this.addToCanvasJumplistFromEntryId(entryId);
        this.refreshFullGraphPages(); this.refreshSidebarViews();
      }
      return result;
    }
    const record = ((this.db.data.full_graph && this.db.data.full_graph.edges) || []).find((row) => tagStudioSameEntryId(row.source_id, entryId) && String(row.target_id) === String(tagId) && row.relation_type === "()");
    const removedContains = record && String(record.properties?.relationType ?? "").trim().toLowerCase() === "contains";
    this.db.removeTagFromEntry(entryId, tagId);
    if (removedContains) this.cleanupOrphanedContains([tagId], [{ source: entryId, target: tagId }]);
    this.addToCanvasJumplistFromEntryId(entryId);
  }
  upsertField(entryId, key, value, fieldType) {
    if (!this.db || !this.db.enabled) {
      return false;
    }
    const result = this.db.upsertField(entryId, key, value, fieldType);
    if (result) {
      this.addToCanvasJumplistFromEntryId(entryId);
    }
    return result;
  }
  async searchEntries(canvasPath, query, scope = "current") {
    if (!this.db || !this.db.enabled) {
      return [];
    }
    if (scope !== "all" && this.isIgnoredVaultPath(canvasPath)) {
      return [];
    }
    const shouldIncludeHit = (hit) => {
      if (!hit || !hit.canvas_path || !hit.node_id) {
        return true;
      }
      if (hit.tag_name && this.isIgnoredTagName(hit.tag_name)) {
        return false;
      }
      if (hit.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL) {
        return !this.isIgnoredVaultPath(hit.node_id);
      }
      return !this.isIgnoredVaultPath(hit.canvas_path);
    };
    // Primary path: live Cypher queries against the embedded LadybugDB graph.
    if (typeof this.db.searchEntriesLive === "function") {
      const scopedCanvas = scope === "all" ? null : (canvasPath || null);
      let liveHits;
      try {
        liveHits = await this.db.searchEntriesLive(scopedCanvas, query);
      } catch (error) {
        const detail = error && error.message ? error.message : String(error);
        console.error("Canvas Tag Studio LadybugDB query failed:", error);
        if (/^cypher:/i.test((query || "").trim())) new import_obsidian.Notice(`LadybugDB Cypher error: ${detail}`, 10000);
        return [];
      }
      if (liveHits !== null) {
        return liveHits.filter((hit) => shouldIncludeHit(hit));
      }
      // null means the live query is unavailable. The only fallback is the
      // immutable projection most recently read from LadybugDB; it is never a
      // JSON or pending-write source. Raw Cypher cannot run against it.
      if (/^cypher:/i.test((query || "").trim())) {
        return [];
      }
    }
    // Compatibility-renderer fallback over the frozen LadybugDB projection.
    if (scope === "all" && typeof this.db.searchAllCanvasEntries === "function") {
      return this.db.searchAllCanvasEntries(query).filter((hit) => shouldIncludeHit(hit));
    }
    return this.db.searchCanvasEntries(canvasPath, query).filter((hit) => shouldIncludeHit(hit));
  }
  isUntaggedQuery(query) {
    const q = String(query || "").trim().toLowerCase();
    return q === "untagged" || q === "is:untagged";
  }
  isTaggedQuery(query) {
    const q = String(query || "").trim().toLowerCase();
    return q === "tagged" || q === "is:tagged";
  }
  getVaultFileNameAutocompleteItems() {
    const files = this.app.vault.getFiles();
    const names = files
      .filter(f => !this.isIgnoredVaultPath(f.path))
      .map(f => f.name);
    return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b));
  }
  nodeHasAnyTags(canvasPath, nodeId) {
    const details = this.getEntryDetails(canvasPath, nodeId);
    return !!(details && Array.isArray(details.tags) && details.tags.length > 0);
  }
  getTagAutocompleteItems(canvasPath = null) {
    if (!this.db || !this.db.enabled || typeof this.db.searchTags !== "function") {
      return [];
    }
    const rows = this.db.searchTags("", 500, canvasPath) || [];
    const tags = [];
    for (const row of rows) {
      if (typeof row === "string") {
        if (row.trim()) {
          tags.push(row.trim());
        }
        continue;
      }
      const name = row && row.name ? String(row.name).trim() : "";
      if (name) {
        tags.push(name);
      }
      if (row && Array.isArray(row.aliases)) {
        for (const alias of row.aliases) {
          const value = String(alias || "").trim();
          if (value) {
            tags.push(value);
          }
        }
      }
    }
    return Array.from(new Set(tags)).sort((a, b) => a.localeCompare(b));
  }
  isEditableDomTarget(target) {
    if (!target) {
      return false;
    }
    const tagName = target.tagName;
    if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
      return true;
    }
    if (target.isContentEditable) {
      return true;
    }
    return false;
  }
  getTagCommandTargets(options = {}) {
    const activeView = this.app.workspace.getActiveViewOfType(import_obsidian.ItemView);
    const activeViewType = activeView && typeof activeView.getViewType === "function"
      ? activeView.getViewType()
      : null;
    const isGalleryOrGallerySidebar = activeViewType === TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE
      || activeViewType === import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE
      || activeViewType === TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE;
    const galleryView = activeViewType === TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE
      ? activeView
      : this.gallerySelectionOwner;
    if (options.includeGallerySelection && isGalleryOrGallerySidebar && galleryView && typeof galleryView.getSelectedTagTargets === "function") {
      const selectedTargets = galleryView.getSelectedTagTargets();
      if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
        const filteredTargets = selectedTargets.filter(
          (target) => target && !this.isIgnoredVaultPath(target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL ? target.nodeId : target.canvasPath)
        );
        if (filteredTargets.length > 0) {
          return filteredTargets;
        }
      }
    }
    const browserTypes = [
      TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
      TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
      TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE
    ];
    if (activeView && typeof activeView.getViewType === "function" && browserTypes.includes(activeView.getViewType())) {
      if (typeof activeView.getSelectedTagTargets === "function") {
        const selectedTargets = activeView.getSelectedTagTargets();
        if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
          const filteredTargets = selectedTargets.filter(
            (target) => target && !this.isIgnoredVaultPath(target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL ? target.nodeId : target.canvasPath)
          );
          if (filteredTargets.length > 0) {
            return filteredTargets;
          }
        }
      }
      if (this.sidebarTarget) {
        return [{ ...this.sidebarTarget }];
      }
      if (activeView.currentCanvasPath && activeView.currentNodeId) {
        return [{ canvasPath: activeView.currentCanvasPath, nodeId: activeView.currentNodeId }];
      }
    }

    const context = this.getActiveCanvasContext();
    if (context) {
      const selectedIds = this.getSelectedNodeIds(context.canvas);
      if (selectedIds.length > 0) {
        return selectedIds.map((nodeId) => ({ canvasPath: context.file.path, nodeId })).filter((target) => {
          const node = context.nodeIndex.get(target.nodeId);
          return (!options.canvasCardsOnly || node) && !this.isIgnoredCanvasNode(target.canvasPath, node);
        });
      }
    }
    if (this.sidebarTarget) {
      return [{ ...this.sidebarTarget }];
    }
    const pdfPath = this.getSidebarPdfTagPath();
    if (pdfPath) {
      if (this.isIgnoredVaultPath(pdfPath)) {
        return [];
      }
      return [{ canvasPath: TAGSTUDIO_VAULT_FILE_SENTINEL, nodeId: pdfPath }];
    }
    return [];
  }

  getGalleryPresetOverwriteTargets() {
    const workspace = this.app && this.app.workspace;
    const activeView = workspace && typeof workspace.getActiveViewOfType === "function"
      ? workspace.getActiveViewOfType(import_obsidian.ItemView)
      : workspace && workspace.activeLeaf && workspace.activeLeaf.view;
    const activeViewType = activeView && typeof activeView.getViewType === "function"
      ? activeView.getViewType()
      : null;
    const isGalleryContext = activeViewType === TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE
      || activeViewType === import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE
      || activeViewType === TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE;
    if (!isGalleryContext) return [];
    const galleryView = activeViewType === TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE
      ? activeView
      : this.gallerySelectionOwner;
    if (!galleryView || typeof galleryView.getSelectedTagTargets !== "function") return [];
    const selected = galleryView.getSelectedTagTargets();
    if (!Array.isArray(selected)) return [];
    return selected.filter((target) => {
      if (!target || target.canvasPath == null || target.nodeId == null) return false;
      const vaultPath = target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL
        ? target.nodeId
        : target.canvasPath;
      return !this.isIgnoredVaultPath(vaultPath);
    });
  }

  setFocusedGalleryCard(gallery, descriptor) {
    if (!gallery || !descriptor || !descriptor.key || !descriptor.target) return;
    this.focusedGalleryCard = {
      gallery,
      key: String(descriptor.key),
      target: { canvasPath: String(descriptor.target.canvasPath || ""), nodeId: String(descriptor.target.nodeId || "") }
    };
  }

  clearFocusedGalleryCard(gallery) {
    if (this.focusedGalleryCard && this.focusedGalleryCard.gallery === gallery) this.focusedGalleryCard = null;
  }

  getHouseGalleryMoveTargets() {
    const workspace = this.app && this.app.workspace;
    const activeView = workspace && typeof workspace.getActiveViewOfType === "function"
      ? workspace.getActiveViewOfType(import_obsidian.ItemView)
      : workspace && workspace.activeLeaf && workspace.activeLeaf.view;
    const activeGallery = activeView && typeof activeView.getSelectedTagTargets === "function" ? activeView : null;
    const gallery = activeGallery || this.gallerySelectionOwner;
    const selected = gallery && typeof gallery.getSelectedTagTargets === "function"
      ? gallery.getSelectedTagTargets() : [];
    const focused = this.focusedGalleryCard;
    const focusedTarget = focused && focused.gallery && focused.gallery.galleryCardDescriptors instanceof Map
      && focused.gallery.galleryCardDescriptors.has(focused.key)
      ? focused.target : null;
    const result = resolveHouseGalleryMoveTargets({
      selectedTargets: selected,
      focusedTarget,
      isHouseTarget: (target) => isHouseGalleryTarget(target, this.housePath, TAGSTUDIO_VAULT_FILE_SENTINEL, this.iconsPath)
    });
    return result;
  }

  async resolveGalleryPresetOverwriteEntry(target, activeContext = null, options = {}) {
    if (!target || target.canvasPath == null || target.nodeId == null) return null;
    if (target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      const vaultPath = this.normalizeVaultPath(target.nodeId);
      if (!vaultPath || this.isIgnoredVaultPath(vaultPath)) return null;
      const file = this.app && this.app.vault && typeof this.app.vault.getAbstractFileByPath === "function"
        ? this.app.vault.getAbstractFileByPath(vaultPath)
        : null;
      const suffix = file && file.children
        ? "folder"
        : String(vaultPath).split(".").pop().toLowerCase() || "file";
      return options.prepare ? { vaultPath, suffix } : this.ensureEntryForVaultFile(vaultPath, suffix);
    }

    let node = null;
    if (activeContext && activeContext.file && activeContext.file.path === target.canvasPath
      && activeContext.nodeIndex && typeof activeContext.nodeIndex.get === "function") {
      node = activeContext.nodeIndex.get(target.nodeId);
    }
    if (!node) node = await this.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
    if (!node || this.isIgnoredCanvasNode(target.canvasPath, node)) return null;
    if (options.prepare) return { canvasPath: target.canvasPath, node, displayName: (0, import_canvas_node_index.getNodeTitle)(node) };
    return this.ensureEntryForNode(
      target.canvasPath,
      node,
      (0, import_canvas_node_index.getNodeTitle)(node)
    );
  }

  async overwriteGalleryTargetsWithPreset(presetId, targets) {
    const preset = (this.tagPresets || []).find((item) => item.id === presetId);
    const uniqueTargets = Array.from(new Map(
      (targets || [])
        .filter((target) => target && target.canvasPath != null && target.nodeId != null)
        .map((target) => [`${target.canvasPath}::${target.nodeId}`, target])
    ).values());
    if (!preset || !uniqueTargets.length) {
      return { applied: 0, skipped: uniqueTargets.length, total: uniqueTargets.length };
    }

    let activeContext = null;
    try {
      activeContext = this.getActiveCanvasContext();
    } catch (error) {
      // Gallery commands may run without an open canvas; each target can still
      // be resolved directly from its canvas file or vault path.
    }
    let applied = 0;
    let skipped = 0;
    if (this.db.runGraphEditBatch) {
      const sourceDb = this.db, inputs = [];
      for (const target of uniqueTargets) {
        const input = await this.resolveGalleryPresetOverwriteEntry(target, activeContext, { prepare: true });
        if (input) inputs.push({ target, input });
        else skipped++;
      }
      if (this.db !== sourceDb) throw new Error("The active database changed before the preset edit could save.");
      applied = sourceDb.runGraphEditBatch("Overwrite gallery targets with preset", staged => {
        const host = Object.create(this);
        host.db = staged;
        let count = 0;
        for (const { target, input } of inputs) {
          const entryId = input.vaultPath ? host.ensureEntryForVaultFile(input.vaultPath, input.suffix)
            : host.ensureEntryForNode(input.canvasPath, input.node, input.displayName);
          if (entryId && host._applyTagPresetToEntryNow(preset.id, entryId, target.canvasPath, target.nodeId, "overwrite")) count++;
        }
        return count || false;
      });
      skipped += inputs.length - Number(applied);
      if (applied) {
        this.refreshSidebarViews();
        this.scheduleGalleryRefresh();
        this.scheduleGalleryRefresh();
      }
      return { applied: Number(applied), skipped, total: uniqueTargets.length };
    }
    for (const target of uniqueTargets) {
      try {
        const entryId = await this.resolveGalleryPresetOverwriteEntry(target, activeContext);
        if (!entryId) {
          skipped++;
          continue;
        }
        const didApply = await this.applyTagPresetToEntry(
          preset.id,
          entryId,
          target.canvasPath,
          target.nodeId,
          "overwrite"
        );
        if (didApply) applied++;
        else skipped++;
      } catch (error) {
        console.error("Canvas Tag Studio: could not overwrite gallery card with preset", error);
        skipped++;
      }
    }

    if (applied) {
      this.refreshSidebarViews();
      this.scheduleGalleryRefresh();
      this.scheduleGalleryRefresh();
    }
    return { applied, skipped, total: uniqueTargets.length };
  }

  beginGalleryPresetOverwriteFromCommand() {
    const targets = this.getGalleryPresetOverwriteTargets();
    if (!targets.length) {
      new import_obsidian.Notice("Select at least one gallery card first.");
      return false;
    }
    const choices = this.getTagPresetPickerItems();
    if (!choices.length) {
      new import_obsidian.Notice("No saved presets yet.");
      return false;
    }
    new TagCommandPaletteModal(this.app, choices, (choice) => {
      const preset = choice && choice.preset
        ? choice.preset
        : choices.find((item) => item.label === String(choice || ""))?.preset;
      if (!preset) return;
      void this.overwriteGalleryTargetsWithPreset(preset.id, targets).then((result) => {
        const name = preset.name || preset.id || "preset";
        if (!result.applied) {
          new import_obsidian.Notice(`Could not overwrite selected gallery cards with "${name}".`);
          return;
        }
        const skipped = result.skipped ? ` ${result.skipped} skipped.` : "";
        new import_obsidian.Notice(`Preset "${name}" overwrote ${result.applied} gallery card(s).${skipped}`);
      });
    }, {
      placeholder: "Select preset to overwrite selected gallery cards…",
      allowCreate: false,
      displayFn: (choice) => choice && choice.label ? choice.label : ""
    }).open();
    return true;
  }

  getFocusedTagAddTargets() {
    return new GlobalTagAddController(this).getFocusedTagAddTargets();
  }

  beginGlobalTagAddFromCommand(targets = this.getGlobalTagAddTargets()) {
    if (!targets.length) {
      new import_obsidian.Notice("Select at least one graph node, canvas node, or gallery card.");
      return false;
    }
    this._openGlobalTagAddTagPicker({ targets });
    return true;
  }

  getGlobalTagAddTargets() {
    const workspace = this.app?.workspace;
    const view = workspace?.activeLeaf?.view;
    const type = view?.getViewType?.();
    if (type === "canvas") {
      const context = this.getActiveCanvasContext();
      if (!context || context.canvas !== view.canvas) return [];
      return this.getSelectedNodeIds(context.canvas)
        .filter(id => context.nodeIndex.has(id) && !this.isIgnoredCanvasNode(context.file.path, context.nodeIndex.get(id)))
        .map(nodeId => ({ canvasPath: context.file.path, nodeId }));
    }

    const focus = view?.containerEl?.ownerDocument?.activeElement;
    const focusedGraph = focus && activeGraphRenderers(workspace, this.hierarchyWidgetEditorView)
      .find(renderer => renderer.canvas === focus || renderer.containerEl?.contains?.(focus));
    if (focusedGraph?.selectedEdge) return [];
    const focusedTargets = selectedRendererNodes(focusedGraph);
    if (focusedTargets.length) return focusedTargets;

    const galleryTargets = this.getGalleryPresetOverwriteTargets();
    const sidebar = type === import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE
      || type === TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE || type === TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE;
    if (sidebar && view.lastContext) {
      const { file, nodeIndex } = view.lastContext;
      const host = type === TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE ? view._houseHierarchyWidgetHost : view._hierarchyWidgetHost;
      const pin = this.sidebarTargetActive && this.sidebarTarget?.canvasPath === file.path ? this.sidebarTarget : null;
      const nodeId = (host?._canvasPath === file.path ? host._nodeId : null) || pin?.nodeId || view.selectedNodeIds?.[0];
      const node = nodeIndex.get(nodeId);
      // Only use a gallery multi-selection while the sidebar is showing one of its cards.
      if (!pin || !galleryTargets.some(target => target.canvasPath === file.path && target.nodeId === nodeId)) {
        return node && !this.isIgnoredCanvasNode(file.path, node) ? [{ canvasPath: file.path, nodeId }] : [];
      }
    }
    if (galleryTargets.length) {
      return Array.from(new Map(galleryTargets.map(target => {
        const entry = this.getEntryDetails(target.canvasPath, target.nodeId)?.entry;
        // Bind to the displayed Entry rather than re-creating it from its file
        // or icon path after the picker opens (House cards can represent folders).
        const resolved = entry ? { ...target, targetKind: "graph-node", entityType: "entry",
          rawId: String(entry.id) } : { ...target };
        return [entry ? `entry:${entry.id}` : `${target.canvasPath}::${target.nodeId}`, resolved];
      })).values());
    }
    const graphTargets = getSelectedGraphTagTargets(workspace, this.hierarchyWidgetEditorView);
    if (graphTargets.length) return graphTargets;
    const targets = this.getTagCommandTargets({ includeGallerySelection: true });
    return Array.from(new Map((targets || [])
      .filter((target) => target && target.canvasPath != null && target.nodeId != null)
      .map((target) => [`${target.canvasPath}::${target.nodeId}`, target])
    ).values());
  }

  syncSavedAddTagCommands(...args) {
    return new SavedCommandController(this).syncSavedAddTagCommands(...args);
  }

  async saveSavedAddTagCommandSelection(...args) {
    return new SavedCommandController(this).saveSavedAddTagCommandSelection(...args);
  }

  beginSavedAddTagCommandFactory(...args) {
    return new SavedCommandController(this).beginSavedAddTagCommandFactory(...args);
  }

  async runSavedAddTagCommand(...args) {
    return new SavedCommandController(this).runSavedAddTagCommand(...args);
  }

  async renameSavedAddTagCommand(...args) {
    return new SavedCommandController(this).renameSavedAddTagCommand(...args);
  }

  promptRenameSavedAddTagCommand(...args) {
    return new SavedCommandController(this).promptRenameSavedAddTagCommand(...args);
  }

  async deleteSavedAddTagCommand(...args) {
    return new SavedCommandController(this).deleteSavedAddTagCommand(...args);
  }

  syncSavedPreviewGalleryCommands(...args) {
    return new SavedCommandController(this).syncSavedPreviewGalleryCommands(...args);
  }

  openSavedPreviewGallery(...args) {
    return new SavedCommandController(this).openSavedPreviewGallery(...args);
  }

  async savePreviewGalleryCommand(...args) {
    return new SavedCommandController(this).savePreviewGalleryCommand(...args);
  }

  promptSavedPreviewGalleryCommand(...args) {
    return new SavedCommandController(this).promptSavedPreviewGalleryCommand(...args);
  }

  async deleteSavedPreviewGalleryCommand(...args) {
    return new SavedCommandController(this).deleteSavedPreviewGalleryCommand(...args);
  }

  syncSavedAddRelationCommands(...args) {
    return new SavedCommandController(this).syncSavedAddRelationCommands(...args);
  }

  async saveSavedAddRelationCommandSelection(...args) {
    return new SavedCommandController(this).saveSavedAddRelationCommandSelection(...args);
  }

  beginSavedAddRelationCommandFactory(...args) {
    return new SavedCommandController(this).beginSavedAddRelationCommandFactory(...args);
  }

  runSavedAddRelationCommand(...args) {
    return new SavedCommandController(this).runSavedAddRelationCommand(...args);
  }

  async renameSavedAddRelationCommand(...args) {
    return new SavedCommandController(this).renameSavedAddRelationCommand(...args);
  }

  promptRenameSavedAddRelationCommand(...args) {
    return new SavedCommandController(this).promptRenameSavedAddRelationCommand(...args);
  }

  async deleteSavedAddRelationCommand(...args) {
    return new SavedCommandController(this).deleteSavedAddRelationCommand(...args);
  }

  getAllVaultFolderPathsSync() {
    const folders = new Set();
    const allKnown = this.app.vault.getAllLoadedFiles();
    for (const f of allKnown) {
      if (f instanceof import_obsidian.TFolder) {
        folders.add(this.normalizeVaultPath(f.path));
      }
    }
    return Array.from(folders).sort((a, b) => a.localeCompare(b));
  }
  async getAllVaultFolderPaths(includeHidden = true) {
    if (!includeHidden) return this.getAllVaultFolderPathsSync();

    const folders = new Set(this.getAllVaultFolderPathsSync());
    const crawl = async (path) => {
      try {
        const list = await this.app.vault.adapter.list(path);
        for (const f of list.folders) {
          const norm = this.normalizeVaultPath(f);
          if (norm && !folders.has(norm)) {
            folders.add(norm);
            await crawl(f);
          }
        }
      } catch (e) {}
    };
    await crawl("");
    return Array.from(folders).sort((a, b) => a.localeCompare(b));
  }

  _normalizeTagPresetPayload(...args) {
    return new PresetController(this)._normalizeTagPresetPayload(...args);
  }

  async saveTagPresetFromPayload(...args) {
    return new PresetController(this).saveTagPresetFromPayload(...args);
  }

  async renameTagPreset(...args) {
    return new PresetController(this).renameTagPreset(...args);
  }

  async deleteTagPreset(...args) {
    return new PresetController(this).deleteTagPreset(...args);
  }

  getTagPresetPickerItems(...args) {
    return new PresetController(this).getTagPresetPickerItems(...args);
  }

  _resolvePresetTagRef(...args) {
    return new PresetController(this)._resolvePresetTagRef(...args);
  }

  buildTagPresetFromEntry(...args) {
    return new PresetController(this).buildTagPresetFromEntry(...args);
  }

  clearEntryTagsAndInstanceCompositions(...args) {
    return new PresetController(this).clearEntryTagsAndInstanceCompositions(...args);
  }

  async applyTagPresetToEntry(...args) {
    return new PresetController(this).applyTagPresetToEntry(...args);
  }

  _applyTagPresetToEntryNow(...args) {
    return new PresetController(this)._applyTagPresetToEntryNow(...args);
  }

  getExistingTagNames(...args) {
    return new GlobalTagAddController(this).getExistingTagNames(...args);
  }

  getGlobalTagAddEntryEdgeLabel(...args) {
    return new GlobalTagAddController(this).getGlobalTagAddEntryEdgeLabel(...args);
  }

  getGlobalTagAddEntryEdgeDisplayLabel(...args) {
    return new GlobalTagAddController(this).getGlobalTagAddEntryEdgeDisplayLabel(...args);
  }

  async setGlobalTagAddEntryEdgeLabel(...args) {
    return new GlobalTagAddController(this).setGlobalTagAddEntryEdgeLabel(...args);
  }

  getGlobalTagAddEdgeTypes(...args) {
    return new GlobalTagAddController(this).getGlobalTagAddEdgeTypes(...args);
  }

  resolveGlobalTagAddDraftTag(...args) {
    return new GlobalTagAddController(this).resolveGlobalTagAddDraftTag(...args);
  }

  attachResolvedGlobalTagToEntry(...args) {
    return new GlobalTagAddController(this).attachResolvedGlobalTagToEntry(...args);
  }

  _openGlobalTagAddModal(...args) {
    return new GlobalTagAddController(this)._openGlobalTagAddModal(...args);
  }

  _globalTagAddSessionEdgeLabel(...args) {
    return new GlobalTagAddController(this)._globalTagAddSessionEdgeLabel(...args);
  }

  _globalTagAddSessionEdgeDisplayLabel(...args) {
    return new GlobalTagAddController(this)._globalTagAddSessionEdgeDisplayLabel(...args);
  }

  openGlobalTagAddPicker(...args) {
    return new GlobalTagAddController(this).openGlobalTagAddPicker(...args);
  }

  _globalTagAddMenuInstructions(...args) {
    return new GlobalTagAddController(this)._globalTagAddMenuInstructions(...args);
  }

  _openGlobalTagAddTagPicker(...args) {
    return new GlobalTagAddController(this)._openGlobalTagAddTagPicker(...args);
  }

  _openGlobalTagAddExistingActionPicker(...args) {
    return new GlobalTagAddController(this)._openGlobalTagAddExistingActionPicker(...args);
  }

  _openGlobalTagAddNewPresetPicker(...args) {
    return new GlobalTagAddController(this)._openGlobalTagAddNewPresetPicker(...args);
  }

  _openGlobalTagAddExistingPresetPicker(...args) {
    return new GlobalTagAddController(this)._openGlobalTagAddExistingPresetPicker(...args);
  }

  _openGlobalTagAddEdgePicker(...args) {
    return new GlobalTagAddController(this)._openGlobalTagAddEdgePicker(...args);
  }

  openGlobalTagAddEdgePickerOnce(...args) {
    return new GlobalTagAddController(this).openGlobalTagAddEdgePickerOnce(...args);
  }

  async _commitGlobalTagAddSelection(...args) {
    return new GlobalTagAddController(this)._commitGlobalTagAddSelection(...args);
  }

  async removeTagsFromTargets(...args) {
    return new GlobalTagAddController(this).removeTagsFromTargets(...args);
  }

  async applyGlobalTagAddSelectionToTargets(...args) {
    return new GlobalTagAddController(this).applyGlobalTagAddSelectionToTargets(...args);
  }

  focusNodeById(nodeId) {
    const context = this.getActiveCanvasContext();
    if (!context) {
      return false;
    }
    const focused = (0, import_canvas_node_index.trySelectAndCenterNode)(context.canvas, nodeId);
    if (!focused) {
      new import_obsidian.Notice(`Node not found: ${nodeId}`);
      return false;
    }
    return true;
  }
  async waitForCanvasNode(canvas, nodeId, timeoutMs = 1200) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (canvas && canvas.nodes && typeof canvas.nodes.get === "function" && canvas.nodes.get(nodeId)) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return !!(canvas && canvas.nodes && typeof canvas.nodes.get === "function" && canvas.nodes.get(nodeId));
  }
  async tryFocusCanvasNodeWithRetry(canvas, nodeId, maxAttempts = 4) {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if ((0, import_canvas_node_index.trySelectAndCenterNode)(canvas, nodeId)) {
        return true;
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    }
    return false;
  }
  async forceZoomToSelection(canvas, attempts = 2) {
    if (!canvas || typeof canvas.zoomToSelection !== "function") {
      return;
    }
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 45));
      try {
        canvas.zoomToSelection();
      } catch (_error) {
      }
    }
  }
  focusCanvasNodePreservingZoom(...args) {
    return new GalleryNavigationController(this).focusCanvasNodePreservingZoom(...args);
  }

  recordCanvasJumpFrom() {
    this.app.plugins?.getPlugin?.("canvas-jumplist")?.recordCurrentSelection();
  }
  addToCanvasJumplist(canvasPath, nodeId) {
    // Canvas Jumplist owns history; gallery/tag actions only publish a target.
    return this.app.plugins?.getPlugin?.("canvas-jumplist")?.record(canvasPath, nodeId) || false;
  }
  async jumpToCanvasNode(canvasPath, nodeId, isJumplistAction = false) {
    if (!isJumplistAction) {
      this.recordCanvasJumpFrom();
    }
    let targetLeaf = null;
    const leaves = this.app.workspace.getLeavesOfType("canvas");
    for (const leaf of leaves) {
      const view = leaf.view;
      const file = view && (typeof view.getFile === "function" ? view.getFile() : view.file);
      if (file && file.path === canvasPath) {
        targetLeaf = leaf;
        break;
      }
    }
    if (!targetLeaf) {
      const file = this.app.vault.getAbstractFileByPath(canvasPath);
      if (!file) {
        return false;
      }
      targetLeaf = this.app.workspace.getLeaf("tab");
      await targetLeaf.openFile(file);
    }
    this.app.workspace.revealLeaf(targetLeaf);
    const view = targetLeaf.view;
    if (!view || !view.canvas) {
      return false;
    }
    this.lastCanvasLeaf = targetLeaf;
    this.sidebarTargetActive = false;
    await this.waitForCanvasNode(view.canvas, nodeId, 1200);
    const focused = await this.tryFocusCanvasNodeWithRetry(view.canvas, nodeId, 4);
    if (focused) {
      await this.forceZoomToSelection(view.canvas, 2);
    }
    if (!isJumplistAction) {
      this.addToCanvasJumplist(canvasPath, nodeId);
    }
    return focused;
  }
  getReusableGalleryLeaf(...args) {
    return new GalleryNavigationController(this).getReusableGalleryLeaf(...args);
  }

  getGalleryTargetLeaf(...args) {
    return new GalleryNavigationController(this).getGalleryTargetLeaf(...args);
  }

  revealGalleryFile(...args) {
    return new GalleryNavigationController(this).revealGalleryFile(...args);
  }

  async openGalleryFileWithDefaultApp(...args) {
    return new GalleryNavigationController(this).openGalleryFileWithDefaultApp(...args);
  }

  async openGalleryCanvasTarget(...args) {
    return new GalleryNavigationController(this).openGalleryCanvasTarget(...args);
  }

  async openGalleryFileTarget(...args) {
    return new GalleryNavigationController(this).openGalleryFileTarget(...args);
  }

  async openSidebarForNode(canvasPath, nodeId) {
    this.sidebarTargetActive = false;
    await this.jumpToCanvasNode(canvasPath, nodeId);
    await this.activateSidebarView();
    this.refreshSidebarViews();
  }
  pinSidebarToCanvasNode(canvasPath, nodeId) {
    if (!canvasPath || !nodeId) return;
    this.previewPdfTagPath = null;
    this.sidebarTarget = { canvasPath, nodeId };
    // The gallery view is often active when cards are clicked, so getActiveCanvasContext()
    // returns null. Search all canvas leaves directly to find the target canvas,
    // even if it's a background tab, so we can read its current selection.
    let selectedIds = [];
    const context = this.getActiveCanvasContext();
    if (context && context.file && context.file.path === canvasPath) {
      selectedIds = this.getSelectedNodeIds(context.canvas);
    } else {
      const targetFile = this.app.vault.getAbstractFileByPath(canvasPath);
      if (targetFile) {
        const leaves = this.app.workspace.getLeavesOfType("canvas");
        const leaf = leaves.find((l) => l.view && (l.view.file === targetFile || (l.view.getFile && l.view.getFile() === targetFile)));
        if (leaf && leaf.view && leaf.view.canvas) {
          selectedIds = this.getSelectedNodeIds(leaf.view.canvas);
        }
      }
    }
    // The signature records what the canvas selection looks like RIGHT NOW.
    // The pin is considered "still active" as long as the canvas selection
    // hasn't changed from this snapshot. If the canvas had nothing selected,
    // we store the pinned nodeId itself as a stable sentinel.
    this.sidebarTargetSelectionSignature = (selectedIds && selectedIds.length > 0)
      ? selectedIds.join("|")
      : String(nodeId);
    this.sidebarTargetActive = true;
  }

  async openSidebarForNodeNoJump(canvasPath, nodeId) {
    const node = await this.getNodeByCanvasPathNodeId(canvasPath, nodeId);
    if (!node || this.isIgnoredCanvasNode(canvasPath, node)) {
      return;
    }
    this.previewPdfTagPath = null;
    this.sidebarTarget = { canvasPath, nodeId };
    const context = this.getActiveCanvasContext();
    const selectedIds = context ? this.getSelectedNodeIds(context.canvas) : [];
    this.sidebarTargetSelectionSignature = selectedIds.join("|");
    this.sidebarTargetActive = true;

    await this.activateSidebarView();
    this.refreshSidebarViews();

  }

  async openSidebarForVaultPdfNoJump(pdfPath) {
    return;
  }
  async getCanvasNodes(canvasPath) {
    if (this.isIgnoredVaultPath(canvasPath)) {
      return [];
    }
    const context = this.getActiveCanvasContext();
    if (context && context.file && context.file.path === canvasPath) {
      return Array.isArray(context.data.nodes) ? context.data.nodes : [];
    }
    const canvasFile = this.app.vault.getAbstractFileByPath(canvasPath);
    if (!canvasFile) {
      return [];
    }
    try {
      const raw = await this.app.vault.cachedRead(canvasFile);
      const data = JSON.parse(raw);
      return data && Array.isArray(data.nodes) ? data.nodes : [];
    } catch (error) {
      return [];
    }
  }
  async getNodeByCanvasPathNodeId(canvasPath, nodeId) {
    if (canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      const file = this.app.vault.getAbstractFileByPath(nodeId);
      if (!file) return null;
      return {
        id: nodeId,
        type: file instanceof import_obsidian.TFolder ? "folder" : "file",
        file: nodeId,
        displayName: file.name
      };
    }
    if (this.isIgnoredVaultPath(canvasPath)) {
      return null;
    }
    const nodes = await this.getCanvasNodes(canvasPath);
    const node = nodes.find((x) => x.id === nodeId) || null;
    if (!node || this.isIgnoredCanvasNode(canvasPath, node)) {
      return null;
    }
    return node;
  }

  getSidebarRefreshViews() {
    const types = [
      import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE,
      TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
      TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
      TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE
    ];
    return types.flatMap(type => this.app.workspace.getLeavesOfType(type)
      .map(leaf => leaf.view).filter(view => !view?._sidebarClosed && typeof view?.renderFromPluginState === "function"));
  }

  refreshSidebarViews(force = false, reason = "data") {
    if (reason === "data") this.canvasTagStatus?.reconcile();
    getSidebarUpdates(this).request(force, reason);
  }

  observeSidebarView(view) {
    return getSidebarUpdates(this).observe(view);
  }

  canRenderSidebarView(view, force = false) {
    return getSidebarUpdates(this).beginRender(view, force);
  }

  async activateSidebarView(forceType, options = {}) {
    const reveal = options.reveal !== false;
    const focus = options.focus !== false;
    const target = this.sidebarTarget;
    const isUniversal = target && target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL;
    const isHouse = target && target.canvasPath && this.housePath && isPathInGalleryFolder(target.canvasPath, this.housePath);
    const type = forceType || (isHouse
      ? TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE
      : (isUniversal
        ? TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE
        : import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE));

    const workspace = this.app.workspace;
    const openings = this.sidebarLeafOpenings ||= new Map();
    let opening = openings.get(type);
    let leaf = workspace.getLeavesOfType(type)[0];
    if (!leaf && !opening) {
      opening = Promise.resolve().then(async () => {
        const newLeaf = workspace.getRightLeaf(false);
        if (!newLeaf) return null;
        await newLeaf.setViewState({ type, active: reveal });
        return newLeaf;
      }).finally(() => openings.delete(type));
      openings.set(type, opening);
    }
    if (opening) leaf = await opening;
    if (!reveal) return leaf;

    if (leaf) {
      workspace.revealLeaf(leaf);

      // Expand right split if needed
      workspace.rightSplit?.expand?.();

      // focus:false keeps the main editor/graph as the active leaf (needed for
      // hierarchy soft-fallback context) while still bringing TagStudio forward
      // over Backlinks / other sidebar tabs.
      if (focus) {
        try {
          workspace.setActiveLeaf?.(leaf, { focus: true });
        } catch (e) { }
      }
    }

    this.refreshSidebarViews(false, "context");
    return leaf;
  }

  async registerManualSidebarTab() {
    if (this._tagStudioUnloading || this._manualSidebarTabRegistered
      || (this.canvasSidebarBehavior !== "never" && this.gallerySidebarBehavior !== "never")) return;
    this._manualSidebarTabRegistered = true;
    try {
      this._manualSidebarTabRegistered = !!await this.activateCanvasSidebarView({ reveal: false });
    } catch (error) {
      this._manualSidebarTabRegistered = false;
      console.error("Canvas Tag Studio could not add its sidebar tab:", error);
    }
  }

  isTagStudioSidebarVisible() {
    const types = [
      import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE,
      TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
      TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE
    ];
    return types.some((type) => this.app.workspace.getLeavesOfType(type).some((leaf) => {
      const el = leaf && leaf.view && leaf.view.containerEl;
      if (!el) return false;
      if (typeof el.isShown === "function") return el.isShown();
      return typeof el.getClientRects === "function" && el.getClientRects().length > 0;
    }));
  }

  activateCanvasSidebarView(options = {}) {
    return this.activateSidebarView(import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE, options);
  }

    async openQuickLookFile(fileOrPath) {
    if (!fileOrPath) return;
    let file = typeof fileOrPath === "string" ? this.app.vault.getAbstractFileByPath(fileOrPath) : fileOrPath;
    if (!file) return;
    let leaf = this.quickLookLeaf;
    if (leaf && (!leaf.view || !this.app.workspace.getLeavesOfType(leaf.view.getViewType()).includes(leaf))) {
      leaf = null;
    }
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("split", "vertical");
      this.quickLookLeaf = leaf;
    }
    if (file instanceof import_obsidian.TFile) {
      await leaf.openFile(file, { active: false });
    }
    this.app.workspace.revealLeaf(leaf);
  }

    setNodeBrowserSearchState(query, scope = "current") {
    this.nodeBrowserLastSearchQuery = String(query || "");
    this.nodeBrowserLastSearchScope = scope === "all" ? "all" : "current";
  }
  getNodeBrowserLivePreview() {
    return !!this.nodeBrowserLivePreview;
  }
  getCanvasBrowserLivePreview() {
    return this.canvasBrowserLivePreview !== false;
  }
  async setNodeBrowserLivePreview(value) {
    this.nodeBrowserLivePreview = !!value;
    await this.saveSettings();
  }
  async setCanvasBrowserLivePreview(value) {
    this.canvasBrowserLivePreview = !!value;
    await this.saveSettings();
  }

  scheduleGalleryRefresh(options = {}) {
    // Clipboard attachment edits change the sidebar graph, not the gallery's
    // file/card shells. Keep its loaded batches, media, selection and scroll.
    // Do not cancel an already queued refresh for a real file/card change.
    if (options.reason === "attachments") return;
    if (this._galleryRefreshTimer) {
      window.clearTimeout(this._galleryRefreshTimer);
    }
    this._galleryRefreshTimer = window.setTimeout(() => {
      this._galleryRefreshTimer = null;
      const leaves = this.app.workspace.getLeavesOfType(TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE);
      for (const leaf of leaves) {
        const view = leaf && leaf.view;
        if (view && typeof view.renderGallery === "function") {
          void view.renderGallery();
        }
      }
    }, 200);
  }

  async saveSettings(...args) {
    return new SettingsController(this).saveSettings(...args);
  }

  async setSidebarWidgetOrder(...args) {
    return new SettingsController(this).setSidebarWidgetOrder(...args);
  }

  async setHouseSidebarWidgetOrder(...args) {
    return new SettingsController(this).setHouseSidebarWidgetOrder(...args);
  }

  getTagStudioEscapeViewTypes() {
    return [
      TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
      TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
      TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
      TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
      TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
      TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
      TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE,
      import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE
    ];
  }
  isNodeInsideAnyTagStudioLeaf(node) {
    if (!node || !(node instanceof Node) || !this.app || !this.app.workspace) {
      return false;
    }
    for (const viewType of this.getTagStudioEscapeViewTypes()) {
      const leaves = this.app.workspace.getLeavesOfType(viewType);
      for (const leaf of leaves) {
        const containerEl = leaf && leaf.view ? leaf.view.containerEl : null;
        if (containerEl && containerEl.contains(node)) {
          return true;
        }
      }
    }
    return false;
  }
  shouldHandleTagStudioEscape(event) {
    if (!event || event.key !== "Escape" || !this.app || !this.app.workspace) {
      return false;
    }
    const viewTypes = this.getTagStudioEscapeViewTypes();
    const activeView = this.app.workspace.activeLeaf && this.app.workspace.activeLeaf.view ? this.app.workspace.activeLeaf.view : null;
    const activeType = activeView && typeof activeView.getViewType === "function" ? activeView.getViewType() : null;
    if (activeType && viewTypes.includes(activeType)) {
      return true;
    }
    const targetNode = event.target instanceof Node ? event.target : null;
    if (targetNode && this.isNodeInsideAnyTagStudioLeaf(targetNode)) {
      return true;
    }
    const targetDoc = targetNode && targetNode.ownerDocument ? targetNode.ownerDocument : document;
    const activeEl = targetDoc ? targetDoc.activeElement : null;
    if (activeEl && this.isNodeInsideAnyTagStudioLeaf(activeEl)) {
      return true;
    }
    return false;
  }
  isEscapeHandledByOverlay(event) {
    const targetNode = event && event.target instanceof Node ? event.target : null;
    const targetDoc = targetNode && targetNode.ownerDocument ? targetNode.ownerDocument : document;
    if (targetDoc.querySelector(".tagstudio-graph-jump-wrap")) {
      return true;
    }
    if (targetDoc.querySelector(".tagstudio-autocomplete-container")) {
      return true;
    }
    const modalEl = targetDoc.querySelector(".modal-container");
    if (!modalEl) {
      return false;
    }
    const targetEl = targetNode instanceof Element ? targetNode : null;
    const activeEl = targetDoc.activeElement instanceof Element ? targetDoc.activeElement : null;
    return (!!targetEl && modalEl.contains(targetEl)) || (!!activeEl && modalEl.contains(activeEl));
  }
  installEscapeScopeOnView(view) {
    if (!view || view._tagstudioEscapeScopeInstalled) {
      return;
    }
    try {
      const ScopeCtor = import_obsidian && import_obsidian.Scope;
      if (typeof ScopeCtor !== "function") {
        return;
      }
      if (!view.scope || typeof view.scope.register !== "function") {
        const parentScope = this.app && this.app.scope ? this.app.scope : null;
        view.scope = parentScope ? new ScopeCtor(parentScope) : new ScopeCtor();
      }
      view.scope.register([], "Escape", (evt) => this.handleTagStudioViewEscape(evt, view));
      const digitKeys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
      for (const d of digitKeys) {
        view.scope.register(["Mod"], d, (evt) => this.handleTagStudioSearchDigit(evt, view, d));
      }
      view._tagstudioEscapeScopeInstalled = true;
    } catch (err) {
    }
  }
  handleTagStudioSearchDigit(evt, view, digit) {
    const containerEl = view && view.containerEl ? view.containerEl : null;
    if (!containerEl) return false;
    const doc = containerEl.ownerDocument || document;
    const active = doc.activeElement;
    if (!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) {
      return false;
    }
    if (!containerEl.contains(active)) return false;
    const isTagStudioInput =
      active.classList.contains("tagstudio-search-input") ||
      active.closest(".tagstudio-search-input-wrap") ||
      active.closest(".tagstudio-search-wrap");
    if (!isTagStudioInput) return false;
    const idx = digit === "0" ? 9 : parseInt(digit, 10) - 1;
    const ac = active._tagAutocompleteController;
    const acOpen =
      ac &&
      ac.menuEl &&
      ac.menuEl.style.display !== "none" &&
      Array.isArray(ac.items) &&
      ac.items.length > 0;
    try {
      evt.preventDefault();
      evt.stopPropagation();
      if (typeof evt.stopImmediatePropagation === "function") {
        evt.stopImmediatePropagation();
      }
    } catch {}
    if (acOpen && idx >= 0 && idx < ac.items.length) {
      ac.acceptIndex(idx);
    }
    return true;
  }
  handleTagStudioViewEscape(evt, view) {
    if (routeFlashKey(this.app, evt)) return false;
    const containerEl = view && view.containerEl ? view.containerEl : null;
    const doc = containerEl && containerEl.ownerDocument ? containerEl.ownerDocument : document;
    if (doc.querySelector(".tagstudio-autocomplete-container")) {
      return;
    }
    const modalEl = doc.querySelector(".modal-container");
    if (modalEl) {
      const activeEl = doc.activeElement instanceof Element ? doc.activeElement : null;
      const target = evt && evt.target instanceof Element ? evt.target : null;
      if ((target && modalEl.contains(target)) || (activeEl && modalEl.contains(activeEl))) {
        return;
      }
    }
    const activeEl = doc.activeElement;
    if (activeEl && (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement)) {
      try {
        activeEl.blur();
      } catch {
      }
    }
    return false;
  }
  async onload() {
    this.flashFields = createFlashFields(this.app);
    this.app.plugins?.getPlugin?.("flash-local")?.connectCanvasFilter?.(this.flashFields);
    this._tagStudioUnloading = false;
    this._tagStudioRuntimeRegistered = false;
    this.canvasNodeIndex = import_canvas_node_index;
    this.tagStudioDestroyHierarchyWidgetOnView = tagStudioDestroyHierarchyWidgetOnView;
    this.tagStudioRenderGraphEditorInspector = tagStudioRenderGraphEditorInspector;
    this.tagStudioResourceUrl = tagStudioResourceUrl;
    this.tagStudioNormalizeSidebarWidgetOrder = tagStudioNormalizeSidebarWidgetOrder;
    this.tagStudioNormalizeHouseSidebarWidgetOrder = tagStudioNormalizeHouseSidebarWidgetOrder;
    this.tagStudioStashHierarchyScene = tagStudioStashHierarchyScene;
    this.tagStudioRenderHierarchyGraphWidget = tagStudioRenderHierarchyGraphWidget;
    
    this.tagStudioDestroyHouseHierarchyWidgetOnView = tagStudioDestroyHouseHierarchyWidgetOnView;
    this.tagStudioStashHouseHierarchyScene = tagStudioStashHouseHierarchyScene;
    this.tagStudioRenderHouseHierarchyGraphWidget = tagStudioRenderHouseHierarchyGraphWidget;
    // Older plugin versions left this sheet behind on reload. Remove stale
    // copies, then let Component own this instance's stylesheet lifetime.
    registerTagStudioStyles(this);

    await loadSettings(this);
    // Load only the small wrapper during Obsidian's global plugin phase. The
    // actual single-thread LadybugDB WASM is loaded after the workspace paints,
    // so a database problem cannot blank the whole Electron renderer.
    await require("./domain/services/system-graph-clipboard.js").initialize(this).ready;
    const ladybugWrapperEnabled = enableLadybugDbWrapper(this.app, this.manifest.id);
    if (ladybugWrapperEnabled) {
      this.db = new (getTagStudioDbClass())(this.app, this.manifest.id);
      this.db.plugin = this;
      this.db.housePath = this.housePath;
    } else {
      this.db = {
        fallbackMode: "error",
        enabled: false,
        data: null,
        _lastInitError: getTagStudioDbLoadError() && getTagStudioDbLoadError().message ? getTagStudioDbLoadError().message : "Could not load the LadybugDB wrapper",
        initialize: async () => false,
        close: async () => {}
      };
    }
    let initTimeout;
    const dbReady = await Promise.race([
      Promise.resolve().then(() => this.db.initialize()).catch((error) => {
        this.db._lastInitError = error && error.message ? error.message : String(error);
        return false;
      }),
      new Promise((resolve) => {
        initTimeout = globalThis.setTimeout(() => {
          this.db._lastInitError = "LadybugDB startup timed out after 15 seconds";
          resolve(false);
        }, 15000);
      })
    ]);
    if (initTimeout) globalThis.clearTimeout(initTimeout);
    if (!dbReady || this.db.fallbackMode === "error" || !this.db.enabled) {
      const detail = this.db && this.db._lastInitError ? String(this.db._lastInitError) : "unknown error";
      new import_obsidian.Notice(`Canvas Tag Studio DB failed (LadybugDB): ${detail}`, 12000);
      return;
    }
    if (this.houseFilesystemVersion < 2 && typeof this.db.repairMissingHouseEntryAvatars === "function") {
      try {
        const repairedAvatarCount = this.db.repairMissingHouseEntryAvatars();
        if (repairedAvatarCount > 0) {
          new import_obsidian.Notice(`Restored ${repairedAvatarCount} missing House Entry avatar${repairedAvatarCount === 1 ? "" : "s"}.`);
        }
      } catch (error) {
        console.error("Canvas Tag Studio could not repair missing House Entry avatars:", error);
      }
    }
    const registerTagStudioRuntime = () => {
      if (this._tagStudioRuntimeRegistered || this._tagStudioUnloading) return;
      this._tagStudioRuntimeRegistered = true;
      require("./domain/services/graph/graph-history-service.js").installGraphHistory(this);
      registerTagStudioViews(this, {
        import_tagstudio_panel_view,
        CardGalleryView,
        GraphPage,
        HierarchySupersetPage,
        TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE,
        TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
        TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
        TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
        TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
        TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
        TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
        TagStudioHouseSidebarView,
        TAGSTUDIO_FULL_GRAPH_VIEW_TYPE,
      });
      registerCanvasSelectionMonitor(this);
      this.app.workspace.onLayoutReady(() => { void this.registerManualSidebarTab(); });
      require("./plugin/canvas-tag-status.js").registerCanvasTagStatus(this);
      require("./plugin/native-entry-clipboard.js").registerNativeEntryClipboard(this);
      require("./plugin/canvas-node-dates.js").registerCanvasNodeDates(this, import_obsidian.requireApiVersion("1.7.4"));
      registerTagStudioCommands(this, {
        import_obsidian,
        import_canvas_node_index,
        import_tagstudio_panel_view,
        SyncDirectionModal,
        TagCommandPaletteModal,
        TagSelectionModal,
        TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
        TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
        TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
        TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
        TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
        TagStudioHouseSidebarView,
        TAGSTUDIO_FULL_GRAPH_VIEW_TYPE,
        TAGSTUDIO_VAULT_FILE_SENTINEL
      });
      this.syncSavedAddTagCommands();
      this.syncSavedAddRelationCommands();
      this.syncSavedPreviewGalleryCommands();
      registerTagStudioEvents(this, {
        import_obsidian,
        TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
        TAGSTUDIO_VAULT_FILE_SENTINEL
      });
      registerTagStudioSecondaryCommands(this, {
        import_obsidian,
        TagSelectionModal,
        TagCommandPaletteModal,
        CardGalleryView,
        CanvasFilterSettingTab,
        TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
        TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE
      });
      registerGlobalSearchAndEscapeEvents(this, {
        TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
        TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
        TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE
      });
    };

    // The isolated IDBFS round-trip diagnostic succeeded in this exact
    // Obsidian renderer. It loads this same worker-free bundled runtime
    // outside Canvas Tag Studio, so startup may now safely proceed.
    const verifiedEmbeddedRuntime = true;
    if (this.db && this.db.fallbackMode === "memory" && typeof this.db.startEmbedded === "function") {
      if (!verifiedEmbeddedRuntime) {
        new import_obsidian.Notice("Canvas Tag Studio: embedded LadybugDB is awaiting its isolated IDBFS diagnostic.", 10000);
        return;
      }
      this.app.workspace.onLayoutReady(() => {
        this._embeddedStartTimer = globalThis.setTimeout(async () => {
          this._embeddedStartTimer = null;
          const db = this.db;
          if (this._tagStudioUnloading || !db || db.fallbackMode !== "memory") return;
          new import_obsidian.Notice("Canvas Tag Studio: loading embedded LadybugDB…", 6000);
          try {
            const ready = await db.startEmbedded();
            if (this._tagStudioUnloading || this.db !== db) {
              await db.close();
              return;
            }
            if (!ready || db.fallbackMode !== "ladybugdb") {
              const detail = db._lastInitError ? String(db._lastInitError) : "unknown error";
              new import_obsidian.Notice(`Canvas Tag Studio DB failed (LadybugDB): ${detail}`, 15000);
              return;
            }
            if (typeof db.configureFamilyRelations === "function") {
              db.configureFamilyRelations(this.getFamilyRelationPolicy());
            }
            registerTagStudioRuntime();
            this.syncGalleryFileEntries();
            this.refreshSidebarViews();
            new import_obsidian.Notice("Canvas Tag Studio DB: embedded LadybugDB ready ✓");
            this.scheduleHouseStartupReconciliation();
          } catch (error) {
            const detail = error && error.message ? error.message : String(error);
            console.error("Canvas Tag Studio embedded DB startup failed:", error);
            new import_obsidian.Notice(`Canvas Tag Studio DB failed (LadybugDB): ${detail}`, 15000);
          }
        }, 250);
      });
      return;
    }
    registerTagStudioRuntime();
    this.syncGalleryFileEntries();
    this.scheduleHouseStartupReconciliation();
  }
  async onunload() {
    this.flashFields?.dispose();
    for (const leaf of this.app.workspace.getLeavesOfType(TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE)) {
      await leaf.view.flushGallerySearchSave?.();
    }
    if (this._fullGraphRefreshFrame != null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this._fullGraphRefreshFrame);
    this._fullGraphRefreshFrame = null;
    this._tagStudioUnloading = true;
    if (this._galleryEntrySyncTimer) globalThis.clearTimeout(this._galleryEntrySyncTimer);
    this._galleryEntrySyncTimer = null;
    this.sidebarUpdates?.dispose();
    await this.flushHouseImageEntryQueue();
    // Graph sessions are intentionally in-memory.  Dispose the active widget
    // before its backing database is closed so detached components never leak
    // into a subsequent plugin lifetime.
    const disposedSessions = new Set();
    const disposeGraphSession = (host) => {
      const session = host && host.session;
      if (!session || disposedSessions.has(session)) return;
      disposedSessions.add(session);
      session.dispose();
    };
    if (this.app && this.app.workspace && typeof this.app.workspace.getLeavesOfType === "function") {
      for (const type of [import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE, TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE]) {
        for (const leaf of this.app.workspace.getLeavesOfType(type) || []) {
          const view = leaf && leaf.view;
          disposeGraphSession(view && view._hierarchyWidgetHost);
          disposeGraphSession(view && view._houseHierarchyWidgetHost);
        }
      }
    }
    for (const leaf of this.app.workspace.getLeavesOfType(TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE)) disposeGraphSession(leaf.view);
    disposeGraphSession(this.hierarchyWidgetEditorView);
    this.hierarchyWidgetEditorView = null;
    // Standalone placements are graph-session state too. Finalize them while
    // the active database is still open; the deferred close timer cannot be
    // relied on during plugin unload.
    this.cleanupTagGraphStandaloneNodes({ force: true });
    if (this._onWindowBlur) {
      window.removeEventListener("blur", this._onWindowBlur);
      this._onWindowBlur = null;
    }
    if (this._tagGraphStandaloneCleanupTimer) {
      globalThis.clearTimeout(this._tagGraphStandaloneCleanupTimer);
      this._tagGraphStandaloneCleanupTimer = null;
    }
    if (this._embeddedStartTimer) {
      globalThis.clearTimeout(this._embeddedStartTimer);
      this._embeddedStartTimer = null;
    }
    if (this._houseStartupReconcileTimer) {
      globalThis.clearTimeout(this._houseStartupReconcileTimer);
      this._houseStartupReconcileTimer = null;
    }
    if (this._houseFolderMoveCorrelator) {
      this._houseFolderMoveCorrelator.dispose();
    }
    if (this._houseIconCreateQueue) {
      this._houseIconCreateQueue.clear();
    }
    if (this._houseCliTransactionService) {
      this._houseCliTransactionService.dispose();
      this._houseCliTransactionService = null;
      this._houseCliTransactionServiceDb = null;
      this._houseCliTransactionServiceHousePath = "";
      this._houseCliTransactionServiceIconsPath = "";
    }
    this._houseStartupReconcilePending = false;
    if (this._houseStartupReconcilePromise) {
      try { await this._houseStartupReconcilePromise; } catch (_) {}
      this._houseStartupReconcilePromise = null;
    }
    if (this.sidebarRefreshTimer) {
      globalThis.clearInterval(this.sidebarRefreshTimer);
      this.sidebarRefreshTimer = null;
    }
    const appRef = this.app;
    const panelType = import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE;
    const detachPluginLeaves = () => {
      if (!appRef || !appRef.workspace) {
        return;
      }
      const ws = appRef.workspace;
      try {
        if (typeof ws.getLeavesOfType === "function" && ws.getLeavesOfType(panelType).length > 0) {
          ws.detachLeavesOfType(panelType);
        }
      } catch {
      }
    };
    if (typeof globalThis.setTimeout === "function") {
      globalThis.setTimeout(detachPluginLeaves, 150);
    } else {
      detachPluginLeaves();
    }
    if (this.db) {
      await this.db.close();
      this.db = null;
    }
  }
};

const {
  tagStudioDestroyHierarchyWidgetOnView,
  tagStudioStashHierarchyScene,
  tagStudioRenderHierarchyGraphWidget
} = require("./graph/views/GraphSidebarWidget.js");

const {
  tagStudioDestroyHouseHierarchyWidgetOnView,
  tagStudioStashHierarchyScene: tagStudioStashHouseHierarchyScene,
  tagStudioRenderHouseHierarchyGraphWidget
} = require("./graph/views/HouseGraphSidebarWidget.js");
const { createGraphSelectedObjEditer } = require("./ui/inspector/GraphSelectedObjEditer.js");
const { renderGraphSelectedObjEditer: tagStudioRenderGraphEditorInspector } = createGraphSelectedObjEditer({
  TagAutocompleteController,
  TAGSTUDIO_DEFAULT_REL_TYPE,
  TAGSTUDIO_DEFAULT_ISA_LABEL,
  tagStudioNormalizeRelType,
  tagStudioNormalizeIsaLabel,
  tagStudioNormalizeTagEntryLabel,
  tagStudioSameEntryId
});
module.exports = { default: CanvasFilterPlugin };
