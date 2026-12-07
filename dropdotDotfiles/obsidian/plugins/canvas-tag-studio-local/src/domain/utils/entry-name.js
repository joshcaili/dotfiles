const ENTRY_NAME_OVERRIDE_KEY = "__tagstudio_name_override";
// v3 repairs names written back by the old inspector's node-ID fallback.
const CANVAS_MANUAL_NAMES_RESET_KEY = "__tagstudio_canvas_manual_names_reset_v3";
const CANVAS_ENTRY_KEY = "__tagstudio_canvas_entry";

function cleanName(value) {
  return String(value == null ? "" : value).trim();
}

function isCanvasEntry(entry) {
  if (!entry) return false;
  const properties = entry.properties || {};
  const canvasPath = String(entry.canvas_path || "");
  if (/\.canvas$/i.test(canvasPath) || /\.canvas$/i.test(String(properties.canvas_path || ""))
    || properties[CANVAS_ENTRY_KEY] === true) return true;
  return (!canvasPath || canvasPath === "__tagstudio_vault_file__")
    && ["text", "group", "link"].includes(String(entry.node_type || properties.node_type || "").toLowerCase());
}

// File cards cannot be distinguished from genuine vault files by type alone.
// Read Canvas membership before the reset and persist that provenance.
function markLegacyCanvasFileEntries(entries, dbObj) {
  const fs = require("fs");
  const path = require("path");
  const vault = dbObj && dbObj.app && dbObj.app.vault;
  const basePath = vault && vault.adapter && typeof vault.adapter.getBasePath === "function"
    ? vault.adapter.getBasePath() : dbObj && dbObj.pluginDir && path.basename(path.dirname(dbObj.pluginDir)) === "plugins"
      ? path.resolve(dbObj.pluginDir, "../../..") : null;
  if (!basePath) return;
  const nodeIds = new Set();
  const readCanvas = (filePath) => {
    const canvas = JSON.parse(fs.readFileSync(filePath, "utf8"));
    for (const node of canvas.nodes || []) if (node.type === "file") nodeIds.add(String(node.id));
  };
  if (vault && typeof vault.getFiles === "function") {
    for (const file of vault.getFiles()) if (/\.canvas$/i.test(file.path)) readCanvas(path.join(basePath, file.path));
  } else {
    const walk = (directory) => {
      for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
        if (item.name.startsWith(".")) continue;
        const filePath = path.join(directory, item.name);
        if (item.isDirectory()) walk(filePath);
        else if (item.isFile() && /\.canvas$/i.test(item.name)) readCanvas(filePath);
      }
    };
    walk(basePath);
  }
  for (const entry of entries || []) {
    const storedPath = String(entry.canvas_path || "");
    if ((!storedPath || storedPath === "__tagstudio_vault_file__")
      && String(entry.node_type || entry.properties && entry.properties.node_type || "").toLowerCase() === "file"
      && nodeIds.has(String(entry.node_id))) {
      entry.properties = { ...entry.properties, [CANVAS_ENTRY_KEY]: true };
    }
  }
}

function canvasEntryNameForBackup(entry) {
  const properties = entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
  return cleanName(entry && entry.name) || cleanName(entry && entry.display_name) || cleanName(properties.name);
}

function canvasEntriesToClearNames(entries, storedVersion, migrationVersion = 109) {
  if (Number(storedVersion) >= migrationVersion) return [];
  return (entries || []).filter((entry) => isCanvasEntry(entry) && canvasEntryNameForBackup(entry));
}

function canonicalizeEntryName(entry) {
  const source = entry && typeof entry === "object" ? entry : {};
  const sourceProperties = source.properties && typeof source.properties === "object" && !Array.isArray(source.properties)
    ? source.properties
    : {};
  const name = isCanvasEntry(source) || Object.prototype.hasOwnProperty.call(source, "name")
    ? cleanName(source.name)
    : cleanName(source.display_name);
  const properties = Object.assign({}, sourceProperties);
  delete properties.name;
  delete properties.display_name;
  const normalized = Object.assign({}, source, { name });
  delete normalized.display_name;
  if (Object.keys(properties).length) normalized.properties = properties;
  else delete normalized.properties;
  return normalized;
}

function renameDisplayNameKeys(value, seen) {
  if (!value || typeof value !== "object") return value;
  const visited = seen || new Set();
  if (visited.has(value)) return value;
  visited.add(value);
  if (Array.isArray(value)) {
    for (const item of value) renameDisplayNameKeys(item, visited);
    return value;
  }
  if (Object.prototype.hasOwnProperty.call(value, "display_name")) {
    if (!Object.prototype.hasOwnProperty.call(value, "name") || value.name == null || value.name === "") {
      value.name = value.display_name;
    }
    delete value.display_name;
  }
  for (const nested of Object.values(value)) renameDisplayNameKeys(nested, visited);
  return value;
}

function canonicalizeCompatEntryNames(data) {
  if (!data || typeof data !== "object") return data;
  if (Array.isArray(data.entries)) data.entries = data.entries.map(canonicalizeEntryName);
  if (Array.isArray(data.canvas_nodes)) data.canvas_nodes = data.canvas_nodes.map(canonicalizeEntryName);
  renameDisplayNameKeys(data);
  return data;
}

function entryHasNameOverride(entry) {
  return !!(entry && entry.properties && entry.properties[ENTRY_NAME_OVERRIDE_KEY] === true);
}

function synchronizedEntryName(existing, suggestedName, fallbackName) {
  // Source titles and filesystem paths are identities, not manual names.
  return cleanName(existing && existing.name);
}

module.exports = {
  CANVAS_MANUAL_NAMES_RESET_KEY,
  CANVAS_ENTRY_KEY,
  markLegacyCanvasFileEntries,
  ENTRY_NAME_OVERRIDE_KEY,
  isCanvasEntry,
  canvasEntryNameForBackup,
  canvasEntriesToClearNames,
  canonicalizeEntryName,
  canonicalizeCompatEntryNames,
  entryHasNameOverride,
  renameDisplayNameKeys,
  synchronizedEntryName
};
