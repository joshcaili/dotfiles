const { newNodeProperties, CREATED_AT_KEY } = require("../../node-created-at.js");
const { CANVAS_ENTRY_KEY, ENTRY_NAME_OVERRIDE_KEY } = require("../../utils/entry-name.js");
const { findCanvasEntry } = require("../../utils/entry-vault-path.js");
const { CANVAS_DEFAULT_AVATAR_KEY, canvasDefaultAvatar, normalizeEntryAvatar, entryAvatarFromProperties,
  writeEntryAvatarProperties } = require("../../utils/entry-avatar.js");
const { isPathInGalleryFolder } = require("../../../gallery/gallery-path.js");
const { isGraphNodeImagePath } = require("../../utils/graph-node-image.js");
const { equal } = require("./graph-clipboard-patch.js");

const CARD_TYPES = new Set(["text", "file", "group", "link"]);
const idOf = value => String(value ?? "").replace(/^entry:/, "");
const isCanvasPath = path => /\.canvas$/i.test(String(path || ""));
const bindingKey = (path, nodeId) => JSON.stringify([path, String(nodeId)]);

function canvasEntryHasMetadata(entry) {
  const properties = entry.properties || {};
  const defaultPath = properties[CANVAS_DEFAULT_AVATAR_KEY];
  const expectedAvatar = typeof defaultPath === "string" && entry.node_type === "file" && isGraphNodeImagePath(defaultPath)
    ? canvasDefaultAvatar(defaultPath) : null;
  const generatedAvatar = expectedAvatar && equal(entryAvatarFromProperties(properties), expectedAvatar)
    && (entry.avatar == null || equal(normalizeEntryAvatar(entry.avatar), expectedAvatar))
    ? writeEntryAvatarProperties({ [CANVAS_DEFAULT_AVATAR_KEY]: defaultPath }, expectedAvatar) : {};
  if (String(entry.name ?? "").trim() || (entry.avatar != null && !Object.keys(generatedAvatar).length)) return true;
  return Object.entries(properties).some(([key, value]) => {
    if (Object.hasOwn(generatedAvatar, key) && equal(generatedAvatar[key], value)) return false;
    if (key === CREATED_AT_KEY) return false;
    if (key === CANVAS_ENTRY_KEY || key === ENTRY_NAME_OVERRIDE_KEY) return typeof value !== "boolean";
    if (key === "editHistory") return !Array.isArray(value) || value.length > 0;
    if (key === "__tagstudio_property_types") return !(value && typeof value === "object" && !Object.keys(value).length);
    if (["canvas_path", "node_id", "node_type"].includes(key)) return String(value ?? "") !== String(entry[key] ?? "");
    return true;
  });
}

function referencedEntryIds(data) {
  const ids = new Set();
  const remember = value => { if (value != null && value !== "") ids.add(idOf(value)); };
  for (const [bucket, rows] of Object.entries(data)) {
    if (!Array.isArray(rows) || bucket === "entries") continue;
    for (const row of rows) {
      remember(row?.entry_id);
      if (["tag_parents", "instance_attr", "tag_compositions", "tag_permanent_attributes", "permanent_attr"].includes(bucket)) {
        for (const key of ["parent_id", "child_id", "subject_id", "attribute_id"]) remember(row?.[key]);
      }
    }
  }
  const graphs = [data.full_graph ?? data._metaProperties?.__tagstudio_full_graph,
    data.full_graph_state ?? data._metaProperties?.__tagstudio_full_graph_state];
  for (const graph of new Set(graphs)) {
    for (const node of graph?.nodes || []) remember(node?.id);
    for (const edge of graph?.edges || []) { remember(edge?.source_id); remember(edge?.target_id); }
  }
  return ids;
}

function cutEntryIds(cuts) {
  return new Set(cuts.flatMap(({ kind, snapshot, detachedCanvasEntryIds = [] }) => [
    ...detachedCanvasEntryIds,
    kind === "entry" || snapshot?.sourceType === "entry" ? snapshot?.sourceId : null,
    snapshot?.sourceEntryId,
    ...(snapshot?.items || []).map(item => item.attachments?.sourceId)
  ]).filter(Boolean).map(idOf));
}

function emptyCanvasEntryIds(data, candidates, protectedIds = new Set()) {
  if (!candidates.length) return new Set();
  const referenced = referencedEntryIds(data);
  return new Set(candidates.filter(entry => !protectedIds.has(idOf(entry.id)) && !referenced.has(idOf(entry.id))
    && !canvasEntryHasMetadata(entry)).map(entry => idOf(entry.id)));
}

function directCanvasEntries(data) {
  return (data.entries || []).filter(entry => isCanvasPath(entry.canvas_path) && entry.node_id && CARD_TYPES.has(entry.node_type));
}

function canvasBindingIds(data) {
  const bindings = new Map();
  for (const entry of data.entries || []) {
    if (!isCanvasPath(entry.canvas_path) || !entry.node_id) continue;
    const key = bindingKey(entry.canvas_path, entry.node_id);
    if (!bindings.has(key)) bindings.set(key, []);
    bindings.get(key).push(idOf(entry.id));
  }
  return bindings;
}

function uniquelyBoundCanvasEntries(data) {
  const bindings = canvasBindingIds(data);
  return directCanvasEntries(data).filter(entry => bindings.get(bindingKey(entry.canvas_path, entry.node_id)).length === 1);
}

function validateCanvasEntryPatch(before, after) {
  if (before.entries === after.entries) return;
  const previousBindings = canvasBindingIds(before);
  for (const [key, ids] of canvasBindingIds(after)) {
    if (ids.length > 1 && ids.some(id => !previousBindings.get(key)?.includes(id))) {
      throw new Error("Graph history conflicts with a newer Canvas card binding.");
    }
  }
  const remainingIds = new Set((after.entries || []).map(entry => idOf(entry.id)));
  const removed = directCanvasEntries(before).filter(entry => !remainingIds.has(idOf(entry.id)));
  if (!removed.length) return;
  const references = referencedEntryIds(after);
  if (removed.some(entry => references.has(idOf(entry.id)))) {
    throw new Error("Graph history conflicts with a newer Canvas Entry reference.");
  }
}

function emptiedCanvasEntries(before, after, protectedIds) {
  const empty = emptyCanvasEntryIds(after, uniquelyBoundCanvasEntries(after), protectedIds);
  if (!empty.size) return empty;
  const previous = new Map((before.entries || []).map(entry => [idOf(entry.id), entry]));
  const previousReferences = referencedEntryIds(before);
  for (const id of empty) {
    const entry = previous.get(id);
    if (!entry || (!previousReferences.has(id) && !canvasEntryHasMetadata(entry))) empty.delete(id);
  }
  return empty;
}

function stageCanvasRoot(data, root) {
  const { canvasPath, node, id } = root;
  const existing = findCanvasEntry(data.entries, canvasPath, node.id);
  if (existing) return String(existing.id);
  if (data.entries.some(entry => String(entry.id) === id)) throw new Error("The Canvas card binding changed.");
  const avatar = node.type === "file" && root.housePath && isPathInGalleryFolder(node.file, root.housePath)
    && isGraphNodeImagePath(node.file) ? canvasDefaultAvatar(node.file) : null;
  const properties = avatar ? writeEntryAvatarProperties({ [CANVAS_DEFAULT_AVATAR_KEY]: avatar.imagePath }, avatar) : {};
  data.entries.push({ id, canvas_path: canvasPath, node_id: String(node.id), node_type: node.type,
    name: "", properties: newNodeProperties(properties), ...(avatar ? { avatar } : {}) });
  return id;
}

function reviewEmptyCanvasEntries(data, canvases, hasVaultPath, protectedIds) {
  const { planCanvasEntryMigration } = require("../canvas-entry-migration.js");
  const legacy = planCanvasEntryMigration(data.entries, canvases, hasVaultPath);
  const binding = (path, id) => JSON.stringify([path, String(id)]);
  const cards = new Map();
  for (const { path, nodes } of canvases) {
    for (const node of nodes) {
      const key = binding(path, node.id);
      cards.set(key, cards.has(key) ? null : node.type);
    }
  }
  const entriesByBinding = new Map();
  const entriesById = new Map();
  const direct = directCanvasEntries(data);
  for (const entry of data.entries) {
    const id = idOf(entry.id);
    entriesById.set(id, (entriesById.get(id) || 0) + 1);
    if (!isCanvasPath(entry.canvas_path)) continue;
    const key = binding(entry.canvas_path, entry.node_id);
    entriesByBinding.set(key, (entriesByBinding.get(key) || 0) + 1);
  }
  const legacyBindings = new Map([...legacy.moves, ...legacy.unresolved].map(record => [record.id, record]));
  const legacyEntries = data.entries.filter(entry => legacyBindings.has(String(entry.id)));
  const empty = emptyCanvasEntryIds(data, [...direct, ...legacyEntries.map(entry => {
    const record = legacyBindings.get(String(entry.id));
    const properties = { ...entry.properties };
    // The migration planner used this hint to identify the native Canvas card.
    if (record.hintedCanvas && properties.canvas_path === record.hintedCanvas) delete properties.canvas_path;
    return { ...entry, node_type: entry.node_type || properties.node_type, properties };
  })], protectedIds);
  const bindings = [], review = [];
  const removedLegacyIds = new Set();
  for (const move of legacy.moves) {
    if (!empty.has(idOf(move.id))) continue;
    const nodeType = cards.get(binding(move.to, move.nodeId));
    const record = { id: move.id, path: move.to, nodeId: move.nodeId, nodeType, storedPath: move.from };
    if (entriesById.get(idOf(move.id)) === 1 && nodeType) {
      removedLegacyIds.add(move.id);
      bindings.push(record);
    } else review.push(record);
  }
  const retainedLegacyCardIds = new Set(legacyEntries.filter(entry => !removedLegacyIds.has(String(entry.id)))
    .map(entry => String(entry.node_id)));
  for (const entry of direct) {
    const key = binding(entry.canvas_path, entry.node_id);
    const id = idOf(entry.id);
    if (!empty.has(id)) continue;
    const record = { id: String(entry.id), path: entry.canvas_path, nodeId: String(entry.node_id),
      nodeType: entry.node_type, storedPath: entry.canvas_path };
    if (entriesById.get(id) === 1 && entriesByBinding.get(key) === 1 && cards.get(key) === entry.node_type
      && !retainedLegacyCardIds.has(record.nodeId)) {
      bindings.push(record);
    }
    else review.push(record);
  }
  for (const issue of legacy.unresolved) if (empty.has(idOf(issue.id))) review.push(issue);
  bindings.sort((left, right) => left.id.localeCompare(right.id));
  return { ids: bindings.map(entry => entry.id), bindings, review };
}

module.exports = { CARD_TYPES, isCanvasPath, directCanvasEntries, uniquelyBoundCanvasEntries, canvasEntryHasMetadata,
  emptyCanvasEntryIds, emptiedCanvasEntries, cutEntryIds, stageCanvasRoot, reviewEmptyCanvasEntries, validateCanvasEntryPatch };
