const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function backupEntryNameValues(db) {
  const entries = (db.data.entries || []).filter((entry) => entry.name || entry.properties && entry.properties.name)
    .map((entry) => ({ id: entry.id, canvas_path: entry.canvas_path, node_id: entry.node_id,
      name: entry.name || "", ...(entry.properties && Object.hasOwn(entry.properties, "name") ? { propertiesName: entry.properties.name } : {}) }));
  if (!entries.length) return { count: 0, backupPath: null };
  const directory = db.pluginDir || db.jsonPath && path.dirname(db.jsonPath);
  if (!directory) throw new Error("Cannot clear Entry names without a recovery backup directory");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(directory, `tagstudio_entry_names_before_clear_${stamp}_${crypto.randomUUID()}.json`);
  const snapshot = { version: db.data.version, entries };
  fs.writeFileSync(backupPath, JSON.stringify(snapshot, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  if (JSON.stringify(JSON.parse(fs.readFileSync(backupPath, "utf8"))) !== JSON.stringify(snapshot)) {
    throw new Error("Entry name recovery backup verification failed");
  }
  return { count: entries.length, backupPath };
}

function clearEntryNameValues(data) {
  for (const entry of data.entries || []) {
    entry.name = "";
    if (entry.properties) {
      delete entry.properties.name;
      delete entry.properties.display_name;
    }
  }
}

module.exports = { backupEntryNameValues, clearEntryNameValues };
