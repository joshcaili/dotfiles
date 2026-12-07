const { normalizeGalleryPath, isPathInGalleryFolder } = require("../../../gallery/gallery-path.js");
const { normalizeEntryAvatar, entryAvatarFromProperties } = require("../../utils/entry-avatar.js");
const { entryVaultFilePath } = require("../../utils/entry-vault-path.js");
const { sanitizeHousePathSegment, ensureVaultFolder } = require("./house-filesystem-migration-service.js");
const { iconPathForHouseFolder, iconTemplatePath } = require("../../utils/house-icon-path.js");

function formatLocalTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function houseAvatarFilename(name, date = new Date()) {
  const base = String(name || "").trim().replace(/[\\/:*?"<>|\0]/g, "_");
  return `${base}.${formatLocalTimestamp(date)}.png`;
}

function findEntry(db, entryId) {
  return (db && db.data && db.data.entries || []).find((entry) => String(entry.id) === String(entryId)) || null;
}

function isEntryConnected(db, entryId) {
  const id = String(entryId);
  const ids = new Set([id, `entry:${id}`]);
  const data = db && db.data || {};
  const state = typeof (db && db.getFullGraphState) === "function" ? db.getFullGraphState() : data.full_graph;
  if ((state && state.edges || []).some((edge) => ids.has(String(edge.source_id)) || ids.has(String(edge.target_id)))) return true;
  return ((data.full_graph && data.full_graph.edges) || []).some((row) => String(row.source_id) === id && row.relation_type === "()");
}

function houseAvatarPathForEntry(entry, housePath, iconsPath = housePath) {
  const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
  const imagePath = avatar && avatar.imagePath;
  return imagePath && isPathInGalleryFolder(imagePath, iconsPath) ? imagePath : null;
}

async function deleteEntryAndHouseAvatar({ app, db, entryId, housePath, iconsPath = housePath }) {
  const entry = findEntry(db, entryId);
  if (!entry || typeof db.deleteEntryById !== "function") return { deleted: false, avatarDeleted: false };

  const imagePath = houseAvatarPathForEntry(entry, housePath, iconsPath);
  if (!imagePath) return { deleted: !!db.deleteEntryById(entryId), avatarDeleted: false };

  // A House image may have a separate file-backed Entry so it can appear as a
  // gallery card. Deleting the Entry through Global Edit must remove that
  // companion record as well; otherwise its orphan card survives the file
  // deletion. The avatar file is intentionally deleted even when another
  // Entry references it—the command is deleting this Entry's associated file.
  const entryIdsToDelete = new Set([String(entryId)]);
  for (const other of db.data && db.data.entries || []) {
    if (entryVaultFilePath(other) === imagePath) entryIdsToDelete.add(String(other.id));
  }
  let deleted = false;
  if (db.runGraphEditBatch) deleted = db.runGraphEditBatch("Delete linked House entries", staged => {
    let changed = false;
    for (const id of entryIdsToDelete) changed = staged.deleteEntryById(id) || changed;
    return changed;
  });
  else for (const id of entryIdsToDelete) if (db.deleteEntryById(id)) deleted = true;
  if (!deleted) return { deleted: false, avatarDeleted: false };

  const vault = app && app.vault;
  const entryFolderPath = entryVaultFilePath(entry);
  const hierarchicalFolder = iconsPath !== housePath && isPathInGalleryFolder(entryFolderPath, housePath)
    ? vault && vault.getAbstractFileByPath(entryFolderPath) : null;
  const imageFile = vault && vault.getAbstractFileByPath(imagePath);
  if (!imageFile || typeof vault.delete !== "function") {
    if (hierarchicalFolder) try { await vault.delete(hierarchicalFolder, true); } catch (_) {}
    return { deleted: true, avatarDeleted: false, deletedEntryIds: [...entryIdsToDelete] };
  }
  try {
    await vault.delete(imageFile);
    if (hierarchicalFolder) await vault.delete(hierarchicalFolder, true);
    return { deleted: true, avatarDeleted: true, deletedEntryIds: [...entryIdsToDelete] };
  } catch (error) {
    console.error("[TagStudio] Could not remove House avatar while deleting Entry", error);
    return { deleted: true, avatarDeleted: false, avatarDeleteFailed: true, deletedEntryIds: [...entryIdsToDelete] };
  }
}

async function cleanupGeneratedHouseEntries({ app, db, generatedEntries }) {
  const vault = app && app.vault;
  const deletedEntryIds = [];
  const failures = [];
  const targets = [];
  for (const [entryId, imagePath] of generatedEntries || []) {
    if (isEntryConnected(db, entryId)) continue;
    const entry = findEntry(db, entryId);
    // Verify internal workflow state so this can never delete an Entry or
    // image that has since been repurposed.
    if (!entry || entryVaultFilePath(entry) !== String(imagePath || "")) continue;
    targets.push({ entryId, imagePath, entry });
  }
  if (targets.length) {
    const remove = staged => {
      for (const { entryId } of targets) {
        if (!staged.deleteEntryById(entryId)) throw new Error("Could not remove generated House Entry.");
      }
      return true;
    };
    // Filesystem compensation cannot be replayed by graph undo.
    require("../graph/graph-history-service.js").withoutGraphHistory(() => db.runGraphEditBatch
      ? db.runGraphEditBatch("Remove generated House entries", remove) : remove(db));
  }
  for (const { entryId, imagePath, entry } of targets) {
    const avatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties);
    const avatarFile = avatar && vault && vault.getAbstractFileByPath(avatar.imagePath);
    if (avatarFile && avatar.imagePath !== imagePath && typeof vault.delete === "function") {
      try { await vault.delete(avatarFile); } catch (error) { failures.push(entryId); console.error("[TagStudio] Could not remove generated House icon", error); }
    }
    const imageFile = vault && vault.getAbstractFileByPath(imagePath);
    if (imageFile && typeof vault.delete === "function") {
      try { await vault.delete(imageFile); } catch (error) { failures.push(entryId); console.error("[TagStudio] Could not remove generated House image", error); }
    }
    deletedEntryIds.push(String(entryId));
  }
  return { deletedEntryIds, failures };
}

async function createHouseEntryWithAvatar({ app, db, housePath, iconsPath, name, now = () => new Date() }) {
  const initialConnection = db._lbugConn, initialPath = db.jsonPath;
  const existingEntryIds = new Set((db.data?.entries || []).map(entry => String(entry.id)));
  const vault = app && app.vault;
  const normalizedHousePath = String(housePath || "").replace(/^\/+|\/+$/g, "");
  const entryName = String(name || "").trim();
  if (!vault || !normalizedHousePath || !entryName) throw new Error("Set a House Path before creating an Entry.");

  const normalizedIconsPath = normalizeGalleryPath(iconsPath || housePath);
  const houseFolder = vault.getAbstractFileByPath(normalizedHousePath);
  if (!houseFolder || !Array.isArray(houseFolder.children)) throw new Error(`House Path "${normalizedHousePath}" is not an existing folder.`);

  const hierarchical = normalizedIconsPath && normalizedIconsPath !== normalizedHousePath;
  const templatePath = hierarchical ? iconTemplatePath(normalizedIconsPath) : `${normalizedHousePath}/_templates/placeholder.png`;
  const template = vault.getAbstractFileByPath(templatePath);
  if (!template || template.extension !== "png") throw new Error(`House template "${templatePath}" is missing.`);

  const folderName = sanitizeHousePathSegment(entryName);
  const folderPath = `${normalizedHousePath}/${folderName}`;
  const imagePath = hierarchical
    ? iconPathForHouseFolder(folderPath, normalizedHousePath, normalizedIconsPath, ".png")
    : `${normalizedHousePath}/${houseAvatarFilename(entryName, now())}`;
  if (hierarchical && vault.getAbstractFileByPath(folderPath)) throw new Error(`House folder "${folderPath}" already exists.`);
  if (vault.getAbstractFileByPath(imagePath)) throw new Error(`House image "${imagePath}" already exists.`);

  let imageFile = null;
  let entryId = null;
  try {
    if (hierarchical) {
      await ensureVaultFolder(vault, folderPath);
      await ensureVaultFolder(vault, imagePath.slice(0, imagePath.lastIndexOf("/")));
    }
    imageFile = await vault.createBinary(imagePath, await vault.readBinary(template));
    if (db._lbugConn !== initialConnection || db.jsonPath !== initialPath || db._closed) throw new Error("The active database changed before the House Entry could save.");
    if (db.runGraphEditBatch) {
      require("../graph/graph-history-service.js").withoutGraphHistory(() => db.runGraphEditBatch("Create House entry and avatar", staged => {
        entryId = staged.ensureVaultFileEntry(hierarchical ? folderPath : imagePath);
        const existing = findEntry(staged, entryId);
        if (!entryId || !existing) throw new Error("Could not create the Entry.");
        if (hierarchical) staged.applyHouseFilesystemProjection({ houseEntryId: "",
          entryUpdates: [{ entryId, name: entryName, folderPath, iconPath: imagePath }], containsEdges: [] });
        if (!staged.updateEntryById(entryId, { name: entryName,
          properties: { ...existing.properties, __tagstudio_house_generated_avatar: true } })) throw new Error("Could not create the Entry.");
        if (!staged.updateEntryAvatar(entryId, { imagePath, crop: { x: 0, y: 0, width: 1, height: 1 }, shape: "circle" })) throw new Error("Could not set the Entry avatar.");
        return true;
      }));
      const record = findEntry(db, entryId);
      if (!record) throw new Error("Could not create the Entry.");
      return { record, nodeId: `entry:${entryId}`, label: "Entry", name: entryName,
        generatedImagePath: hierarchical ? folderPath : imagePath, iconPath: imagePath };
    }
    if (typeof db.ensureVaultFileEntry !== "function") throw new Error("Could not create the Entry.");
    entryId = db.ensureVaultFileEntry(hierarchical ? folderPath : imagePath);
    const existingEntry = findEntry(db, entryId);
    if (hierarchical && existingEntry && typeof db.applyHouseFilesystemProjection === "function") {
      db.applyHouseFilesystemProjection({
        houseEntryId: "",
        entryUpdates: [{ entryId, name: entryName, folderPath, iconPath: imagePath }],
        containsEdges: []
      });
    }
    if (!entryId || !existingEntry || typeof db.updateEntryById !== "function" || !db.updateEntryById(entryId, {
      name: entryName,
      properties: Object.assign({}, existingEntry.properties || {}, { __tagstudio_house_generated_avatar: true })
    })) {
      throw new Error("Could not create the Entry.");
    }

    const avatar = { imagePath, crop: { x: 0, y: 0, width: 1, height: 1 }, shape: "circle" };
    if (typeof db.updateEntryAvatar !== "function" || !db.updateEntryAvatar(entryId, avatar)) throw new Error("Could not set the Entry avatar.");
    const record = findEntry(db, entryId);
    if (!record) throw new Error("Could not create the Entry.");
    return { record, nodeId: `entry:${entryId}`, label: "Entry", name: entryName, generatedImagePath: hierarchical ? folderPath : imagePath, iconPath: imagePath };
  } catch (error) {
    if (entryId != null && !existingEntryIds.has(String(entryId)) && db._lbugConn === initialConnection
      && db.jsonPath === initialPath && findEntry(db, entryId) && typeof db.deleteEntryById === "function") {
      try { db.deleteEntryById(entryId); }
      catch (cleanupError) { console.error("[TagStudio] Could not remove House Entry after failed creation", cleanupError); }
    }
    if (imageFile && typeof vault.delete === "function") {
      try { await vault.delete(imageFile); } catch (cleanupError) { console.error("[TagStudio] Could not remove House avatar after failed Entry creation", cleanupError); }
    }
    if (hierarchical) {
      const folder = vault.getAbstractFileByPath(folderPath);
      if (folder && Array.isArray(folder.children) && folder.children.length === 0) try { await vault.delete(folder); } catch (_) {}
    }
    throw error;
  }
}

module.exports = {
  formatLocalTimestamp,
  houseAvatarFilename,
  isEntryConnected,
  houseAvatarPathForEntry,
  deleteEntryAndHouseAvatar,
  cleanupGeneratedHouseEntries,
  createHouseEntryWithAvatar
};
