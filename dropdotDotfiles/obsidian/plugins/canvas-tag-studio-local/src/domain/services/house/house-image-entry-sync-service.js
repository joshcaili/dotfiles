const { normalizeGalleryPath, isPathInGalleryFolder } = require("../../../gallery/gallery-path.js");
const { isGraphNodeImagePath } = require("../../utils/graph-node-image.js");
const { entryVaultFilePath } = require("../../utils/entry-vault-path.js");
const { normalizeEntryAvatar, entryAvatarFromProperties, writeEntryAvatarProperties } = require("../../utils/entry-avatar.js");

function normalizeHouseImagePath(filePath, housePath) {
  const path = normalizeGalleryPath(filePath);
  const house = normalizeGalleryPath(housePath);
  if (!path || !house || !isPathInGalleryFolder(path, house) || !isGraphNodeImagePath(path)) return null;
  if (path === `${house}/_templates` || path.startsWith(`${house}/_templates/`)) return null;
  return path;
}

function collectHouseImagePaths(folder, housePath) {
  const paths = [];
  const visit = (item) => {
    if (!item) return;
    if (Array.isArray(item.children)) {
      for (const child of item.children) visit(child);
      return;
    }
    const path = normalizeHouseImagePath(item.path, housePath);
    if (path) paths.push(path);
  };
  visit(folder);
  return paths;
}

function entryHasAvatar(entry) {
  return !!(normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties));
}

function entriesByVaultPath(db) {
  const entries = db && db.data && Array.isArray(db.data.entries) ? db.data.entries : [];
  const byPath = new Map();
  for (const entry of entries) {
    const path = entryVaultFilePath(entry);
    if (!path) continue;
    if (!byPath.has(String(path))) byPath.set(String(path), []);
    byPath.get(String(path)).push(entry);
  }
  return byPath;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function stableJson(value) {
  return JSON.stringify(stableValue(value));
}

function entryReferenceCount(data, entryId) {
  const id = String(entryId);
  let count = 0;
  for (const row of data.fields || []) if (String(row && row.entry_id) === id) count++;
  for (const row of data.tag_entries || []) if (String(row && row.entry_id) === id) count++;
  for (const row of data.tag_compositions || []) if (String(row && row.entry_id) === id) count++;
  for (const row of data.tag_entry_attribute_flags || []) if (String(row && row.entry_id) === id) count++;
  const graph = data.full_graph || {};
  for (const edge of graph.edges || []) {
    if (String(edge && edge.source_id) === id || String(edge && edge.target_id) === id) count++;
  }
  return count;
}

function chooseCanonicalEntry(data, entries) {
  return [...entries].sort((left, right) => {
    const score = (entry) => entryReferenceCount(data, entry.id) * 100
      + Object.keys(entry.properties || {}).length
      + (entryHasAvatar(entry) ? 10 : 0);
    return score(right) - score(left) || String(left.id).localeCompare(String(right.id));
  })[0];
}

function dedupeRows(rows, keyForRow) {
  const seen = new Set();
  return (rows || []).filter((row) => {
    const key = keyForRow(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function remapEntryRows(rows, duplicateIds, winnerId, keyForRow) {
  const ordered = [...(rows || [])].sort((left, right) => {
    const leftWinner = String(left && left.entry_id) === String(winnerId);
    const rightWinner = String(right && right.entry_id) === String(winnerId);
    return leftWinner === rightWinner ? 0 : (leftWinner ? -1 : 1);
  });
  const remapped = ordered.map((row) => duplicateIds.has(String(row && row.entry_id))
    ? Object.assign({}, row, { entry_id: winnerId })
    : row);
  return dedupeRows(remapped, keyForRow);
}

function consolidateHouseImageEntriesData(data, housePath, paths) {
  if (!data || !Array.isArray(data.entries)) return { canonicalized: 0, consolidated: 0, removed: 0, survivorIds: {} };
  const requested = new Set((paths || []).map((path) => normalizeHouseImagePath(path, housePath)).filter(Boolean));
  const groups = new Map();
  for (const entry of data.entries) {
    const path = normalizeHouseImagePath(entryVaultFilePath(entry), housePath);
    if (!path || (requested.size && !requested.has(path))) continue;
    if (!groups.has(path)) groups.set(path, []);
    groups.get(path).push(entry);
  }

  let canonicalized = 0;
  let consolidated = 0;
  let removed = 0;
  const survivorIds = {};
  for (const [path, entries] of groups) {
    const winner = chooseCanonicalEntry(data, entries);
    const winnerBefore = stableJson(winner);
    const losers = entries.filter((entry) => entry !== winner);
    const loserIds = new Set(losers.map((entry) => String(entry.id)));
    const winnerId = String(winner.id);

    let properties = {};
    for (const entry of losers) properties = Object.assign(properties, entry.properties || {});
    properties = Object.assign(properties, winner.properties || {}, { node_file: path });
    const avatar = normalizeEntryAvatar(winner.avatar) || entryAvatarFromProperties(winner.properties)
      || losers.map((entry) => normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties)).find(Boolean)
      || { imagePath: path, crop: { x: 0, y: 0, width: 1, height: 1 }, shape: "circle" };
    const canonicalAvatar = avatar;
    winner.canvas_path = "__tagstudio_vault_file__";
    winner.node_id = "";
    winner.node_type = winner.node_type || "file";
    winner.properties = writeEntryAvatarProperties(properties, canonicalAvatar);
    winner.avatar = canonicalAvatar;
    if (stableJson(winner) !== winnerBefore) {
      canonicalized++;
      survivorIds[path] = winnerId;
    }

    if (!losers.length) continue;
    consolidated++;
    removed += losers.length;
    survivorIds[path] = winnerId;
    data.entries = data.entries.filter((entry) => !loserIds.has(String(entry.id)));
    data.fields = remapEntryRows(data.fields, loserIds, winnerId, (row) => `${row.entry_id}\u0000${row.key}`);
    data.tag_entries = remapEntryRows(data.tag_entries, loserIds, winnerId, (row) => `${row.entry_id}\u0000${row.tag_id}\u0000${row.relationType || row.label || ""}\u0000${stableJson(row.properties || {})}`);
    data.tag_compositions = remapEntryRows(data.tag_compositions, loserIds, winnerId, (row) => `${row.entry_id}\u0000${row.subject_id}\u0000${row.attribute_id}\u0000${row.rel_type || ""}`);
    data.tag_entry_attribute_flags = remapEntryRows(data.tag_entry_attribute_flags, loserIds, winnerId, (row) => `${row.entry_id}\u0000${row.tag_id}`);

    const graph = data.full_graph || (data.full_graph = { nodes: [], edges: [] });
    let winnerNode = (graph.nodes || []).find((node) => String(node && node.id) === winnerId);
    if (!winnerNode) {
      const sourceNode = (graph.nodes || []).find((node) => loserIds.has(String(node && node.id)));
      if (sourceNode) {
        winnerNode = Object.assign({}, sourceNode, { id: winnerId });
        graph.nodes.push(winnerNode);
      }
    }
    for (const node of graph.nodes || []) {
      if (!loserIds.has(String(node && node.id)) || !winnerNode) continue;
      winnerNode.labels = Array.from(new Set([...(winnerNode.labels || []), ...(node.labels || [])]));
      winnerNode.properties = Object.assign({}, node.properties || {}, winnerNode.properties || {});
    }
    graph.nodes = (graph.nodes || []).filter((node) => !loserIds.has(String(node && node.id)));
    graph.edges = dedupeRows((graph.edges || []).map((edge) => {
      const next = Object.assign({}, edge);
      if (loserIds.has(String(next.source_id))) next.source_id = winnerId;
      if (loserIds.has(String(next.target_id))) next.target_id = winnerId;
      return next;
    }), (edge) => `${edge.source_id}\u0000${edge.target_id}\u0000${edge.relation_type || ""}\u0000${stableJson(edge.properties || {})}`);
  }
  return { canonicalized, consolidated, removed, survivorIds };
}

function syncHouseImageEntries({ db, housePath, paths }) {
  const uniquePaths = Array.from(new Set((paths || [])
    .map((path) => normalizeHouseImagePath(path, housePath))
    .filter(Boolean)));
  if (!db || !uniquePaths.length) return { scanned: uniquePaths.length, created: 0, repaired: 0, consolidated: 0, removed: 0, skipped: 0, paths: uniquePaths };

  const before = entriesByVaultPath(db);
  const beforeEntryIds = new Set((db && db.data && db.data.entries || []).map((entry) => String(entry && entry.id)));
  const beforeAvatar = new Map(uniquePaths.map((path) => [path, (before.get(path) || []).some(entryHasAvatar)]));
  const consolidation = typeof db.consolidateHouseImageEntries === "function"
    ? db.consolidateHouseImageEntries(uniquePaths)
    : consolidateHouseImageEntriesData(db.data, housePath, uniquePaths);
  const ids = typeof db.ensureVaultFileEntries === "function"
    ? db.ensureVaultFileEntries(uniquePaths)
    : uniquePaths.map((path) => db.ensureVaultFileEntry(path));
  const after = entriesByVaultPath(db);
  let created = 0;
  let repaired = 0;
  let skipped = 0;
  for (let index = 0; index < uniquePaths.length; index++) {
    const path = uniquePaths[index];
    const entry = (after.get(path) || [])[0];
    if (!ids[index] || !entry) {
      skipped++;
      continue;
    }
    if (!before.has(path) && !beforeEntryIds.has(String(entry.id))) created++;
    else if (!beforeAvatar.get(path) && entryHasAvatar(entry)) repaired++;
    else if (consolidation.survivorIds && consolidation.survivorIds[path]) repaired++;
    else skipped++;
  }
  return { scanned: uniquePaths.length, created, repaired, consolidated: consolidation.consolidated || 0, removed: consolidation.removed || 0, skipped, paths: uniquePaths };
}

module.exports = {
  normalizeHouseImagePath,
  collectHouseImagePaths,
  consolidateHouseImageEntriesData,
  syncHouseImageEntries
};
