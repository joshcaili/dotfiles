const GALLERY_IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "bmp", "svg", "webp", "avif"
]);

const GALLERY_VIDEO_EXTENSIONS = new Set([
  "mp4", "webm", "mov", "m4v", "ogv"
]);

function getGalleryMediaKind(file) {
  const extension = String(file && file.extension || "").trim().toLowerCase();
  if (GALLERY_IMAGE_EXTENSIONS.has(extension)) return "image";
  if (GALLERY_VIDEO_EXTENSIONS.has(extension)) return "video";
  return null;
}

function isGalleryMediaFile(file) {
  return getGalleryMediaKind(file) !== null;
}

function shouldRenderCanvasMediaFileNode(node, file, options = {}) {
  return !!node
    && node.type === "file"
    && options.showCanvasMediaFileNodes !== false
    && options.mediaZoom !== 0
    && isGalleryMediaFile(file);
}

module.exports = {
  getGalleryMediaKind,
  isGalleryMediaFile,
  shouldRenderCanvasMediaFileNode
};
