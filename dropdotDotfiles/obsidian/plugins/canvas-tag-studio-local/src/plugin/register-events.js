/**
 * Registers lifecycle, canvas-selection, search, and Escape listeners.
 */
const { routeFlashKey } = require("../ui/flash-fields.js");

function syncCanvasSelectionToSidebar(plugin, leaf, options = {}) {
    if (!leaf || !leaf.view || !leaf.view.canvas) return false;
    const canvas = leaf.view.canvas;
    const file = leaf.view.file || (typeof leaf.view.getFile === "function" ? leaf.view.getFile() : null);
    if (!file || file.extension !== "canvas" || !canvas.selection) return false;

    const selection = Array.from(canvas.selection);
    const selectionIds = selection.map((node) => String(node && node.id || "")).filter(Boolean).sort().join("|");
    // Node IDs are only unique within one canvas. Including the path makes a
    // same-ID selection after switching canvases a genuine sidebar update.
    const signature = `${file.path}\u0000${selectionIds}`;
    if (!options.force && signature === (plugin.lastSelectionSignature || "")) return false;
    plugin.lastSelectionSignature = signature;

    if (selection.length === 1 && selection[0] && selection[0].id != null) {
      const nodeId = String(selection[0].id);
      plugin.sidebarTarget = { canvasPath: file.path, nodeId };
      plugin.sidebarTargetActive = false;
      plugin.sidebarTargetSelectionSignature = nodeId;
      plugin.addToCanvasJumplist(file.path, nodeId);
      const behavior = plugin.canvasSidebarBehavior || "onSelect";
      if (behavior === "never") {
        plugin.refreshSidebarViews(false, "context");
        return true;
      }
      const visible = typeof plugin.isTagStudioSidebarVisible === "function" && plugin.isTagStudioSidebarVisible();
      if (behavior !== "onSelect" && !visible) {
        return true;
      }
      // Opening the sidebar must not make it the active leaf; otherwise the
      // monitor immediately loses the canvas context that produced the click.
      const activation = typeof plugin.activateCanvasSidebarView === "function"
        ? plugin.activateCanvasSidebarView({ focus: false })
        : plugin.activateSidebarView("tagstudio-canvas-sidebar", { focus: false });
      Promise.resolve(activation).catch((error) => {
        console.error("Canvas Tag Studio could not open the Graph sidebar for the selected canvas node:", error);
      });
    } else {
      plugin.refreshSidebarViews(false, "context");
    }
    return true;
}

function syncCanvasOpenToSidebar(plugin, leaf) {
    const view = leaf && leaf.view;
    const canvas = view && view.canvas;
    const file = view && (view.file || (typeof view.getFile === "function" ? view.getFile() : null));
    if (!canvas || !file || file.extension !== "canvas") return false;

    // Remember each open tab independently: leaving it is not a new opening.
    const opened = plugin.canvasSidebarOpenTabs ||= new WeakMap();
    const previous = opened.get(leaf);
    if (previous?.view === view && previous.path === file.path) return false;
    opened.set(leaf, { view, path: file.path });
    if ((plugin.canvasSidebarBehavior || "onSelect") !== "always") return false;

    const activation = typeof plugin.activateCanvasSidebarView === "function"
      ? plugin.activateCanvasSidebarView({ focus: false })
      : plugin.activateSidebarView(undefined, { focus: false });
    Promise.resolve(activation).catch((error) => {
      console.error("Canvas Tag Studio could not open the Graph sidebar with the canvas:", error);
    });
    return true;
}

function registerCanvasSelectionMonitor(plugin) {
    return require("./canvas-sidebar-monitor.js").observeCanvasSidebars(plugin, {
      syncCanvasOpenToSidebar,
      syncCanvasSelectionToSidebar
    });
}

function registerTagStudioEvents(plugin, dependencies) {
  const {
    import_obsidian,
    TAGSTUDIO_VAULT_FILE_SENTINEL
  } = dependencies;

    plugin.addRibbonIcon("tags", "Open Canvas Tag Studio", async () => {
      await plugin.activateSidebarView();
    });
    plugin.registerDomEvent(document, "pointerdown", (event) => {
      if (!plugin.tagGraphStandaloneNodes || plugin.tagGraphStandaloneNodes.size === 0 || plugin._tagGraphStandaloneModalDepth > 0) return;
      const target = event.target instanceof Element ? event.target : event.target && event.target.parentElement;
      if (target && target.closest(
        ".tagstudio-custom-graph-container, .tagstudio-hierarchy-widget-root"
      )) return;
      // plugin.scheduleTagGraphStandaloneCleanup("outside graph interaction");
    }, true);
    plugin.registerEvent(plugin.app.vault.on("create", (file) => {
      plugin.scheduleGalleryEntrySync?.(file);
      const createdPath = plugin.normalizeVaultPath(file && file.path);
      if (plugin.shouldSuppressHouseCliFilesystemEvent && plugin.shouldSuppressHouseCliFilesystemEvent(createdPath)) return;
      const houseRoot = plugin.normalizeVaultPath(plugin.housePath);
      if (file && Array.isArray(file.children) && houseRoot && createdPath.startsWith(`${houseRoot}/`)) {
        if (plugin._houseFilesystemWatcherMutationDepth) return;
        void plugin.handleHouseFolderCreate(file).catch((error) => console.error("Canvas Tag Studio could not attach a new House folder:", error));
        return;
      }
      const iconRoot = plugin.normalizeVaultPath(plugin.iconsPath || "icons");
      if (plugin.houseFilesystemVersion >= 2 && iconRoot && file && !Array.isArray(file.children)
        && createdPath.startsWith(`${iconRoot}/`)) {
        plugin.scheduleGalleryRefresh();
        // Copying a batch of images reports every file in one burst, so these
        // are queued rather than handled inline: the mutation depth is still
        // raised by the icon that is currently being synchronized, and testing
        // it here would silently discard the rest of the batch.
        if (!plugin._houseFilesystemBulkMutationDepth) {
          plugin.queueHouseIconCreate(createdPath);
        }
        return;
      }
      plugin.queueHouseImageEntry(file && file.path);
    }));
    plugin.registerEvent(plugin.app.vault.on("rename", (file, oldPath) => {
      plugin.scheduleGalleryEntrySync?.(file);
      plugin.refreshSidebarViews(false, "context");
      const normalizedOldPath = plugin.normalizeVaultPath(oldPath);
      const normalizedNewPath = plugin.normalizeVaultPath(file.path);
      if (plugin.shouldSuppressHouseCliFilesystemEvent
        && plugin.shouldSuppressHouseCliFilesystemEvent(normalizedOldPath, normalizedNewPath)) return;
      const houseRoot = plugin.normalizeVaultPath(plugin.housePath);
      if (file && Array.isArray(file.children) && houseRoot
        && (normalizedOldPath.startsWith(`${houseRoot}/`) || normalizedNewPath.startsWith(`${houseRoot}/`))) {
        void plugin.handleHouseFolderRename(file, normalizedOldPath).catch((error) => console.error("Canvas Tag Studio could not synchronize a House folder rename:", error));
        return;
      }
      const iconRoot = plugin.normalizeVaultPath(plugin.iconsPath || "icons");
      if (plugin.houseFilesystemVersion >= 2 && iconRoot
        && (normalizedOldPath.startsWith(`${iconRoot}/`) || normalizedNewPath.startsWith(`${iconRoot}/`))) {
        const iconEventKey = `${normalizedOldPath}\u0000${normalizedNewPath}`;
        if (plugin._suppressedHouseIconRenames && plugin._suppressedHouseIconRenames.delete(iconEventKey)) return;
        const oldFolder = plugin.houseFolderPathForIcon
          ? plugin.houseFolderPathForIcon(normalizedOldPath)
          : null;
        const newFolder = plugin.houseFolderPathForIcon
          ? plugin.houseFolderPathForIcon(normalizedNewPath)
          : null;
        if (!plugin._houseFilesystemWatcherMutationDepth && oldFolder && oldFolder === newFolder && plugin.db && typeof plugin.db.onRename === "function") {
          const details = plugin.getEntryDetails(TAGSTUDIO_VAULT_FILE_SENTINEL, oldFolder);
          plugin.db.onRename(normalizedOldPath, normalizedNewPath, { preserveEntryNameIds: details && details.entry ? [details.entry.id] : [] });
          plugin.invalidateGraphNodeImageCache(normalizedOldPath);
          plugin.invalidateGraphNodeImageCache(normalizedNewPath);
          plugin.refreshSidebarViews();
          plugin.refreshFullGraphPages();
        } else if (!plugin._houseFilesystemWatcherMutationDepth && normalizedOldPath.startsWith(`${iconRoot}/`)) {
          const rollbackKey = `${normalizedNewPath}\u0000${normalizedOldPath}`;
          plugin._suppressedHouseIconRenames.add(rollbackKey);
          void plugin.app.vault.rename(file, normalizedOldPath).catch((error) => {
            plugin._suppressedHouseIconRenames.delete(rollbackKey);
            console.error("Canvas Tag Studio could not restore a directly renamed House icon:", error);
          });
        }
        plugin.scheduleGalleryRefresh();
        return;
      }
      if (typeof plugin.suppressHousePathRenameEvent === "function"
        && plugin.suppressHousePathRenameEvent(normalizedOldPath, normalizedNewPath)) {
        return;
      }
      if (plugin.db && typeof plugin.db.onRename === "function") {
        const changed = plugin.db.onRename(normalizedOldPath, normalizedNewPath);
        if (changed) {
          plugin.refreshSidebarViews();
        }
      }
      plugin.queueHouseImageEntry(normalizedNewPath);
    }));
    plugin.registerEvent(plugin.app.vault.on("delete", (file) => {
      plugin.refreshSidebarViews(false, "context");
      const deletedPath = plugin.normalizeVaultPath(file && file.path);
      if (plugin.shouldSuppressHouseCliFilesystemEvent && plugin.shouldSuppressHouseCliFilesystemEvent(deletedPath)) return;
      const houseRoot = plugin.normalizeVaultPath(plugin.housePath);
      if (file && Array.isArray(file.children) && houseRoot && deletedPath.startsWith(`${houseRoot}/`)) {
        void plugin.handleHouseFolderDelete(file).catch((error) => console.error("Canvas Tag Studio could not synchronize a House folder deletion:", error));
        return;
      }
      const iconRoot = plugin.normalizeVaultPath(plugin.iconsPath || "icons");
      if (plugin.houseFilesystemVersion >= 2 && iconRoot && file && plugin.normalizeVaultPath(file.path).startsWith(`${iconRoot}/`)) {
        plugin.scheduleGalleryRefresh();
      }
    }));
    plugin.registerEvent(plugin.app.vault.on("modify", (file) => {
      const modifiedPath = plugin.normalizeVaultPath(file && file.path);
      if (plugin.shouldSuppressHouseCliFilesystemEvent && plugin.shouldSuppressHouseCliFilesystemEvent(modifiedPath)) return;
      if (file && (file.extension === "canvas" || file.extension === "pdf")) {
        const relevant = () => plugin.sidebarTarget?.canvasPath === modifiedPath
          || plugin.sidebarTarget?.nodeId === modifiedPath
          || plugin.getSidebarRefreshViews().some(view => view.lastContext?.file?.path === modifiedPath);
        const invalidate = () => {
          for (const view of plugin.getSidebarRefreshViews()) {
            if (view.lastContext?.file?.path === modifiedPath && !view.lastContext.canvas) view.lastContext = null;
          }
          plugin.refreshSidebarViews();
        };
        if (relevant()) {
          if (file.extension === "canvas" && plugin.canvasSidebarMonitor) {
            plugin.canvasSidebarMonitor.compareSaved(file, relevant, invalidate);
          } else invalidate();
        }
      }
      const iconRoot = plugin.normalizeVaultPath(plugin.iconsPath || "icons");
      if (iconRoot && file && modifiedPath.startsWith(`${iconRoot}/`)) {
        plugin.invalidateGraphNodeImageCache(file.path);
        plugin.scheduleGalleryRefresh();
      }
    }));


}

function registerGlobalSearchAndEscapeEvents(plugin, dependencies) {
  const {
    TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
    TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
    TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE
  } = dependencies;

    // Global search hotkey listener (capture phase)
    plugin.registerDomEvent(window, "keydown", (e) => {
      if (routeFlashKey(plugin.app, e)) return;
      // 1. Handle Search Focus Hotkey
      if (plugin.searchHotKey && e.key === plugin.searchHotKey && !plugin.isEditableDomTarget(e.target)) {
        let view = plugin.app.workspace.activeLeaf?.view;
        
        if (!view || typeof view.focusSearch !== "function") {
          const browserTypes = [
            TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
            TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
            TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE
          ];
          for (const type of browserTypes) {
            const leaves = plugin.app.workspace.getLeavesOfType(type);
            if (leaves.length > 0) {
              view = leaves[0].view;
              plugin.app.workspace.setActiveLeaf(leaves[0], { focus: true });
              break;
            }
          }
        }

        if (view && typeof view.focusSearch === "function") {
          e.preventDefault();
          e.stopImmediatePropagation();
          view.focusSearch();
        }
      }

      // 2. Handle Escape to prevent "Jump Back"
      if (e.key === "Escape") {
        const gallerySelectionView = plugin.gallerySelectionOwner;
        if (gallerySelectionView && typeof gallerySelectionView.handleGallerySelectionShortcut === "function"
          && gallerySelectionView.handleGallerySelectionShortcut(e)) {
          return;
        }
        if (plugin.shouldHandleTagStudioEscape(e)) {
          if (plugin.isEscapeHandledByOverlay(e)) {
            return;
          }
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }
    }, true);

    plugin.registerDomEvent(window, "keyup", (e) => {
      if (e.key === "Escape") {
        if (plugin.shouldHandleTagStudioEscape(e)) {
          if (plugin.isEscapeHandledByOverlay(e)) {
            return;
          }
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }
    }, true);
}

module.exports = {
  syncCanvasSelectionToSidebar,
  syncCanvasOpenToSidebar,
  registerCanvasSelectionMonitor,
  registerTagStudioEvents,
  registerGlobalSearchAndEscapeEvents
};
