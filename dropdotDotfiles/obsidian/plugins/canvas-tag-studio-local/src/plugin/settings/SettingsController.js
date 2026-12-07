const { normalizeGallerySortMode } = require('../../gallery/gallery-sort.js');
const { normalizeGallerySearchFavorites } = require("../../domain/services/gallery/gallery-search-favorites.js");
const { normalizeFamilyIdentityRules: tagStudioNormalizeFamilyIdentityRules } = require("../../domain/services/family-rules-service");
const { normalizeSavedPreviewGalleries } = require("../saved-preview-gallery-commands.js");
const { normalizeSavedAddTagCommands } = require("../saved-add-tag-commands.js");
const { normalizeSavedAddRelationCommands } = require("../saved-add-relation-commands.js");
const { GROUP_LABEL_HOVER_AREA_DEFAULTS, normalizeGroupLabelHoverAreaDimension } = require("../../gallery/gallery-group-labels.js");
const {
  tagStudioNormalizeSharedTagRelationLabels,
  tagStudioFormatGraphRelationLabels,
  tagStudioNormalizeGlobalTagAddEdgeLabel,
  tagStudioNormalizeGlobalTagAddEdgeReturnMode
} = require("../../domain/relation-labels.js");
const { tagStudioNormalizeHouseSidebarWidgetOrder, tagStudioNormalizeSidebarWidgetOrder } = require("../../domain/sidebar-widget-order.js");

/** Owns this workflow; state and public compatibility methods remain on the plugin. */
class SettingsController {
  constructor(plugin) { this.plugin = plugin; }

  async saveSettings() {
    const plugin = this.plugin;
    const data = {

      clipboardVaultId: plugin.clipboardVaultId,
      nodeBrowserLivePreview: plugin.nodeBrowserLivePreview,
      universalBrowserSortMode: plugin.universalBrowserSortMode,
      universalBrowserSortReverse: plugin.universalBrowserSortReverse,
      canvasBrowserLivePreview: plugin.canvasBrowserLivePreview,
      ignoredPaths: plugin.ignoredPaths,
      ignoredTags: plugin.ignoredTags,
      collapsedSettingsSectionIds: plugin.collapsedSettingsSectionIds,
      sidebarWidgetOrder: plugin.sidebarWidgetOrder,
      houseSidebarWidgetOrder: plugin.houseSidebarWidgetOrder,
      houseCardSidebarMode: plugin.houseCardSidebarMode,
      searchHotKey: plugin.searchHotKey,
      galleryPath: plugin.galleryPath,
      housePath: plugin.housePath,
      iconsPath: plugin.iconsPath,
      newHouseIconDestinationName: plugin.newHouseIconDestinationName,
      houseFilesystemVersion: plugin.houseFilesystemVersion,
      houseMigrationCleanupPrepared: plugin.houseMigrationCleanupPrepared,
      showCanvasMediaFileNodes: plugin.showCanvasMediaFileNodes,
      groupLabelHoverAreaWidth: normalizeGroupLabelHoverAreaDimension(
        plugin.groupLabelHoverAreaWidth,
        GROUP_LABEL_HOVER_AREA_DEFAULTS.width
      ),
      groupLabelHoverAreaHeight: normalizeGroupLabelHoverAreaDimension(
        plugin.groupLabelHoverAreaHeight,
        GROUP_LABEL_HOVER_AREA_DEFAULTS.height
      ),
      tagGraphHoverDepth: plugin.tagGraphHoverDepth,
      tagGraphSettings: plugin.tagGraphSettings,
      graphEdgeColors: plugin.graphEdgeColors,
      appearanceGroups: plugin.appearanceGroups,
      graphSurfaceGroups: plugin.graphSurfaceGroups,
      graphSurfaceContentFilters: plugin.graphSurfaceContentFilters,
      fullGraphHiddenNodeLabels: Array.isArray(plugin.fullGraphHiddenNodeLabels) ? plugin.fullGraphHiddenNodeLabels : [],
      fullGraphHiddenEdgeRelations: Array.isArray(plugin.fullGraphHiddenEdgeRelations) ? plugin.fullGraphHiddenEdgeRelations : [],
      fullGraphCreateLabelType: typeof plugin.fullGraphCreateLabelType === "string" ? plugin.fullGraphCreateLabelType : "Tag",
      fullGraphCreateEdgeType: typeof plugin.fullGraphCreateEdgeType === "string" ? plugin.fullGraphCreateEdgeType : "()",
      fullGraphUseNodeImages: plugin.fullGraphUseNodeImages === true,
      fullGraphImageProperty: typeof plugin.fullGraphImageProperty === "string" ? plugin.fullGraphImageProperty : "",
      graphPropertyColumnRatios: plugin.graphPropertyColumnRatios,
      graphPathBreadcrumbRelationTypes: Array.isArray(plugin.graphPathBreadcrumbRelationTypes) ? plugin.graphPathBreadcrumbRelationTypes.map(String) : [],
      sidebarWidgetSizes: plugin.sidebarWidgetSizes,
      sidebarWidgetCollapsed: plugin.sidebarWidgetCollapsed,
      tagPresets: Array.isArray(plugin.tagPresets) ? plugin.tagPresets : [],
      tagPresetValues: Array.isArray(plugin.tagPresetValues) ? plugin.tagPresetValues : [],
      savedAddTagCommands: normalizeSavedAddTagCommands(plugin.savedAddTagCommands),
      savedAddRelationCommands: normalizeSavedAddRelationCommands(plugin.savedAddRelationCommands),
      savedPreviewGalleries: normalizeSavedPreviewGalleries(plugin.savedPreviewGalleries),
      gallerySearchFavorites: normalizeGallerySearchFavorites(plugin.gallerySearchFavorites),
      galleryLastSearchQuery: plugin.galleryLastSearchQuery,
      gallerySortMode: normalizeGallerySortMode(plugin.gallerySortMode),
      gallerySortReverse: !!plugin.gallerySortReverse,
      galleryCardAddedAt: plugin.galleryCardAddedAt,
      sharedTagRelationLabels: tagStudioNormalizeSharedTagRelationLabels(plugin.sharedTagRelationLabels),
      tagGraphIsARelationLabels: tagStudioFormatGraphRelationLabels(plugin.tagGraphIsARelationLabels),
      familyIdentityRules: tagStudioNormalizeFamilyIdentityRules(plugin.familyIdentityRules),
      globalTagAddEntryEdgeLabel: tagStudioNormalizeGlobalTagAddEdgeLabel(plugin.globalTagAddEntryEdgeLabel),
      globalTagAddEdgePickerReturnMode: tagStudioNormalizeGlobalTagAddEdgeReturnMode(plugin.globalTagAddEdgePickerReturnMode),
      sidebarTagGraphMode: plugin.sidebarTagGraphMode,
      sidebarTagGraphShowEntryNode: plugin.sidebarTagGraphShowEntryNode,
      gallerySidebarBehavior: plugin.gallerySidebarBehavior,
      canvasSidebarBehavior: plugin.canvasSidebarBehavior,
      galleryMultiSelectModifier: plugin.galleryMultiSelectModifier === "alt" ? "alt" : "primary",
      hideHouseCards: !!plugin.hideHouseCards,
      hideGalleryCards: !!plugin.hideGalleryCards,
      hideOtherCards: !!plugin.hideOtherCards,
      mediaZoom: plugin.mediaZoom,
      textZoom: plugin.textZoom,
      groupZoom: plugin.groupZoom,
      fileZoom: plugin.fileZoom,
      mediaZoomMin: plugin.mediaZoomMin !== undefined ? plugin.mediaZoomMin : 1,
      mediaZoomMax: plugin.mediaZoomMax !== undefined ? plugin.mediaZoomMax : 8,
      textZoomMin: plugin.textZoomMin !== undefined ? plugin.textZoomMin : 1,
      textZoomMax: plugin.textZoomMax !== undefined ? plugin.textZoomMax : 25,
      groupZoomMin: plugin.groupZoomMin !== undefined ? plugin.groupZoomMin : 1,
      groupZoomMax: plugin.groupZoomMax !== undefined ? plugin.groupZoomMax : 8,
      fileZoomMin: plugin.fileZoomMin !== undefined ? plugin.fileZoomMin : 1,
      fileZoomMax: plugin.fileZoomMax !== undefined ? plugin.fileZoomMax : 8,
    };
    await plugin.saveData(data);
  }

  async setSidebarWidgetOrder(order) {
    const plugin = this.plugin;
    plugin.sidebarWidgetOrder = tagStudioNormalizeSidebarWidgetOrder(order);
    await plugin.saveSettings();
  }

  async setHouseSidebarWidgetOrder(order) {
    const plugin = this.plugin;
    plugin.houseSidebarWidgetOrder = tagStudioNormalizeHouseSidebarWidgetOrder(order);
    await plugin.saveSettings();
  }
}

module.exports = { SettingsController };
