const { TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE } = require("../../views/CardGalleryView.js");
var import_obsidian = require("obsidian");

/** Owns this workflow; state and public compatibility methods remain on the plugin. */
class GalleryNavigationController {
  constructor(plugin) { this.plugin = plugin; }

  focusCanvasNodePreservingZoom(canvas, nodeId) {
    const plugin = this.plugin;
    const node = canvas?.nodes?.get(nodeId);
    if (!node) return false;
    canvas.deselectAll?.();
    if (typeof node.setSelected === "function") node.setSelected(true);
    else canvas.selection?.add(node);

    // Pan directly: fitting the selection changes zoom even if it is restored
    // afterward, and would fight the canvas's normal opening zoom settings.
    for (const bounds of [node, node.node, node.data]) {
      if (!bounds) continue;
      const { x, y, width, height } = bounds;
      if (![x, y, width, height].every(Number.isFinite)) continue;
      const centerX = x + width / 2;
      const centerY = y + height / 2;
      if (typeof canvas.panTo === "function") {
        canvas.panTo(centerX, centerY);
      } else {
        const zoom = Number.isFinite(canvas.tZoom) ? canvas.tZoom : canvas.zoom;
        if (typeof canvas.setViewport === "function" && Number.isFinite(zoom)) {
          canvas.setViewport(centerX, centerY, zoom);
        }
      }
      break;
    }
    return true;
  }

  getReusableGalleryLeaf(sourceLeaf = null) {
    const plugin = this.plugin;
    const leaf = plugin.galleryOpenLeaf;
    if (leaf && leaf !== sourceLeaf && leaf.view &&
        leaf.view.getViewType() !== TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE &&
        plugin.app.workspace.getLeavesOfType(leaf.view.getViewType()).includes(leaf)) {
      return leaf;
    }
    const workspace = plugin.app.workspace;
    plugin.galleryOpenLeaf = sourceLeaf && typeof workspace.createLeafBySplit === "function"
      ? workspace.createLeafBySplit(sourceLeaf, "vertical")
      : workspace.getLeaf("split", "vertical");
    return plugin.galleryOpenLeaf;
  }

  getGalleryTargetLeaf({ leaf = null, action = 'current' } = {}) {
    const plugin = this.plugin;
    if (action === 'split') return plugin.getReusableGalleryLeaf(leaf);
    if (action === 'tab') return plugin.app.workspace.getLeaf("tab");
    return leaf || plugin.app.workspace.getLeaf(false);
  }

  revealGalleryFile(file) {
    const plugin = this.plugin;
    if (typeof plugin.app.showInFolder === "function") {
      plugin.app.showInFolder(file.path);
    } else {
      new import_obsidian.Notice("Reveal in Finder is not available in this Obsidian build.");
    }
  }

  async openGalleryFileWithDefaultApp(file) {
    const plugin = this.plugin;
    if (typeof plugin.app.openWithDefaultApp !== "function") {
      new import_obsidian.Notice("Opening files in the default app is not available in this Obsidian build.");
      return;
    }
    try {
      await plugin.app.openWithDefaultApp(file.path);
      return true;
    } catch (error) {
      new import_obsidian.Notice(`Could not open file in its default app: ${error.message || error}`);
    }
  }

  async openGalleryCanvasTarget(canvasPath, nodeId, options = {}) {
    const plugin = this.plugin;
    const file = plugin.app.vault.getAbstractFileByPath(canvasPath);
    if (!file) {
      new import_obsidian.Notice("Canvas not found in the vault.");
      return;
    }
    if (options.action === 'external') {
      if (await plugin.openGalleryFileWithDefaultApp(file)) await plugin.canvasNodeDates?.markOpened(canvasPath, nodeId);
      return;
    }
    if (options.action === 'reveal') {
      plugin.revealGalleryFile(file);
      return;
    }
    const leaf = plugin.getGalleryTargetLeaf(options);
    if (!leaf) return;
    await leaf.openFile(file);
    plugin.app.workspace.revealLeaf(leaf);
    plugin.lastCanvasLeaf = leaf;
    const view = leaf.view;
    if (view && view.canvas) {
      await plugin.waitForCanvasNode(view.canvas, nodeId, 1200);
      if (options.preserveZoom) {
        plugin.focusCanvasNodePreservingZoom(view.canvas, nodeId);
      } else {
        await plugin.tryFocusCanvasNodeWithRetry(view.canvas, nodeId, 4);
        await plugin.forceZoomToSelection(view.canvas, 2);
      }
      if (view.canvas.nodes?.has(String(nodeId))) await plugin.canvasNodeDates?.markOpened(canvasPath, nodeId);
    }
  }

  async openGalleryFileTarget(file, options = {}) {
    const plugin = this.plugin;
    if (!file) {
      new import_obsidian.Notice("Linked file not found in the vault.");
      return;
    }
    if (options.action === 'external') {
      if (await plugin.openGalleryFileWithDefaultApp(file)) {
        await plugin.canvasNodeDates?.markOpened(options.canvasTarget?.canvasPath, options.canvasTarget?.nodeId);
      }
      return;
    }
    if (options.action === 'reveal') {
      plugin.revealGalleryFile(file);
      return;
    }
    const leaf = plugin.getGalleryTargetLeaf(options);
    if (!leaf) return;
    await leaf.openFile(file);
    plugin.app.workspace.revealLeaf(leaf);
    await plugin.canvasNodeDates?.markOpened(options.canvasTarget?.canvasPath, options.canvasTarget?.nodeId);
  }
}

module.exports = { GalleryNavigationController };
