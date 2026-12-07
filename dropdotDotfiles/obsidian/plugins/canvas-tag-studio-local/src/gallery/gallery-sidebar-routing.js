const { isPathInGalleryFolder } = require("./gallery-path.js");

function getGalleryTargetSourcePath(target, vaultFileSentinel) {
  if (!target) return "";
  return String(
    target.canvasPath === vaultFileSentinel ? target.nodeId : target.canvasPath || ""
  );
}

function isHouseGalleryTarget(target, housePath, vaultFileSentinel, iconsPath = "") {
  const sourcePath = getGalleryTargetSourcePath(target, vaultFileSentinel);
  // Canvas cards retain their House path even when standalone folder cards
  // are represented by avatars in the separate icons folder.
  if (target && target.canvasPath !== vaultFileSentinel
    && isPathInGalleryFolder(sourcePath, housePath)) return true;
  return isPathInGalleryFolder(
    sourcePath,
    iconsPath || housePath
  ) || (!iconsPath && isPathInGalleryFolder(sourcePath, housePath));
}

module.exports = {
  getGalleryTargetSourcePath,
  isHouseGalleryTarget
};
