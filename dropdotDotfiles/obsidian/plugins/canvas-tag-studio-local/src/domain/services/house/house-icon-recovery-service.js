const crypto = require("crypto");
const { normalizeGalleryPath } = require("../../../gallery/gallery-path.js");
const { normalizeEntryAvatar, entryAvatarFromProperties } = require("../../utils/entry-avatar.js");
const { entryVaultFilePath } = require("../../utils/entry-vault-path.js");
const { pathBasename, pathExtension, stripPathExtension, houseFolderPathForIcon, iconTemplatePath } = require("../../utils/house-icon-path.js");
const { sanitizeHousePathSegment } = require("./house-filesystem-migration-service.js");

const APPROVED_STALE_ENTRY_NAMES = new Set([
  "IMG_20260827_224903",
  "IMG_20260827_224956",
  "IMG_20260827_225248",
  "IMG_20260827_225455",
  "IMG_20260827_225638"
]);

function avatarPath(entry) {
  const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
  return normalizeGalleryPath(avatar && avatar.imagePath);
}

function isFolderEntry(entry, housePath) {
  const folder = normalizeGalleryPath(entryVaultFilePath(entry));
  return !!entry && entry.node_type === "folder" && folder && folder !== normalizeGalleryPath(housePath)
    && folder.startsWith(`${normalizeGalleryPath(housePath)}/`);
}

function isSameBytes(left, right) {
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
  return true;
}

function imageFilesUnder(root) {
  const result = [];
  const visit = (item) => {
    if (!item) return;
    if (Array.isArray(item.children)) {
      if (item.name === ".TagStudio") return;
      for (const child of item.children) visit(child);
      return;
    }
    if (/\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(String(item.path || ""))) result.push(item);
  };
  visit(root);
  return result;
}

async function buildHouseIconRecoveryPlan({ vault, db, housePath, iconsPath, clonePath = "House copy 2" }) {
  if (!vault || !db || !db.data) throw new Error("Canvas Tag Studio database is not ready.");
  const normalizedHouse = normalizeGalleryPath(housePath);
  const normalizedIcons = normalizeGalleryPath(iconsPath || "icons");
  const normalizedClone = normalizeGalleryPath(clonePath);
  const cloneRoot = vault.getAbstractFileByPath(normalizedClone);
  const template = vault.getAbstractFileByPath(iconTemplatePath(normalizedIcons));
  if (!cloneRoot || !Array.isArray(cloneRoot.children)) throw new Error(`Clone folder \"${normalizedClone}\" is not available.`);
  if (!template) throw new Error(`Missing placeholder template \"${iconTemplatePath(normalizedIcons)}\".`);

  const originalsByName = new Map();
  for (const file of imageFilesUnder(cloneRoot)) {
    const key = sanitizeHousePathSegment(pathBasename(stripPathExtension(file.path))).toLocaleLowerCase();
    if (!originalsByName.has(key)) originalsByName.set(key, []);
    originalsByName.get(key).push(file);
  }
  const templateBytes = await vault.readBinary(template);
  const entries = (db.data.entries || []).filter((entry) => isFolderEntry(entry, normalizedHouse));
  const errors = [];
  const restore = [];
  const deletedEntries = [];
  const entryByFolder = new Map(entries.map((entry) => [normalizeGalleryPath(entryVaultFilePath(entry)), entry]));

  for (const entry of entries) {
    const folderPath = normalizeGalleryPath(entryVaultFilePath(entry));
    const iconPath = avatarPath(entry);
    if (APPROVED_STALE_ENTRY_NAMES.has(String(entry.name))) {
      const folder = vault.getAbstractFileByPath(folderPath);
      if (folder && (!Array.isArray(folder.children) || folder.children.length)) {
        errors.push({ code: "stale_entry_folder_not_empty", entryId: String(entry.id), folderPath });
      }
      deletedEntries.push({ entryId: String(entry.id), name: entry.name, folderPath, avatarPath: iconPath });
      continue;
    }
    if (!iconPath || houseFolderPathForIcon(iconPath, normalizedHouse, normalizedIcons) !== folderPath) {
      errors.push({ code: "invalid_avatar_mapping", entryId: String(entry.id), folderPath, avatarPath: iconPath });
      continue;
    }
    const key = pathBasename(stripPathExtension(iconPath)).toLocaleLowerCase();
    const matches = originalsByName.get(key) || [];
    if (matches.length !== 1) {
      errors.push({ code: matches.length ? "ambiguous_clone_source" : "missing_clone_source", entryId: String(entry.id), folderPath, avatarPath: iconPath, sources: matches.map((file) => file.path) });
      continue;
    }
    const source = matches[0];
    if (pathExtension(source.path).toLocaleLowerCase() !== pathExtension(iconPath).toLocaleLowerCase()) {
      errors.push({ code: "extension_mismatch", entryId: String(entry.id), sourcePath: source.path, avatarPath: iconPath });
      continue;
    }
    const target = vault.getAbstractFileByPath(iconPath);
    let targetState = "missing";
    if (target) {
      const sourceBytes = await vault.readBinary(source);
      const targetBytes = await vault.readBinary(target);
      if (isSameBytes(sourceBytes, targetBytes)) targetState = "original";
      else if (isSameBytes(targetBytes, templateBytes)) targetState = "template";
      else targetState = "original";
    }
    if (targetState === "original") {
      const sourceBytes = await vault.readBinary(source);
      const targetBytes = await vault.readBinary(target);
      if (!isSameBytes(sourceBytes, targetBytes)) errors.push({ code: "non_template_collision", entryId: String(entry.id), sourcePath: source.path, avatarPath: iconPath });
      continue;
    }
    restore.push({ entryId: String(entry.id), name: entry.name, folderPath, sourcePath: source.path, targetPath: iconPath, targetState });
  }

  const staleTemplates = [];
  const managedEntries = new Map(entries.map((entry) => [normalizeGalleryPath(entryVaultFilePath(entry)), entry]));
  for (const file of imageFilesUnder(vault.getAbstractFileByPath(normalizedIcons))) {
    if (file.path === iconTemplatePath(normalizedIcons)) continue;
    const bytes = await vault.readBinary(file);
    if (!isSameBytes(bytes, templateBytes)) continue;
    const mappedFolder = houseFolderPathForIcon(file.path, normalizedHouse, normalizedIcons);
    const mappedEntry = managedEntries.get(mappedFolder);
    const deleted = mappedEntry && APPROVED_STALE_ENTRY_NAMES.has(String(mappedEntry.name));
    if (mappedEntry && (deleted || avatarPath(mappedEntry) !== file.path)) staleTemplates.push({ path: file.path, entryId: String(mappedEntry.id), deleted });
  }

  return {
    housePath: normalizedHouse, iconsPath: normalizedIcons, clonePath: normalizedClone,
    restore, deletedEntries, staleTemplates, errors, canApply: errors.length === 0,
    stats: { entriesToRestore: restore.length, entriesToDelete: deletedEntries.length, templateFilesToRemove: staleTemplates.length }
  };
}

function applyHouseIconRecoveryData(data, plan) {
  if (!data || !plan || !plan.canApply) return false;
  const ids = new Set((plan.deletedEntries || []).map((item) => String(item.entryId)));
  data.entries = (data.entries || []).filter((entry) => !ids.has(String(entry.id)));
  for (const key of ["fields", "tag_entries", "tag_compositions", "tag_entry_attribute_flags"]) {
    if (Array.isArray(data[key])) data[key] = data[key].filter((row) => !ids.has(String(row && row.entry_id)));
  }
  if (data.full_graph && typeof data.full_graph === "object") {
    data.full_graph.nodes = (data.full_graph.nodes || []).filter((node) => !ids.has(String(node && node.id)));
    data.full_graph.edges = (data.full_graph.edges || []).filter((edge) => !ids.has(String(edge && edge.source_id)) && !ids.has(String(edge && edge.target_id)));
  }
  return true;
}

async function applyHouseIconRecovery({ vault, db, plan }) {
  if (!plan || !plan.canApply) throw new Error("A valid House icon recovery plan is required.");
  const restored = [], removed = [], removedFolders = [];
  const rollback = [];
  try {
    for (const item of plan.restore) {
      const source = vault.getAbstractFileByPath(item.sourcePath);
      const existing = vault.getAbstractFileByPath(item.targetPath);
      if (!source) throw new Error(`Original avatar \"${item.sourcePath}\" disappeared during recovery.`);
      const bytes = await vault.readBinary(source);
      if (existing) {
        const before = await vault.readBinary(existing);
        await vault.modifyBinary(existing, bytes);
        rollback.push(async () => { const file = vault.getAbstractFileByPath(item.targetPath); if (file) await vault.modifyBinary(file, before); });
      } else {
        const directory = item.targetPath.slice(0, item.targetPath.lastIndexOf("/"));
        const { ensureVaultFolder } = require("./house-filesystem-migration-service.js");
        await ensureVaultFolder(vault, directory);
        await vault.createBinary(item.targetPath, bytes);
        rollback.push(async () => { const file = vault.getAbstractFileByPath(item.targetPath); if (file) await vault.delete(file); });
      }
      restored.push(item.targetPath);
    }
    for (const item of plan.staleTemplates) {
      const file = vault.getAbstractFileByPath(item.path);
      if (!file) continue;
      const bytes = await vault.readBinary(file);
      await vault.delete(file);
      rollback.push(async () => { if (!vault.getAbstractFileByPath(item.path)) await vault.createBinary(item.path, bytes); });
      removed.push(item.path);
    }
    for (const item of plan.deletedEntries) {
      const folder = vault.getAbstractFileByPath(item.folderPath);
      if (folder) {
        if (!Array.isArray(folder.children) || folder.children.length) throw new Error(`Stale folder \"${item.folderPath}\" is no longer empty.`);
        await vault.delete(folder, true);
        rollback.push(async () => { if (!vault.getAbstractFileByPath(item.folderPath)) await vault.createFolder(item.folderPath); });
        removedFolders.push(item.folderPath);
      }
    }
    if (typeof db.applyHouseIconRecovery !== "function" || !db.applyHouseIconRecovery(plan)) throw new Error("Could not commit the House icon recovery to the database.");
    return { ok: true, restored, removed, removedFolders, stats: plan.stats };
  } catch (error) {
    for (const undo of rollback.reverse()) try { await undo(); } catch (_) { /* best effort */ }
    throw error;
  }
}

module.exports = { APPROVED_STALE_ENTRY_NAMES, buildHouseIconRecoveryPlan, applyHouseIconRecoveryData, applyHouseIconRecovery };
