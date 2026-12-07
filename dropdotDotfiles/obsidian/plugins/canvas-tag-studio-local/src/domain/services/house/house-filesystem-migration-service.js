const { normalizeGalleryPath, isPathInGalleryFolder } = require("../../../gallery/gallery-path.js");
const crypto = require("crypto");
const { normalizeEntryAvatar, entryAvatarFromProperties, writeEntryAvatarProperties } = require("../../utils/entry-avatar.js");
const { entryVaultFilePath } = require("../../utils/entry-vault-path.js");
const { isGraphNodeImagePath } = require("../../utils/graph-node-image.js");
const {
  pathBasename, pathExtension, stripPathExtension, iconPathForHouseFolder, iconTemplatePath
} = require("../../utils/house-icon-path.js");

function rawAvatarPath(entry) {
  const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
  return avatar && avatar.imagePath || "";
}

function sanitizeHousePathSegment(value, fallback = "unnamed") {
  const sanitized = String(value == null ? "" : value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").trim();
  return !sanitized || sanitized === "." || sanitized === ".." ? fallback : sanitized;
}

function sourceAvatarPath(entry, existingFiles) {
  const candidates = [rawAvatarPath(entry), entryVaultFilePath(entry)]
    .map(normalizeGalleryPath).filter((path) => path && isGraphNodeImagePath(path));
  return candidates.find((path) => existingFiles.has(path)) || candidates[0] || "";
}

function entryFolderName(entry, sourcePath) {
  const avatarName = stripPathExtension(pathBasename(sourcePath));
  return sanitizeHousePathSegment(avatarName || (entry && entry.name), `entry-${String(entry && entry.id || "").slice(0, 8)}`);
}

function buildHouseFilesystemMigrationPlan(options = {}) {
  const housePath = normalizeGalleryPath(options.housePath);
  const iconsPath = normalizeGalleryPath(options.iconsPath || "icons");
  if (!housePath) throw new Error("House Path is required.");
  if (!iconsPath || iconsPath === housePath || isPathInGalleryFolder(iconsPath, housePath) || isPathInGalleryFolder(housePath, iconsPath)) {
    throw new Error("Icons Path must be separate from House Path.");
  }

  const entries = (options.entries || []).filter((entry) => entry && entry.id != null);
  const entryById = new Map(entries.map((entry) => [String(entry.id), entry]));
  const containsRelation = String(options.containsRelation || "contains");
  const outgoing = new Map(), incoming = new Map();
  for (const edge of options.edges || []) {
    if (!edge || String(edge.relation_type || "") !== containsRelation) continue;
    const source = String(edge.source_id), target = String(edge.target_id);
    if (!entryById.has(source) || !entryById.has(target)) continue;
    if (!outgoing.has(source)) outgoing.set(source, []);
    if (!incoming.has(target)) incoming.set(target, []);
    outgoing.get(source).push(target);
    incoming.get(target).push(source);
  }

  const houseEntry = entries.find((entry) => normalizeGalleryPath(entryVaultFilePath(entry)) === housePath)
    || entries.find((entry) => String(entry.name || "").trim().toLocaleLowerCase() === pathBasename(housePath).toLocaleLowerCase());
  if (!houseEntry) throw new Error(`No Entry represents House Path "${housePath}".`);
  const rootId = String(houseEntry.id);
  const existingFiles = new Set((options.filePaths || []).map(normalizeGalleryPath).filter(Boolean));
  const excludedUtilityIds = new Set(entries.filter((entry) => {
    const paths = [normalizeGalleryPath(entryVaultFilePath(entry)), normalizeGalleryPath(entry && entry.properties && entry.properties.node_file)].filter(Boolean);
    return paths.some((path) => isPathInGalleryFolder(path, housePath) && existingFiles.has(path) && !isGraphNodeImagePath(path));
  }).map((entry) => String(entry.id)));
  const managedIds = new Set([rootId]);
  const visit = (id, active = new Set()) => {
    if (active.has(id) || excludedUtilityIds.has(id)) return;
    managedIds.add(id);
    const next = new Set(active).add(id);
    for (const child of outgoing.get(id) || []) visit(child, next);
  };
  visit(rootId);
  for (const entry of entries) {
    if (excludedUtilityIds.has(String(entry.id))) continue;
    const source = sourceAvatarPath(entry, existingFiles);
    const current = normalizeGalleryPath(entryVaultFilePath(entry));
    if ((source && isPathInGalleryFolder(source, housePath)) || (current && isPathInGalleryFolder(current, housePath))) managedIds.add(String(entry.id));
  }

  const errors = [], warnings = [], parentById = new Map();
  for (const id of managedIds) {
    if (id === rootId) continue;
    const parents = (incoming.get(id) || []).filter((parent) => managedIds.has(parent));
    if (parents.length > 1) errors.push({ code: "multiple_parents", entryId: id, parentIds: parents });
    parentById.set(id, parents[0] || rootId);
    if (!parents.length) warnings.push({ code: "attached_orphan_to_house", entryId: id, parentId: rootId });
  }

  const sourceById = new Map(), nameById = new Map(), globalNames = new Map();
  for (const id of managedIds) {
    if (id === rootId) continue;
    const entry = entryById.get(id), source = sourceAvatarPath(entry, existingFiles), name = entryFolderName(entry, source);
    sourceById.set(id, source); nameById.set(id, name);
    const key = name.toLocaleLowerCase();
    if (!globalNames.has(key)) globalNames.set(key, []);
    globalNames.get(key).push(id);
    const requested = stripPathExtension(pathBasename(source)) || String(entry && entry.name || "");
    if (name !== requested) errors.push({ code: "invalid_folder_name", entryId: id, requestedName: requested, sanitizedName: name });
    if (source && !existingFiles.has(source)) errors.push({ code: "missing_source", entryId: id, path: source });
  }
  for (const [name, ids] of globalNames) if (ids.length > 1) errors.push({ code: "duplicate_folder_name", name, entryIds: ids });

  const folderById = new Map([[rootId, housePath]]), resolving = new Set();
  const resolveFolder = (id) => {
    if (folderById.has(id)) return folderById.get(id);
    if (resolving.has(id)) { errors.push({ code: "contains_cycle", entryId: id }); return ""; }
    resolving.add(id);
    const parentPath = resolveFolder(parentById.get(id) || rootId);
    const folder = parentPath && `${parentPath}/${nameById.get(id)}`;
    resolving.delete(id);
    if (folder) folderById.set(id, folder);
    return folder;
  };
  for (const id of managedIds) if (id !== rootId) resolveFolder(id);

  const allPaths = new Set((options.allPaths || options.filePaths || []).map(normalizeGalleryPath));
  const directories = new Set([housePath, iconsPath, `${iconsPath}/_templates`]);
  const moves = [], entryUpdates = [];
  for (const id of managedIds) {
    if (id === rootId) continue;
    const entry = entryById.get(id), folderPath = folderById.get(id);
    if (!entry || !folderPath) continue;
    const sourcePath = sourceById.get(id), extension = pathExtension(sourcePath) || ".png";
    const iconPath = iconPathForHouseFolder(folderPath, housePath, iconsPath, extension);
    directories.add(folderPath);
    directories.add(iconPath.slice(0, iconPath.lastIndexOf("/")));
    if (sourcePath && sourcePath !== iconPath) moves.push({ entryId: id, oldPath: sourcePath, newPath: iconPath });
    if (!sourcePath) moves.push({ entryId: id, oldPath: iconTemplatePath(iconsPath), newPath: iconPath, copy: true, placeholder: true });
    if (allPaths.has(iconPath) && sourcePath !== iconPath) errors.push({ code: "destination_exists", entryId: id, path: iconPath });
    entryUpdates.push({ entryId: id, name: nameById.get(id), folderPath, iconPath });
  }
  const containsEdges = [...managedIds].filter((id) => id !== rootId && folderById.has(id))
    .map((id) => ({ source_id: parentById.get(id) || rootId, target_id: id, relation_type: containsRelation }));
  return {
    housePath, iconsPath, houseEntryId: rootId,
    directories: [...directories].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b)),
    moves: moves.sort((a, b) => a.newPath.localeCompare(b.newPath)), entryUpdates, containsEdges, warnings, errors,
    excludedUtilityEntries: [...excludedUtilityIds].map((entryId) => ({ entryId })),
    canApply: errors.length === 0,
    stats: { entries: entryUpdates.length, directoriesToEnsure: directories.size, filesToMove: moves.filter((move) => !move.copy).length, placeholdersToCreate: moves.filter((move) => move.copy).length }
  };
}

async function ensureVaultFolder(vault, path) {
  const normalized = normalizeGalleryPath(path);
  if (!normalized || vault.getAbstractFileByPath(normalized)) return;
  const parent = normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : "";
  if (parent) await ensureVaultFolder(vault, parent);
  if (!vault.getAbstractFileByPath(normalized)) await vault.createFolder(normalized);
}

function applyHouseFilesystemProjectionData(data, plan) {
  if (!plan || !data || !Array.isArray(plan.entryUpdates)) return false;
  const updates = new Map(plan.entryUpdates.map((update) => [String(update.entryId), update]));
  for (const entry of data.entries || []) {
    const update = updates.get(String(entry.id));
    if (!update) continue;
    if (update.structural === true) {
      entry.canvas_path = "__tagstudio_vault_file__";
      entry.node_id = "";
      entry.node_type = "folder";
      if (Object.prototype.hasOwnProperty.call(update, "name")) entry.name = String(update.name || "");
      delete entry.avatar;
      entry.properties = writeEntryAvatarProperties(Object.assign({}, entry.properties || {}, {
        node_file: String(update.folderPath),
        __tagstudio_house_structural: true
      }), null);
      continue;
    }
    const currentAvatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties) || {};
    const avatar = {
      imagePath: String(update.iconPath),
      crop: currentAvatar.crop || { x: 0, y: 0, width: 1, height: 1 },
      shape: currentAvatar.shape || "circle"
    };
    entry.canvas_path = "__tagstudio_vault_file__";
    entry.node_id = "";
    entry.node_type = "folder";
    if (Object.prototype.hasOwnProperty.call(update, "name")) entry.name = String(update.name || "");
    entry.avatar = avatar;
    const properties = Object.assign({}, entry.properties || {}, { node_file: String(update.folderPath) });
    delete properties.__tagstudio_house_structural;
    entry.properties = writeEntryAvatarProperties(properties, avatar);
  }
  const managedIds = new Set(plan.entryUpdates.map((update) => String(update.entryId)));
  const rootId = String(plan.houseEntryId || "");
  if (rootId) managedIds.add(rootId);
  const graph = data.full_graph || (data.full_graph = { nodes: [], edges: [] });
  graph.edges = (graph.edges || []).filter((edge) => String(edge.relation_type || "") !== "contains" || !managedIds.has(String(edge.target_id)));
  for (const edge of plan.containsEdges || []) {
    graph.edges.push({
      id: crypto.randomUUID(),
      source_id: String(edge.source_id), target_id: String(edge.target_id), relation_type: "contains", properties: {}
    });
  }

  return true;
}

async function applyHouseFilesystemMigration({ vault, db, plan }) {
  if (!vault || !db || !plan || !plan.canApply) throw new Error("A valid migration plan is required.");
  const rollback = [], createdDirectories = [], originalData = JSON.parse(JSON.stringify(db.data));
  try {
    for (const directory of plan.directories) {
      const existed = !!vault.getAbstractFileByPath(directory);
      await ensureVaultFolder(vault, directory);
      if (!existed && vault.getAbstractFileByPath(directory)) createdDirectories.push(directory);
    }
    for (const move of plan.moves) {
      await ensureVaultFolder(vault, move.newPath.slice(0, move.newPath.lastIndexOf("/")));
      if (move.copy) {
        const template = vault.getAbstractFileByPath(move.oldPath);
        if (!template) throw new Error(`Missing placeholder template "${move.oldPath}".`);
        await vault.createBinary(move.newPath, await vault.readBinary(template));
        rollback.push(async () => { const file = vault.getAbstractFileByPath(move.newPath); if (file) await vault.delete(file); });
      } else {
        const file = vault.getAbstractFileByPath(move.oldPath);
        if (!file) throw new Error(`Missing avatar "${move.oldPath}".`);
        await vault.rename(file, move.newPath);
        rollback.push(async () => { const current = vault.getAbstractFileByPath(move.newPath); if (current) await vault.rename(current, move.oldPath); });
      }
    }
    if (typeof db.applyHouseFilesystemProjection !== "function" || !db.applyHouseFilesystemProjection(plan)) throw new Error("Could not persist the hierarchical House projection.");
    return { ok: true, stats: plan.stats, warnings: plan.warnings };
  } catch (error) {
    db.data = originalData;
    if (typeof db._save === "function") db._save();
    for (const undo of rollback.reverse()) try { await undo(); } catch (_) { /* best effort */ }
    for (const path of createdDirectories.reverse()) {
      const directory = vault.getAbstractFileByPath(path);
      if (directory && Array.isArray(directory.children) && directory.children.length === 0) try { await vault.delete(directory); } catch (_) {}
    }
    throw error;
  }
}

module.exports = { sanitizeHousePathSegment, sourceAvatarPath, entryFolderName, buildHouseFilesystemMigrationPlan, applyHouseFilesystemProjectionData, applyHouseFilesystemMigration, ensureVaultFolder };
