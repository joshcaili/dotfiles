const { isPathInGalleryFolder } = require("../../gallery/gallery-path.js");
const { isGraphNodeImagePath } = require("./graph-node-image.js");
const { normalizeEntryAvatar, entryAvatarFromProperties, writeEntryAvatarProperties, CANVAS_DEFAULT_AVATAR_KEY } = require("./entry-avatar.js");

const VAULT_FILE_SENTINEL = "__tagstudio_vault_file__";

function entryProperties(entry) {
  return entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
}

// A migrated standalone House image deliberately has no node_id. Its file
// path lives in node_file; every other Entry retains node_id as its identity.
function entryVaultFilePath(entry, vaultFileSentinel = VAULT_FILE_SENTINEL) {
  if (!entry || String(entry.canvas_path || "") !== String(vaultFileSentinel || "")) return "";
  const nodeId = String(entry.node_id || "").trim();
  return nodeId || String(entryProperties(entry).node_file || "").trim();
}

function findCanvasEntry(entries, canvasPath, nodeId) {
  const id = String(nodeId);
  return entries.find(entry => entry.canvas_path === canvasPath && String(entry.node_id) === id) || null;
}

function isStandaloneHouseImageEntry(entry, housePath, vaultFileSentinel = VAULT_FILE_SENTINEL) {
  const filePath = entryVaultFilePath(entry, vaultFileSentinel);
  return !!filePath
    && String(entry && entry.canvas_path || "") === String(vaultFileSentinel || "")
    && isPathInGalleryFolder(filePath, housePath)
    && isGraphNodeImagePath(filePath);
}

function migrateStandaloneHouseImageEntry(entry, housePath, vaultFileSentinel = VAULT_FILE_SENTINEL) {
  if (!entry || String(entry.canvas_path || "") !== String(vaultFileSentinel || "")) return false;
  const legacyPath = String(entry.node_id || "").trim();
  if (!legacyPath || !isPathInGalleryFolder(legacyPath, housePath) || !isGraphNodeImagePath(legacyPath)) return false;
  entry.properties = Object.assign({}, entryProperties(entry), { node_file: legacyPath });
  entry.node_id = "";
  return true;
}

function renamedVaultPath(path, oldPath, newPath) {
  const current = String(path || "");
  const oldValue = String(oldPath || "");
  const newValue = String(newPath || "");
  if (!current || !oldValue || !newValue) return current;
  if (current === oldValue) return newValue;
  const oldPrefix = `${oldValue}/`;
  return current.startsWith(oldPrefix) ? `${newValue}/${current.slice(oldPrefix.length)}` : current;
}

// Keep only the plugin-managed file references synchronized with a vault
// rename. Deliberately do not rewrite arbitrary custom-property text.
function renameEntryManagedFilePaths(entry, oldPath, newPath) {
  if (!entry || typeof entry !== "object") return false;
  let changed = false;
  const properties = entryProperties(entry);

  const nodeFile = String(properties.node_file || "").trim();
  const nextNodeFile = renamedVaultPath(nodeFile, oldPath, newPath);
  if (nextNodeFile !== nodeFile) {
    entry.properties = Object.assign({}, properties, { node_file: nextNodeFile });
    changed = true;
  }

  const currentProperties = entryProperties(entry);
  const avatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(currentProperties);
  if (avatar) {
    const nextImagePath = renamedVaultPath(avatar.imagePath, oldPath, newPath);
    if (nextImagePath !== avatar.imagePath) {
      const nextAvatar = Object.assign({}, avatar, { imagePath: nextImagePath });
      entry.avatar = nextAvatar;
      entry.properties = writeEntryAvatarProperties(currentProperties, nextAvatar);
      if (currentProperties[CANVAS_DEFAULT_AVATAR_KEY] === avatar.imagePath) entry.properties[CANVAS_DEFAULT_AVATAR_KEY] = nextImagePath;
      changed = true;
    }
  }

  return changed;
}

module.exports = {
  VAULT_FILE_SENTINEL,
  entryProperties,
  entryVaultFilePath,
  findCanvasEntry,
  isStandaloneHouseImageEntry,
  migrateStandaloneHouseImageEntry,
  renamedVaultPath,
  renameEntryManagedFilePaths
};
