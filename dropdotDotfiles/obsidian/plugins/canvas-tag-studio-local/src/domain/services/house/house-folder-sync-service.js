const { normalizeGalleryPath, isPathInGalleryFolder } = require("../../../gallery/gallery-path.js");
const { entryVaultFilePath } = require("../../utils/entry-vault-path.js");
const { normalizeEntryAvatar, entryAvatarFromProperties } = require("../../utils/entry-avatar.js");
const {
  pathBasename, pathExtension, normalizeHouseFolderPath, iconPathForHouseFolder,
  houseFolderPathForIcon, iconTemplatePath, isReservedHouseRelativePath, relativePath,
  stripPathExtension
} = require("../../utils/house-icon-path.js");
const { ensureVaultFolder, sanitizeHousePathSegment } = require("./house-filesystem-migration-service.js");

// Above this many missing Entries - and only when they are also most of the
// tree - reconciliation treats the database as out of sync rather than drifted.
const WHOLESALE_MISSING_ENTRY_LIMIT = 10000;

function houseEntryFolderPath(entry) {
  const properties = entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
  return normalizeGalleryPath(properties.node_file) || normalizeGalleryPath(entryVaultFilePath(entry));
}

function entryForFolder(db, folderPath) {
  const normalized = normalizeGalleryPath(folderPath);
  return (db && db.data && db.data.entries || []).find((entry) => houseEntryFolderPath(entry) === normalized) || null;
}

// Reconciliation repeatedly resolves the same folders. Ladybug publishes a
// deeply frozen projection after each commit, so its identity safely versions
// this local index. Mutable JSON fallback data always uses the live scan.
function createHouseFolderPathLookup(db) {
  let snapshot, byPath;
  return (folderPath) => {
    const data = db && db.data;
    if (data !== snapshot) {
      snapshot = data;
      byPath = null;
      const entries = data && data.entries;
      if (Object.isFrozen(data) && Array.isArray(entries) && Object.isFrozen(entries)
        && entries.every(entry => !entry || (Object.isFrozen(entry)
          && (!entry.properties || Object.isFrozen(entry.properties))))) {
        byPath = new Map();
        for (const entry of entries) {
          const path = houseEntryFolderPath(entry);
          if (!byPath.has(path)) byPath.set(path, entry);
        }
      }
    }
    return byPath ? byPath.get(normalizeGalleryPath(folderPath)) || null : entryForFolder(db, folderPath);
  };
}

function avatarPathForEntry(entry) {
  const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
  return avatar && avatar.imagePath || "";
}

function isStructuralHouseEntry(entry, folderPath, folderPaths) {
  const properties = entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
  if (properties.__tagstudio_house_structural === true) return true;
  if (avatarPathForEntry(entry)) return false;
  const allowed = new Set(["node_file", "node_type", "canvas_path"]);
  const isBare = Object.keys(properties).every((key) => allowed.has(key));
  return isBare && folderPaths.some((candidate) => candidate.startsWith(`${folderPath}/`));
}

function houseRootEntry(db, housePath) {
  return entryForFolder(db, normalizeGalleryPath(housePath));
}

function duplicateHouseFolderName(db, housePath, folderPath) {
  const name = pathBasename(folderPath).toLocaleLowerCase();
  return (db && db.data && db.data.entries || []).find((entry) => {
    const path = houseEntryFolderPath(entry);
    return path && path !== folderPath && isPathInGalleryFolder(path, housePath) && pathBasename(path).toLocaleLowerCase() === name;
  }) || null;
}

function parentFolderPath(folderPath) {
  const normalized = normalizeGalleryPath(folderPath);
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "" : normalized.slice(0, index);
}

/** Resolve a configured House folder NAME to its current vault path.

The destination setting intentionally records only the unique folder name, so
moving that managed folder within House does not require editing settings.
*/
function resolveHouseFolderDestinationByName({ vault, db, housePath, destinationName }) {
  const rootPath = normalizeGalleryPath(housePath);
  const name = String(destinationName == null ? "" : destinationName).trim();
  if (!name) return { ok: true, destinationPath: rootPath };
  if (name.includes("/") || name.includes("\\")) {
    return { ok: false, reason: "invalid_destination_name", destinationName: name };
  }
  const wanted = name.toLocaleLowerCase();
  const matches = (db && db.data && db.data.entries || []).filter((entry) => {
    const path = houseEntryFolderPath(entry);
    const folder = vault && vault.getAbstractFileByPath(path);
    return path && (path === rootPath || isPathInGalleryFolder(path, rootPath))
      && pathBasename(path).toLocaleLowerCase() === wanted
      && folder && Array.isArray(folder.children);
  });
  if (matches.length === 1) return { ok: true, destinationPath: houseEntryFolderPath(matches[0]) };
  return {
    ok: false,
    reason: matches.length ? "ambiguous_destination_name" : "destination_name_not_found",
    destinationName: name
  };
}

function isDisposableGeneratedPlaceholderEntry(db, entry, folderPath, iconPath) {
  if (!entry || entry.node_type !== "folder" || houseEntryFolderPath(entry) !== folderPath || avatarPathForEntry(entry) !== iconPath) return false;
  const allowedProperties = new Set([
    "node_file", "avatar", "__tagstudio_avatar_crop_x", "__tagstudio_avatar_crop_y",
    "__tagstudio_avatar_crop_width", "__tagstudio_avatar_crop_height", "__tagstudio_avatar_shape"
  ]);
  if (Object.keys(entry.properties || {}).some((key) => !allowedProperties.has(key))) return false;
  if (Array.isArray(entry.tags) && entry.tags.length) return false;
  const id = String(entry.id);
  const data = db && db.data || {};
  for (const collectionName of ["fields", "tag_entries", "tag_compositions", "tag_entry_attribute_flags"]) {
    if ((data[collectionName] || []).some((row) => String(row && row.entry_id) === id)) return false;
  }
  const connectedEdges = (data.full_graph && data.full_graph.edges || []).filter((edge) => String(edge && edge.source_id) === id || String(edge && edge.target_id) === id);
  return connectedEdges.every((edge) => String(edge.relation_type || "") === "contains" && String(edge.target_id) === id);
}

function setContainsParent(db, childId, parentId) {
  const result = setContainsParents(db, [{ childId, parentId }]);
  return !!(result && result.ok);
}

function setContainsParents(db, assignments) {
  const state = JSON.parse(JSON.stringify(db.getFullGraphState()));
  const requested = new Map((assignments || []).map(({ childId, parentId }) => [String(childId), String(parentId)]));
  const parentsByChild = new Map();
  for (const edge of state.edges || []) {
    if (String(edge && edge.relation_type || "") !== "contains") continue;
    const childId = String(edge.target_id);
    if (!requested.has(childId)) continue;
    if (!parentsByChild.has(childId)) parentsByChild.set(childId, []);
    parentsByChild.get(childId).push(String(edge.source_id));
  }
  const changedChildren = new Set();
  for (const [childId, parentId] of requested) {
    const parents = parentsByChild.get(childId) || [];
    if (parents.length !== 1 || parents[0] !== parentId) changedChildren.add(childId);
  }
  if (!changedChildren.size) return { ok: true, changed: 0 };
  state.edges = (state.edges || []).filter((edge) => !(String(edge.relation_type || "") === "contains" && changedChildren.has(String(edge.target_id))));
  for (const childId of changedChildren) {
    state.edges.push({
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `edge:${Date.now()}:${Math.random().toString(36).slice(2)}`,
      source_id: requested.get(childId), target_id: childId, relation_type: "contains", properties: {}
    });
  }

  return { ok: !!db.setFullGraphState(state), changed: changedChildren.size };
}

async function createPlaceholderIcon(vault, iconsPath, targetPath) {
  if (vault.getAbstractFileByPath(targetPath)) return targetPath;
  const templatePath = iconTemplatePath(iconsPath);
  const template = vault.getAbstractFileByPath(templatePath);
  if (!template) throw new Error(`Missing placeholder template "${templatePath}".`);
  // Flat layout: the parent is always iconsPath itself, which already exists.
  await vault.createBinary(targetPath, await vault.readBinary(template));
  return targetPath;
}

function binaryEqual(left, right) {
  if (!left || !right || left.byteLength !== right.byteLength) return false;
  const leftBytes = new Uint8Array(left.buffer || left, left.byteOffset || 0, left.byteLength);
  const rightBytes = new Uint8Array(right.buffer || right, right.byteOffset || 0, right.byteLength);
  for (let index = 0; index < leftBytes.length; index++) if (leftBytes[index] !== rightBytes[index]) return false;
  return true;
}

async function readVaultBinary(vault, item) {
  return item && !Array.isArray(item.children) ? new Uint8Array(await vault.readBinary(item)) : null;
}



function iconCollisionError(sourcePath, destinationPath) {
  const error = new Error(`Refusing to overwrite the different existing icon at "${destinationPath}" while moving "${sourcePath}".`);
  error.code = "icon_destination_collision";
  error.sourcePath = sourcePath;
  error.destinationPath = destinationPath;
  return error;
}

function iconCandidatesForHouseFolder(vault, folderPath, housePath, iconsPath) {
  // Flat layout: look for every image directly in iconsPath whose basename
  // (without extension) matches the House folder's basename, regardless of
  // extension. More than one hit means an unresolved extension conflict for
  // this folder's avatar (e.g. both Photo.jpg and Photo.png exist).
  const iconsRoot = vault.getAbstractFileByPath(normalizeGalleryPath(iconsPath));
  if (!iconsRoot || !Array.isArray(iconsRoot.children)) return [];
  const name = pathBasename(folderPath).toLocaleLowerCase();
  return iconsRoot.children
    .filter((child) =>
      !Array.isArray(child && child.children)
      && pathBasename(child.path).split(".").slice(0, -1).join(".").toLocaleLowerCase() === name
      // The reverse helper returns House/<name>, but the actual House folder
      // can be nested. Validate the flat icon independently of folder depth.
      && !!houseFolderPathForIcon(child.path, housePath, iconsPath)
    )
    .map((child) => child.path);
}

function existingIconForHouseFolder(vault, folderPath, housePath, iconsPath) {
  return iconCandidatesForHouseFolder(vault, folderPath, housePath, iconsPath)[0] || "";
}

function houseFolderExtensionConflict(entry, newIconPath, iconsPath) {
  // Detects the specific case where an Entry already has a real avatar and a
  // *different* file with the same basename (only the extension differs) is
  // being introduced for the same House folder. This is distinguished from a
  // generic "duplicate_name" collision so the caller can report exactly what
  // is ambiguous while leaving the existing avatar untouched.
  const existingIconPath = avatarPathForEntry(entry);
  if (!existingIconPath) return null;
  const normalizedExisting = normalizeGalleryPath(existingIconPath);
  const normalizedNew = normalizeGalleryPath(newIconPath);
  if (!normalizedExisting || normalizedExisting === normalizedNew) return null;
  const existingRelative = relativePath(normalizedExisting, iconsPath);
  const newRelative = relativePath(normalizedNew, iconsPath);
  if (!existingRelative || existingRelative.includes("/") || !newRelative || newRelative.includes("/")) return null;
  if (stripPathExtension(existingRelative).toLocaleLowerCase() !== stripPathExtension(newRelative).toLocaleLowerCase()) return null;
  return normalizedExisting;
}

async function syncCreatedHouseFolder({ vault, db, housePath, iconsPath, folderPath, preferredIconPath }) {
  const folder = normalizeHouseFolderPath(folderPath, housePath);
  if (!folder) return { ignored: true };
  const duplicate = duplicateHouseFolderName(db, housePath, folder);
  if (duplicate) return { ok: false, reason: "duplicate_name", duplicateEntryId: duplicate.id };
  const normalizedPreferred = preferredIconPath ? normalizeGalleryPath(preferredIconPath) : "";
  // A known-good file (e.g. the exact file whose creation triggered this
  // sync) always wins over the general directory scan: checking it directly
  // via getAbstractFileByPath sidesteps any raciness in the scan (which relies
  // on the parent folder's children already reflecting the brand-new file)
  // and guarantees a real, just-added image is never second-guessed in favor
  // of generating a fresh template placeholder.
  const preferredExists = !!(normalizedPreferred && vault.getAbstractFileByPath(normalizedPreferred));
  const scannedCandidates = iconCandidatesForHouseFolder(vault, folder, housePath, iconsPath);
  const candidates = preferredExists && !scannedCandidates.includes(normalizedPreferred)
    ? [normalizedPreferred, ...scannedCandidates] : scannedCandidates;
  const iconPath = preferredExists ? normalizedPreferred
    : (candidates[0] || iconPathForHouseFolder(folder, housePath, iconsPath, ".png"));
  const iconConflicts = candidates.filter((candidate) => candidate !== iconPath);
  const iconExisted = !!vault.getAbstractFileByPath(iconPath);
  let entryId = null;
  try {
    await createPlaceholderIcon(vault, iconsPath, iconPath);
    entryId = db.ensureVaultFileEntry(folder, "folder");
    const root = houseRootEntry(db, housePath);
    const parentPath = folder.slice(0, folder.lastIndexOf("/"));
    const parent = parentPath === normalizeGalleryPath(housePath) ? root : entryForFolder(db, parentPath);
    if (!entryId || !root || !parent) throw new Error(`Could not resolve the parent Entry for "${folder}".`);
    if (!db.applyHouseFilesystemProjection({
      houseEntryId: root.id,
      entryUpdates: [{ entryId, folderPath: folder, iconPath }],
      containsEdges: [{ source_id: parent.id, target_id: entryId, relation_type: "contains" }]
    })) throw new Error(`Could not persist the Entry for "${folder}".`);
    return Object.assign(
      { ok: true, entryId, folderPath: folder, iconPath },
      iconConflicts.length ? { iconConflicts } : {}
    );
  } catch (error) {
    if (entryId && typeof db.deleteEntryById === "function") db.deleteEntryById(entryId);
    if (!iconExisted) { const icon = vault.getAbstractFileByPath(iconPath); if (icon) try { await vault.delete(icon); } catch (_) {} }
    throw error;
  }
}

function syncCreatedStructuralHouseFolder({ db, housePath, folderPath }) {
  const folder = normalizeHouseFolderPath(folderPath, housePath);
  if (!folder) return { ignored: true };
  const existing = entryForFolder(db, folder);
  const entryId = existing && existing.id || db.ensureVaultFileEntry(folder, "folder");
  const root = houseRootEntry(db, housePath);
  const parentPath = parentFolderPath(folder);
  const parent = parentPath === normalizeGalleryPath(housePath) ? root : entryForFolder(db, parentPath);
  if (!entryId || !root || !parent) throw new Error(`Could not resolve the parent Entry for "${folder}".`);
  if (!db.applyHouseFilesystemProjection({
    houseEntryId: root.id,
    entryUpdates: [{ entryId, folderPath: folder, structural: true }],
    containsEdges: [{ source_id: parent.id, target_id: entryId, relation_type: "contains" }]
  })) throw new Error(`Could not persist the structural Entry for "${folder}".`);
  return { ok: true, structural: true, entryId, folderPath: folder };
}

async function syncCreatedTopLevelHouseIcon({ vault, db, housePath, iconsPath, destinationPath, destinationName, iconPath }) {
  const icon = normalizeGalleryPath(iconPath);
  const relative = relativePath(icon, iconsPath);
  if (!relative || isReservedHouseRelativePath(relative) || !/\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(icon)) {
    return { ignored: true, reason: "not_image" };
  }
  if (!relative || relative.includes("/")) return { ignored: true, reason: "not_top_level" };
  const rawName = pathBasename(stripPathExtension(icon));
  const name = sanitizeHousePathSegment(rawName);
  if (name !== rawName) return { ok: false, reason: "invalid_name", requestedName: rawName, sanitizedName: name };
  const rootPath = normalizeGalleryPath(housePath);
  const resolvedDestination = destinationName === undefined
    ? { ok: true, destinationPath: normalizeGalleryPath(destinationPath || rootPath) }
    : resolveHouseFolderDestinationByName({ vault, db, housePath: rootPath, destinationName });
  if (!resolvedDestination.ok) return resolvedDestination;
  const destination = resolvedDestination.destinationPath;
  // This is intentionally constrained to the House tree: Gallery continues
  // using House Path as its root while new icons may land under one chosen,
  // already-managed House subfolder.
  if (!destination || (destination !== rootPath && !isPathInGalleryFolder(destination, rootPath))) {
    return { ok: false, reason: "invalid_destination", destinationPath: destination };
  }
  if (destination !== rootPath && (!vault.getAbstractFileByPath(destination) || !entryForFolder(db, destination))) {
    return { ok: false, reason: "unmanaged_destination", destinationPath: destination };
  }
  const folderPath = `${destination}/${name}`;
  const duplicate = duplicateHouseFolderName(db, housePath, folderPath);
  const existingEntry = entryForFolder(db, folderPath);
  if (existingEntry) {
    // The Entry for this name already exists. If its avatar is a real image
    // that only differs from the new file by extension, this is specifically
    // an extension conflict (e.g. Photo.jpg already the avatar, Photo.png just
    // appeared) rather than an unrelated name collision - report it as such so
    // the caller can warn precisely, while leaving the existing avatar as-is.
    const keptIconPath = houseFolderExtensionConflict(existingEntry, icon, iconsPath);
    if (keptIconPath) {
      return { ok: false, reason: "icon_extension_conflict", folderPath, keptIconPath, conflictingIconPath: icon };
    }
  }
  if (duplicate || existingEntry || vault.getAbstractFileByPath(folderPath)) {
    return { ok: false, reason: "duplicate_name", duplicateEntryId: duplicate && duplicate.id, folderPath };
  }
  await vault.createFolder(folderPath);
  const removeEmptyDestination = async () => {
    const folder = vault.getAbstractFileByPath(folderPath);
    if (folder && Array.isArray(folder.children) && folder.children.length === 0) try { await vault.delete(folder); } catch (_) {}
  };
  try {
    const result = await syncCreatedHouseFolder({ vault, db, housePath, iconsPath, folderPath, preferredIconPath: icon });
    // A concurrent owner can win after the preflight. A rejected result must
    // compensate the new folder just as an exception does.
    if (!result || !result.ok) await removeEmptyDestination();
    return result;
  } catch (error) {
    await removeEmptyDestination();
    throw error;
  }
}

async function syncRenamedHouseFolder({ vault, db, housePath, iconsPath, oldPath, newPath, suppressIconRename }) {
  const oldFolder = normalizeHouseFolderPath(oldPath, housePath);
  const newFolder = normalizeHouseFolderPath(newPath, housePath);
  if (!oldFolder || !newFolder) return { ignored: true };
  const entry = entryForFolder(db, oldFolder);
  if (!entry) {
    const alreadyMoved = entryForFolder(db, newFolder);
    if (!alreadyMoved) return { ok: false, reason: "missing_entry" };
    const parentPath = newFolder.slice(0, newFolder.lastIndexOf("/"));
    const parent = parentPath === normalizeGalleryPath(housePath) ? houseRootEntry(db, housePath) : entryForFolder(db, parentPath);
    if (parent) setContainsParent(db, alreadyMoved.id, parent.id);
    return { ok: true, alreadyCurrent: true, entryId: alreadyMoved.id, oldFolder, newFolder };
  }
  const duplicate = duplicateHouseFolderName(db, housePath, newFolder);
  if (duplicate && String(duplicate.id) !== String(entry.id)) return { ok: false, reason: "duplicate_name", duplicateEntryId: duplicate.id };

  const oldIcon = avatarPathForEntry(entry) || iconPathForHouseFolder(oldFolder, housePath, iconsPath, ".png");
  // An icon may have been prepared under the new folder name before the
  // folder itself is renamed (and it need not be a PNG).  In that case it is
  // the intended avatar.  Do not manufacture a second, extension-derived
  // name such as `New name.png` beside `New name.jpg`.
  const existingNewIcon = existingIconForHouseFolder(vault, newFolder, housePath, iconsPath);
  const newIcon = existingNewIcon || iconPathForHouseFolder(newFolder, housePath, iconsPath, pathExtension(oldIcon) || ".png");
  const iconFile = vault.getAbstractFileByPath(oldIcon);
  const destinationIconFile = oldIcon !== newIcon ? vault.getAbstractFileByPath(newIcon) : null;
  const templateFile = vault.getAbstractFileByPath(iconTemplatePath(iconsPath));
  const templateBytes = await readVaultBinary(vault, templateFile);
  const sourceFileBytes = await readVaultBinary(vault, iconFile);
  const destinationFileBytes = await readVaultBinary(vault, destinationIconFile);

  // Flat layout: only a single icon file to move — no subdirectory to track.
  let fileAction = "none";
  if (iconFile && destinationIconFile && oldIcon !== newIcon) {
    if (existingNewIcon && pathExtension(existingNewIcon).toLocaleLowerCase() !== pathExtension(oldIcon).toLocaleLowerCase()) {
      // Keep a pre-existing name match regardless of extension.  A generated
      // source placeholder is disposable; a real source is left intact rather
      // than deleting user content merely because the folder was renamed.
      fileAction = templateBytes && binaryEqual(sourceFileBytes, templateBytes)
        ? "keep_destination" : "adopt_destination";
    } else if (binaryEqual(sourceFileBytes, destinationFileBytes) || (templateBytes && binaryEqual(destinationFileBytes, templateBytes))) {
      fileAction = "replace_destination";
    } else if (templateBytes && binaryEqual(sourceFileBytes, templateBytes)) {
      fileAction = "keep_destination";
    } else {
      throw iconCollisionError(oldIcon, newIcon);
    }
  } else if (iconFile && oldIcon !== newIcon) {
    fileAction = "move";
  }

  let movedFile = false;
  let removedDestinationFile = false, removedSourceFile = false;
  const rollbackFilesystem = async () => {
    if (movedFile) {
      const currentFile = vault.getAbstractFileByPath(newIcon);
      if (currentFile) try { await vault.adapter.rename(newIcon, oldIcon); } catch (_) {}
    }
    if (removedSourceFile && !vault.getAbstractFileByPath(oldIcon)) {
      try { await vault.createBinary(oldIcon, sourceFileBytes); } catch (_) {}
    }
    if (removedDestinationFile && !vault.getAbstractFileByPath(newIcon)) {
      try { await vault.createBinary(newIcon, destinationFileBytes); } catch (_) {}
    }
  };
  try {
    if (fileAction === "replace_destination") {
      await vault.delete(destinationIconFile);
      removedDestinationFile = true;
    } else if (fileAction === "keep_destination") {
      await vault.delete(iconFile);
      removedSourceFile = true;
    }
    if (fileAction === "move" || fileAction === "replace_destination") {
      if (typeof suppressIconRename === "function") suppressIconRename(oldIcon, newIcon);
      await vault.adapter.rename(oldIcon, newIcon);
      movedFile = true;
    }
  } catch (error) {
    await rollbackFilesystem();
    throw error;
  }
  const originalData = JSON.parse(JSON.stringify(db.data));
  try {
    if (!db.onRename(oldFolder, newFolder)) throw new Error("Could not update House Entry folder paths.");
    if (oldIcon !== newIcon && !db.onRename(oldIcon, newIcon)) throw new Error("Could not update House icon paths.");
  } catch (error) {
    db.data = originalData;
    if (typeof db._save === "function") db._save();
    await rollbackFilesystem();
    throw error;
  }
  const updated = entryForFolder(db, newFolder);
  const parentPath = newFolder.slice(0, newFolder.lastIndexOf("/"));
  const parent = parentPath === normalizeGalleryPath(housePath) ? houseRootEntry(db, housePath) : entryForFolder(db, parentPath);
  if (updated && parent) setContainsParent(db, updated.id, parent.id);
  return { ok: true, entryId: updated && updated.id, oldIcon, newIcon };
}

async function syncDeletedHouseFolder({ vault, db, housePath, iconsPath, folderPath }) {
  const folder = normalizeHouseFolderPath(folderPath, housePath);
  if (!folder) return { ignored: true };
  const entries = (db.data && db.data.entries || []).filter((entry) => {
    const path = houseEntryFolderPath(entry);
    return path === folder || path.startsWith(`${folder}/`);
  }).sort((a, b) => houseEntryFolderPath(b).length - houseEntryFolderPath(a).length);
  const normalizedIconsRoot = normalizeGalleryPath(iconsPath);
  const mirroredIcons = Array.from(new Set(entries.map((entry) => {
    const iconPath = avatarPathForEntry(entry);
    if (!iconPath) return "";
    const normalized = normalizeGalleryPath(iconPath);
    // Flat invariant: a mirrored icon lives directly under iconsPath (no subdirectory).
    // Trust the avatar recorded in the entry rather than re-deriving via houseFolderPathForIcon,
    // since the flat reverse can only produce House/<basename> — not the full depth path.
    const relative = normalized.startsWith(`${normalizedIconsRoot}/`)
      ? normalized.slice(normalizedIconsRoot.length + 1) : "";
    return relative && !relative.includes("/") && /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(normalized)
      ? iconPath : "";
  }).filter(Boolean)));

  // The House watcher defers real deletion until the move correlator's grace
  // period expires. Once we reach this service the folder is a confirmed
  // deletion, so remove its Entry subtree first and then its exact mirrored
  // avatars. A malformed/mismatched avatar is never used as a delete target.
  // Flat layout: icons are single files in iconsPath — no subdirectory cleanup.
  for (const entry of entries) {
    if (!db.deleteEntryById(entry.id)) throw new Error(`Could not delete House Entry ${entry.id}.`);
  }
  const deletedIconPaths = [];
  for (const iconPath of mirroredIcons) {
    const file = vault.getAbstractFileByPath(iconPath);
    if (!file || Array.isArray(file.children)) continue;
    await vault.delete(file);
    deletedIconPaths.push(iconPath);
  }
  return { ok: true, deletedEntryIds: entries.map((entry) => String(entry.id)), deletedIconPaths };
}

function collectManagedHouseFolders(root, housePath) {
  const paths = [];
  const visit = (item) => {
    if (!item || !Array.isArray(item.children)) return;
    const relative = relativePath(item.path, housePath);
    if (relative && isReservedHouseRelativePath(relative)) return;
    if (relative) paths.push(item.path);
    for (const child of item.children) if (Array.isArray(child && child.children)) visit(child);
  };
  visit(root);
  return paths;
}

async function reconcileHouseFolderTree({ vault, db, housePath, iconsPath }) {
  const findEntry = createHouseFolderPathLookup(db);
  const root = vault.getAbstractFileByPath(normalizeGalleryPath(housePath));
  if (!root || !Array.isArray(root.children)) throw new Error("House Path is not an existing folder.");
  const folderPaths = collectManagedHouseFolders(root, housePath);
  const names = new Map();
  for (const path of folderPaths) {
    const key = pathBasename(path).toLocaleLowerCase();
    if (!names.has(key)) names.set(key, []);
    names.get(key).push(path);
  }
  const duplicates = [...names].filter(([, paths]) => paths.length > 1).map(([name, paths]) => ({ name, paths }));
  // Flat icons require globally unique folder names, but one ambiguous name
  // must not prevent unrelated House branches from having their Entries and
  // parent edges reconciled. The conflicting paths are reported below while
  // every independent path continues through the normal repair flow.
  const structuralPaths = new Set();
  const unresolvedDuplicates = [];
  for (const duplicate of duplicates) {
    // If one duplicate-name folder is an ancestor of another, only the leaf
    // can own their single flat basename icon. The ancestor is structurally
    // unambiguous even when the live DB projection has a stale node_id or has
    // not loaded the leaf avatar yet.
    for (const folderPath of duplicate.paths) {
      if (duplicate.paths.some((candidate) => candidate !== folderPath && candidate.startsWith(`${folderPath}/`))) {
        structuralPaths.add(folderPath);
      }
    }
    const nonStructuralPaths = duplicate.paths.filter((folderPath) => !structuralPaths.has(folderPath));
    const avatarOwners = nonStructuralPaths.filter((folderPath) => avatarPathForEntry(findEntry(folderPath)));
    const unresolvedPaths = nonStructuralPaths.filter((folderPath) => avatarOwners.length !== 1 || folderPath !== avatarOwners[0]);
    if (unresolvedPaths.length) unresolvedDuplicates.push({ name: duplicate.name, paths: unresolvedPaths });
  }
  const duplicatePaths = new Set(unresolvedDuplicates.flatMap((duplicate) => duplicate.paths));
  // Every managed folder's ancestry ultimately resolves through the House root
  // Entry. If it is missing (e.g. the database backing store is stale relative
  // to the vault - such as an embedded DB that has not been reseeded from a
  // freshly migrated tagstudio_compat.json yet) then every single folder would
  // otherwise fail independently, thrashing through hundreds of pointless
  // create/rollback cycles. Fail once, fast, and cheaply instead.
  if (folderPaths.length && !houseRootEntry(db, housePath)) {
    return { ok: false, reason: "missing_house_root", scanned: folderPaths.length, created: [], deleted: [], failed: [] };
  }
  // A move performed while Obsidian was closed, or reported by the watcher as
  // create-before-delete, leaves the folder at its destination while the Entry
  // and icon still point at the now-absent source. Global basename uniqueness
  // makes this an unambiguous relocation. Repair these before ordinary create
  // and stale-delete reconciliation so the original Entry is never replaced.
  const presentFolders = new Set(folderPaths);
  const relocationEntries = (db.data && db.data.entries || []).filter((entry) => {
    const path = houseEntryFolderPath(entry);
    return path && path !== normalizeGalleryPath(housePath) && isPathInGalleryFolder(path, housePath)
      && entry.node_type === "folder" && !presentFolders.has(path) && !vault.getAbstractFileByPath(path);
  });
  const relocations = [];
  const relocationFailures = [];
  const templateBytes = await readVaultBinary(vault, vault.getAbstractFileByPath(iconTemplatePath(iconsPath)));
  for (const folderPath of [...folderPaths].sort((a, b) => a.split("/").length - b.split("/").length)) {
    const destinationEntry = findEntry(folderPath);
    const eligibleRelocationEntries = relocationEntries.filter((entry) => {
      const path = houseEntryFolderPath(entry);
      return path && !presentFolders.has(path) && !vault.getAbstractFileByPath(path);
    });
    let candidates = destinationEntry ? [] : eligibleRelocationEntries.filter((entry) => pathBasename(houseEntryFolderPath(entry)).toLocaleLowerCase() === pathBasename(folderPath).toLocaleLowerCase());
    let generatedDestinationEntry = null;
    if (candidates.length === 0 && templateBytes) {
      // A name-changing rename can leave an especially recognizable interrupted
      // state: one stale Entry in the same parent still owns a real source icon,
      // while the destination has the generated placeholder. Only repair that
      // exact state; unrelated delete/create pairs remain separate operations.
      const sameParentCandidates = eligibleRelocationEntries.filter((entry) => parentFolderPath(houseEntryFolderPath(entry)) === parentFolderPath(folderPath));
      if (sameParentCandidates.length === 1) {
        const candidate = sameParentCandidates[0];
        const oldPath = houseEntryFolderPath(candidate);
        const oldIconPath = avatarPathForEntry(candidate);
        const destinationIconPath = destinationEntry ? avatarPathForEntry(destinationEntry) : existingIconForHouseFolder(vault, folderPath, housePath, iconsPath);
        const oldIconFile = vault.getAbstractFileByPath(oldIconPath);
        const destinationIconFile = vault.getAbstractFileByPath(destinationIconPath);
        const oldIconBytes = await readVaultBinary(vault, oldIconFile);
        const destinationIconBytes = await readVaultBinary(vault, destinationIconFile);
        const iconMappingsAreExact = oldIconPath && destinationIconPath
          && houseFolderPathForIcon(oldIconPath, housePath, iconsPath) === oldPath
          && houseFolderPathForIcon(destinationIconPath, housePath, iconsPath) === folderPath;
        const provesInterruptedRename = iconMappingsAreExact && oldIconBytes && destinationIconBytes
          && !binaryEqual(oldIconBytes, templateBytes) && binaryEqual(destinationIconBytes, templateBytes);
        const destinationIsSafe = !destinationEntry
          || isDisposableGeneratedPlaceholderEntry(db, destinationEntry, folderPath, destinationIconPath);
        if (provesInterruptedRename && destinationIsSafe) {
          candidates = [candidate];
          generatedDestinationEntry = destinationEntry;
        }
      }
    }
    if (candidates.length !== 1) continue;
    const oldPath = houseEntryFolderPath(candidates[0]);
    const databaseSnapshot = generatedDestinationEntry ? JSON.parse(JSON.stringify(db.data)) : null;
    try {
      if (generatedDestinationEntry && (!db.deleteEntryById || !db.deleteEntryById(generatedDestinationEntry.id))) {
        throw new Error(`Could not remove generated placeholder Entry ${generatedDestinationEntry.id}.`);
      }
      const result = await syncRenamedHouseFolder({ vault, db, housePath, iconsPath, oldPath, newPath: folderPath });
      if (!result || !result.ok) throw new Error(`Could not relocate Entry ${candidates[0].id}.`);
      relocations.push({
        entryId: String(candidates[0].id), oldPath, newPath: folderPath,
        ...(generatedDestinationEntry ? { removedGeneratedEntryId: String(generatedDestinationEntry.id) } : {})
      });
    } catch (error) {
      if (databaseSnapshot) {
        db.data = databaseSnapshot;
        if (typeof db._save === "function") try { db._save(); } catch (_) {}
      }
      relocationFailures.push({ folderPath, oldPath, error: error && error.message ? error.message : String(error) });
    }
  }
  if (relocationFailures.length) {
    return {
      ok: false, reason: "relocation_failed", scanned: folderPaths.length,
      relocations, created: [], deleted: [], failed: relocationFailures
    };
  }
  // Reconciliation absorbs incremental drift - a handful of folders added,
  // renamed or removed while the vault was closed. If instead most of the tree
  // has no Entry, the database is not merely drifting: it is out of sync with
  // the vault altogether (a stale backing store that still needs to be reseeded
  // from tagstudio_compat.json). Bootstrapping it here would be both ruinously
  // slow and wrong, because each folder would get a blank Entry rather than the
  // real one holding its tags and relations. Report it instead of guessing.
  const missing = folderPaths.filter((folderPath) => !findEntry(folderPath));
  if (missing.length > WHOLESALE_MISSING_ENTRY_LIMIT) {
    return {
      ok: false, reason: "backing_store_out_of_sync", scanned: folderPaths.length,
      missing: missing.length, created: [], deleted: [], failed: []
    };
  }
  // Remove confirmed stale folder Entries before validating/promoting live
  // folders. This matters when a duplicate-name leaf is deleted: its former
  // structural parent can then safely adopt the flat icon basename.
  const present = new Set(folderPaths);
  const staleRoots = (db.data && db.data.entries || []).filter((entry) => {
    const path = houseEntryFolderPath(entry);
    return path && isPathInGalleryFolder(path, housePath) && entry.node_type === "folder" && !present.has(path)
      && ![...present].some((candidate) => candidate.startsWith(`${path}/`));
  });
  const deleted = [];
  const earlyFailures = [];
  for (const entry of staleRoots) {
    try {
      deleted.push(await syncDeletedHouseFolder({ vault, db, housePath, iconsPath, folderPath: houseEntryFolderPath(entry) }));
    } catch (error) {
      earlyFailures.push({ folderPath: houseEntryFolderPath(entry), error: error && error.message ? error.message : String(error) });
    }
  }
  const normalizedIconsRoot = normalizeGalleryPath(iconsPath);
  const invalidAvatarEntries = [];
  const missingIconEntries = [];
  const iconConflicts = [];
  const created = [];
  // This validation loop is synchronous except structural promotion below.
  // Index flat icon candidates once per uninterrupted segment, preserving
  // child order and extension-conflict reporting. Drop it before any await.
  let iconsByName;
  const candidatesForFolder = (folderPath) => {
    if (!iconsByName) {
      iconsByName = new Map();
      const iconRoot = vault.getAbstractFileByPath(normalizedIconsRoot);
      for (const child of iconRoot && iconRoot.children || []) {
        if (Array.isArray(child.children) || !houseFolderPathForIcon(child.path, housePath, iconsPath)) continue;
        const name = pathBasename(child.path).split(".").slice(0, -1).join(".").toLocaleLowerCase();
        if (!iconsByName.has(name)) iconsByName.set(name, []);
        iconsByName.get(name).push(child.path);
      }
    }
    return iconsByName.get(pathBasename(folderPath).toLocaleLowerCase()) || [];
  };
  for (const folderPath of folderPaths) {
    const entry = findEntry(folderPath);
    if (!entry) continue;
    const avatarPath = avatarPathForEntry(entry);
    if (structuralPaths.has(folderPath) && !avatarPath) continue;
    if (!avatarPath && isStructuralHouseEntry(entry, folderPath, folderPaths)) {
      iconsByName = null;
      try {
        const promoted = await syncCreatedHouseFolder({ vault, db, housePath, iconsPath, folderPath });
        if (promoted && promoted.ok) {
          created.push(Object.assign({}, promoted, { promotedStructuralEntry: true }));
          if (promoted.iconConflicts && promoted.iconConflicts.length) {
            iconConflicts.push({
              folderPath, entryId: String(promoted.entryId), keptIconPath: promoted.iconPath,
              candidates: [promoted.iconPath, ...promoted.iconConflicts]
            });
          }
          continue;
        }
      } catch (error) {
        earlyFailures.push({ folderPath, error: error && error.message ? error.message : String(error) });
        continue;
      }
    }
    // Flat validity: the icon must be a direct child of iconsPath and its
    // basename (without extension) must match the folder's basename.
    const avatarNormalized = normalizeGalleryPath(avatarPath);
    const avatarRelative = avatarNormalized.startsWith(`${normalizedIconsRoot}/`)
      ? avatarNormalized.slice(normalizedIconsRoot.length + 1) : "";
    const avatarBasename = stripPathExtension(avatarRelative);
    const folderBasename = pathBasename(folderPath).toLocaleLowerCase();
    const isValidAvatar = avatarPath && !avatarRelative.includes("/")
      && /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(avatarNormalized)
      && avatarBasename.toLocaleLowerCase() === folderBasename;
    if (!isValidAvatar) {
      invalidAvatarEntries.push({ entryId: String(entry.id), folderPath, avatarPath });
    } else if (!vault.getAbstractFileByPath(avatarPath)) {
      missingIconEntries.push({ entryId: String(entry.id), folderPath, avatarPath });
    }
    // Independent of avatar validity: more than one image in iconsPath sharing
    // this folder's basename is an unresolved extension conflict. The current
    // avatar (if any) is always kept; the extra file(s) are only reported.
    const iconCandidates = candidatesForFolder(folderPath);
    if (iconCandidates.length > 1) {
      iconConflicts.push({
        folderPath, entryId: String(entry.id), keptIconPath: avatarPath || iconCandidates[0], candidates: iconCandidates
      });
    }
  }
  if (invalidAvatarEntries.length > WHOLESALE_MISSING_ENTRY_LIMIT || missingIconEntries.length > WHOLESALE_MISSING_ENTRY_LIMIT) {
    return {
      ok: false, reason: "backing_store_out_of_sync", scanned: folderPaths.length,
      missing: missing.length, invalidAvatars: invalidAvatarEntries.length, missingIcons: missingIconEntries.length,
      created: [], deleted: [], failed: []
    };
  }
  const failed = [
    ...earlyFailures,
    ...unresolvedDuplicates.flatMap((duplicate) => duplicate.paths.map((folderPath) => ({
      folderPath,
      error: `Duplicate House folder name "${duplicate.name}" prevents an unambiguous flat icon mapping.`
    }))),
    ...invalidAvatarEntries.map((item) => ({ folderPath: item.folderPath, error: `Invalid avatar mapping: ${item.avatarPath || "none"}.` })),
    ...missingIconEntries.map((item) => ({ folderPath: item.folderPath, error: `Missing avatar: ${item.avatarPath}.` }))
  ];
  for (const folderPath of folderPaths.sort((a, b) => a.split("/").length - b.split("/").length)) {
    if (findEntry(folderPath)) continue;
    if (structuralPaths.has(folderPath)) {
      try {
        created.push(syncCreatedStructuralHouseFolder({ db, housePath, folderPath }));
      } catch (error) {
        failed.push({ folderPath, error: error && error.message ? error.message : String(error) });
      }
      continue;
    }
    if (duplicatePaths.has(folderPath)) continue;
    // Never let one bad/out-of-order folder abort reconciliation of the rest of the
    // tree: a folder further down the sort can still legitimately fail (e.g. its
    // parent is itself unresolvable) without that blocking independent subtrees.
    try {
      const result = await syncCreatedHouseFolder({ vault, db, housePath, iconsPath, folderPath });
      created.push(result);
      if (result && result.iconConflicts && result.iconConflicts.length) {
        iconConflicts.push({
          folderPath, entryId: String(result.entryId), keptIconPath: result.iconPath,
          candidates: [result.iconPath, ...result.iconConflicts]
        });
      }
    } catch (error) {
      failed.push({ folderPath, error: error && error.message ? error.message : String(error) });
    }
  }
  const parentAssignments = [];
  for (const folderPath of folderPaths) {
    const entry = findEntry(folderPath);
    if (!entry) continue;
    const parentPath = folderPath.slice(0, folderPath.lastIndexOf("/"));
    const parent = parentPath === normalizeGalleryPath(housePath) ? houseRootEntry(db, housePath) : findEntry(parentPath);
    if (parent) parentAssignments.push({ childId: entry.id, parentId: parent.id, folderPath });
    else failed.push({ folderPath, error: `Could not resolve the parent Entry for "${folderPath}".` });
  }
  try {
    const parentResult = setContainsParents(db, parentAssignments);
    if (!parentResult.ok) throw new Error("Could not persist House parent relationships.");
  } catch (error) {
    failed.push({ folderPath: normalizeGalleryPath(housePath), error: error && error.message ? error.message : String(error) });
  }
  return {
    ok: failed.length === 0, scanned: folderPaths.length, relocations, created, deleted, failed,
    duplicates: unresolvedDuplicates, structuralPaths: [...structuralPaths], invalidAvatarEntries, missingIconEntries,
    iconConflicts
  };
}

module.exports = {
  houseEntryFolderPath, entryForFolder, createHouseFolderPathLookup, avatarPathForEntry, houseRootEntry, duplicateHouseFolderName, setContainsParent, setContainsParents,
  syncCreatedHouseFolder, syncCreatedStructuralHouseFolder, syncCreatedTopLevelHouseIcon, syncRenamedHouseFolder, syncDeletedHouseFolder,
  collectManagedHouseFolders, existingIconForHouseFolder, iconCandidatesForHouseFolder, houseFolderExtensionConflict,
  resolveHouseFolderDestinationByName, reconcileHouseFolderTree
};
