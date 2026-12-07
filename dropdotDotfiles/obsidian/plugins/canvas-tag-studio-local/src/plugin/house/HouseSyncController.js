const { placeholder } = require("@codemirror/view");
const { TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE } = require("../../views/CardGalleryView.js");
const { syncGalleryFileEntries } = require("../../domain/services/gallery/gallery-file-entry-sync-service.js");
const { houseFolderPathForIcon } = require("../../domain/utils/house-icon-path.js");
const { normalizeHouseImagePath, collectHouseImagePaths, syncHouseImageEntries } = require("../../domain/services/house/house-image-entry-sync-service.js");
const { buildHouseFilesystemMigrationPlan, applyHouseFilesystemMigration, ensureVaultFolder } = require("../../domain/services/house/house-filesystem-migration-service.js");
const { buildHouseMigrationCleanupPlan, applyHouseMigrationCleanup, buildMissingHouseImageReport } = require("../../domain/services/house/house-migration-cleanup-service.js");
const { iconTemplatePath } = require("../../domain/utils/house-icon-path.js");
const {
  duplicateHouseFolderName,
  syncCreatedHouseFolder,
  syncCreatedTopLevelHouseIcon,
  syncRenamedHouseFolder,
  syncDeletedHouseFolder,
  reconcileHouseFolderTree
} = require("../../domain/services/house/house-folder-sync-service.js");
const { buildHouseIconRecoveryPlan, applyHouseIconRecovery } = require("../../domain/services/house/house-icon-recovery-service.js");
const { findHouseFolderEntry } = require("../../domain/utils/house-image-avatar.js");
const { normalizeGalleryPath, isPathInGalleryFolder } = require("../../gallery/gallery-path.js");
var import_obsidian = require("obsidian");
const { TAGSTUDIO_VAULT_FILE_SENTINEL } = require("../../domain/constants.js");

/** Owns this workflow; state and public compatibility methods remain on the plugin. */
class HouseSyncController {
  constructor(plugin) { this.plugin = plugin; }

  queueHouseImageEntry(vaultPath) {
    const plugin = this.plugin;
    const path = normalizeHouseImagePath(vaultPath, plugin.housePath);
    if (!path) return false;
    plugin._pendingHouseImagePaths.add(path);
    if (!plugin._houseImageEntrySyncTimer) {
      plugin._houseImageEntrySyncTimer = globalThis.setTimeout(() => {
        plugin._houseImageEntrySyncTimer = null;
        void plugin.flushHouseImageEntryQueue();
      }, 150);
    }
    return true;
  }

  syncGalleryFileEntries() {
    const plugin = this.plugin;
    try {
      const result = syncGalleryFileEntries(plugin);
      if (result.created) {
        plugin.refreshSidebarViews();
        plugin.refreshFullGraphPages();
        for (const leaf of plugin.app.workspace.getLeavesOfType(TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE)) {
          const view = leaf.view;
          if (view.searchEditorView?.state.doc.toString().trim()) void view.submitQuery(view.searchEditorView);
          else void view.renderGallery();
        }
      }
      return result;
    } catch (error) {
      console.error("Canvas Tag Studio could not register Gallery file Entries:", error);
      return { scanned: 0, created: 0, paths: [], error };
    }
  }

  scheduleGalleryEntrySync(file) {
    const plugin = this.plugin;
    const root = normalizeGalleryPath(plugin.galleryPath);
    if (plugin._tagStudioUnloading || !root || (file && !isPathInGalleryFolder(file.path, root))) return;
    if (plugin._galleryEntrySyncTimer) globalThis.clearTimeout(plugin._galleryEntrySyncTimer);
    plugin._galleryEntrySyncTimer = globalThis.setTimeout(() => {
      plugin._galleryEntrySyncTimer = null;
      plugin.syncGalleryFileEntries();
    }, 150);
  }

  async flushHouseImageEntryQueue() {
    const plugin = this.plugin;
    if (plugin._houseImageEntrySyncPromise) return plugin._houseImageEntrySyncPromise;
    if (plugin._houseImageEntrySyncTimer) {
      globalThis.clearTimeout(plugin._houseImageEntrySyncTimer);
      plugin._houseImageEntrySyncTimer = null;
    }
    plugin._houseImageEntrySyncPromise = Promise.resolve().then(() => {
      let result = { scanned: 0, created: 0, repaired: 0, consolidated: 0, removed: 0, skipped: 0, paths: [] };
      while (plugin._pendingHouseImagePaths.size) {
        const queuedPaths = [...plugin._pendingHouseImagePaths];
        plugin._pendingHouseImagePaths.clear();
        const currentPaths = queuedPaths.filter((path) => {
          const file = plugin.app && plugin.app.vault && plugin.app.vault.getAbstractFileByPath(path);
          return !!file && !Array.isArray(file.children);
        });
        const next = syncHouseImageEntries({ db: plugin.db, housePath: plugin.housePath, paths: currentPaths });
        result = {
          scanned: result.scanned + next.scanned,
          created: result.created + next.created,
          repaired: result.repaired + next.repaired,
          consolidated: result.consolidated + (next.consolidated || 0),
          removed: result.removed + (next.removed || 0),
          skipped: result.skipped + next.skipped,
          paths: result.paths.concat(next.paths)
        };
      }
      if (result.created || result.repaired) {
        plugin.refreshSidebarViews();
        plugin.refreshFullGraphPages();
      }
      return result;
    }).catch((error) => {
      console.error("Canvas Tag Studio could not synchronize House image Entries:", error);
      return { scanned: 0, created: 0, repaired: 0, consolidated: 0, removed: 0, skipped: 0, paths: [], error };
    }).finally(() => {
      plugin._houseImageEntrySyncPromise = null;
    });
    return plugin._houseImageEntrySyncPromise;
  }

  async reconcileHouseImageEntries() {
    const plugin = this.plugin;
    if (!plugin.db || !plugin.db.enabled) throw new Error("Canvas Tag Studio database is not ready.");
    const housePath = normalizeGalleryPath(plugin.housePath);
    const folder = housePath && plugin.app && plugin.app.vault && plugin.app.vault.getAbstractFileByPath(housePath);
    if (!folder || !Array.isArray(folder.children)) throw new Error("Set House Path to an existing folder first.");
    await plugin.flushHouseImageEntryQueue();
    const result = syncHouseImageEntries({
      db: plugin.db,
      housePath,
      paths: collectHouseImagePaths(folder, housePath)
    });
    if (result.created || result.repaired) {
      plugin.refreshSidebarViews();
      plugin.refreshFullGraphPages();
    }
    return result;
  }

  buildHouseFilesystemMigrationPlan() {
    const plugin = this.plugin;
    if (!plugin.db || !plugin.db.enabled) throw new Error("Canvas Tag Studio database is not ready.");
    const files = plugin.app.vault.getFiles();
    return buildHouseFilesystemMigrationPlan({
      housePath: plugin.housePath,
      iconsPath: plugin.iconsPath || "icons",
      entries: plugin.db.data && plugin.db.data.entries || [],
      edges: plugin.db.getFullGraphState().edges || [],
      filePaths: files.map((file) => file.path),
      allPaths: plugin.app.vault.getAllLoadedFiles().map((file) => file.path)
    });
  }

  buildHouseMigrationCleanupPlan() {
    const plugin = this.plugin;
    if (!plugin.db || !plugin.db.enabled) throw new Error("Canvas Tag Studio database is not ready.");
    const files = plugin.app.vault.getFiles();
    return buildHouseMigrationCleanupPlan({
      data: plugin.db.data,
      housePath: plugin.housePath,
      filePaths: files.map((file) => file.path),
      allPaths: plugin.app.vault.getAllLoadedFiles().map((file) => file.path)
    });
  }

  buildMissingHouseImageReport(cleanupPlan = null) {
    const plugin = this.plugin;
    const files = plugin.app.vault.getFiles();
    return buildMissingHouseImageReport({
      data: plugin.db && plugin.db.data,
      housePath: plugin.housePath,
      filePaths: files.map((file) => file.path),
      excludedUtilityEntryIds: (cleanupPlan && cleanupPlan.excludedUtilityEntries || []).map((item) => item.entryId)
    });
  }

  async writeHouseMigrationMissingImageReport(report) {
    const plugin = this.plugin;
    const configDir = plugin.app.vault.configDir || ".obsidian";
    const pluginDirectory = plugin.manifest && plugin.manifest.dir || `${configDir}/plugins/${plugin.manifest.id}`;
    const reportPath = `${pluginDirectory}/house-migration-missing-images.report.json`;
    await plugin.app.vault.adapter.write(reportPath, JSON.stringify(report, null, 2));
    return reportPath;
  }

  async applyReviewedHouseMigrationReport() {
    const plugin = this.plugin;
    const configDir = plugin.app.vault.configDir || ".obsidian";
    const pluginDirectory = plugin.manifest && plugin.manifest.dir || `${configDir}/plugins/${plugin.manifest.id}`;
    const reportPath = `${pluginDirectory}/house-migration-missing-images.report.json`;
    if (!await plugin.app.vault.adapter.exists(reportPath)) throw new Error("Prepare the House migration cleanup report first.");
    const reviewed = JSON.parse(await plugin.app.vault.adapter.read(reportPath));
    if (normalizeGalleryPath(reviewed.housePath) !== normalizeGalleryPath(plugin.housePath)) throw new Error("The reviewed report belongs to a different House Path.");
    const actions = (reviewed.candidates || []).filter((item) => item && item.approvedAction)
      .map((item) => ({ entryId: String(item.entryId), action: String(item.approvedAction) }));
    if (!actions.length) throw new Error("No approvedAction values were set in the report.");
    const current = plugin.buildMissingHouseImageReport();
    const currentById = new Map(current.candidates.map((item) => [String(item.entryId), item]));
    const reviewedById = new Map((reviewed.candidates || []).map((item) => [String(item.entryId), item]));
    for (const action of actions) {
      const latest = currentById.get(action.entryId), prior = reviewedById.get(action.entryId);
      const signature = (item) => JSON.stringify([item && item.storedPath || "", item && item.avatarPath || "", [...(item && item.missingPaths || [])].sort()]);
      if (!latest || signature(latest) !== signature(prior)) throw new Error(`Entry ${action.entryId} changed after the report was generated; prepare a fresh report.`);
    }
    if (!plugin.db || typeof plugin.db.applyReviewedMissingHouseEntryActions !== "function") throw new Error("The database cannot apply reviewed House actions.");
    const result = plugin.db.applyReviewedMissingHouseEntryActions(reviewed, actions);
    const report = plugin.buildMissingHouseImageReport();
    await plugin.writeHouseMigrationMissingImageReport(report);
    plugin.houseMigrationCleanupPrepared = true;
    await plugin.saveSettings();
    plugin.refreshSidebarViews();
    plugin.refreshFullGraphPages();
    return Object.assign({}, result, { report, reportPath });
  }

  async prepareHouseMigrationCleanup() {
    const plugin = this.plugin;
    if (plugin.houseFilesystemVersion >= 2) throw new Error("House filesystem is already hierarchical.");
    const plan = plugin.buildHouseMigrationCleanupPlan();
    if (!plan.canApply) {
      const error = new Error(`House cleanup preflight found ${plan.errors.length} conflict(s).`);
      error.plan = plan;
      throw error;
    }
    const transactions = (plan.renames || []).map((rename) => plugin.beginHousePathRenameTransaction("house-migration-cleanup", rename.oldPath, rename.newPath));
    let committed = false;
    try {
      await applyHouseMigrationCleanup({ vault: plugin.app.vault, db: plugin.db, plan });
      committed = true;
    } finally {
      for (const transaction of transactions) plugin.finishHousePathRenameTransaction(transaction, committed);
    }
    await plugin.reconcileHouseImageEntries();
    const report = plugin.buildMissingHouseImageReport(plan);
    const reportPath = await plugin.writeHouseMigrationMissingImageReport(report);
    plugin.houseMigrationCleanupPrepared = true;
    await plugin.saveSettings();
    plugin.scheduleGalleryRefresh();
    plugin.refreshSidebarViews();
    plugin.refreshFullGraphPages();
    return { ok: true, plan, report, reportPath, stats: plan.stats };
  }

  async ensureHouseIconsTemplate() {
    const plugin = this.plugin;
    const target = iconTemplatePath(plugin.iconsPath || "icons");
    if (plugin.app.vault.getAbstractFileByPath(target)) return target;
    const sourcePath = `${normalizeGalleryPath(plugin.housePath)}/_templates/placeholder.png`;
    const source = plugin.app.vault.getAbstractFileByPath(sourcePath);
    if (!source) throw new Error(`Missing placeholder template "${sourcePath}".`);
    await ensureVaultFolder(plugin.app.vault, target.slice(0, target.lastIndexOf("/")));
    await plugin.app.vault.createBinary(target, await plugin.app.vault.readBinary(source));
    return target;
  }

  async migrateHouseFilesystem() {
    const plugin = this.plugin;
    if (plugin.houseFilesystemVersion >= 2) return { ok: true, alreadyCurrent: true, plan: plugin.buildHouseFilesystemMigrationPlan() };
    if (!plugin.houseMigrationCleanupPrepared) throw new Error("Run “House: Prepare migration cleanup report” and review its missing-image candidates before conversion.");
    const missingReport = plugin.buildMissingHouseImageReport();
    if (missingReport.candidates.length) {
      const error = new Error(`Live conversion is blocked by ${missingReport.candidates.length} unreviewed missing-image Entr${missingReport.candidates.length === 1 ? "y" : "ies"}.`);
      error.report = missingReport;
      throw error;
    }
    await plugin.reconcileHouseImageEntries();
    const plan = plugin.buildHouseFilesystemMigrationPlan();
    if (!plan.canApply) {
      const error = new Error(`Migration preflight found ${plan.errors.length} conflict(s).`);
      error.plan = plan;
      throw error;
    }
    const templateTarget = iconTemplatePath(plugin.iconsPath || "icons");
    const templateExisted = !!plugin.app.vault.getAbstractFileByPath(templateTarget);
    await plugin.ensureHouseIconsTemplate();
    let result;
    try {
      result = await applyHouseFilesystemMigration({ vault: plugin.app.vault, db: plugin.db, plan });
    } catch (error) {
      if (!templateExisted) {
        const createdTemplate = plugin.app.vault.getAbstractFileByPath(templateTarget);
        if (createdTemplate) try { await plugin.app.vault.delete(createdTemplate); } catch (_) {}
      }
      throw error;
    }
    plugin.houseFilesystemVersion = 2;
    await plugin.saveSettings();
    plugin.scheduleGalleryRefresh();
    plugin.refreshSidebarViews();
    plugin.refreshFullGraphPages();
    return Object.assign(result, { plan });
  }

  async ensureHouseGalleryTargetEntry(target) {
    const plugin = this.plugin;
    if (!target || target.canvasPath !== TAGSTUDIO_VAULT_FILE_SENTINEL) return null;
    const entryId = plugin.resolveFolderBackedHouseEntryId(target.nodeId);
    if (entryId !== undefined) {
      return entryId == null ? null : entryId;
    }
    const path = normalizeHouseImagePath(target.nodeId, plugin.housePath);
    if (!path || !plugin.db || !plugin.db.enabled) return null;
    plugin.queueHouseImageEntry(path);
    await plugin.flushHouseImageEntryQueue();
    const details = plugin.getEntryDetails(TAGSTUDIO_VAULT_FILE_SENTINEL, path);
    return details && details.entry ? details.entry.id : null;
  }

  isCurrentHouseGalleryAvatar(iconPath) {
    const plugin = this.plugin;
    return !!findHouseFolderEntry(
      plugin.db && plugin.db.data && plugin.db.data.entries,
      iconPath,
      plugin.housePath,
      plugin.iconsPath || "icons",
      TAGSTUDIO_VAULT_FILE_SENTINEL
    );
  }

  houseFolderPathForIcon(iconPath) {
    const plugin = this.plugin;
    const entry = findHouseFolderEntry(
      plugin.db && plugin.db.data && plugin.db.data.entries,
      iconPath,
      plugin.housePath,
      plugin.iconsPath || "icons",
      TAGSTUDIO_VAULT_FILE_SENTINEL
    );
    return entry && entry.properties && entry.properties.node_file
      || houseFolderPathForIcon(iconPath, plugin.housePath, plugin.iconsPath || "icons");
  }

  async repairHouseIconsFromClone() {
    const plugin = this.plugin;
    if (!plugin.db || !plugin.db.enabled) throw new Error("Canvas Tag Studio database is not ready.");
    const plan = await buildHouseIconRecoveryPlan({
      vault: plugin.app.vault,
      db: plugin.db,
      housePath: plugin.housePath,
      iconsPath: plugin.iconsPath || "icons",
      clonePath: "House copy 2"
    });
    if (!plan.canApply) {
      const error = new Error(`House icon recovery preflight found ${plan.errors.length} conflict(s).`);
      error.plan = plan;
      throw error;
    }
    plugin._houseFilesystemWatcherMutationDepth++;
    plugin._houseFilesystemBulkMutationDepth++;
    try {
      const result = await applyHouseIconRecovery({ vault: plugin.app.vault, db: plugin.db, plan });
      plugin.invalidateGraphNodeImageCache();
      plugin.scheduleGalleryRefresh();
      plugin.refreshSidebarViews();
      plugin.refreshFullGraphPages();
      return Object.assign(result, { plan });
    } finally {
      plugin._houseFilesystemWatcherMutationDepth--;
      plugin._houseFilesystemBulkMutationDepth--;
    }
  }

  async reconcileHouseImageEntriesAtStartup() {
    const plugin = this.plugin;
    try {
      if (plugin.houseFilesystemVersion >= 2) {
        plugin._houseFilesystemWatcherMutationDepth++;
        plugin._houseFilesystemBulkMutationDepth++;
        let result;
        try {
          result = await reconcileHouseFolderTree({
            vault: plugin.app.vault, db: plugin.db, housePath: plugin.housePath, iconsPath: plugin.iconsPath || "icons"
          });
        } finally {
          plugin._houseFilesystemWatcherMutationDepth--;
          plugin._houseFilesystemBulkMutationDepth--;
        }
        if (result && result.ok === false && (result.reason === "missing_house_root" || result.reason === "backing_store_out_of_sync")) {
          const detail = result.reason === "missing_house_root"
            ? "the House root Entry is missing from the database"
            : `${result.missing || 0} missing Entries, ${result.invalidAvatars || 0} invalid avatar mappings, and ${result.missingIcons || 0} missing icons were found across ${result.scanned} House folders`;
          const message = `Canvas Tag Studio: ${detail}, so the House hierarchy was not reconciled. The database looks out of sync with the vault — if tagstudio_compat.json was edited outside Obsidian, run "LadybugDB: Overwrite database from tagstudio_compat.json" from the command palette, then reload the plugin.`;
          console.error(message);
          new import_obsidian.Notice(message, 30000);
        } else if (result && Array.isArray(result.failed) && result.failed.length) {
          const preview = result.failed.slice(0, 10);
          const details = preview.map((item, index) => {
            const folderPath = String(item && item.folderPath || plugin.housePath || "House");
            const message = String(item && item.error || "Unknown reconciliation error.");
            return `${index + 1}. ${folderPath}: ${message}`;
          }).join("\n");
          console.warn(`Canvas Tag Studio: ${result.failed.length} House folder(s) could not be reconciled at startup. Showing the first ${preview.length}:\n${details}`);
          const firstPath = String(preview[0] && preview[0].folderPath || plugin.housePath || "House");
          new import_obsidian.Notice(`Canvas Tag Studio: ${result.failed.length} House folder(s) need reconciliation. First: ${firstPath}. See the console for details.`, 12000);
        }
        if (result && Array.isArray(result.iconConflicts) && result.iconConflicts.length) {
          const conflictDetails = result.iconConflicts.map((item, index) => {
            const names = (item.candidates || []).map((path) => String(path || "").split("/").pop());
            return `${index + 1}. ${item.folderPath}: ${names.join(", ")} (kept "${String(item.keptIconPath || "").split("/").pop()}")`;
          }).join("\n");
          console.warn(`Canvas Tag Studio: ${result.iconConflicts.length} House folder(s) have conflicting icon files in ${plugin.iconsPath || "icons"}:\n${conflictDetails}`);
          const first = result.iconConflicts[0];
          const firstNames = (first.candidates || []).map((path) => String(path || "").split("/").pop()).join(", ");
          new import_obsidian.Notice(
            `Canvas Tag Studio: ${result.iconConflicts.length} House folder(s) have multiple candidate icons in ${plugin.iconsPath || "icons"}. First: "${first.folderPath}" (${firstNames}). Remove or rename the extra file(s) to resolve. See the console for the full list.`,
            15000
          );
        }
        return result;
      }
      return await plugin.reconcileHouseImageEntries();
    } catch (error) {
      console.error("Canvas Tag Studio could not reconcile House images at startup:", error);
      return null;
    }
  }

  scheduleHouseStartupReconciliation(delay = 250) {
    const plugin = this.plugin;
    if (plugin._tagStudioUnloading) return;
    if (plugin._houseStartupReconcileTimer) return;
    if (plugin._houseStartupReconcilePromise) {
      plugin._houseStartupReconcilePending = true;
      return;
    }
    plugin._houseStartupReconcileTimer = globalThis.setTimeout(() => {
      plugin._houseStartupReconcileTimer = null;
      if (plugin._tagStudioUnloading || !plugin.db || !plugin.db.enabled) return;
      const projection = plugin.db.data;
      plugin._houseStartupReconcilePromise = plugin.reconcileHouseImageEntriesAtStartup()
        .then((result) => {
          // A no-op startup scan must not tear down a gallery that just opened.
          // Frozen Ladybug projections change identity on commits. Mutable
          // fallback stores and partial/unknown outcomes keep the full refresh.
          const unchanged = plugin.db?.fallbackMode === 'ladybugdb' && Object.isFrozen(projection)
            && plugin.db.data === projection
            && result?.ok === true && Array.isArray(result.created) && !result.created.length
            && Array.isArray(result.deleted) && !result.deleted.length
            && Array.isArray(result.relocations) && !result.relocations.length;
          if (!unchanged) plugin.scheduleGalleryRefresh();
          return result;
        })
        .catch((error) => console.error("Canvas Tag Studio deferred House reconciliation failed:", error))
        .finally(() => {
          plugin._houseStartupReconcilePromise = null;
          if (plugin._houseStartupReconcilePending && !plugin._tagStudioUnloading) {
            plugin._houseStartupReconcilePending = false;
            plugin.scheduleHouseStartupReconciliation(200);
          }
        });
    }, Math.max(0, Number(delay) || 0));
  }

  _houseFolderEventSignature(folder) {
    const plugin = this.plugin;
    if (!folder || !Array.isArray(folder.children)) return "";
    const rootPath = plugin.normalizeVaultPath(folder.path);
    const parts = [];
    const visit = (item) => {
      for (const child of item.children || []) {
        const childPath = plugin.normalizeVaultPath(child && child.path);
        const relative = childPath.startsWith(`${rootPath}/`) ? childPath.slice(rootPath.length + 1) : childPath;
        if (!relative) continue;
        const isFolder = Array.isArray(child && child.children);
        parts.push(`${isFolder ? "folder" : "file"}:${relative}`);
        if (isFolder) visit(child);
      }
    };
    visit(folder);
    return parts.length ? parts.sort().join("\n") : "";
  }

  async handleHouseFolderCreate(file) {
    const plugin = this.plugin;
    if (plugin.houseFilesystemVersion < 2 || !file || !Array.isArray(file.children)) return false;
    const eventMetadata = { signature: plugin._houseFolderEventSignature(file) };
    const claimedOldPath = plugin._houseFolderMoveCorrelator.claimForCreate(file.name)
      || plugin._houseFolderMoveCorrelator.claimRenameForCreate(file.path, file.name, eventMetadata);
    if (claimedOldPath && plugin.normalizeVaultPath(claimedOldPath) !== plugin.normalizeVaultPath(file.path)) {
      const renamed = await plugin._tryResolveHouseFolderMove(claimedOldPath, file.path);
      if (renamed) return true;
      // The claimed pending delete no longer maps to a live Entry - most likely
      // an ancestor folder's own delete+create pairing already cascaded plugin
      // exact path via its own rename. Fall through to the normal create path
      // below, which is idempotent when the Entry/icon already exist.
    }
    const duplicate = duplicateHouseFolderName(plugin.db, plugin.housePath, file.path);
    const duplicatePath = duplicate && plugin.normalizeVaultPath(duplicate.properties && duplicate.properties.node_file || duplicate.node_id);
    if (duplicatePath && duplicatePath !== plugin.normalizeVaultPath(file.path)) {
      if (!plugin.app.vault.getAbstractFileByPath(duplicatePath)) {
        const renamed = await plugin._tryResolveHouseFolderMove(duplicatePath, file.path);
        if (renamed) return true;
      }
    }
    // Defer every unmatched folder create. Some filesystem adapters report a
    // name-changing rename as create(newName) followed by delete(oldName).
    // Creating immediately would allocate a new Entry and template avatar.
    const createdPath = plugin.normalizeVaultPath(file.path);
    plugin._houseFolderMoveCorrelator.registerCreate(createdPath, file.name, () => {
      void plugin._performHouseFolderCreate(createdPath).catch((error) => {
        console.error("Canvas Tag Studio could not attach a deferred House folder:", error);
      });
    }, eventMetadata);
    return true;
  }

  async _performHouseFolderCreate(folderPath) {
    const plugin = this.plugin;
    const file = plugin.app.vault.getAbstractFileByPath(plugin.normalizeVaultPath(folderPath));
    if (!file || !Array.isArray(file.children)) return false;
    plugin._houseFilesystemWatcherMutationDepth++;
    let result;
    try {
      result = await syncCreatedHouseFolder({ vault: plugin.app.vault, db: plugin.db, housePath: plugin.housePath, iconsPath: plugin.iconsPath || "icons", folderPath: file.path });
    } finally { plugin._houseFilesystemWatcherMutationDepth--; }
    if (result && result.reason === "duplicate_name") {
      if (file.children.length === 0) try { await plugin.app.vault.delete(file); } catch (_) {}
      new import_obsidian.Notice(`House folder name "${file.name}" is already in use. The empty duplicate folder was removed.`, 10000);
    }
    if (result && result.ok) {
      plugin.notifyHouseIconConflicts(result);
      plugin.scheduleGalleryRefresh(); plugin.refreshSidebarViews(); plugin.refreshFullGraphPages();
    }
    return !!(result && result.ok);
  }

  notifyHouseIconConflicts(result) {
    const plugin = this.plugin;
    if (!result || !Array.isArray(result.iconConflicts) || !result.iconConflicts.length) return;
    const kept = String(result.iconPath || "").split("/").pop();
    const extras = result.iconConflicts.map((path) => String(path || "").split("/").pop()).join(", ");
    new import_obsidian.Notice(
      `Multiple images named "${plugin.normalizeVaultPath(result.folderPath).split("/").pop()}" exist in ${plugin.iconsPath || "icons"} (${kept}, ${extras}). Used "${kept}" as the avatar; rename or remove the other file(s) to resolve the conflict.`,
      15000
    );
  }

  queueHouseIconCreate(iconPath) {
    const plugin = this.plugin;
    return plugin._houseIconCreateQueue.enqueue(plugin.normalizeVaultPath(iconPath));
  }

  async _handleQueuedHouseIconCreate(iconPath) {
    const plugin = this.plugin;
    // Folder/graph creation writes its icon before publishing the Entry. Wait
    // for that owner to commit before deciding whether plugin is a new image.
    // Keep real batch imports queued rather than dropping them during a write.
    while (plugin._houseFilesystemWatcherMutationDepth || plugin._houseFilesystemBulkMutationDepth) {
      if (plugin._tagStudioUnloading) return false;
      await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
    }
    if (plugin._tagStudioUnloading) return false;
    const file = plugin.app.vault.getAbstractFileByPath(plugin.normalizeVaultPath(iconPath));
    if (!file || Array.isArray(file.children)) return false;
    return plugin.handleHouseIconCreate(file);
  }

  async handleHouseIconCreate(file) {
    const plugin = this.plugin;
    if (plugin.houseFilesystemVersion < 2 || !file || Array.isArray(file.children)) return false;
    // A queued icon may already be the avatar of a managed folder, either
    // because plugin plugin wrote the placeholder itself or because an earlier
    // queue entry adopted it. Nothing is left to attach, and reporting it as a
    // duplicate name would be misleading.
    if (plugin.isCurrentHouseGalleryAvatar(file.path)) return false;
    plugin._houseFilesystemWatcherMutationDepth++;
    try {
      const result = await syncCreatedTopLevelHouseIcon({
        vault: plugin.app.vault, db: plugin.db, housePath: plugin.housePath,
        iconsPath: plugin.iconsPath || "icons",
        destinationName: plugin.newHouseIconDestinationName,
        iconPath: file.path
      });
      if (result && result.reason === "icon_extension_conflict") {
        const keptName = String(result.keptIconPath || "").split("/").pop();
        const newName = String(result.conflictingIconPath || file.path || "").split("/").pop();
        new import_obsidian.Notice(
          `"${newName}" conflicts with the existing avatar "${keptName}" for House folder "${result.folderPath ? result.folderPath.split("/").pop() : file.basename || file.name}". Kept "${keptName}"; rename or remove "${newName}" to resolve.`,
          15000
        );
      } else if (result && result.reason === "duplicate_name") {
        new import_obsidian.Notice(`An Entry named "${file.basename || file.name}" already exists. The new icon was left unassigned.`, 10000);
      } else if (result && result.reason === "invalid_name") {
        new import_obsidian.Notice(`Icon name "${result.requestedName}" is not a valid House folder name. Rename it to "${result.sanitizedName}" to create an Entry.`, 10000);
      } else if (result && result.reason === "unmanaged_destination") {
        new import_obsidian.Notice(`New icon destination "${result.destinationPath}" must be an existing managed House folder.`, 10000);
      } else if (result && result.reason === "invalid_destination") {
        new import_obsidian.Notice(`New icon destination must be House Path or a folder inside it.`, 10000);
      } else if (result && result.reason === "destination_name_not_found") {
        new import_obsidian.Notice(`No managed House folder named "${result.destinationName}" was found for new icons.`, 10000);
      } else if (result && result.reason === "ambiguous_destination_name") {
        new import_obsidian.Notice(`More than one managed House folder is named "${result.destinationName}". Rename one before creating new icons.`, 10000);
      } else if (result && result.reason === "invalid_destination_name") {
        new import_obsidian.Notice("New icon folder destination must be a folder name, not a path.", 10000);
      }
      if (result && result.ok) {
        plugin.notifyHouseIconConflicts(result);
        plugin.scheduleGalleryRefresh(); plugin.refreshSidebarViews(); plugin.refreshFullGraphPages();
      }
      return !!(result && result.ok);
    } finally {
      plugin._houseFilesystemWatcherMutationDepth--;
    }
  }

  async _tryResolveHouseFolderMove(oldPath, newPath) {
    const plugin = this.plugin;
    plugin._houseFilesystemWatcherMutationDepth++;
    let result;
    try {
      result = await syncRenamedHouseFolder({
        vault: plugin.app.vault, db: plugin.db, housePath: plugin.housePath, iconsPath: plugin.iconsPath || "icons", oldPath, newPath,
        suppressIconRename: (oldIcon, newIcon) => {
          const iconEventKey = `${plugin.normalizeVaultPath(oldIcon)}\u0000${plugin.normalizeVaultPath(newIcon)}`;
          plugin._suppressedHouseIconRenames.add(iconEventKey);
        }
      });
    } catch (error) {
      console.error("Canvas Tag Studio could not resolve a House folder move-undo as a rename:", error);
      if (error && error.code === "icon_destination_collision") {
        await plugin._rollbackHouseFolderAfterIconCollision(oldPath, newPath);
        new import_obsidian.Notice(`House move was rolled back because both icon locations contain different real images. Resolve the icon collision at "${error.destinationPath}" and try again.`, 15000);
      }
      result = null;
    } finally { plugin._houseFilesystemWatcherMutationDepth--; }
    if (result && result.ok) { plugin.scheduleGalleryRefresh(); plugin.refreshSidebarViews(); plugin.refreshFullGraphPages(); }
    return !!(result && result.ok);
  }

  async _rollbackHouseFolderAfterIconCollision(oldPath, newPath) {
    const plugin = this.plugin;
    const oldFolderPath = plugin.normalizeVaultPath(oldPath);
    const newFolderPath = plugin.normalizeVaultPath(newPath);
    const newFolder = plugin.app.vault.getAbstractFileByPath(newFolderPath);
    if (!newFolder || !Array.isArray(newFolder.children) || plugin.app.vault.getAbstractFileByPath(oldFolderPath)) return false;
    const rollbackKey = `${newFolderPath}\u0000${oldFolderPath}`;
    plugin._suppressedHouseFolderRenames.add(rollbackKey);
    try {
      await plugin.app.vault.rename(newFolder, oldFolderPath);
      return true;
    } catch (rollbackError) {
      plugin._suppressedHouseFolderRenames.delete(rollbackKey);
      console.error("Canvas Tag Studio could not roll back a House folder after an icon collision:", rollbackError);
      return false;
    }
  }

  async handleHouseFolderRename(file, oldPath) {
    const plugin = this.plugin;
    if (plugin.houseFilesystemVersion < 2 || !file || !Array.isArray(file.children)) return false;
    const eventKey = `${plugin.normalizeVaultPath(oldPath)}\u0000${plugin.normalizeVaultPath(file.path)}`;
    if (plugin._suppressedHouseFolderRenames.delete(eventKey)) return true;
    plugin._houseFilesystemWatcherMutationDepth++;
    let result;
    try {
      result = await syncRenamedHouseFolder({
        vault: plugin.app.vault, db: plugin.db, housePath: plugin.housePath, iconsPath: plugin.iconsPath || "icons", oldPath, newPath: file.path,
        suppressIconRename: (oldIcon, newIcon) => {
          const iconEventKey = `${plugin.normalizeVaultPath(oldIcon)}\u0000${plugin.normalizeVaultPath(newIcon)}`;
          plugin._suppressedHouseIconRenames.add(iconEventKey);
        }
      });
    } catch (error) {
      console.error("Canvas Tag Studio could not synchronize a House folder rename:", error);
      if (error && error.code === "icon_destination_collision") {
        await plugin._rollbackHouseFolderAfterIconCollision(oldPath, file.path);
        new import_obsidian.Notice(`House move was rolled back because both icon locations contain different real images. Resolve the icon collision at "${error.destinationPath}" and try again.`, 15000);
      }
      result = { ok: false, reason: error && error.code || "rename_failed", error };
    } finally { plugin._houseFilesystemWatcherMutationDepth--; }
    if (result && result.reason === "duplicate_name") {
      const rollbackKey = `${plugin.normalizeVaultPath(file.path)}\u0000${plugin.normalizeVaultPath(oldPath)}`;
      plugin._suppressedHouseFolderRenames.add(rollbackKey);
      try { await plugin.app.vault.rename(file, oldPath); } catch (_) { plugin._suppressedHouseFolderRenames.delete(rollbackKey); }
      new import_obsidian.Notice(`House folder name "${file.name}" is already in use. The rename was rolled back.`, 10000);
    }
    if (result && result.ok) { plugin.scheduleGalleryRefresh(); plugin.refreshSidebarViews(); plugin.refreshFullGraphPages(); }
    return !!(result && result.ok);
  }

  async handleHouseFolderDelete(file) {
    const plugin = this.plugin;
    if (plugin.houseFilesystemVersion < 2 || !file || !Array.isArray(file.children)) return false;
    const folderPath = file.path;
    const basename = file.name;
    const eventMetadata = { signature: plugin._houseFolderEventSignature(file) };
    const claimedNewPath = plugin._houseFolderMoveCorrelator.claimForDelete(basename)
      || plugin._houseFolderMoveCorrelator.claimRenameForDelete(folderPath, basename, eventMetadata);
    if (claimedNewPath && plugin.normalizeVaultPath(claimedNewPath) !== plugin.normalizeVaultPath(folderPath)) {
      const renamed = await plugin._tryResolveHouseFolderMove(folderPath, claimedNewPath);
      if (!renamed) {
        console.warn(`Canvas Tag Studio deferred the House move from "${folderPath}" to "${claimedNewPath}" for startup reconciliation.`);
        new import_obsidian.Notice(`House move for "${basename}" will be repaired during reconciliation.`, 10000);
      }
      return true;
    }
    // Defer the real deletion for a short grace period rather than running it
    // immediately: macOS Finder's Undo of a folder move can surface to Obsidian
    // as plugin delete followed shortly by a create at the original path instead
    // of a single "rename" event. If a matching create claims plugin pending
    // delete in time, handleHouseFolderCreate resolves the pair as a rename
    // instead, preserving the Entry's tags/relations and real icon.
    plugin._houseFolderMoveCorrelator.registerDelete(folderPath, basename, () => {
      void plugin._performHouseFolderDelete(folderPath).catch((error) => {
        console.error("Canvas Tag Studio could not synchronize a House folder deletion:", error);
      });
    }, eventMetadata);
    return true;
  }

  async _performHouseFolderDelete(folderPath) {
    const plugin = this.plugin;
    plugin._houseFilesystemWatcherMutationDepth++;
    let result;
    try {
      result = await syncDeletedHouseFolder({ vault: plugin.app.vault, db: plugin.db, housePath: plugin.housePath, iconsPath: plugin.iconsPath || "icons", folderPath });
    } finally { plugin._houseFilesystemWatcherMutationDepth--; }
    if (result && result.ok) { plugin.scheduleGalleryRefresh(); plugin.refreshSidebarViews(); plugin.refreshFullGraphPages(); }
    return !!(result && result.ok);
  }
}

module.exports = { HouseSyncController };
