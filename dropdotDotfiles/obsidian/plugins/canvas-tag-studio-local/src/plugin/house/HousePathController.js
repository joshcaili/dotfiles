const { placeholder } = require("@codemirror/view");
const { TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE } = require("../../views/CardGalleryView.js");
const { tagStudioSameEntryId } = require("../../domain/utils/relation-utils.js");
const { renameVaultFileTransaction } = require("../../domain/services/house/house-file-rename-service.js");
const { createHouseCliTransactionService, HOUSE_CLI_PROTOCOL_VERSION } = require("../../domain/services/house/house-cli-transaction-service.js");
const { SimpleTextInputModal } = require("../../modals/react-modals.js");
var import_obsidian = require("obsidian");
const { TAGSTUDIO_VAULT_FILE_SENTINEL } = require("../../domain/constants.js");

/** Owns this workflow; state and public compatibility methods remain on the plugin. */
class HousePathController {
  constructor(plugin) { this.plugin = plugin; }

  _ensureHouseCliTransactionService() {
    const plugin = this.plugin;
    const housePath = plugin.normalizeVaultPath(plugin.housePath);
    const iconsPath = plugin.normalizeVaultPath(plugin.iconsPath || "icons");
    if (plugin._houseCliTransactionService
      && plugin._houseCliTransactionServiceDb === plugin.db
      && plugin._houseCliTransactionServiceHousePath === housePath
      && plugin._houseCliTransactionServiceIconsPath === iconsPath) {
      return plugin._houseCliTransactionService;
    }
    if (plugin._houseCliTransactionService) plugin._houseCliTransactionService.dispose();
    plugin._houseCliTransactionServiceDb = plugin.db;
    plugin._houseCliTransactionServiceHousePath = housePath;
    plugin._houseCliTransactionServiceIconsPath = iconsPath;
    plugin._houseCliTransactionService = createHouseCliTransactionService({
      vault: plugin.app.vault,
      db: plugin.db,
      housePath,
      iconsPath,
      onExpire: () => plugin.scheduleHouseStartupReconciliation(0),
      onAbort: () => plugin.scheduleHouseStartupReconciliation(0),
      onCommitted: (result) => {
        const uiTargetRemapped = plugin.remapHousePathUiTargetsBatch(result && result.pathMappings || []);
        plugin.invalidateGraphNodeImageCache();
        plugin.scheduleGalleryRefresh();
        plugin.refreshSidebarViews(uiTargetRemapped);
        plugin.refreshFullGraphPages();
      }
    });
    return plugin._houseCliTransactionService;
  }

  async handleHouseCliRequest(request) {
    const plugin = this.plugin;
    const transactionId = String(request && request.transactionId || "");
    if (plugin.houseFilesystemVersion < 2) {
      return {
        ok: false,
        version: HOUSE_CLI_PROTOCOL_VERSION,
        transactionId,
        status: "error",
        error: { code: "house_filesystem_v2_required", message: "House filesystem v2 is not enabled." }
      };
    }
    return await plugin._ensureHouseCliTransactionService().handle(request);
  }

  shouldSuppressHouseCliFilesystemEvent(...paths) {
    const plugin = this.plugin;
    return !!(plugin._houseCliTransactionService && plugin._houseCliTransactionService.shouldSuppressEvent(...paths));
  }

  _housePathRenameKey(oldPath, newPath) {
    const plugin = this.plugin;
    return `${plugin.normalizeVaultPath(oldPath)}\u0000${plugin.normalizeVaultPath(newPath)}`;
  }

  beginHousePathRenameTransaction(entryId, oldPath, newPath) {
    const plugin = this.plugin;
    const key = plugin._housePathRenameKey(oldPath, newPath);
    const entry = plugin.db && plugin.db.data && Array.isArray(plugin.db.data.entries)
      ? plugin.db.data.entries.find((candidate) => tagStudioSameEntryId(candidate && candidate.id, entryId))
      : null;
    const transaction = {
      key,
      oldPath: plugin.normalizeVaultPath(oldPath),
      newPath: plugin.normalizeVaultPath(newPath),
      entryId: String(entryId),
      originalEntryName: entry && entry.name != null ? String(entry.name) : null,
      eventSeen: false,
      keys: new Set([key, plugin._housePathRenameKey(newPath, oldPath)])
    };
    for (const transactionKey of transaction.keys) {
      plugin._pendingHousePathRenameTransactions.set(transactionKey, transaction);
    }
    return transaction;
  }

  suppressHousePathRenameEvent(oldPath, newPath) {
    const plugin = this.plugin;
    const key = plugin._housePathRenameKey(oldPath, newPath);
    const transaction = plugin._pendingHousePathRenameTransactions.get(key);
    if (transaction) {
      transaction.eventSeen = true;
      return true;
    }
    if (plugin._housePathRenameEventGuards.has(key)) {
      const timer = plugin._housePathRenameEventGuards.get(key);
      if (timer) globalThis.clearTimeout(timer);
      plugin._housePathRenameEventGuards.delete(key);
      return true;
    }
    return false;
  }

  finishHousePathRenameTransaction(transaction, committed = false) {
    const plugin = this.plugin;
    if (!transaction) return;
    for (const key of transaction.keys) {
      if (plugin._pendingHousePathRenameTransactions.get(key) === transaction) {
        plugin._pendingHousePathRenameTransactions.delete(key);
      }
    }
    if (committed) {
      const timer = globalThis.setTimeout(() => {
        if (plugin._housePathRenameEventGuards.get(transaction.key) === timer) {
          plugin._housePathRenameEventGuards.delete(transaction.key);
        }
      }, 5000);
      plugin._housePathRenameEventGuards.set(transaction.key, timer);
    }
  }

  remapHousePathUiTargetsBatch(rawMappings) {
    const plugin = this.plugin;
    const mappings = (Array.isArray(rawMappings) ? rawMappings : [])
      .map((mapping) => ({
        from: plugin.normalizeVaultPath(mapping && mapping.from),
        to: plugin.normalizeVaultPath(mapping && mapping.to),
        subtree: !!(mapping && mapping.subtree)
      }))
      .filter((mapping) => mapping.from && mapping.to && mapping.from !== mapping.to)
      .sort((left, right) => right.from.length - left.from.length);
    if (!mappings.length) return false;
    const remap = (value) => {
      const current = plugin.normalizeVaultPath(value);
      if (!current) return current;
      for (const mapping of mappings) {
        if (current === mapping.from) return mapping.to;
        if (mapping.subtree && current.startsWith(`${mapping.from}/`)) {
          return `${mapping.to}/${current.slice(mapping.from.length + 1)}`;
        }
      }
      return current;
    };
    let changed = false;
    if (plugin.sidebarTarget
      && plugin.sidebarTarget.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      const nextNodeId = remap(plugin.sidebarTarget.nodeId);
      if (nextNodeId !== plugin.normalizeVaultPath(plugin.sidebarTarget.nodeId)) {
        plugin.sidebarTarget = { canvasPath: TAGSTUDIO_VAULT_FILE_SENTINEL, nodeId: nextNodeId };
        changed = true;
      }
    }
    if (plugin.sidebarTargetSelectionSignature) {
      const nextSignature = remap(plugin.sidebarTargetSelectionSignature);
      if (nextSignature !== plugin.normalizeVaultPath(plugin.sidebarTargetSelectionSignature)) {
        plugin.sidebarTargetSelectionSignature = nextSignature;
        changed = true;
      }
    }
    if (plugin.previewPdfTagPath) {
      const nextPdfPath = remap(plugin.previewPdfTagPath);
      if (nextPdfPath !== plugin.normalizeVaultPath(plugin.previewPdfTagPath)) {
        plugin.previewPdfTagPath = nextPdfPath;
        changed = true;
      }
    }

    const galleries = new Set();
    if (plugin.gallerySelectionOwner) galleries.add(plugin.gallerySelectionOwner);
    for (const leaf of plugin.app.workspace.getLeavesOfType(TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE)) {
      if (leaf && leaf.view) galleries.add(leaf.view);
    }
    for (const gallery of galleries) {
      if (!gallery || typeof gallery.remapVaultFileTarget !== "function") continue;
      const pairs = new Map();
      const descriptors = gallery.galleryCardDescriptors instanceof Map
        ? gallery.galleryCardDescriptors.values() : [];
      for (const descriptor of descriptors) {
        const target = descriptor && descriptor.target;
        if (!target || target.canvasPath !== TAGSTUDIO_VAULT_FILE_SENTINEL) continue;
        const from = plugin.normalizeVaultPath(target.nodeId);
        const to = remap(from);
        if (from && to && from !== to) pairs.set(from, to);
      }
      // Stage every gallery key first so circular wdired renames cannot cause
      // sequential A->B->A remapping or overwrite the other descriptor.
      const staged = Array.from(pairs, ([from, to], index) => ({
        from, to, temporary: `__canvas_filter_ui_remap__/${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`
      }));
      for (const mapping of staged) {
        if (gallery.remapVaultFileTarget(mapping.from, mapping.temporary, TAGSTUDIO_VAULT_FILE_SENTINEL)) changed = true;
      }
      for (const mapping of staged) {
        gallery.remapVaultFileTarget(mapping.temporary, mapping.to, TAGSTUDIO_VAULT_FILE_SENTINEL);
      }
    }
    return changed;
  }

  remapHousePathUiTargets(oldPath, newPath) {
    const plugin = this.plugin;
    return plugin.remapHousePathUiTargetsBatch([{ from: oldPath, to: newPath, subtree: false }]);
  }

  openHousePathFileRenameDialog(entryId, filePath) {
    const plugin = this.plugin;
    const currentPath = plugin.normalizeVaultPath(filePath);
    const file = currentPath && plugin.app.vault.getAbstractFileByPath(currentPath);
    if (!(file instanceof import_obsidian.TFile)) {
      new import_obsidian.Notice("The selected Path item is no longer an available file.");
      return;
    }
    new SimpleTextInputModal(plugin.app, {
      title: `Rename file "${file.name}"`,
      placeholder: "New file name",
      initialValue: file.basename,
      onSubmit: async (basename) => {
        await plugin.renameHousePathFile(entryId, currentPath, basename);
      }
    }).open();
  }

  openHouseFolderRenameDialog(entryId, folderPath) {
    const plugin = this.plugin;
    const currentPath = plugin.normalizeVaultPath(folderPath);
    const folder = currentPath && plugin.app.vault.getAbstractFileByPath(currentPath);
    if (!(folder instanceof import_obsidian.TFolder)) {
      new import_obsidian.Notice("The selected House folder is no longer available.");
      return;
    }
    new SimpleTextInputModal(plugin.app, {
      title: `Rename folder "${folder.name}"`, placeholder: "New folder name", initialValue: folder.name,
      onSubmit: async (name) => {
        const nextName = String(name || "").trim();
        if (!nextName || /[\\/]/.test(nextName)) return;
        const parent = currentPath.slice(0, currentPath.lastIndexOf("/"));
        const nextPath = `${parent}/${nextName}`;
        if (plugin.app.vault.getAbstractFileByPath(nextPath)) {
          new import_obsidian.Notice(`A folder already exists at "${nextPath}".`); return;
        }
        await plugin.app.fileManager.renameFile(folder, nextPath);
      }
    }).open();
  }

  async renameHousePathFile(entryId, filePath, basename) {
    const plugin = this.plugin;
    const oldPath = plugin.normalizeVaultPath(filePath);
    const nextBasename = String(basename || "").trim();
    if (!oldPath || !nextBasename || /[\\/]/.test(nextBasename)) {
      new import_obsidian.Notice("Enter a file name without path separators.");
      return false;
    }
    if (plugin._housePathRenameInFlight.has(oldPath)) {
      new import_obsidian.Notice("This file is already being renamed.");
      return false;
    }
    const file = plugin.app.vault.getAbstractFileByPath(oldPath);
    if (!(file instanceof import_obsidian.TFile)) {
      new import_obsidian.Notice("The selected Path item is no longer an available file.");
      return false;
    }
    const extension = String(file.extension || "").trim();
    const filename = extension ? `${nextBasename}.${extension}` : nextBasename;
    const slashIndex = oldPath.lastIndexOf("/");
    const newPath = slashIndex >= 0 ? `${oldPath.slice(0, slashIndex + 1)}${filename}` : filename;
    if (newPath === oldPath) return true;
    if (plugin.app.vault.getAbstractFileByPath(newPath)) {
      new import_obsidian.Notice(`A file already exists at "${newPath}".`);
      return false;
    }

    plugin._housePathRenameInFlight.add(oldPath);
    const transaction = plugin.beginHousePathRenameTransaction(entryId, oldPath, newPath);
    let committed = false;
    try {
      await renameVaultFileTransaction({
        vault: plugin.app.vault,
        file,
        oldPath,
        newPath,
        commit: () => {
          if (plugin.db && typeof plugin.db.onRename === "function") {
            plugin.db.onRename(oldPath, newPath, { preserveEntryNameIds: [transaction.entryId] });
          }
        }
      });
      committed = true;
      plugin.remapHousePathUiTargets(oldPath, newPath);
      try {
        plugin.invalidateGraphNodeImageCaches(oldPath);
        plugin.invalidateGraphNodeImageCaches(newPath);
      } catch (refreshError) {
        console.error("Canvas Tag Studio renamed the file but could not clear image caches:", refreshError);
      }
      try { plugin.refreshSidebarViews(); } catch (refreshError) {
        console.error("Canvas Tag Studio renamed the file but could not refresh its sidebar:", refreshError);
      }
      try { plugin.refreshFullGraphPages(); } catch (refreshError) {
        console.error("Canvas Tag Studio renamed the file but could not refresh full graphs:", refreshError);
      }
      try { plugin.scheduleGalleryRefresh(); } catch (refreshError) {
        console.error("Canvas Tag Studio renamed the file but could not refresh galleries:", refreshError);
      }
      new import_obsidian.Notice(`Renamed file to "${filename}".`);
      return true;
    } catch (error) {
      console.error("Canvas Tag Studio could not rename House Path file:", error);
      new import_obsidian.Notice(`Could not rename file: ${error && error.message ? error.message : "unknown error"}`);
      return false;
    } finally {
      plugin.finishHousePathRenameTransaction(transaction, committed);
      plugin._housePathRenameInFlight.delete(oldPath);
    }
  }
}

module.exports = { HousePathController };
