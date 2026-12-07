function normalizeGalleryPath(value) {
  const raw = String(value == null ? "" : value).trim().replace(/\\/g, "/");
  if (!raw) return "";

  return raw
    .replace(/^\/+/, "")
    .split("/")
    .filter((part) => part && part !== ".")
    .join("/");
}

function resolveGalleryFolder(vault, value, TFolder) {
  const path = normalizeGalleryPath(value);
  if (!path) {
    return { path: "", configured: false, valid: true, folder: null };
  }

  const folder = vault.getAbstractFileByPath(path);
  return {
    path,
    configured: true,
    valid: folder instanceof TFolder,
    folder: folder instanceof TFolder ? folder : null
  };
}

function isPathInGalleryFolder(filePath, folderPath) {
  const path = normalizeGalleryPath(filePath);
  const folder = normalizeGalleryPath(folderPath);
  return !!folder && path.startsWith(`${folder}/`);
}

// Obsidian preserves path casing in metadata even on case-insensitive vaults.
// A case-only House root rename must not make a stored Entry invisible to
// Gallery search while startup reconciliation catches its metadata up.
function sameGalleryPath(left, right) {
  const a = normalizeGalleryPath(left);
  const b = normalizeGalleryPath(right);
  return !!a && !!b && a.toLocaleLowerCase() === b.toLocaleLowerCase();
}

function isPathInGalleryFolderCaseInsensitive(filePath, folderPath) {
  const path = normalizeGalleryPath(filePath).toLocaleLowerCase();
  const folder = normalizeGalleryPath(folderPath).toLocaleLowerCase();
  return !!folder && path.startsWith(`${folder}/`);
}

module.exports = {
  normalizeGalleryPath,
  resolveGalleryFolder,
  isPathInGalleryFolder,
  sameGalleryPath,
  isPathInGalleryFolderCaseInsensitive
};
