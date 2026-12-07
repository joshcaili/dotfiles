const { normalizeHouseDestinationName } = require("../house/house-destination.js");
const { normalizeGallerySortMode } = require('../../gallery/gallery-sort.js');
const { normalizeGallerySearchFavorites } = require("../../domain/services/gallery/gallery-search-favorites.js");
const { normalizeFamilyIdentityRules: tagStudioNormalizeFamilyIdentityRules } = require("../../domain/services/family-rules-service");
const { normalizeSavedPreviewGalleries } = require("../saved-preview-gallery-commands.js");
const { normalizeSavedAddTagCommands } = require("../saved-add-tag-commands.js");
const { normalizeSavedAddRelationCommands } = require("../saved-add-relation-commands.js");
const { normalizeGalleryPath } = require("../../gallery/gallery-path.js");
const { GROUP_LABEL_HOVER_AREA_DEFAULTS, normalizeGroupLabelHoverAreaDimension } = require("../../gallery/gallery-group-labels.js");
const {
  tagStudioNormalizeSharedTagRelationLabels,
  tagStudioFormatGraphRelationLabels,
  tagStudioNormalizeGlobalTagAddEdgeLabel,
  tagStudioNormalizeGlobalTagAddEdgeReturnMode
} = require("../../domain/relation-labels.js");
const { tagStudioNormalizeHouseSidebarWidgetOrder, tagStudioNormalizeSidebarWidgetOrder } = require("../../domain/sidebar-widget-order.js");

async function loadSettings(plugin) {
    try {
      const saved = await plugin.loadData();
      plugin.collapsedSettingsSectionIds = Array.isArray(saved?.collapsedSettingsSectionIds)
        ? [...new Set(saved.collapsedSettingsSectionIds.filter(id => typeof id === "string" && id.length > 0))]
        : [];
      if (typeof saved?.clipboardVaultId === "string" && saved.clipboardVaultId) plugin.clipboardVaultId = saved.clipboardVaultId;
      if (saved) {

        if (Object.prototype.hasOwnProperty.call(saved, "nodeBrowserLivePreview")) {
          plugin.nodeBrowserLivePreview = !!saved.nodeBrowserLivePreview;
        }
        if (Object.prototype.hasOwnProperty.call(saved, "hideHouseCards")) plugin.hideHouseCards = !!saved.hideHouseCards;
        if (Object.prototype.hasOwnProperty.call(saved, "hideGalleryCards")) plugin.hideGalleryCards = !!saved.hideGalleryCards;
        if (Object.prototype.hasOwnProperty.call(saved, "hideOtherCards")) plugin.hideOtherCards = !!saved.hideOtherCards;
        plugin.gallerySortMode = normalizeGallerySortMode(saved.gallerySortMode);
        plugin.gallerySortReverse = saved.gallerySortReverse === true;
        plugin.galleryCardAddedAt = saved.galleryCardAddedAt && typeof saved.galleryCardAddedAt === "object"
          && !Array.isArray(saved.galleryCardAddedAt) ? saved.galleryCardAddedAt : undefined;
        if (typeof saved.mediaZoom === "number") plugin.mediaZoom = saved.mediaZoom;
        if (typeof saved.textZoom === "number") plugin.textZoom = saved.textZoom;
        if (typeof saved.groupZoom === "number") plugin.groupZoom = saved.groupZoom;
        if (typeof saved.fileZoom === "number") plugin.fileZoom = saved.fileZoom;
        if (typeof saved.mediaZoomMin === "number") plugin.mediaZoomMin = Math.max(1, saved.mediaZoomMin);
        if (typeof saved.mediaZoomMax === "number") plugin.mediaZoomMax = Math.max(plugin.mediaZoomMin || 1, saved.mediaZoomMax);
        if (typeof saved.textZoomMin === "number") plugin.textZoomMin = Math.max(1, saved.textZoomMin);
        if (typeof saved.textZoomMax === "number") plugin.textZoomMax = Math.max(plugin.textZoomMin || 1, saved.textZoomMax);
        if (typeof saved.groupZoomMin === "number") plugin.groupZoomMin = Math.max(1, saved.groupZoomMin);
        if (typeof saved.groupZoomMax === "number") plugin.groupZoomMax = Math.max(plugin.groupZoomMin || 1, saved.groupZoomMax);
        if (typeof saved.fileZoomMin === "number") plugin.fileZoomMin = Math.max(1, saved.fileZoomMin);
        if (typeof saved.fileZoomMax === "number") plugin.fileZoomMax = Math.max(plugin.fileZoomMin || 1, saved.fileZoomMax);
        if (typeof saved.universalBrowserSortMode === "string") {
          plugin.universalBrowserSortMode = saved.universalBrowserSortMode;
        }
        if (Object.prototype.hasOwnProperty.call(saved, "universalBrowserSortReverse")) {
          plugin.universalBrowserSortReverse = !!saved.universalBrowserSortReverse;
        }
        if (Object.prototype.hasOwnProperty.call(saved, "canvasBrowserLivePreview")) {
          plugin.canvasBrowserLivePreview = !!saved.canvasBrowserLivePreview;
        }
        if (Array.isArray(saved.ignoredPaths)) {
          plugin.ignoredPaths = plugin.normalizeIgnoredPaths(saved.ignoredPaths);
        }
        if (Array.isArray(saved.ignoredTags)) {
          plugin.ignoredTags = plugin.normalizeIgnoredTags(saved.ignoredTags);
        }
        const savedHouseWidgetOrder = saved.houseSidebarWidgetOrder != null ? saved.houseSidebarWidgetOrder : ["node-preview", "house-graph", "graph-properties"];
        if (typeof savedHouseWidgetOrder === "object" && savedHouseWidgetOrder !== null) {
          plugin.houseSidebarWidgetOrder = tagStudioNormalizeHouseSidebarWidgetOrder(savedHouseWidgetOrder);
        } else {
          plugin.houseSidebarWidgetOrder = tagStudioNormalizeHouseSidebarWidgetOrder(plugin.houseSidebarWidgetOrder);
        }

        const savedWidgetOrder = saved.sidebarWidgetOrder != null
          ? saved.sidebarWidgetOrder
          : saved.sidebarComponentOrder;
        if (typeof savedWidgetOrder === "object" && savedWidgetOrder !== null) {
          plugin.sidebarWidgetOrder = tagStudioNormalizeSidebarWidgetOrder(savedWidgetOrder);
        } else {
          plugin.sidebarWidgetOrder = tagStudioNormalizeSidebarWidgetOrder(plugin.sidebarWidgetOrder);
        plugin.houseSidebarWidgetOrder = tagStudioNormalizeHouseSidebarWidgetOrder(plugin.houseSidebarWidgetOrder);
        }
        if (typeof saved.houseCardSidebarMode === "string") {
          plugin.houseCardSidebarMode = saved.houseCardSidebarMode;
        }
        const savedWidgetSizes = saved.sidebarWidgetSizes != null
          ? saved.sidebarWidgetSizes
          : saved.sidebarComponentSizes;
        if (typeof savedWidgetSizes === "object" && savedWidgetSizes !== null) {
          plugin.sidebarWidgetSizes = Object.fromEntries(
            Object.entries(savedWidgetSizes).filter(([widgetId]) => widgetId !== "applied-tags")
          );
        }
        if (saved.sidebarWidgetCollapsed && typeof saved.sidebarWidgetCollapsed === "object") {
          plugin.sidebarWidgetCollapsed = Object.fromEntries(
            Object.entries(saved.sidebarWidgetCollapsed).filter(([widgetId, collapsed]) =>
              ["node-preview", "hierarchy-graph", "graph-properties"].includes(widgetId) && collapsed === true
            )
          );
        }
        if (typeof saved.searchHotKey === "string") {
          plugin.searchHotKey = saved.searchHotKey;
        }
        if (typeof saved.galleryPath === "string") {
          plugin.galleryPath = normalizeGalleryPath(saved.galleryPath);
        }
        if (typeof saved.housePath === "string") {
          plugin.housePath = normalizeGalleryPath(saved.housePath);
        }
        if (typeof saved.iconsPath === "string") plugin.iconsPath = normalizeGalleryPath(saved.iconsPath) || "icons";
        if (typeof saved.newHouseIconDestinationName === "string") {
          plugin.newHouseIconDestinationName = normalizeHouseDestinationName(saved.newHouseIconDestinationName);
        } else if (typeof saved.newHouseIconDestinationPath === "string") {
          // Migrate the old path setting once; future saves retain only its
          // folder name so later moves do not make it stale.
          plugin.newHouseIconDestinationName = normalizeHouseDestinationName(saved.newHouseIconDestinationPath);
        }
        if (Number(saved.houseFilesystemVersion) >= 2) plugin.houseFilesystemVersion = 2;
        if (saved.houseMigrationCleanupPrepared === true) plugin.houseMigrationCleanupPrepared = true;
        if (typeof saved.showCanvasMediaFileNodes === "boolean") {
          plugin.showCanvasMediaFileNodes = saved.showCanvasMediaFileNodes;
        }
        plugin.groupLabelHoverAreaWidth = normalizeGroupLabelHoverAreaDimension(
          saved.groupLabelHoverAreaWidth,
          GROUP_LABEL_HOVER_AREA_DEFAULTS.width
        );
        plugin.groupLabelHoverAreaHeight = normalizeGroupLabelHoverAreaDimension(
          saved.groupLabelHoverAreaHeight,
          GROUP_LABEL_HOVER_AREA_DEFAULTS.height
        );
        if (typeof saved.tagGraphHoverDepth === "number" && !Number.isNaN(saved.tagGraphHoverDepth)) {
          plugin.tagGraphHoverDepth = Number(saved.tagGraphHoverDepth);
        }
        if (saved.tagGraphSettings && typeof saved.tagGraphSettings === "object") {
          plugin.tagGraphSettings = Object.assign({}, plugin.tagGraphSettings, saved.tagGraphSettings);
        }
        plugin.graphEdgeColors = require("../../domain/utils/graph-edge-color.js").normalizeGraphEdgeColors(saved.graphEdgeColors);
        // Restore appearance groups
        if (saved.appearanceGroups && typeof saved.appearanceGroups === "object") {
          plugin.appearanceGroups = saved.appearanceGroups;
        }
        if (saved.graphSurfaceGroups && typeof saved.graphSurfaceGroups === "object") {
          plugin.graphSurfaceGroups = saved.graphSurfaceGroups;
        }
        if (saved.graphSurfaceContentFilters && typeof saved.graphSurfaceContentFilters === "object") {
          plugin.graphSurfaceContentFilters = saved.graphSurfaceContentFilters;
        }
        if (Object.keys(plugin.appearanceGroups || {}).length === 0) {
          try {
            const { GRAPH_ALL_SURFACES } = require("../../components/graph-surface-ids.js");
            const { DEFAULT_GRAPH_APPEARANCE } = require("../../components/GraphAppearanceMenu.js");
            const tgs = plugin.tagGraphSettings || {};
            const legacySnapshot = {
              nodeSize: typeof tgs.nodeSize === "number" ? tgs.nodeSize : DEFAULT_GRAPH_APPEARANCE.nodeSize,
              arrowSize: typeof tgs.arrowSize === "number" ? tgs.arrowSize : DEFAULT_GRAPH_APPEARANCE.arrowSize,
              lineThickness: typeof tgs.lineThickness === "number" ? tgs.lineThickness : DEFAULT_GRAPH_APPEARANCE.lineThickness,
              nodeSpacing: typeof tgs.nodeSpacing === "number" ? tgs.nodeSpacing : DEFAULT_GRAPH_APPEARANCE.nodeSpacing,
              relationLabelSize: typeof tgs.relationLabelSize === "number" ? tgs.relationLabelSize : DEFAULT_GRAPH_APPEARANCE.relationLabelSize,
              defaultZoom: typeof tgs.defaultZoom === "number" ? tgs.defaultZoom : DEFAULT_GRAPH_APPEARANCE.defaultZoom,
              nodeShape: ["circle", "rounded-rect", "rect"].includes(tgs.nodeShape) ? tgs.nodeShape : DEFAULT_GRAPH_APPEARANCE.nodeShape
            };
            const defaultGroupId = "default";
            plugin.appearanceGroups = {
              [defaultGroupId]: { name: "Default", settings: legacySnapshot }
            };
            const surfaceGroups = {};
            for (const { id } of GRAPH_ALL_SURFACES) {
              surfaceGroups[id] = defaultGroupId;
            }
            plugin.graphSurfaceGroups = surfaceGroups;
          } catch (_) { /* non-fatal */ }
        }
        if (Array.isArray(saved.fullGraphHiddenNodeLabels)) plugin.fullGraphHiddenNodeLabels = saved.fullGraphHiddenNodeLabels.map(String);
        if (Array.isArray(saved.fullGraphHiddenEdgeRelations)) plugin.fullGraphHiddenEdgeRelations = saved.fullGraphHiddenEdgeRelations.map(String);
        if (typeof saved.fullGraphCreateLabelType === "string" && saved.fullGraphCreateLabelType.trim()) plugin.fullGraphCreateLabelType = saved.fullGraphCreateLabelType.trim();
        if (typeof saved.fullGraphCreateEdgeType === "string") plugin.fullGraphCreateEdgeType = saved.fullGraphCreateEdgeType.trim() || "()";
        if (typeof saved.fullGraphUseNodeImages === "boolean") plugin.fullGraphUseNodeImages = saved.fullGraphUseNodeImages;
        if (typeof saved.fullGraphImageProperty === "string") plugin.fullGraphImageProperty = saved.fullGraphImageProperty.trim();
        if (saved.graphPropertyColumnRatios && typeof saved.graphPropertyColumnRatios === "object") {
          const values = [saved.graphPropertyColumnRatios.property, saved.graphPropertyColumnRatios.value, saved.graphPropertyColumnRatios.type].map(Number);
          const total = values.reduce((sum, value) => sum + value, 0);
          if (values.every((value) => Number.isFinite(value) && value > 0) && total > 0) {
            plugin.graphPropertyColumnRatios = { property: values[0] / total, value: values[1] / total, type: values[2] / total };
          }
        }
        if (Array.isArray(saved.graphPathBreadcrumbRelationTypes)) plugin.graphPathBreadcrumbRelationTypes = Array.from(new Set(saved.graphPathBreadcrumbRelationTypes.map(String).map((value) => value.trim()).filter(Boolean)));
        if (Array.isArray(saved.tagPresets)) {
          plugin.tagPresets = saved.tagPresets
            .filter((p) => p && typeof p === "object")
            .map((p) => ({
              id: String(p.id || ("preset_" + Date.now())),
              name: String(p.name || "Preset"),
              ...plugin._normalizeTagPresetPayload(p)
            }));
        }
        if (Array.isArray(saved.tagPresetValues)) {
          plugin.tagPresetValues = Array.from(new Set(
            saved.tagPresetValues
              .map((preset) => String(preset || "").trim())
              .filter(Boolean)
          ));
        }
        if (Array.isArray(saved.savedAddTagCommands)) {
          plugin.savedAddTagCommands = normalizeSavedAddTagCommands(saved.savedAddTagCommands);
        }
        plugin.savedAddRelationCommands = normalizeSavedAddRelationCommands(saved.savedAddRelationCommands);
        plugin.savedPreviewGalleries = normalizeSavedPreviewGalleries(saved.savedPreviewGalleries);
        plugin.gallerySearchFavorites = normalizeGallerySearchFavorites(saved.gallerySearchFavorites);
        plugin.galleryLastSearchQuery = typeof saved.galleryLastSearchQuery === "string" ? saved.galleryLastSearchQuery : "";
        if (Object.prototype.hasOwnProperty.call(saved, "sharedTagRelationLabels")) {
          plugin.sharedTagRelationLabels = tagStudioNormalizeSharedTagRelationLabels(saved.sharedTagRelationLabels);
        }
        if (Object.prototype.hasOwnProperty.call(saved, "tagGraphIsARelationLabels")) {
          plugin.tagGraphIsARelationLabels = tagStudioFormatGraphRelationLabels(saved.tagGraphIsARelationLabels);
        }
        if (Object.prototype.hasOwnProperty.call(saved, "familyIdentityRules")) {
          plugin.familyIdentityRules = tagStudioNormalizeFamilyIdentityRules(saved.familyIdentityRules);
        }
        if (Object.prototype.hasOwnProperty.call(saved, "globalTagAddEntryEdgeLabel")) {
          plugin.globalTagAddEntryEdgeLabel = tagStudioNormalizeGlobalTagAddEdgeLabel(saved.globalTagAddEntryEdgeLabel);
        }
        if (Object.prototype.hasOwnProperty.call(saved, "globalTagAddEdgePickerReturnMode")) {
          plugin.globalTagAddEdgePickerReturnMode = tagStudioNormalizeGlobalTagAddEdgeReturnMode(saved.globalTagAddEdgePickerReturnMode);
        }
        if (typeof saved.sidebarTagGraphMode === "string") {
          plugin.sidebarTagGraphMode = saved.sidebarTagGraphMode;
        }
        if (typeof saved.sidebarTagGraphShowEntryNode === "boolean") {
          plugin.sidebarTagGraphShowEntryNode = saved.sidebarTagGraphShowEntryNode;
        }
        if (typeof saved.gallerySidebarBehavior === "string") {
          plugin.gallerySidebarBehavior = saved.gallerySidebarBehavior;
        } else {
          plugin.gallerySidebarBehavior = 'onSelect'; // Default
        }
        if (["never", "onSelect", "always"].includes(saved.canvasSidebarBehavior)) {
          plugin.canvasSidebarBehavior = saved.canvasSidebarBehavior;
        } else {
          plugin.canvasSidebarBehavior = "onSelect";
        }
        if (saved.galleryMultiSelectModifier === "primary" || saved.galleryMultiSelectModifier === "alt") {
          plugin.galleryMultiSelectModifier = saved.galleryMultiSelectModifier;
        }
      } else {
        plugin.sidebarWidgetOrder = tagStudioNormalizeSidebarWidgetOrder(plugin.sidebarWidgetOrder);
        plugin.houseSidebarWidgetOrder = tagStudioNormalizeHouseSidebarWidgetOrder(plugin.houseSidebarWidgetOrder);
        plugin.gallerySidebarBehavior = 'onSelect';
        plugin.canvasSidebarBehavior = 'onSelect';
      }
    } catch {
      plugin.sidebarWidgetOrder = tagStudioNormalizeSidebarWidgetOrder(plugin.sidebarWidgetOrder);
        plugin.houseSidebarWidgetOrder = tagStudioNormalizeHouseSidebarWidgetOrder(plugin.houseSidebarWidgetOrder);
      plugin.gallerySidebarBehavior = 'onSelect';
      plugin.canvasSidebarBehavior = 'onSelect';
    }
}

module.exports = { loadSettings };
