// Keep avatar/icon lookup independent of any one preferred format.  These are
// the common raster and vector formats Obsidian can store as image assets;
// callers still resolve the actual vault file before rendering it.
const IMAGE_EXTENSION = /\.(?:apng|avif|bmp|gif|heic|heif|jpe?g|jxl|png|svg|tiff?|webp|xbm|xpm)$/i;

function extractGraphNodeImageReference(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;

  const embed = raw.match(/^!\[\[\s*([^\]|]+)(?:\|[^\]]*)?\s*\]\]$/);
  if (embed) return embed[1].trim() || null;

  const markdown = raw.match(/^!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+[^)]*)?\s*\)$/);
  if (markdown) return (markdown[1] || markdown[2] || "").trim() || null;

  return raw;
}

function isGraphNodeImagePath(value) {
  return typeof value === "string" && IMAGE_EXTENSION.test(value.split(/[?#]/, 1)[0]);
}

function resolveGraphNodeImageUrl(value, vault, metadataCache) {
  const reference = extractGraphNodeImageReference(value);
  if (!reference) return null;
  if (/^https?:\/\//i.test(reference)) return reference;
  if (!isGraphNodeImagePath(reference) || !vault || typeof vault.getResourcePath !== "function") return null;

  let file = typeof vault.getAbstractFileByPath === "function" ? vault.getAbstractFileByPath(reference) : null;
  if (!file && metadataCache && typeof metadataCache.getFirstLinkpathDest === "function") {
    file = metadataCache.getFirstLinkpathDest(reference, "");
  }
  if (!file || !isGraphNodeImagePath(file.path || reference)) return null;
  try {
    const url = vault.getResourcePath(file);
    return typeof url === "string" && url ? url : null;
  } catch {
    return null;
  }
}

module.exports = {
  extractGraphNodeImageReference,
  isGraphNodeImagePath,
  resolveGraphNodeImageUrl
};
