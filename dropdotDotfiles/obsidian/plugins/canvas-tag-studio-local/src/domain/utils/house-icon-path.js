const { normalizeGalleryPath, isPathInGalleryFolderCaseInsensitive } = require("../../gallery/gallery-path.js");
const { isGraphNodeImagePath } = require("./graph-node-image.js");

const HOUSE_ICONS_TEMPLATE_RELATIVE_PATH = "_templates/placeholder.png";

function pathBasename(path) {
  const normalized = normalizeGalleryPath(path);
  const index = normalized.lastIndexOf("/");
  return index < 0 ? normalized : normalized.slice(index + 1);
}

function pathExtension(path) {
  const name = pathBasename(path);
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index) : "";
}

function stripPathExtension(path) {
  const extension = pathExtension(path);
  return extension ? normalizeGalleryPath(path).slice(0, -extension.length) : normalizeGalleryPath(path);
}

function relativePath(path, root) {
  const normalized = normalizeGalleryPath(path);
  const normalizedRoot = normalizeGalleryPath(root);
  if (!normalized || !normalizedRoot) return "";
  if (normalized === normalizedRoot) return "";
  return isPathInGalleryFolderCaseInsensitive(normalized, normalizedRoot)
    ? normalized.slice(normalizedRoot.length + 1)
    : "";
}

function isReservedHouseRelativePath(relative) {
  const first = normalizeGalleryPath(relative).split("/")[0] || "";
  return !first || first.startsWith(".") || first === "_templates";
}

function normalizeHouseFolderPath(path, housePath) {
  const normalized = normalizeGalleryPath(path);
  const root = normalizeGalleryPath(housePath);
  const relative = relativePath(normalized, root);
  return normalized && root && relative && !isReservedHouseRelativePath(relative) ? normalized : null;
}

function normalizeHouseIconPath(path, iconsPath) {
  const normalized = normalizeGalleryPath(path);
  const root = normalizeGalleryPath(iconsPath);
  const relative = relativePath(normalized, root);
  // Flat: icon must be a direct child of iconsPath (no subdirectories).
  return normalized && root && relative && !relative.includes("/")
    && !isReservedHouseRelativePath(relative) && isGraphNodeImagePath(normalized)
    ? normalized
    : null;
}

// Flat mapping: icons/<basename>.<ext> — depth in the House tree is irrelevant.
function iconPathForHouseFolder(folderPath, housePath, iconsPath, extension = ".png") {
  const folder = normalizeHouseFolderPath(folderPath, housePath);
  const iconRoot = normalizeGalleryPath(iconsPath);
  if (!folder || !iconRoot) return "";
  const suffix = String(extension || ".png");
  const normalizedExtension = suffix.startsWith(".") ? suffix : `.${suffix}`;
  const basename = pathBasename(folder);
  return `${iconRoot}/${basename}${normalizedExtension}`;
}

// Flat reverse: icons/Name.png -> the House folder whose basename is "Name".
// Because names are globally unique across the whole House tree, this is
// unambiguous. Returns "" for anything that is not a direct-child icon file.
function houseFolderPathForIcon(iconPath, housePath, iconsPath) {
  const icon = normalizeHouseIconPath(iconPath, iconsPath);
  const houseRoot = normalizeGalleryPath(housePath);
  if (!icon || !houseRoot) return "";
  // Flat layout: the icon sits directly in iconsPath with the same basename as
  // the House folder. The relative path from iconsPath must be a single
  // segment (no "/") — anything deeper cannot be a flat managed icon.
  const rel = relativePath(icon, iconsPath);
  if (!rel || rel.includes("/")) return "";
  const basename = stripPathExtension(rel);
  if (!basename) return "";
  return `${houseRoot}/${basename}`;
}

function iconTemplatePath(iconsPath) {
  const root = normalizeGalleryPath(iconsPath);
  return root ? `${root}/${HOUSE_ICONS_TEMPLATE_RELATIVE_PATH}` : "";
}

module.exports = {
  HOUSE_ICONS_TEMPLATE_RELATIVE_PATH,
  pathBasename,
  pathExtension,
  stripPathExtension,
  relativePath,
  isReservedHouseRelativePath,
  normalizeHouseFolderPath,
  normalizeHouseIconPath,
  iconPathForHouseFolder,
  houseFolderPathForIcon,
  iconTemplatePath
};
