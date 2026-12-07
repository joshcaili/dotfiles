const { normalizeGalleryPath, isPathInGalleryFolder } = require("../../../gallery/gallery-path.js");
const { normalizeEntryAvatar, entryAvatarFromProperties, writeEntryAvatarProperties } = require("../../utils/entry-avatar.js");
const { entryVaultFilePath, renamedVaultPath, renameEntryManagedFilePaths } = require("../../utils/entry-vault-path.js");
const { pathBasename, pathExtension } = require("../../utils/house-icon-path.js");
const { sanitizeHousePathSegment } = require("./house-filesystem-migration-service.js");

const VAULT_SENTINEL = "__tagstudio_vault_file__";
const PLACEHOLDER_APPROVED_KEY = "__house_placeholder_approved";

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function stableJson(value) { return JSON.stringify(stableValue(value)); }

function isImageFilename(path) {
  return /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(String(path || ""));
}

function entryAvatarPath(entry) {
  const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
  return normalizeGalleryPath(avatar && avatar.imagePath
    || entry && entry.avatar && typeof entry.avatar === "object" && entry.avatar.imagePath
    || entry && entry.properties && typeof entry.properties.avatar === "string" && entry.properties.avatar);
}

function entryManagedPaths(entry) {
  return Array.from(new Set([
    entryAvatarPath(entry),
    normalizeGalleryPath(entryVaultFilePath(entry, VAULT_SENTINEL)),
    normalizeGalleryPath(entry && entry.properties && entry.properties.node_file)
  ].filter(Boolean)));
}

function findHouseEntry(entries, housePath) {
  const house = normalizeGalleryPath(housePath);
  return entries.find((entry) => normalizeGalleryPath(entryVaultFilePath(entry, VAULT_SENTINEL)) === house)
    || entries.find((entry) => String(entry && entry.name || "").trim().toLocaleLowerCase() === pathBasename(house).toLocaleLowerCase());
}

function graphReferences(data, entryId) {
  const id = String(entryId);
  const result = { fields: 0, tagEntries: 0, tagCompositions: 0, attributeFlags: 0, incomingEdges: 0, outgoingEdges: 0, total: 0 };
  for (const row of data.fields || []) if (String(row && row.entry_id) === id) result.fields++;
  for (const row of data.tag_entries || []) if (String(row && row.entry_id) === id) result.tagEntries++;
  for (const row of data.tag_compositions || []) if (String(row && row.entry_id) === id) result.tagCompositions++;
  for (const row of data.tag_entry_attribute_flags || []) if (String(row && row.entry_id) === id) result.attributeFlags++;
  for (const edge of data.full_graph && data.full_graph.edges || []) {
    if (String(edge && edge.source_id) === id) result.outgoingEdges++;
    if (String(edge && edge.target_id) === id) result.incomingEdges++;
  }
  result.total = Object.entries(result).filter(([key]) => key !== "total").reduce((sum, [, value]) => sum + value, 0);
  return result;
}

function chooseCleanupSurvivor(data, entries, houseEntryId, existingFiles) {
  const edges = data.full_graph && data.full_graph.edges || [];
  const score = (entry) => {
    const id = String(entry.id);
    const incomingSpecific = edges.filter((edge) => edge && edge.relation_type === "contains" && String(edge.target_id) === id && String(edge.source_id) !== String(houseEntryId)).length;
    const children = edges.filter((edge) => edge && edge.relation_type === "contains" && String(edge.source_id) === id).length;
    const refs = graphReferences(data, id).total;
    const existing = entryManagedPaths(entry).some((path) => existingFiles.has(path));
    return incomingSpecific * 100000 + children * 10000 + refs * 100 + (String(entry.node_type) === "folder" ? 50 : 0) + (existing ? 25 : 0) + (entryAvatarPath(entry) ? 10 : 0);
  };
  return [...entries].sort((left, right) => score(right) - score(left) || String(left.id).localeCompare(String(right.id)))[0];
}

function unionGroups(entries, identities) {
  const parent = new Map(entries.map((entry) => [String(entry.id), String(entry.id)]));
  const find = (id) => {
    const current = parent.get(id);
    if (current !== id) parent.set(id, find(current));
    return parent.get(id);
  };
  const join = (left, right) => {
    const a = find(left), b = find(right);
    if (a !== b) parent.set(b, a);
  };
  for (const ids of identities.values()) for (let index = 1; index < ids.length; index++) join(ids[0], ids[index]);
  const result = new Map();
  for (const entry of entries) {
    const root = find(String(entry.id));
    if (!result.has(root)) result.set(root, []);
    result.get(root).push(entry);
  }
  return [...result.values()].filter((group) => group.length > 1);
}

function sanitizeImagePath(filePath) {
  const path = normalizeGalleryPath(filePath);
  const slash = path.lastIndexOf("/");
  const directory = slash >= 0 ? path.slice(0, slash) : "";
  const filename = slash >= 0 ? path.slice(slash + 1) : path;
  const extension = pathExtension(filename);
  const basename = extension ? filename.slice(0, -extension.length) : filename;
  const sanitized = sanitizeHousePathSegment(basename, "unnamed");
  return `${directory ? `${directory}/` : ""}${sanitized}${extension}`;
}

function buildHouseMigrationCleanupPlan(options = {}) {
  const data = options.data || {};
  const entries = (data.entries || []).filter((entry) => entry && entry.id != null);
  const housePath = normalizeGalleryPath(options.housePath);
  if (!housePath) throw new Error("House Path is required.");
  const houseEntry = findHouseEntry(entries, housePath);
  if (!houseEntry) throw new Error(`No Entry represents House Path "${housePath}".`);
  const houseEntryId = String(houseEntry.id);
  const existingFiles = new Set((options.filePaths || []).map(normalizeGalleryPath).filter(Boolean));
  const allPaths = new Set((options.allPaths || options.filePaths || []).map(normalizeGalleryPath).filter(Boolean));
  const identities = new Map();
  const scopedEntries = [];
  for (const entry of entries) {
    const paths = entryManagedPaths(entry);
    const scoped = paths.some((path) => isPathInGalleryFolder(path, housePath));
    if (!scoped || String(entry.id) === houseEntryId) continue;
    scopedEntries.push(entry);
    const avatar = entryAvatarPath(entry);
    const filePath = normalizeGalleryPath(entryVaultFilePath(entry, VAULT_SENTINEL));
    const keys = [];
    if (avatar && isPathInGalleryFolder(avatar, housePath)) keys.push(`avatar:${avatar.toLocaleLowerCase()}`);
    if (filePath && isPathInGalleryFolder(filePath, housePath)) keys.push(`file:${filePath.toLocaleLowerCase()}`);
    for (const key of keys) {
      if (!identities.has(key)) identities.set(key, []);
      identities.get(key).push(String(entry.id));
    }
  }

  const mergeGroups = unionGroups(scopedEntries, identities).map((group) => {
    const winner = chooseCleanupSurvivor(data, group, houseEntryId, existingFiles);
    const shared = [...identities.entries()].filter(([, ids]) => group.filter((entry) => ids.includes(String(entry.id))).length > 1).map(([key]) => key);
    return { winnerId: String(winner.id), loserIds: group.filter((entry) => entry !== winner).map((entry) => String(entry.id)), identities: shared };
  });
  const survivorById = new Map();
  for (const group of mergeGroups) for (const loserId of group.loserIds) survivorById.set(loserId, group.winnerId);
  const remap = (id) => survivorById.get(String(id)) || String(id);

  const redundantRootEdgeIds = [];
  const contains = (data.full_graph && data.full_graph.edges || []).filter((edge) => edge && edge.relation_type === "contains");
  const parentsByChild = new Map();
  for (const edge of contains) {
    const child = remap(edge.target_id), parent = remap(edge.source_id);
    if (child === parent) continue;
    if (!parentsByChild.has(child)) parentsByChild.set(child, []);
    parentsByChild.get(child).push({ edge, parent });
  }
  for (const parents of parentsByChild.values()) {
    if (!parents.some(({ parent }) => parent !== houseEntryId)) continue;
    for (const { edge, parent } of parents) if (parent === houseEntryId) redundantRootEdgeIds.push(String(edge.id));
  }

  const renames = [];
  const errors = [];
  for (const oldPath of existingFiles) {
    if (!isPathInGalleryFolder(oldPath, housePath) || !isImageFilename(oldPath)) continue;
    const newPath = sanitizeImagePath(oldPath);
    if (newPath === oldPath) continue;
    if (allPaths.has(newPath) && newPath !== oldPath) {
      errors.push({ code: "cleanup_rename_collision", oldPath, newPath });
      continue;
    }
    renames.push({ oldPath, newPath });
  }
  const duplicateRenameTargets = new Map();
  for (const rename of renames) {
    const key = rename.newPath.toLocaleLowerCase();
    if (!duplicateRenameTargets.has(key)) duplicateRenameTargets.set(key, []);
    duplicateRenameTargets.get(key).push(rename.oldPath);
  }
  for (const [newPath, oldPaths] of duplicateRenameTargets) if (oldPaths.length > 1) errors.push({ code: "cleanup_duplicate_rename_target", newPath, oldPaths });

  const utilityEntries = scopedEntries.filter((entry) => {
    const paths = entryManagedPaths(entry);
    return paths.some((path) => existingFiles.has(path) && !isImageFilename(path));
  }).map((entry) => ({ entryId: remap(entry.id), paths: entryManagedPaths(entry).filter((path) => existingFiles.has(path) && !isImageFilename(path)) }));

  return {
    housePath, houseEntryId, mergeGroups, redundantRootEdgeIds, renames,
    excludedUtilityEntries: Array.from(new Map(utilityEntries.map((item) => [item.entryId, item])).values()),
    errors, canApply: errors.length === 0,
    stats: {
      duplicateGroups: mergeGroups.length,
      redundantEntries: mergeGroups.reduce((sum, group) => sum + group.loserIds.length, 0),
      redundantHouseEdges: redundantRootEdgeIds.length,
      invalidFilesToRename: renames.length,
      excludedUtilityEntries: new Set(utilityEntries.map((item) => item.entryId)).size
    }
  };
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

function mergeEntryOwnedRows(rows, remap, keyForRow, loserIds = new Set()) {
  const ordered = [...(rows || [])].sort((left, right) => Number(loserIds.has(String(left && left.entry_id))) - Number(loserIds.has(String(right && right.entry_id))));
  return dedupeRows(ordered.map((row) => {
    const entryId = row && row.entry_id;
    const nextId = remap(entryId);
    return nextId !== String(entryId) ? Object.assign({}, row, { entry_id: nextId }) : row;
  }), keyForRow);
}

function applyHouseMigrationCleanupData(data, plan) {
  if (!data || !plan || !plan.canApply) throw new Error("A valid House cleanup plan is required.");
  const entries = data.entries || [];
  const entryById = new Map(entries.map((entry) => [String(entry.id), entry]));
  const survivorById = new Map();
  for (const group of plan.mergeGroups || []) for (const loserId of group.loserIds || []) survivorById.set(String(loserId), String(group.winnerId));
  const remap = (id) => survivorById.get(String(id)) || String(id);

  for (const group of plan.mergeGroups || []) {
    const winner = entryById.get(String(group.winnerId));
    const losers = (group.loserIds || []).map((id) => entryById.get(String(id))).filter(Boolean);
    if (!winner) throw new Error(`Cleanup survivor ${group.winnerId} no longer exists.`);
    const winnerProperties = Object.assign({}, winner.properties || {});
    for (const loser of losers) {
      for (const [key, value] of Object.entries(loser.properties || {})) if (!Object.prototype.hasOwnProperty.call(winnerProperties, key) || winnerProperties[key] == null || winnerProperties[key] === "") winnerProperties[key] = value;
      for (const key of ["canvas_path", "node_id", "node_type", "name"]) if (!winner[key] && loser[key]) winner[key] = loser[key];
    }
    const avatar = normalizeEntryAvatar(winner.avatar) || entryAvatarFromProperties(winnerProperties)
      || losers.map((entry) => normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties)).find(Boolean);
    winner.properties = avatar ? writeEntryAvatarProperties(winnerProperties, avatar) : winnerProperties;
    if (avatar) winner.avatar = avatar;
  }
  data.entries = entries.filter((entry) => !survivorById.has(String(entry.id)));
  data.fields = mergeEntryOwnedRows(data.fields, remap, (row) => `${row.entry_id}\u0000${row.key}`, survivorById);
  data.tag_entries = mergeEntryOwnedRows(data.tag_entries, remap, (row) => `${row.entry_id}\u0000${row.tag_id}\u0000${row.relationType || row.label || ""}\u0000${stableJson(row.properties || {})}`, survivorById);
  data.tag_compositions = mergeEntryOwnedRows(data.tag_compositions, remap, (row) => `${row.entry_id}\u0000${row.subject_id}\u0000${row.attribute_id}\u0000${row.rel_type || ""}`, survivorById);
  data.tag_entry_attribute_flags = mergeEntryOwnedRows(data.tag_entry_attribute_flags, remap, (row) => `${row.entry_id}\u0000${row.tag_id}`, survivorById);

  const graph = data.full_graph || (data.full_graph = { nodes: [], edges: [] });
  const nodeById = new Map((graph.nodes || []).map((node) => [String(node.id), node]));
  for (const [loserId, winnerId] of survivorById) {
    const loser = nodeById.get(loserId), winner = nodeById.get(winnerId);
    if (loser && winner) {
      winner.labels = Array.from(new Set([...(winner.labels || []), ...(loser.labels || [])]));
      winner.properties = Object.assign({}, loser.properties || {}, winner.properties || {});
    } else if (loser && !winner) {
      const replacement = Object.assign({}, loser, { id: winnerId });
      graph.nodes.push(replacement); nodeById.set(winnerId, replacement);
    }
  }
  graph.nodes = dedupeRows((graph.nodes || []).filter((node) => !survivorById.has(String(node.id))), (node) => String(node.id));
  const removedEdgeIds = new Set((plan.redundantRootEdgeIds || []).map(String));
  graph.edges = dedupeRows((graph.edges || []).filter((edge) => !removedEdgeIds.has(String(edge.id))).map((edge) => {
    const next = Object.assign({}, edge, { source_id: remap(edge.source_id), target_id: remap(edge.target_id) });
    return next;
  }).filter((edge) => !(edge.relation_type === "contains" && String(edge.source_id) === String(edge.target_id))),
  (edge) => `${edge.source_id}\u0000${edge.target_id}\u0000${edge.relation_type || ""}\u0000${stableJson(edge.properties || {})}`);

  for (const { oldPath, newPath } of plan.renames || []) {
    const oldName = pathBasename(oldPath), newName = pathBasename(newPath);
    for (const entry of data.entries || []) {
      const currentNodeId = String(entry.node_id || "");
      const nextNodeId = renamedVaultPath(currentNodeId, oldPath, newPath);
      if (nextNodeId !== currentNodeId) entry.node_id = nextNodeId;
      const currentCanvas = String(entry.canvas_path || "");
      const nextCanvas = renamedVaultPath(currentCanvas, oldPath, newPath);
      if (nextCanvas !== currentCanvas) entry.canvas_path = nextCanvas;
      const referencedOldPath = entryManagedPaths(entry).includes(oldPath);
      renameEntryManagedFilePaths(entry, oldPath, newPath);
      if (entry.avatar && typeof entry.avatar === "object" && normalizeGalleryPath(entry.avatar.imagePath) === oldPath) entry.avatar = Object.assign({}, entry.avatar, { imagePath: newPath });
      if (entry.properties && typeof entry.properties === "object") {
        if (normalizeGalleryPath(entry.properties.avatar) === oldPath) entry.properties.avatar = newPath;
        if (entry.properties.__tagstudio_avatar && typeof entry.properties.__tagstudio_avatar === "object" && normalizeGalleryPath(entry.properties.__tagstudio_avatar.imagePath) === oldPath) {
          entry.properties.__tagstudio_avatar = Object.assign({}, entry.properties.__tagstudio_avatar, { imagePath: newPath });
        }
      }
      if (referencedOldPath && String(entry.name || "") === oldName) entry.name = newName;
    }
  }
  return plan.stats;
}

async function applyHouseMigrationCleanup({ vault, db, plan }) {
  if (!vault || !db || !plan || !plan.canApply) throw new Error("A valid House cleanup plan is required.");
  const originalData = JSON.parse(JSON.stringify(db.data));
  const completedRenames = [];
  try {
    for (const rename of plan.renames || []) {
      const file = vault.getAbstractFileByPath(rename.oldPath);
      if (!file) throw new Error(`Cleanup source no longer exists: "${rename.oldPath}".`);
      if (vault.getAbstractFileByPath(rename.newPath)) throw new Error(`Cleanup destination already exists: "${rename.newPath}".`);
      await vault.rename(file, rename.newPath);
      completedRenames.push(rename);
    }
    if (typeof db.applyHouseMigrationCleanupPlan === "function") {
      if (!db.applyHouseMigrationCleanupPlan(plan)) throw new Error("Could not persist House cleanup changes.");
    } else {
      applyHouseMigrationCleanupData(db.data, plan);
      if (typeof db._save === "function") db._save();
    }
    return { ok: true, stats: plan.stats };
  } catch (error) {
    db.data = originalData;
    if (typeof db._save === "function") db._save();
    for (const rename of completedRenames.reverse()) {
      const current = vault.getAbstractFileByPath(rename.newPath);
      if (current) try { await vault.rename(current, rename.oldPath); } catch (_) { /* best effort */ }
    }
    throw error;
  }
}

function buildMissingHouseImageReport(options = {}) {
  const data = options.data || {};
  const entries = data.entries || [];
  const housePath = normalizeGalleryPath(options.housePath);
  const existingFiles = new Set((options.filePaths || []).map(normalizeGalleryPath).filter(Boolean));
  const houseEntry = findHouseEntry(entries, housePath);
  if (!houseEntry) throw new Error(`No Entry represents House Path "${housePath}".`);
  const rootId = String(houseEntry.id);
  const entryById = new Map(entries.map((entry) => [String(entry.id), entry]));
  const edges = data.full_graph && data.full_graph.edges || [];
  const contains = edges.filter((edge) => edge && edge.relation_type === "contains");
  const childrenById = new Map(), parentsById = new Map();
  for (const edge of contains) {
    const source = String(edge.source_id), target = String(edge.target_id);
    if (!childrenById.has(source)) childrenById.set(source, []);
    if (!parentsById.has(target)) parentsById.set(target, []);
    childrenById.get(source).push(target); parentsById.get(target).push(source);
  }
  const reachable = new Set([rootId]), queue = [rootId];
  while (queue.length) for (const child of childrenById.get(queue.shift()) || []) if (!reachable.has(child)) { reachable.add(child); queue.push(child); }
  const excludedUtilityIds = new Set((options.excludedUtilityEntryIds || []).map(String));
  const tagById = new Map((data.tags || []).map((tag) => [String(tag.id), tag]));
  const candidates = [];
  for (const entry of entries) {
    const id = String(entry.id);
    if (id === rootId || excludedUtilityIds.has(id)) continue;
    if (entry && entry.properties && entry.properties[PLACEHOLDER_APPROVED_KEY] === true) continue;
    const paths = entryManagedPaths(entry);
    const inHouse = reachable.has(id) || paths.some((path) => isPathInGalleryFolder(path, housePath));
    if (!inHouse) continue;
    if (paths.some((path) => existingFiles.has(path) && !isImageFilename(path))) continue;
    const imagePaths = paths.filter(isImageFilename);
    if (imagePaths.some((path) => existingFiles.has(path))) continue;
    const parents = (parentsById.get(id) || []).map((parentId) => entryById.get(parentId)).filter(Boolean).map((parent) => ({ entryId: String(parent.id), name: String(parent.name || "") }));
    const children = (childrenById.get(id) || []).map((childId) => entryById.get(childId)).filter(Boolean).map((child) => ({ entryId: String(child.id), name: String(child.name || "") }));
    const specificParent = parents.some((parent) => parent.entryId !== rootId);
    const structural = children.length > 0 || specificParent || String(entry.node_type || "").toLowerCase() === "folder";
    const tagIds = new Set();
    for (const row of data.tag_entries || []) if (String(row && row.entry_id) === id) tagIds.add(String(row.tag_id));
    for (const edge of edges) if (edge && edge.relation_type === "()" && String(edge.source_id) === id) tagIds.add(String(edge.target_id));
    const tags = [...tagIds].map((tagId) => tagById.get(tagId)).filter(Boolean).map((tag) => ({ tagId: String(tag.id), name: String(tag.name || "") }));
    const storedPath = normalizeGalleryPath(entryVaultFilePath(entry, VAULT_SENTINEL)) || normalizeGalleryPath(entry && entry.properties && entry.properties.node_file) || "";
    candidates.push({
      entryId: id,
      displayName: String(entry.name || ""),
      storedPath,
      avatarPath: entryAvatarPath(entry),
      missingPaths: imagePaths.filter((path) => !existingFiles.has(path)),
      parents, children, tags,
      referenceCounts: graphReferences(data, id),
      classification: structural ? "structural_needs_placeholder" : "stale_missing_file",
      recommendedAction: structural ? "preserve_and_create_placeholder" : "delete_after_specific_approval",
      approvedAction: null
    });
  }
  candidates.sort((left, right) => left.displayName.localeCompare(right.displayName) || left.entryId.localeCompare(right.entryId));
  return {
    generatedAt: new Date(options.now || Date.now()).toISOString(),
    housePath,
    mutatesDatabase: false,
    candidates,
    summary: {
      total: candidates.length,
      structuralPlaceholders: candidates.filter((item) => item.classification === "structural_needs_placeholder").length,
      staleMissingFiles: candidates.filter((item) => item.classification === "stale_missing_file").length
    },
    reviewInstructions: "Set approvedAction to \"delete\" or \"preserve_with_placeholder\" only for candidates you approve, then run “House: Apply reviewed missing-image report”."
  };
}

function applyApprovedMissingEntryDeletionsData(data, report, approvedEntryIds) {
  const approved = new Set((approvedEntryIds || []).map(String));
  const reportIds = new Set((report && report.candidates || []).map((item) => String(item.entryId)));
  for (const id of approved) if (!reportIds.has(id)) throw new Error(`Entry ${id} is not present in the reviewed missing-image report.`);
  data.entries = (data.entries || []).filter((entry) => !approved.has(String(entry.id)));
  for (const key of ["fields", "tag_entries", "tag_compositions", "tag_entry_attribute_flags"]) data[key] = (data[key] || []).filter((row) => !approved.has(String(row && row.entry_id)));
  if (data.full_graph) {
    data.full_graph.nodes = (data.full_graph.nodes || []).filter((node) => !approved.has(String(node && node.id)));
    data.full_graph.edges = (data.full_graph.edges || []).filter((edge) => !approved.has(String(edge && edge.source_id)) && !approved.has(String(edge && edge.target_id)));
  }
  return { deleted: approved.size, entryIds: [...approved] };
}

function applyReviewedMissingEntryActionsData(data, report, actions = []) {
  const candidates = new Map((report && report.candidates || []).map((item) => [String(item.entryId), item]));
  const normalized = actions.map((action) => ({ entryId: String(action && action.entryId || ""), action: String(action && action.action || "") }));
  for (const action of normalized) {
    if (!candidates.has(action.entryId)) throw new Error(`Entry ${action.entryId} is not present in the reviewed missing-image report.`);
    if (!new Set(["delete", "preserve_with_placeholder"]).has(action.action)) throw new Error(`Unsupported reviewed action "${action.action}" for Entry ${action.entryId}.`);
  }
  const deleteIds = normalized.filter((item) => item.action === "delete").map((item) => item.entryId);
  if (deleteIds.length) applyApprovedMissingEntryDeletionsData(data, report, deleteIds);
  const entryById = new Map((data.entries || []).map((entry) => [String(entry.id), entry]));
  let preserved = 0;
  for (const action of normalized) {
    if (action.action !== "preserve_with_placeholder") continue;
    const entry = entryById.get(action.entryId), candidate = candidates.get(action.entryId);
    if (!entry) throw new Error(`Entry ${action.entryId} no longer exists.`);
    const missing = new Set((candidate.missingPaths || []).map(normalizeGalleryPath));
    const properties = writeEntryAvatarProperties(Object.assign({}, entry.properties || {}), null);
    if (missing.has(normalizeGalleryPath(properties.node_file))) delete properties.node_file;
    properties[PLACEHOLDER_APPROVED_KEY] = true;
    entry.properties = properties;
    delete entry.avatar;
    if (missing.has(normalizeGalleryPath(entry.node_id))) entry.node_id = "";
    preserved++;
  }
  return { deleted: deleteIds.length, preserved, entryIds: normalized.map((item) => item.entryId) };
}

module.exports = {
  entryAvatarPath,
  entryManagedPaths,
  graphReferences,
  buildHouseMigrationCleanupPlan,
  applyHouseMigrationCleanupData,
  applyHouseMigrationCleanup,
  buildMissingHouseImageReport,
  applyApprovedMissingEntryDeletionsData,
  applyReviewedMissingEntryActionsData,
  PLACEHOLDER_APPROVED_KEY
};
