/**
 * Registers every Tag Studio ItemView and gives each one the plugin Escape scope.
 */
function registerTagStudioViews(plugin, dependencies) {
  const {
    import_tagstudio_panel_view,
    CardGalleryView,
    GraphPage,
    HierarchySupersetPage,
    TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE,
    TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
    TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
    TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
    TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
    TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
    TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
    TagStudioHouseSidebarView,
    TAGSTUDIO_FULL_GRAPH_VIEW_TYPE
  } = dependencies;

    const createViewAlias = (ViewClass, viewType, displayText) => class extends ViewClass {
      getViewType() { return viewType; }
      getDisplayText() { return displayText; }
    };
    const AllCanvasesBrowserView = createViewAlias(
      CardGalleryView,
      TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
      "Canvas & Media Previews"
    );
    const UniversalBrowserView = createViewAlias(
      CardGalleryView,
      TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
      "Canvas & Media Previews"
    );
    const UniversalPanelView = createViewAlias(
      import_tagstudio_panel_view.TagStudioPanelView,
      TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
      "Canvas Tag Studio"
    );
    const FileSidebarView = createViewAlias(
      import_tagstudio_panel_view.TagStudioPanelView,
      TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
      "Canvas Tag Studio"
    );

    const withEscapeScope = (factory) => (leaf) => {
      const view = factory(leaf);
      plugin.installEscapeScopeOnView(view);
      return view;
    };
    plugin.registerView(
      import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE,
      withEscapeScope((leaf) => new import_tagstudio_panel_view.TagStudioPanelView(leaf, plugin))
    );
    plugin.registerView(
      TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
      withEscapeScope((leaf) => new AllCanvasesBrowserView(leaf, plugin))
    );
    
    plugin.registerView(
      TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
      withEscapeScope((leaf) => new CardGalleryView(leaf, plugin))
    );

    plugin.registerView(
      TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
      withEscapeScope((leaf) => new UniversalBrowserView(leaf, plugin))
    );
    plugin.registerView(
      TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
      withEscapeScope((leaf) => new UniversalPanelView(leaf, plugin))
    );
    plugin.registerView(
      TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
      withEscapeScope((leaf) => new TagStudioHouseSidebarView(leaf, plugin))
    );
    plugin.registerView(
      TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
      withEscapeScope((leaf) => new FileSidebarView(leaf, plugin))
    );
    plugin.registerView(
      TAGSTUDIO_HIERARCHY_SUPERSET_VIEW_TYPE,
      withEscapeScope((leaf) => new HierarchySupersetPage(leaf, plugin))
    );
    plugin.registerView(
      TAGSTUDIO_FULL_GRAPH_VIEW_TYPE,
      withEscapeScope((leaf) => new GraphPage(leaf, plugin))
    );
}

module.exports = { registerTagStudioViews };
