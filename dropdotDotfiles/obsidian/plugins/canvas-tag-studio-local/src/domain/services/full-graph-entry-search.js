const { tokenize, parse } = require("../../query-parser.js");
const { buildSharedFullGraphData, fullGraphNativeKey } = require("../full-graph-data.js");
const { entryVaultFilePath } = require("../utils/entry-vault-path.js");
const { normalizeEntryAvatar, entryAvatarFromProperties } = require("../utils/entry-avatar.js");
const { findHouseFolderEntry } = require("../utils/house-image-avatar.js");
const {
  normalizeGalleryPath,
  sameGalleryPath,
  isPathInGalleryFolderCaseInsensitive
} = require("../../gallery/gallery-path.js");

const VAULT_FILE_SENTINEL = "__tagstudio_vault_file__";

function singleTagNameFromQuery(query) {
  const source = String(query == null ? "" : query).trim();
  if (!source || /^(?:MATCH|WITH|RETURN|CALL)\b/i.test(source)) return null;

  let queryNode;
  try {
    queryNode = parse(tokenize(source)).queryNode;
  } catch (_) {
    return null;
  }
  if (!queryNode || queryNode.type !== "NodeMatch") return null;

  if (queryNode.filters.length === 0 && !queryNode.exactLabel) {
    return String(queryNode.label || "").trim() || null;
  }

  if (String(queryNode.label || "").toLowerCase() !== "tag" || queryNode.filters.length !== 1) return null;
  const filter = queryNode.filters[0];
  if (!filter || filter.type !== "PropertyFilter" || String(filter.key).toLowerCase() !== "name" || filter.op !== "=") return null;
  if (typeof filter.value !== "string") return null;
  const value = filter.value.trim();
  return value && !value.includes("*") ? value : null;
}

function singleEntryNameFromQuery(query) {
  const source = String(query == null ? "" : query).trim();
  if (!source || /^(?:MATCH|WITH|RETURN|CALL)\b/i.test(source)) return null;
  let queryNode;
  try {
    queryNode = parse(tokenize(source)).queryNode;
  } catch (_) {
    return null;
  }
  if (!queryNode || queryNode.type !== "NodeMatch") return null;
  if (queryNode.quotedLabel && queryNode.filters.length === 0) return String(queryNode.label || "").trim() || null;
  if (queryNode.label || queryNode.filters.length !== 1) return null;
  const filter = queryNode.filters[0];
  if (!filter || filter.type !== "PropertyFilter" || String(filter.key).toLowerCase() !== "name" || filter.op !== "=" || typeof filter.value !== "string") return null;
  const value = filter.value.trim();
  return value && !value.includes("*") ? value : null;
}

function basename(value) {
  return String(value == null ? "" : value).replace(/\\/g, "/").split("/").pop() || "";
}

function flatBareTermsFromQuery(query) {
  const source = String(query == null ? "" : query).trim();
  if (!source || /^(?:MATCH|WITH|RETURN|CALL)\b/i.test(source)) return null;

  let tokens;
  try {
    tokens = tokenize(source);
  } catch (_) {
    return null;
  }

  const meaningful = tokens.filter((token) => token && token.type !== "SPACE");
  const isPlainWords = meaningful.length > 0 && meaningful.every((token) => token.type === "IDENTIFIER");
  const isQuotedBareValue = meaningful.length === 1 && meaningful[0].type === "STRING";
  if (!isPlainWords && !isQuotedBareValue) return null;
  return Array.from(new Set(meaningful
    .map((token) => String(token.value || "").trim().toLocaleLowerCase())
    .filter(Boolean)));
}

function searchEntriesByName(data, query) {
  const entryName = singleEntryNameFromQuery(query);
  if (!entryName || !data || !Array.isArray(data.entries)) return [];
  const needle = entryName.toLocaleLowerCase();
  return data.entries.filter((entry) => {
    if (!entry) return false;
    const properties = entry.properties && typeof entry.properties === "object" ? entry.properties : {};
    const filePath = entry.canvas_path === VAULT_FILE_SENTINEL ? entryVaultFilePath(entry, VAULT_FILE_SENTINEL) : entry.node_id;
    return [entry.name, basename(filePath)]
      .some((candidate) => String(candidate || "").toLocaleLowerCase() === needle);
  });
}

function graphTraversalIndex(graph) {
  const adjacency = new Map();
  const connect = (left, right) => {
    if (!adjacency.has(left)) adjacency.set(left, new Set());
    adjacency.get(left).add(right);
  };
  for (const edge of graph.edges) {
    if (!edge || !edge.source || !edge.target) continue;
    connect(edge.source.id, edge.target.id);
    connect(edge.target.id, edge.source.id);
  }
  return {
    adjacency,
    nodesById: new Map(graph.nodes.map((node) => [node.id, node]))
  };
}

function connectedEntriesFromSeeds(data, graph, seedIds) {
  if (!seedIds.length) return [];
  const { adjacency, nodesById } = graphTraversalIndex(graph);
  const visited = new Set();
  const queue = seedIds.slice();
  const entryIds = new Set();
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodesById.get(id);
    if (node && node.entityType === "entry" && node.rawId != null) entryIds.add(String(node.rawId));
    for (const neighbor of (adjacency.get(id) || [])) {
      if (!visited.has(neighbor)) queue.push(neighbor);
    }
  }

  const entriesById = new Map((Array.isArray(data.entries) ? data.entries : [])
    .filter((entry) => entry && entry.id != null)
    .map((entry) => [String(entry.id), entry]));
  return Array.from(entryIds, (id) => entriesById.get(id)).filter(Boolean);
}

function searchableNodeValues(node, aliasesByTag) {
  const values = [node.name, node.rawId, ...(Array.isArray(node.labels) ? node.labels : [])];
  const properties = node.properties && typeof node.properties === "object" ? node.properties : {};
  for (const [key, value] of Object.entries(properties)) {
    // These are rendering aliases, not searchable semantic properties. In particular,
    // do not make `floor1.png` equivalent to the Entry name `floor1` through node_file.
    if (key === "node_file" || key === "avatar") continue;
    values.push(key);
    if (Array.isArray(value)) values.push(...value);
    else if (value != null && typeof value !== "object") values.push(value);
  }
  if (node.entityType === "tag" && node.rawId != null) {
    values.push(...(aliasesByTag.get(String(node.rawId)) || []));
  }
  return values.map((value) => String(value == null ? "" : value).toLocaleLowerCase());
}

function searchConnectedEntriesByFlatTerms(data, query) {
  const terms = flatBareTermsFromQuery(query);
  if (!terms || terms.length === 0 || !data) return [];

  const aliasesByTag = new Map();
  for (const tag of (Array.isArray(data.tags) ? data.tags : [])) {
    if (!tag || tag.id == null) continue;
    aliasesByTag.set(String(tag.id), [tag.shorthand]);
  }
  for (const alias of (Array.isArray(data.tag_aliases) ? data.tag_aliases : [])) {
    if (!alias || alias.tag_id == null) continue;
    const id = String(alias.tag_id);
    if (!aliasesByTag.has(id)) aliasesByTag.set(id, []);
    aliasesByTag.get(id).push(alias.name);
  }

  const graph = buildSharedFullGraphData({ data, state: data.full_graph || {} });
  const seedIds = graph.nodes
    .filter((node) => {
      const values = searchableNodeValues(node, aliasesByTag);
      return terms.some((term) => values.some((value) => value.includes(term)));
    })
    .map((node) => node.id);
  return connectedEntriesFromSeeds(data, graph, seedIds);
}

function searchConnectedEntriesByTagName(data, query) {
  const tagName = singleTagNameFromQuery(query);
  if (!tagName || !data) return [];

  const needle = tagName.toLocaleLowerCase();
  const aliasesByTag = new Map();
  for (const alias of (Array.isArray(data.tag_aliases) ? data.tag_aliases : [])) {
    if (!alias || alias.tag_id == null) continue;
    const id = String(alias.tag_id);
    if (!aliasesByTag.has(id)) aliasesByTag.set(id, []);
    aliasesByTag.get(id).push(String(alias.name || "").toLocaleLowerCase());
  }

  const seedIds = [];
  for (const tag of (Array.isArray(data.tags) ? data.tags : [])) {
    if (!tag || tag.id == null) continue;
    const id = String(tag.id);
    const matches = String(tag.name || "").toLocaleLowerCase() === needle
      || String(tag.shorthand || "").toLocaleLowerCase() === needle
      || (aliasesByTag.get(id) || []).includes(needle);
    if (matches) seedIds.push(fullGraphNativeKey("tag", id));
  }
  if (seedIds.length === 0) return [];

  const graph = buildSharedFullGraphData({ data, state: data.full_graph || {} });
  return connectedEntriesFromSeeds(data, graph, seedIds);
}

function connectedEntryToGalleryHit(entry, options = {}) {
  if (!entry) return null;
  const nodeType = String(entry.node_type || (entry.properties && entry.properties.node_type) || "").toLowerCase();
  const canvasPath = entry.canvas_path;
  if (!canvasPath || (canvasPath === VAULT_FILE_SENTINEL && (nodeType === "group" || nodeType === "text"))) return null;
  const vaultFilePath = canvasPath === VAULT_FILE_SENTINEL
    ? entryVaultFilePath(entry, VAULT_FILE_SENTINEL)
    : entry.node_id;
  let galleryNodeId = vaultFilePath;
  const housePath = normalizeGalleryPath(options.housePath);
  const iconsPath = normalizeGalleryPath(options.iconsPath);
  const houseFolderPath = String(entry.properties && entry.properties.node_file || vaultFilePath || "");
  if (canvasPath === VAULT_FILE_SENTINEL && nodeType === "folder" && sameGalleryPath(houseFolderPath, housePath)) return null;
  const avatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties);
  const avatarPath = avatar && normalizeGalleryPath(avatar.imagePath);
  // Use the same persisted avatar association as Gallery selection/Global Add
  // Tag. Flat icons cannot be reversed into a nested House folder path, and
  // node_file may supersede a stale legacy node_id after a folder move.
  const isFolderBackedHouseEntry = canvasPath === VAULT_FILE_SENTINEL
    && housePath && iconsPath
    && !!findHouseFolderEntry([entry], avatarPath, housePath, iconsPath, VAULT_FILE_SENTINEL);
  if (isFolderBackedHouseEntry) {
    // Only the exact recorded avatar is eligible; never guess an extension
    // or use a House directory as the card identity.
    galleryNodeId = avatarPath;
  } else if (canvasPath === VAULT_FILE_SENTINEL && nodeType === "folder"
      && isPathInGalleryFolderCaseInsensitive(houseFolderPath, housePath)) {
    // Never use a House directory as a Gallery card key. A missing or
    // mismatched avatar is intentionally hidden until its metadata is fixed.
    return null;
  }
  return {
    canvas_path: canvasPath,
    node_id: galleryNodeId,
    entry_id: entry.id
  };
}

function projectGallerySearchHits(hits, data, options = {}) {
  const entriesById = new Map((data && data.entries || [])
    .filter((entry) => entry && entry.id != null)
    .map((entry) => [String(entry.id), entry]));
  return (hits || []).map((hit) => {
    if (!hit || hit.entry_id == null) return hit || null;
    const entry = entriesById.get(String(hit.entry_id));
    if (!entry) return hit;
    const projected = connectedEntryToGalleryHit(entry, options);
    return projected ? Object.assign({}, hit, projected) : null;
  }).filter(Boolean);
}

module.exports = {
  singleTagNameFromQuery,
  singleEntryNameFromQuery,
  flatBareTermsFromQuery,
  searchEntriesByName,
  searchConnectedEntriesByFlatTerms,
  searchConnectedEntriesByTagName,
  connectedEntryToGalleryHit,
  projectGallerySearchHits
};
