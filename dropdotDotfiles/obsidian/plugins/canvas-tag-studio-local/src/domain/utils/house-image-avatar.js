const {
  ENTRY_AVATAR_CROP_X_KEY,
  ENTRY_AVATAR_CROP_Y_KEY,
  ENTRY_AVATAR_CROP_WIDTH_KEY,
  ENTRY_AVATAR_CROP_HEIGHT_KEY,
  ENTRY_AVATAR_SHAPE_KEY,
  normalizeEntryAvatar,
  entryAvatarFromProperties
} = require("./entry-avatar.js");
const { entryVaultFilePath } = require("./entry-vault-path.js");
const { normalizeGalleryPath, sameGalleryPath, isPathInGalleryFolderCaseInsensitive } = require("../../gallery/gallery-path.js");

function getSingleSelectedGalleryDescriptor(gallery) {
  if (!gallery || !(gallery.selectedGalleryCardKeys instanceof Set) || gallery.selectedGalleryCardKeys.size !== 1) return null;
  if (typeof gallery.getLatestSelectedGalleryCard !== "function") return null;
  const descriptor = gallery.getLatestSelectedGalleryCard();
  return descriptor && gallery.selectedGalleryCardKeys.has(descriptor.key) ? descriptor : null;
}

function findGalleryImageEntry(entries, target, imagePath, vaultFileSentinel) {
  if (!target || !Array.isArray(entries)) return null;
  const canvasPath = String(target.canvasPath || "");
  const nodeId = canvasPath === String(vaultFileSentinel || "")
    ? String(imagePath || "")
    : String(target.nodeId || "");
  if (!canvasPath || !nodeId) return null;
  return entries.find((entry) => String(entry && entry.canvas_path || "") === canvasPath
    && (canvasPath === String(vaultFileSentinel || "")
      ? entryVaultFilePath(entry, vaultFileSentinel) === nodeId
      : String(entry && entry.node_id || "") === nodeId)) || null;
}

// A filesystem-v2 House gallery card is an icon; its backing Entry lives at
// the mirrored House folder path and must never be recreated as an icon Entry.
function houseFolderEntryAvatar(entry, housePath, vaultFileSentinel) {
  const properties = entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
  // node_file is authoritative even when a legacy node_id points elsewhere.
  const folderPath = String(properties.node_file || entryVaultFilePath(entry, vaultFileSentinel) || "");
  if (!isPathInGalleryFolderCaseInsensitive(folderPath, housePath)) return null;
  return normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(properties);
}

function findHouseFolderEntry(entries, iconPath, housePath, iconsPath, vaultFileSentinel) {
  if (!Array.isArray(entries)) return null;
  const icon = normalizeGalleryPath(iconPath);
  if (!icon || !isPathInGalleryFolderCaseInsensitive(icon, iconsPath)) return null;
  return entries.find((entry) => {
    const avatar = houseFolderEntryAvatar(entry, housePath, vaultFileSentinel);
    return !!avatar && sameGalleryPath(avatar.imagePath, icon);
  }) || null;
}

// Build once for a gallery render, rather than scanning every Entry for every
// icon. Rebuilding for each render keeps avatar, folder and database edits fresh.
function createHouseFolderEntryLookup(entries, housePath, iconsPath, vaultFileSentinel) {
  const byIcon = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const avatar = houseFolderEntryAvatar(entry, housePath, vaultFileSentinel);
    if (!avatar) continue;
    const key = normalizeGalleryPath(avatar.imagePath).toLocaleLowerCase();
    if (!byIcon.has(key)) byIcon.set(key, entry);
  }
  return iconPath => {
    const icon = normalizeGalleryPath(iconPath);
    if (!icon || !isPathInGalleryFolderCaseInsensitive(icon, iconsPath)) return null;
    return byIcon.get(icon.toLocaleLowerCase()) || null;
  };
}

function focusedImageEntryEligibility(selectedEntryId, focused) {
  if (!focused) return { ok: false, reason: "no_focus" };
  if (!focused.entryId) return { ok: false, reason: "no_entry" };
  if (String(selectedEntryId || "") !== String(focused.entryId)) {
    return { ok: false, reason: "entry_mismatch", focusedEntryId: String(focused.entryId) };
  }
  return { ok: true, entryId: String(focused.entryId) };
}

function entryHasAvatar(entry, expectedAvatar) {
  const actual = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
  const expected = normalizeEntryAvatar(expectedAvatar);
  return !!actual && !!expected && JSON.stringify(actual) === JSON.stringify(expected);
}

function entryHasPersistedAvatarProperties(entry, expectedAvatar) {
  const properties = entry && entry.properties;
  const expected = normalizeEntryAvatar(expectedAvatar);
  if (!properties || !expected || typeof properties.avatar !== "string") return false;
  const actual = entryAvatarFromProperties(properties);
  if (!actual || JSON.stringify(actual) !== JSON.stringify(expected)) return false;
  return [
    ENTRY_AVATAR_CROP_X_KEY,
    ENTRY_AVATAR_CROP_Y_KEY,
    ENTRY_AVATAR_CROP_WIDTH_KEY,
    ENTRY_AVATAR_CROP_HEIGHT_KEY,
    ENTRY_AVATAR_SHAPE_KEY
  ].every((key) => Object.prototype.hasOwnProperty.call(properties, key));
}

function focusedImageMatchesExpected(focused, expected = {}) {
  if (!focused) return false;
  if (expected.selectionKey && String(expected.selectionKey) !== String(focused.selectionKey || "")) return false;
  if (expected.imagePath && String(expected.imagePath) !== String(focused.imagePath || "")) return false;
  return true;
}

module.exports = {
  getSingleSelectedGalleryDescriptor,
  findGalleryImageEntry,
  findHouseFolderEntry,
  createHouseFolderEntryLookup,
  focusedImageEntryEligibility,
  entryHasAvatar,
  entryHasPersistedAvatarProperties,
  focusedImageMatchesExpected
};
