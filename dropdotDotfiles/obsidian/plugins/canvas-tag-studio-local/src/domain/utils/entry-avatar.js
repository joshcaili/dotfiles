const { CREATED_AT_KEY } = require("../node-created-at.js");
const { extractGraphNodeImageReference, isGraphNodeImagePath } = require("./graph-node-image.js");
const { ENTRY_NAME_OVERRIDE_KEY, CANVAS_ENTRY_KEY } = require("./entry-name.js");

const ENTRY_AVATAR_KEY = "avatar";
const ENTRY_AVATAR_CROP_X_KEY = "__tagstudio_avatar_crop_x";
const ENTRY_AVATAR_CROP_Y_KEY = "__tagstudio_avatar_crop_y";
const ENTRY_AVATAR_CROP_WIDTH_KEY = "__tagstudio_avatar_crop_width";
const ENTRY_AVATAR_CROP_HEIGHT_KEY = "__tagstudio_avatar_crop_height";
const ENTRY_AVATAR_SHAPE_KEY = "__tagstudio_avatar_shape";
const CANVAS_DEFAULT_AVATAR_KEY = "__tagstudio_canvas_default_avatar";
const ENTRY_SYSTEM_TOP_LEVEL_KEYS = ["node_type", "canvas_path", "node_id"];
const ENTRY_SYSTEM_PROPERTY_KEYS = [
  CREATED_AT_KEY,
  "node_file",
  ENTRY_NAME_OVERRIDE_KEY,
  CANVAS_ENTRY_KEY,
  CANVAS_DEFAULT_AVATAR_KEY,
  ENTRY_AVATAR_KEY,
  ENTRY_AVATAR_CROP_X_KEY,
  ENTRY_AVATAR_CROP_Y_KEY,
  ENTRY_AVATAR_CROP_WIDTH_KEY,
  ENTRY_AVATAR_CROP_HEIGHT_KEY,
  ENTRY_AVATAR_SHAPE_KEY
];
const ENTRY_SYSTEM_METADATA_KEYS = [
  CREATED_AT_KEY,
  "node_type",
  "node_file",
  ENTRY_AVATAR_KEY,
  "canvas_path",
  "node_id",
  ENTRY_AVATAR_CROP_X_KEY,
  ENTRY_AVATAR_CROP_Y_KEY,
  ENTRY_AVATAR_CROP_WIDTH_KEY,
  ENTRY_AVATAR_CROP_HEIGHT_KEY,
  ENTRY_AVATAR_SHAPE_KEY
];

function normalizeEntryAvatar(value) {
  if (typeof value === "string" && value !== "[object Object]") {
    const raw = value.trim();
    try { value = JSON.parse(raw); } catch (_) { value = { imagePath: raw }; }
  }
  if (!value || typeof value !== "object") return null;
  const imagePath = extractGraphNodeImageReference(value.imagePath || value.path || value.source);
  if (!imagePath || !isGraphNodeImagePath(imagePath)) return null;
  const crop = value.crop && typeof value.crop === "object" ? value.crop : {};
  const number = (input, fallback) => Number.isFinite(Number(input)) ? Number(input) : fallback;
  const x = Math.max(0, Math.min(1, number(crop.x, 0)));
  const y = Math.max(0, Math.min(1, number(crop.y, 0)));
  const width = Math.max(0.05, Math.min(1 - x, number(crop.width, 1)));
  const height = Math.max(0.05, Math.min(1 - y, number(crop.height, 1)));
  return {
    imagePath,
    crop: { x, y, width, height },
    shape: value.shape === "circle" ? "circle" : "rect"
  };
}

function entryAvatarFromProperties(properties) {
  if (!properties || typeof properties !== "object") return null;
  const nested = normalizeEntryAvatar(properties.__tagstudio_avatar);
  if (nested) return nested;
  const rawAvatar = properties.avatar;
  if (rawAvatar && typeof rawAvatar === "object") return normalizeEntryAvatar(rawAvatar);
  const imagePath = rawAvatar;
  if (typeof imagePath !== "string") return null;
  return normalizeEntryAvatar({
    imagePath,
    crop: {
      x: properties[ENTRY_AVATAR_CROP_X_KEY],
      y: properties[ENTRY_AVATAR_CROP_Y_KEY],
      width: properties[ENTRY_AVATAR_CROP_WIDTH_KEY],
      height: properties[ENTRY_AVATAR_CROP_HEIGHT_KEY]
    },
    shape: properties[ENTRY_AVATAR_SHAPE_KEY]
  });
}

function writeEntryAvatarProperties(properties, avatar) {
  const next = Object.assign({}, properties || {});
  delete next.__tagstudio_avatar;
  delete next[ENTRY_AVATAR_CROP_X_KEY];
  delete next[ENTRY_AVATAR_CROP_Y_KEY];
  delete next[ENTRY_AVATAR_CROP_WIDTH_KEY];
  delete next[ENTRY_AVATAR_CROP_HEIGHT_KEY];
  delete next[ENTRY_AVATAR_SHAPE_KEY];
  const normalized = normalizeEntryAvatar(avatar);
  if (!normalized) {
    delete next.avatar;
    return next;
  }
  next.avatar = normalized.imagePath;
  next[ENTRY_AVATAR_CROP_X_KEY] = normalized.crop.x;
  next[ENTRY_AVATAR_CROP_Y_KEY] = normalized.crop.y;
  next[ENTRY_AVATAR_CROP_WIDTH_KEY] = normalized.crop.width;
  next[ENTRY_AVATAR_CROP_HEIGHT_KEY] = normalized.crop.height;
  next[ENTRY_AVATAR_SHAPE_KEY] = normalized.shape;
  return next;
}

function canvasDefaultAvatar(imagePath) {
  return { imagePath, crop: { x: 0, y: 0, width: 1, height: 1 }, shape: "circle" };
}

function entryAvatarSignature(entry) {
  return JSON.stringify(
    normalizeEntryAvatar(entry && entry.avatar)
      || entryAvatarFromProperties(entry && entry.properties)
      || null
  );
}

function entrySystemMetadataRows(entry) {
  const properties = entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
  const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(properties);
  const propertyOrAvatar = (key, fallback) => Object.prototype.hasOwnProperty.call(properties, key)
    ? properties[key]
    : fallback;
  const values = {
    node_type: entry && entry.node_type,
    node_file: properties.node_file,
    avatar: typeof properties.avatar === "string" ? properties.avatar : avatar && avatar.imagePath,
    canvas_path: entry && entry.canvas_path,
    node_id: entry && entry.node_id,
    [ENTRY_AVATAR_CROP_X_KEY]: propertyOrAvatar(ENTRY_AVATAR_CROP_X_KEY, avatar && avatar.crop.x),
    [ENTRY_AVATAR_CROP_Y_KEY]: propertyOrAvatar(ENTRY_AVATAR_CROP_Y_KEY, avatar && avatar.crop.y),
    [ENTRY_AVATAR_CROP_WIDTH_KEY]: propertyOrAvatar(ENTRY_AVATAR_CROP_WIDTH_KEY, avatar && avatar.crop.width),
    [ENTRY_AVATAR_CROP_HEIGHT_KEY]: propertyOrAvatar(ENTRY_AVATAR_CROP_HEIGHT_KEY, avatar && avatar.crop.height),
    [ENTRY_AVATAR_SHAPE_KEY]: propertyOrAvatar(ENTRY_AVATAR_SHAPE_KEY, avatar && avatar.shape)
  };
  return ENTRY_SYSTEM_METADATA_KEYS.map((key) => ({ key, value: values[key] == null ? "" : String(values[key]) }));
}

module.exports = {
  ENTRY_AVATAR_KEY,
  CANVAS_DEFAULT_AVATAR_KEY,
  canvasDefaultAvatar,
  ENTRY_AVATAR_CROP_X_KEY,
  ENTRY_AVATAR_CROP_Y_KEY,
  ENTRY_AVATAR_CROP_WIDTH_KEY,
  ENTRY_AVATAR_CROP_HEIGHT_KEY,
  ENTRY_AVATAR_SHAPE_KEY,
  ENTRY_SYSTEM_TOP_LEVEL_KEYS,
  ENTRY_SYSTEM_PROPERTY_KEYS,
  ENTRY_SYSTEM_METADATA_KEYS,
  normalizeEntryAvatar,
  entryAvatarFromProperties,
  writeEntryAvatarProperties,
  entryAvatarSignature,
  entrySystemMetadataRows
};
