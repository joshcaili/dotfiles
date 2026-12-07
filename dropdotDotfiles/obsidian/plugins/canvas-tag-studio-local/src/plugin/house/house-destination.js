const { normalizeGalleryPath } = require("../../gallery/gallery-path.js");
function normalizeHouseDestinationName(value) {
  const normalized = normalizeGalleryPath(value);
  return normalized ? normalized.split("/").pop() : "";
}
module.exports = { normalizeHouseDestinationName };
