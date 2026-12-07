const { newNodeProperties, preserveNodeCreatedAt } = require("./src/domain/node-created-at.js");
const { relationName } = require("./src/domain/services/global-relation-rename-service.js");
const { getGlobalRelations, stripLegacyRelationRegistry } = require("./src/domain/services/global-relation-rename-service.js");
const { pruneUnusedRelationsData, publishUnusedRelationChanges } = require("./src/domain/services/unused-relation-cleanup-service.js");
const { reconcileInstanceGeneralLinks, publishInstanceLinkChanges } = require("./src/domain/services/instance-general-link-service.js");
const { normalizeCanvasEntryImport } = require("./src/plugin/canvas-entry-inventory.js");
/**
 * LadybugDB (Kuzu successor) persistence for Canvas Tag Studio.
 *
 * Replaces the Neo4j server wrapper (tagstudio-neo4j-db.js) with an
 * embedded, in-process graph database that:
 *   - Requires NO server process, NO native C++ rebuild, NO network socket.
 *   - Uses LadybugDB's browser synchronous WASM runtime. Obsidian's renderer
 *     disallows both Web Workers and Node worker threads, so this is the only
 *     compatible embedded runtime in this Electron environment.
 *   - Does NOT require SharedArrayBuffer or cross-origin isolation (single-
 *     threaded default build).
 *   - Uses the Emscripten virtual filesystem provided by the synchronous
 *     runtime.
 *
 * Architecture mirrors tagstudio-neo4j-db.js exactly:
 *   - Exports wrapCompatDb(BaseClass) → LadybugTagStudioCompatDb subclass
 *   - Keeps `this.data` only as a frozen, post-COMMIT projection for legacy
 *     rendering code. UI mutations execute synchronous Ladybug Cypher
 *     transactions immediately; they never mutate or diff this projection.
 *   - Reserves whole-graph replacement for the one-time import and explicit
 *     rebuild command only.
 *   - On startup: if DB has data, loads from LadybugDB. An empty database is
 *     initialized locally with default metadata; startup makes no network
 *     request and does not require a connection configuration file.
 *   - Implements searchEntriesLive() with the same Cypher query engine.
 *
 * Kuzu/LadybugDB Cypher vs Neo4j Cypher key differences:
 *   - LadybugDB uses typed relationship tables (CREATE REL TABLE IS_A ...)
 *     so all hierarchy edges share one type: IS_A (label stored as property).
 *   - Variable-length path matching (a)-[:IS_A*0..30]->(b) is supported.
 *   - Parameters are named the same way: $paramName.
 *   - getAllObjects() returns plain JS objects (equivalent to record.toObject()).
 */

"use strict";
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const {
  ENTRY_AVATAR_CROP_X_KEY,
  ENTRY_AVATAR_CROP_Y_KEY,
  ENTRY_AVATAR_CROP_WIDTH_KEY,
  ENTRY_AVATAR_CROP_HEIGHT_KEY,
  ENTRY_AVATAR_SHAPE_KEY,
  ENTRY_SYSTEM_PROPERTY_KEYS,
  CANVAS_DEFAULT_AVATAR_KEY,
  ENTRY_SYSTEM_METADATA_KEYS,
  normalizeEntryAvatar,
  entryAvatarFromProperties,
  writeEntryAvatarProperties
} = require("./src/domain/utils/entry-avatar.js");
const { isPathInGalleryFolder } = require("./src/gallery/gallery-path.js");
const { isGraphNodeImagePath } = require("./src/domain/utils/graph-node-image.js");
const { entryVaultFilePath, migrateStandaloneHouseImageEntry, renamedVaultPath, renameEntryManagedFilePaths } = require("./src/domain/utils/entry-vault-path.js");
const {
  ENTRY_NAME_OVERRIDE_KEY,
  CANVAS_MANUAL_NAMES_RESET_KEY,
  markLegacyCanvasFileEntries,
  canonicalizeEntryName,
  canonicalizeCompatEntryNames,
  canvasEntriesToClearNames,
  canvasEntryNameForBackup,
  entryHasNameOverride,
  isCanvasEntry,
  renameDisplayNameKeys,
  synchronizedEntryName
} = require("./src/domain/utils/entry-name.js");
const {
  HISTORICAL_IS_A_BACKUP,
  prepareHistoricalIsARecovery
} = require("./src/domain/db/is-a-recovery.js");
const {
  planDuplicateUntaggedEntryCleanup
} = require("./src/domain/db/duplicate-untagged-entry-cleanup.js");
const { removeDuplicateFullGraphRelations } = require("./src/domain/full-graph-mutations.js");
const { consolidateHouseImageEntriesData } = require("./src/domain/services/house/house-image-entry-sync-service.js");
const { applyHouseMigrationCleanupData, applyApprovedMissingEntryDeletionsData, applyReviewedMissingEntryActionsData } = require("./src/domain/services/house/house-migration-cleanup-service.js");
const { applyHouseFilesystemProjectionData } = require("./src/domain/services/house/house-filesystem-migration-service.js");
const { applyHouseIconRecoveryData } = require("./src/domain/services/house/house-icon-recovery-service.js");
const { mergeDuplicatePresetTagsData } = require("./src/domain/services/preset-tag-duplicate-service.js");

// v107 changed graph identities to UUID strings. v108 canonicalized Entry
// labels; v109 resets names originating from Obsidian Canvas nodes.
const DB_VERSION = 110;
const META_ID = 0;
const VAULT_FILE_SENTINEL = "__tagstudio_vault_file__";
const DEFAULT_REL_TYPE = "()";
const LABEL_PROPERTY_TEMPLATES_KEY = "__tagstudio_label_property_templates";
const DB_FILENAME = "tagstudio.lbug.db";
const RESET_MARKER_FILENAME = ".reset-ladybugdb-on-start";
const FULL_MIRROR_SCHEMA = "canvas-tag-studio-ladybugdb-raw";
const FULL_MIRROR_VERSION = 2;
const NEO4J_SYNC_SCHEMA = "canvas-tag-studio-graph-sync";
const NEO4J_SYNC_VERSION = 2;
const DB_BUFFER_BYTES = 256 * 1024 * 1024;
const mountedIdbfsPaths = new Set();

// ---------------------------------------------------------------------------
// Helper utilities
// ---------------------------------------------------------------------------

function normalizeRelType(raw) {
  let s = String(raw == null ? "" : raw).trim().toLowerCase();
  if (s === "()" || s === "(unlabeled)") return DEFAULT_REL_TYPE;
  if (!s) return DEFAULT_REL_TYPE;
  // Relation types are displayed and exported verbatim. Neo4j export escapes
  // the identifier with backticks, so punctuation such as `(bruh` is valid.
  return s;
}

function num(value, fallback) {
  if (fallback === undefined) fallback = 0;
  if (value === null || value === undefined) return fallback;
  // IDs now arrive from Ladybug as STRINGs.  Retain a nonempty string rather
  // than coercing a UUID to NaN. Numeric strings still represent versions and
  // sort order, so keep their previous numeric behavior.
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) ? numeric : trimmed;
  }
  if (typeof value === "bigint") return Number(value);
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// A Tag with ID 0 is valid in the original Tag Studio schema: Meta and Tag
// live in different tables, so their IDs do not collide.  Do not use truthy
// checks for graph identifiers or the root tag and every edge touching it is
// silently discarded.
function hasGraphId(value) {
  if (value === null || value === undefined || value === "") return false;
  if (typeof value === "string") return value.trim().length > 0;
  const n = typeof value === "bigint" ? Number(value) : Number(value);
  return Number.isFinite(n) && Number.isInteger(n);
}

function newGraphId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Node versions supported by Obsidian provide randomUUID(), but retain a
  // standards-compliant fallback for older desktop runtimes.
  const bytes = crypto.randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

function uuidGraphId(value) {
  if (!hasGraphId(value)) return null;
  return str(value).trim();
}

function str(value, fallback) {
  if (fallback === undefined) fallback = "";
  if (value === null || value === undefined) return fallback;
  return String(value);
}

// A missing hierarchy label retains the legacy is_a default; an explicit empty
// string represents an intentionally unlabeled edge.
function hierarchyLabel(value) {
  if (value == null) return "is_a";
  const label = str(value);
  return label.trim().toLowerCase() === "(unlabeled)" ? DEFAULT_REL_TYPE : label;
}

// Normalizes a tag-entry (Entry→Tag) edge label. The relationship's
// structural type is always TAGGED; its user-facing label uses the same `()`
// representation as every other unlabeled graph edge.
function tagEntryLabel(value) {
  if (value == null) return DEFAULT_REL_TYPE;
  const s = str(value).trim();
  return !s || s.toLowerCase() === "tagged" || s.toLowerCase() === "(unlabeled)" ? DEFAULT_REL_TYPE : s;
}

function neo4jRelationshipType(value) {
  // Cypher relationship types cannot be parameters. Backticks retain the
  // configured name (including the default `()`) while doubling embedded
  // backticks prevents query injection.
  return "`" + normalizeRelType(value).toUpperCase().replace(/`/g, "``") + "`";
}

function sanitizeNeo4jProps(rawProps) {
  const props = Object.assign({}, rawProps || {});
  delete props.id;
  delete props["<id>"];
  delete props["_id"];
  delete props.properties;
  delete props.label;
  delete props.relationType;
  delete props.is_category;

  for (const k of Object.keys(props)) {
    if (k.startsWith("__")) {
      delete props[k];
      continue;
    }
    const val = props[k];
    if (val === undefined) {
      delete props[k];
      continue;
    }
    if (k === "avatar") {
      if (typeof val === "string") {
        props[k] = val;
      } else if (val && typeof val === "object" && typeof val.imagePath === "string") {
        props[k] = val.imagePath;
      } else {
        delete props[k];
      }
      continue;
    }
    if (Array.isArray(val)) {
      const isPrimitiveArray = val.every(item => item === null || typeof item === "string" || typeof item === "number" || typeof item === "boolean");
      if (!isPrimitiveArray) {
        delete props[k];
      }
      continue;
    }
    if (val !== null && typeof val === "object") {
      delete props[k];
      continue;
    }
  }
  return props;
}

// Keep readable Neo4j properties on each node while the versioned sync record
// carries the complete compatibility data. Full Mirror stores raw DB rows.
function sanitizeNeo4jEntryProps(rawProps) {
  const props = sanitizeNeo4jProps(rawProps);
  for (const key of ENTRY_SYSTEM_METADATA_KEYS) delete props[key];
  return props;
}

function neo4jSyncRecord(kind, record, visible) {
  return Object.assign({}, visible || {}, {
    __tagstudio_kind: kind,
    __tagstudio_record: JSON.stringify(record)
  });
}

function neo4jSyncVisible(kind, record) {
  if (kind === "Tag") return sanitizeNeo4jProps(Object.assign({}, record.properties || {}, record));
  if (kind === "Entry") return sanitizeNeo4jEntryProps(Object.assign({}, record.properties || {}, record));
  if (kind === "Field") return { entry_id: record.entry_id, key: record.key, name: record.name, type: record.type, value: record.value };
  if (kind === "GraphNode") return sanitizeNeo4jProps(record.properties || {});
  const visible = sanitizeNeo4jProps(record.properties || {});
  if (kind === "InstanceAttr" || kind === "PermanentAttr") visible.rel_type = record.rel_type;
  if (kind === "InstanceAttr" || kind === "PermanentAttr") visible.sort_order = record.sort_order;
  return visible;
}

function applyNeo4jVisibleEdits(kind, record, neoProperties) {
  const expected = neo4jSyncVisible(kind, record);
  const actual = Object.assign({}, neoProperties || {});
  for (const key of ["id", "__tagstudio_kind", "__tagstudio_record"]) delete actual[key];
  const topLevel = kind === "Tag" ? new Set(["name", "shorthand", "color", "label", "preset", "disambiguation_id"])
    : kind === "Entry" ? new Set(["name"])
    : kind === "Field" ? new Set(["entry_id", "key", "name", "type", "value"])
    : kind === "InstanceAttr" || kind === "PermanentAttr" ? new Set(["rel_type", "sort_order"])
    : new Set();
  for (const key of new Set(Object.keys(expected).concat(Object.keys(actual)))) {
    if (stableJson(expected[key]) === stableJson(actual[key])) continue;
    const target = topLevel.has(key) ? record : (record.properties || (record.properties = {}));
    if (Object.prototype.hasOwnProperty.call(actual, key)) target[key] = actual[key];
    else delete target[key];
  }
  return record;
}

function validateNeo4jSyncSource(data) {
  const nodeIds = new Set(["__tagstudio_sync__"]);
  const add = function(id, kind) {
    const key = String(id == null ? "" : id);
    if (!key || nodeIds.has(key)) throw new Error("Neo4j sync has a missing or duplicate " + kind + " id: " + key);
    nodeIds.add(key);
  };
  const tagIds = new Set((data.tags || []).map(function(row) { return String(row.id); }));
  const entryIds = new Set((data.entries || []).map(function(row) { return String(row.id); }));
  for (const row of data.tags || []) add(row.id, "Tag");
  for (const row of data.entries || []) add(row.id, "Entry");
  for (const row of data.full_graph && data.full_graph.nodes || []) add(row.id, "graph node");
  for (const row of data.fields || []) add(String(row.entry_id) + ":" + String(row.key), "Field");
  const requireIds = function(kind, values) {
    for (const [id, ids] of values) if (!ids.has(String(id))) throw new Error("Neo4j sync " + kind + " references a missing node: " + id);
  };
  for (const row of data.tag_parents || []) requireIds("Tag relation", [[row.parent_id, tagIds], [row.child_id, tagIds]]);
  for (const row of data.tag_entries || []) requireIds("Entry tag", [[row.entry_id, entryIds], [row.tag_id, tagIds]]);
  for (const row of data.fields || []) requireIds("Field", [[row.entry_id, entryIds]]);
  for (const row of data.tag_compositions || []) requireIds("instance attribute", [[row.entry_id, entryIds], [row.subject_id, tagIds], [row.attribute_id, tagIds]]);
  for (const row of data.tag_permanent_attributes || []) requireIds("permanent attribute", [[row.subject_id, tagIds], [row.attribute_id, tagIds]]);
  for (const row of data.tag_entry_attribute_flags || []) requireIds("attribute flag", [[row.entry_id, entryIds], [row.tag_id, tagIds]]);
  for (const row of data.full_graph && data.full_graph.edges || []) {
    if (!nodeIds.has(String(row.source_id)) || !nodeIds.has(String(row.target_id))) throw new Error("Neo4j sync graph edge references a missing node: " + row.id);
  }
}

function bool(value, fallback) {
  if (fallback === undefined) fallback = false;
  if (value === null || value === undefined) return fallback;
  return !!value;
}

function propsToJson(value) {
  if (!value || typeof value !== "object") return "{}";
  try { return JSON.stringify(value); } catch (e) { return "{}"; }
}

function propsFromJson(raw) {
  if (!raw) return {};
  if (typeof raw === "object") {
    try {
      const parsed = JSON.parse(JSON.stringify(raw));
      delete parsed["<id>"]; delete parsed["_id"]; delete parsed.id;
      return parsed;
    } catch (e) { return {}; }
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (parsed && typeof parsed === "object") {
      delete parsed["<id>"];
      delete parsed["_id"];
      delete parsed.id;
      return parsed;
    }
    return {};
  } catch (e) { return {}; }
}

function takeEntryAvatar(properties) {
  if (!properties || typeof properties !== "object") return null;
  const value = normalizeEntryAvatar(properties.__tagstudio_avatar) || entryAvatarFromProperties(properties);
  delete properties.__tagstudio_avatar;
  delete properties[ENTRY_AVATAR_CROP_X_KEY];
  delete properties[ENTRY_AVATAR_CROP_Y_KEY];
  delete properties[ENTRY_AVATAR_CROP_WIDTH_KEY];
  delete properties[ENTRY_AVATAR_CROP_HEIGHT_KEY];
  delete properties[ENTRY_AVATAR_SHAPE_KEY];
  if (value && typeof properties.avatar !== "string") properties.avatar = value.imagePath;
  return value;
}

function collectExtraProperties(source, knownKeys) {
  const props = {};
  if (!source || typeof source !== "object") return props;
  const known = new Set(knownKeys || []);
  if (source.properties && typeof source.properties === "object" && !Array.isArray(source.properties)) {
    Object.assign(props, source.properties);
  } else if (source.properties != null) {
    props.properties = source.properties;
  }
  for (const key of Object.keys(source)) {
    if (key === "properties" || known.has(key)) continue;
    const value = source[key];
    if (typeof value !== "function" && value !== undefined) props[key] = value;
  }
  delete props["<id>"];
  delete props["_id"];
  delete props.id;
  return props;
}

function putProperties(target, properties) {
  if (properties && typeof properties === "object") {
    delete properties["<id>"];
    delete properties["_id"];
    delete properties.id;
    if (Object.keys(properties).length) target.properties = properties;
  }
  return target;
}

function normalizeCompatEntry(source, target, knownKeys) {
  const avatar = normalizeEntryAvatar(source && source.avatar)
    || entryAvatarFromProperties(source && source.properties);
  const properties = collectExtraProperties(source, (knownKeys || []).concat("avatar"));
  const normalized = Object.assign({}, target);
  if (avatar) normalized.avatar = avatar;
  return canonicalizeEntryName(putProperties(normalized, writeEntryAvatarProperties(properties, avatar)));
}

// ---------------------------------------------------------------------------
// LadybugDB module loading
// ---------------------------------------------------------------------------

let lbugModule = null;
let lbugLoadError = null;

async function loadSyncLadybug(pluginDir) {
  if (lbugModule) return lbugModule;
  if (!pluginDir) throw new Error("Missing plugin directory for LadybugDB runtime");
  try {
    // Obsidian's renderer cannot dynamically import a file:// ES module, and
    // Ladybug's async/node packages create Worker threads that this renderer
    // explicitly rejects. This is our bundled, CommonJS, single-threaded
    // browser build; requiring it performs no initialization or I/O.
    const runtime = path.join(pluginDir, "vendor", "ladybug-idbfs-sync.cjs");
    const mod = require(runtime);
    if (!mod || !mod.Database || !mod.Connection || !mod.init) throw new Error("Invalid LadybugDB synchronous runtime export");
    lbugModule = mod;
    lbugLoadError = null;
    return mod;
  } catch (error) {
    lbugLoadError = error;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Default / normalizing data helpers
// ---------------------------------------------------------------------------

function defaultCompatData() {
  return {
    version: DB_VERSION,
    entries: [],
    tags: [],

    tag_parents: [],

    tag_entries: [],
    tag_compositions: [],
    tag_permanent_attributes: [],
    tag_entry_attribute_flags: [],
    fields: [],
    full_graph: { labels: ["Tag", "Entry"], nodes: [], edges: [], migrated_legacy_edges: false },
    _metaProperties: {}
  };
}

function normalizeCompatData(raw) {
  const data = Object.assign({}, defaultCompatData(), raw || {});
  if ((!raw || !raw.full_graph) && data._metaProperties && data._metaProperties.__tagstudio_full_graph) data.full_graph = data._metaProperties.__tagstudio_full_graph;
  const canvasNodes = Array.isArray(raw && raw.canvas_nodes) ? raw.canvas_nodes : [];
  const legacyEntries = Array.isArray(raw && raw.entries) ? raw.entries : [];
  const merged = [];
  const seen = new Set();

  for (let i = 0; i < canvasNodes.length; i++) {
    const cn = canvasNodes[i];
    const rawId = cn.entry_id != null ? cn.entry_id : cn.id;
    if (!hasGraphId(rawId)) continue;
    const id = num(rawId);
    if (seen.has(id)) continue;
    seen.add(id);
    const canvas_path = str(cn.canvas_path);
    const node_id = str(cn.node_id);
    merged.push(normalizeCompatEntry(
      cn,
      { id, canvas_path, node_id, node_type: str(cn.node_type), name: str(cn.name || cn.display_name) },
      ["entry_id", "id", "<id>", "_id", "canvas_path", "node_id", "node_type", "name"]
    ));
  }

  for (let i = 0; i < legacyEntries.length; i++) {
    const entry = legacyEntries[i];
    if (!hasGraphId(entry && entry.id)) continue;
    const id = num(entry.id);
    if (seen.has(id)) continue;
    if (entry.canvas_path != null || entry.node_id != null) {
      seen.add(id);
      const canvas_path = str(entry.canvas_path);
      const node_id = str(entry.node_id);
      merged.push(normalizeCompatEntry(
        entry,
        { id, canvas_path, node_id, node_type: str(entry.node_type), name: str(entry.name || entry.display_name || entry.filename) },
        ["id", "<id>", "_id", "canvas_path", "node_id", "node_type", "name", "filename"]
      ));
      continue;
    }
    const p = str(entry.path);
    let canvas_path = "", node_id = "";
    if (p.startsWith("vault:")) {
      canvas_path = VAULT_FILE_SENTINEL; node_id = p.slice("vault:".length);
    } else {
      const hash = p.lastIndexOf("#");
      if (hash >= 0) { canvas_path = p.slice(0, hash); node_id = p.slice(hash + 1); }
      else { node_id = p; }
    }
    seen.add(id);
    merged.push(normalizeCompatEntry(
      entry,
      { id, canvas_path, node_id, node_type: str(entry.suffix) === "folder" ? "folder" : str(entry.suffix), name: str(entry.filename || entry.name || entry.display_name) },
      ["id", "<id>", "_id", "path", "filename", "suffix", "name"]
    ));
  }

  data.entries = merged.sort(function(a, b) { return String(a.id).localeCompare(String(b.id)); });
  data.tags = (Array.isArray(data.tags) ? data.tags : []).filter(function(tag) { return tag && typeof tag === "object"; }).map(function(tag) {
    const normalized = Object.assign({}, tag);
    delete normalized["<id>"];
    delete normalized["_id"];
    delete normalized.is_category;
    delete normalized.tag_name;

    delete normalized.color_secondary;
    normalized.id = uuidGraphId(tag.id);
    const legacyName = str(tag.name).trim() || str(tag.tag_name).trim() || str(tag.properties && (tag.properties.tag_name != null ? tag.properties.tag_name : tag.properties.name)).trim();
    normalized.name = legacyName;
    if (tag.disambiguation_id != null) normalized.disambiguation_id = uuidGraphId(tag.disambiguation_id);
    const properties = collectExtraProperties(tag, ["id", "<id>", "_id", "name", "tag_name", "color_secondary", "shorthand", "color", "label", "disambiguation_id", "is_category"]);
    delete properties["<id>"];
    delete properties["_id"];
    delete properties.id;
    delete properties.is_category;
    delete properties.name;
    delete properties.tag_name;

    delete properties.color_secondary;
    if (Object.keys(properties).length) normalized.properties = properties;
    else delete normalized.properties;
    return normalized;
  });
  data.version = DB_VERSION;
  const graph = data.full_graph && typeof data.full_graph === "object" ? data.full_graph : {};
  const isBannedLabel = function(l) { return /^(canvas)$/i.test(str(l).trim()); };
  data.full_graph = {
    labels: Array.from(new Set(["Tag", "Entry"].concat(Array.isArray(graph.labels) ? graph.labels : []).map(function(x) { return str(x).trim(); }).filter(function(x) { return x && !isBannedLabel(x); }))),
    nodes: (Array.isArray(graph.nodes) ? graph.nodes : []).filter(function(x) { return x && x.id; }).map(function(x) {
      const p = x.properties && typeof x.properties === "object" ? Object.assign({}, x.properties) : {};
      delete p["<id>"];
      delete p["_id"];
      delete p.id;
      delete p.is_category;
      return { id: str(x.id), labels: Array.from(new Set((Array.isArray(x.labels) ? x.labels : []).map(str).filter(function(x) { return x && !isBannedLabel(x); }))), properties: p };
    }),
    edges: (Array.isArray(graph.edges) ? graph.edges : []).filter(function(x) {
      if (!x || !x.id || !x.source_id || !x.target_id) return false;
      const rel = str(x.relation_type).trim();
      return !/^(instance_attr)$/i.test(rel);
    }).map(function(x) {
      const p = x.properties && typeof x.properties === "object" ? Object.assign({}, x.properties) : {};
      delete p["<id>"];
      delete p["_id"];
      delete p.id;
      delete p.is_category;
      return { id: str(x.id), source_id: str(x.source_id), target_id: str(x.target_id), relation_type: str(x.relation_type), properties: p };
    }),
    migrated_legacy_edges: !!graph.migrated_legacy_edges
  };
  // Neo4j imports can represent the same generic relationship with different
  // casing (for example `contains` and `CONTAINS`). Keep one exact relation
  // so an import cannot reintroduce visually duplicate graph edges.
  removeDuplicateFullGraphRelations(data.full_graph);
  data._metaProperties = Object.assign({}, data._metaProperties, { __tagstudio_full_graph: data.full_graph });
  stripLegacyRelationRegistry(data);
  delete data.canvas_nodes;
  if (!data.tag_compositions) data.tag_compositions = [];


  data.tag_entries = (Array.isArray(data.tag_entries) ? data.tag_entries : []).map(function(row) {
    if (!row || typeof row !== "object") return row;
    const normalized = Object.assign({}, row, { relationType: tagEntryLabel(row.relationType != null ? row.relationType : row.label) });
    const properties = Object.assign({}, row.properties || {});
    normalized.direction = row.direction === "incoming" || properties.__direction === "incoming" ? "incoming" : "outgoing";
    delete properties.__direction;
    normalized.properties = properties;
    delete normalized.label;
    return normalized;
  });
  data.tag_parents = (Array.isArray(data.tag_parents) ? data.tag_parents : []).map(function(row) {
    if (!row || typeof row !== "object") return row;
    const normalized = Object.assign({}, row, { relationType: hierarchyLabel(row.relationType != null ? row.relationType : row.label) });
    delete normalized.label;
    return normalized;
  });
  if (!data.tag_permanent_attributes) data.tag_permanent_attributes = [];
  if (!data.tag_entry_attribute_flags) data.tag_entry_attribute_flags = [];
  data.tag_compositions = (Array.isArray(data.tag_compositions) ? data.tag_compositions : []).map(function(row) {
    if (!row || typeof row !== "object") return row;
    return Object.assign({}, row, { rel_type: relationName(row.rel_type) });
  });
  data.tag_permanent_attributes = (Array.isArray(data.tag_permanent_attributes) ? data.tag_permanent_attributes : []).map(function(row) {
    if (!row || typeof row !== "object") return row;
    return Object.assign({}, row, { rel_type: relationName(row.rel_type) });
  });
  // Do not remove TAGGED rows merely because an INSTANCE_ATTR has the same
  // endpoints. Neo4j treats these as different relationship types, and both
  // are part of the authoritative source schema. UI mutations already avoid
  // creating the obsolete materialized duplicate representation themselves.
  return canonicalizeCompatEntryNames(data);
}

function _dematerializeCompositionAttributeTags(data) {
  if (!data || !Array.isArray(data.tag_entries) || !Array.isArray(data.tag_compositions)) return false;
  if (data.tag_compositions.length === 0 || data.tag_entries.length === 0) return false;
  const attrKeys = new Set();
  for (const row of data.tag_compositions) {
    if (!row) continue;
    const entryId = num(row.entry_id), attrId = num(row.attribute_id);
    if (!hasGraphId(row.entry_id) || !hasGraphId(row.attribute_id)) continue;
    attrKeys.add(entryId + ":" + attrId);
  }
  if (attrKeys.size === 0) return false;
  const before = data.tag_entries.length;
  data.tag_entries = data.tag_entries.filter(function(x) {
    if (!x) return false;
    const entryId = num(x.entry_id), tagId = num(x.tag_id);
    if (!hasGraphId(x.entry_id) || !hasGraphId(x.tag_id)) return true;
    return !attrKeys.has(entryId + ":" + tagId);
  });
  return data.tag_entries.length !== before;
}

// ---------------------------------------------------------------------------
// Schema creation
// LadybugDB requires explicit typed node/rel table declarations.
// All structural hierarchy edges (is_a) go into the IS_A rel table.
// ---------------------------------------------------------------------------

async function ensureSchema(conn) {
  const nodeTables = [
    "CREATE NODE TABLE Meta(id INT64, version INT64, properties STRING, PRIMARY KEY(id))",
    "CREATE NODE TABLE Tag(id STRING, name STRING, shorthand STRING, color STRING, label STRING, properties STRING, disambiguation_id STRING, PRIMARY KEY(id))",
    "CREATE NODE TABLE Entry(id STRING, canvas_path STRING, node_id STRING, node_type STRING, name STRING, properties STRING, PRIMARY KEY(id))",
    
    "CREATE NODE TABLE Field(id STRING, entry_id STRING, key STRING, name STRING, type STRING, value STRING, PRIMARY KEY(id))"
  ];
  const relTables = [
    "CREATE REL TABLE IS_A(FROM Tag TO Tag, label STRING, properties STRING)",
    
    "CREATE REL TABLE TAGGED(FROM Entry TO Tag, FROM Tag TO Entry, label STRING, properties STRING)",
    
    "CREATE REL TABLE HAS_FIELD(FROM Entry TO Field)",
    "CREATE REL TABLE INSTANCE_ATTR(FROM Tag TO Tag, entry_id STRING, rel_type STRING, properties STRING, sort_order INT64)",
    "CREATE REL TABLE PERMANENT_ATTR(FROM Tag TO Tag, rel_type STRING, sort_order INT64)",
    "CREATE REL TABLE ATTR_FLAG(FROM Entry TO Tag, properties STRING)"
  ];

  // Get existing tables to avoid "already exists" errors
  let existing = new Set();
  let existingResult;
  try {
    existingResult = await conn.query("CALL show_tables() RETURN name");
    if (!existingResult.isSuccess()) throw new Error(resultError(existingResult));
    const rows = await existingResult.getAllObjects();
    rows.forEach(function(r) { existing.add(str(r.name).toUpperCase()); });
  } catch (e) {
    // show_tables may not work on empty DB — proceed and catch per-table
  } finally {
    closeQuietly(existingResult);
  }

  for (const ddl of nodeTables.concat(relTables)) {
    const match = /CREATE (?:NODE|REL) TABLE (\w+)/i.exec(ddl);
    const tableName = match ? match[1].toUpperCase() : null;
    if (tableName && existing.has(tableName)) continue;
    try {
      await runStatement(conn, ddl);
    } catch (e) {
      if (!String(e.message || "").toLowerCase().includes("already exists")) throw e;
    }
  }
  await runStatement(conn, "ALTER TABLE TAGGED ADD IF NOT EXISTS FROM Tag TO Entry");

  // Attribute relationships are ordered in the UI. Persist an explicit order
  // so drag/drop movement remains database-authoritative rather than relying
  // on the transient order of an in-memory array. Existing embedded graphs are
  // upgraded in place; no graph replacement is required.
  for (const ddl of [
    "ALTER TABLE INSTANCE_ATTR ADD sort_order INT64",
    "ALTER TABLE PERMANENT_ATTR ADD sort_order INT64"
  ]) {
    try {
      await runStatement(conn, ddl);
    } catch (e) {
      if (!/exist|duplicate|already/i.test(String(e && (e.message || e)))) throw e;
    }
  }
}

async function migrateTaggedDirection(conn) {
  const rows = await queryAll(conn, "MATCH (e:Entry)-[r:TAGGED]->(t:Tag) RETURN e.id AS entry_id, t.id AS tag_id, r.label AS label, r.properties AS properties");
  const legacy = rows.filter(function(row) { return Object.prototype.hasOwnProperty.call(propsFromJson(row.properties), "__direction"); });
  if (!legacy.length) return false;
  await runStatement(conn, "BEGIN TRANSACTION");
  try {
    for (const row of legacy) {
      const properties = propsFromJson(row.properties);
      const incoming = properties.__direction === "incoming";
      delete properties.__direction;
      await executeRows(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id})-[r:TAGGED]->(t:Tag {id: row.tag_id}) WHERE r.label = row.label AND r.properties = row.old_properties DELETE r", [{ entry_id: row.entry_id, tag_id: row.tag_id, label: row.label, old_properties: row.properties }]);
      const query = incoming
        ? "UNWIND $rows AS row MATCH (t:Tag {id: row.tag_id}), (e:Entry {id: row.entry_id}) CREATE (t)-[:TAGGED {label: row.label, properties: row.properties}]->(e)"
        : "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}), (t:Tag {id: row.tag_id}) CREATE (e)-[:TAGGED {label: row.label, properties: row.properties}]->(t)";
      await executeRows(conn, query, [{ entry_id: row.entry_id, tag_id: row.tag_id, label: row.label, properties: propsToJson(properties) }]);
    }
    await runStatement(conn, "COMMIT");
  } catch (error) {
    try { await runStatement(conn, "ROLLBACK"); } catch (rollbackError) {}
    throw error;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Data insertion
// ---------------------------------------------------------------------------

function resultError(result) {
  try { return result && typeof result.getErrorMessage === "function" ? result.getErrorMessage() : "Unknown LadybugDB error"; }
  catch (e) { return "Unknown LadybugDB error"; }
}

function closeQuietly(value) {
  try { if (value && typeof value.close === "function") value.close(); } catch (e) {}
}

async function runStatement(conn, cypher) {
  let result;
  try {
    result = await conn.query(cypher);
    if (!result || !result.isSuccess()) throw new Error(resultError(result));
  } finally {
    closeQuietly(result);
  }
}

function yieldToRenderer() {
  return new Promise(function(resolve) { globalThis.setTimeout(resolve, 0); });
}

async function executeRows(conn, cypher, rows, batchSize) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return;
  const size = batchSize || 100;
  let statement;
  try {
    statement = await conn.prepare(cypher);
    if (!statement || !statement.isSuccess()) throw new Error(resultError(statement));
    for (let start = 0; start < list.length; start += size) {
      let result;
      try {
        result = await conn.execute(statement, { rows: list.slice(start, start + size) });
        if (!result || !result.isSuccess()) throw new Error(resultError(result));
      } finally {
        closeQuietly(result);
      }
      // Every query runs synchronously inside the WebAssembly instance. Yield
      // between bounded batches so an initial import cannot starve Obsidian's
      // renderer or make DevTools appear disconnected.
      if (start + size < list.length) await yieldToRenderer();
    }
  } finally {
    closeQuietly(statement);
  }
}

async function insertCompatData(conn, data) {
  const src = normalizeCompatData(data);
  await executeRows(conn,
    "UNWIND $rows AS row CREATE (:Meta {id: row.id, version: row.version, properties: row.properties})",
    [{ id: META_ID, version: DB_VERSION, properties: propsToJson(src._metaProperties) }], 1);

  await executeRows(conn,
    "UNWIND $rows AS row CREATE (:Tag {id: row.id, name: row.name, shorthand: row.shorthand, color: row.color, label: row.label, properties: row.properties, disambiguation_id: row.disambiguation_id})",
    (src.tags || []).filter(function(tag) { return hasGraphId(tag && tag.id); }).map(function(tag) {
      const props = Object.assign({}, tag.properties || {});
      if (tag.preset) props.__preset = tag.preset;
      return { id: uuidGraphId(tag.id), name: str(tag.name), shorthand: tag.shorthand == null ? "" : str(tag.shorthand), color: tag.color == null ? "" : str(tag.color), label: tag.label == null ? "" : str(tag.label), properties: propsToJson(props), disambiguation_id: tag.disambiguation_id == null ? "" : (uuidGraphId(tag.disambiguation_id) || "") };
    }));

  await executeRows(conn,
    "UNWIND $rows AS row CREATE (:Entry {id: row.id, canvas_path: row.canvas_path, node_id: row.node_id, node_type: row.node_type, name: row.name, properties: row.properties})",
    (src.entries || []).map(entryStorageRow).filter(Boolean));


  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}) CREATE (f:Field {id: row.id, entry_id: row.entry_id, key: row.key, name: row.name, type: row.type, value: row.value}) CREATE (e)-[:HAS_FIELD]->(f)",
    (src.fields || []).map(function(field) { const entryId = uuidGraphId(field && field.entry_id), key = str(field && field.key); return { id: entryId + ":" + key, entry_id: entryId, key, name: str(field && field.name), type: str(field && field.type, "TEXT_LINE"), value: str(field && field.value), _hasEntryId: !!entryId }; }).filter(function(row) { return row._hasEntryId; }));

  await executeRows(conn,
    "UNWIND $rows AS row MATCH (p:Tag {id: row.parent_id}), (c:Tag {id: row.child_id}) CREATE (p)-[:IS_A {label: row.label, properties: row.properties}]->(c)",
    (src.tag_parents || []).map(function(row) { return { parent_id: uuidGraphId(row && row.parent_id), child_id: uuidGraphId(row && row.child_id), label: hierarchyLabel(row && (row.relationType != null ? row.relationType : row.label)), properties: propsToJson(row && row.properties), _hasParentId: hasGraphId(row && row.parent_id), _hasChildId: hasGraphId(row && row.child_id) }; }).filter(function(row) { return row._hasParentId && row._hasChildId; }));


  const taggedRows = (src.tag_entries || []).map(taggedStorageRow).filter(Boolean);
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}), (t:Tag {id: row.tag_id}) CREATE (e)-[:TAGGED {label: row.label, properties: row.properties}]->(t)",
    taggedRows.filter(function(row) { return row.direction === "outgoing"; }));
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (t:Tag {id: row.tag_id}), (e:Entry {id: row.entry_id}) CREATE (t)-[:TAGGED {label: row.label, properties: row.properties}]->(e)",
    taggedRows.filter(function(row) { return row.direction === "incoming"; }));

  await executeRows(conn,
    "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id}), (a:Tag {id: row.attribute_id}) CREATE (s)-[:INSTANCE_ATTR {entry_id: row.entry_id, rel_type: row.rel_type, properties: row.properties, sort_order: row.sort_order}]->(a)",
    (src.tag_compositions || []).map(function(row, index) { return { entry_id: uuidGraphId(row && row.entry_id), subject_id: uuidGraphId(row && row.subject_id), attribute_id: uuidGraphId(row && row.attribute_id), rel_type: relationName(row && row.rel_type), properties: propsToJson(row && row.properties), sort_order: row && row.sort_order == null ? index : num(row && row.sort_order, index), _hasEntryId: hasGraphId(row && row.entry_id), _hasSubjectId: hasGraphId(row && row.subject_id), _hasAttributeId: hasGraphId(row && row.attribute_id) }; }).filter(function(row) { return row._hasEntryId && row._hasSubjectId && row._hasAttributeId; }));

  await executeRows(conn,
    "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id}), (a:Tag {id: row.attribute_id}) CREATE (s)-[:PERMANENT_ATTR {rel_type: row.rel_type, sort_order: row.sort_order}]->(a)",
    (src.tag_permanent_attributes || []).map(function(row, index) { return { subject_id: uuidGraphId(row && row.subject_id), attribute_id: uuidGraphId(row && row.attribute_id), rel_type: relationName(row && row.rel_type), sort_order: row && row.sort_order == null ? index : num(row && row.sort_order, index), _hasSubjectId: hasGraphId(row && row.subject_id), _hasAttributeId: hasGraphId(row && row.attribute_id) }; }).filter(function(row) { return row._hasSubjectId && row._hasAttributeId; }));

  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}), (t:Tag {id: row.tag_id}) CREATE (e)-[:ATTR_FLAG {properties: row.properties}]->(t)",
    (src.tag_entry_attribute_flags || []).map(function(row) { return { entry_id: uuidGraphId(row && row.entry_id), tag_id: uuidGraphId(row && row.tag_id), properties: propsToJson(row && row.properties), _hasEntryId: hasGraphId(row && row.entry_id), _hasTagId: hasGraphId(row && row.tag_id) }; }).filter(function(row) { return row._hasEntryId && row._hasTagId; }));

  return src;
}

// ---------------------------------------------------------------------------
// Data loading from LadybugDB → compat JSON shape
// ---------------------------------------------------------------------------

/**
 * Run a Cypher query and return all result rows as plain objects.
 *
 * LadybugDB's conn.query() does NOT accept parameters — parameterized queries
 * must use conn.prepare() + conn.execute(). This helper routes automatically:
 *   - No params (or empty params): plain conn.query(cypher)
 *   - With params: conn.prepare(cypher) → conn.execute(stmt, params)
 */
async function queryAll(conn, cypher, params) {
  const hasParams = params && Object.keys(params).length > 0;
  let statement, result;
  try {
    if (hasParams) {
      statement = await conn.prepare(cypher);
      if (!statement || !statement.isSuccess()) throw new Error(resultError(statement));
      result = await conn.execute(statement, params);
    } else {
      result = await conn.query(cypher);
    }
    if (!result || !result.isSuccess()) throw new Error(resultError(result));
    return result.getAllObjects();
  } finally {
    closeQuietly(result);
    closeQuietly(statement);
  }
}

// Alias for clarity at call sites that expect the same signature
const runQuery = queryAll;

// The bundled `lbug.sync` API is genuinely synchronous after init(). The
// original wrapper used `await` defensively, which made it easy to treat the
// cache as the write model. DB-first UI actions use these helpers instead: a
// click enters a Ladybug transaction and returns only after COMMIT, while the
// IDBFS browser flush remains the one unavoidable asynchronous boundary.
function queryAllSync(conn, cypher, params) {
  const hasParams = params && Object.keys(params).length > 0;
  let statement, result;
  try {
    if (hasParams) {
      statement = conn.prepare(cypher);
      if (!statement || !statement.isSuccess()) throw new Error(resultError(statement));
      result = conn.execute(statement, params);
    } else {
      result = conn.query(cypher);
    }
    if (!result || !result.isSuccess()) throw new Error(resultError(result));
    return result.getAllObjects();
  } finally {
    closeQuietly(result);
    closeQuietly(statement);
  }
}

function runStatementSync(conn, cypher) {
  queryAllSync(conn, cypher);
}

function runParamsSync(conn, cypher, params) {
  queryAllSync(conn, cypher, params || {});
}

function removeLegacyRelationRegistrySync(conn) {
  const rows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
  if (!rows[0]) return false;
  const meta = propsFromJson(rows[0].properties);
  if (!stripLegacyRelationRegistry({ _metaProperties: meta })) return false;
  runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", { id: META_ID, properties: propsToJson(meta) });
  return true;
}

function executeRowsSync(conn, cypher, rows, batchSize) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return;
  const size = batchSize || 100;
  let statement;
  try {
    statement = conn.prepare(cypher);
    if (!statement || !statement.isSuccess()) throw new Error(resultError(statement));
    for (let start = 0; start < list.length; start += size) {
      let result;
      try {
        result = conn.execute(statement, { rows: list.slice(start, start + size) });
        if (!result || !result.isSuccess()) throw new Error(resultError(result));
      } finally {
        closeQuietly(result);
      }
    }
  } finally {
    closeQuietly(statement);
  }
}

async function countTable(conn, tableName) {
  const rows = await queryAll(conn, "MATCH (n:" + tableName + ") RETURN count(n) AS c");
  return num(rows[0] && rows[0].c, 0);
}

async function isDbEmpty(conn) {
  const metaCount = await countTable(conn, "Meta");
  const tagCount = await countTable(conn, "Tag");
  const entryCount = await countTable(conn, "Entry");
  return metaCount === 0 && tagCount === 0 && entryCount === 0;
}

async function hasUuidSchema(conn) {
  try {
    const tagColumns = await queryAll(conn, "CALL table_info('Tag') RETURN name, type");
    const entryColumns = await queryAll(conn, "CALL table_info('Entry') RETURN name, type");
    const columnType = function(rows, name) {
      const row = rows.find(function(item) { return str(item.name).toLowerCase() === name; });
      return row ? str(row.type).toUpperCase() : "";
    };
    return columnType(tagColumns, "id") === "STRING" &&
      columnType(tagColumns, "disambiguation_id") === "STRING" &&
      columnType(entryColumns, "id") === "STRING";
  } catch (error) {
    return false;
  }
}

async function loadCompatData(conn) {
  const data = defaultCompatData();

  const metaRows = await queryAll(conn, "MATCH (m:Meta {id: $id}) RETURN m.version AS version, m.properties AS properties", { id: META_ID });
  if (metaRows[0]) {
    data.version = num(metaRows[0].version, DB_VERSION);
    data._metaProperties = propsFromJson(metaRows[0].properties);
    if (data._metaProperties.__tagstudio_full_graph) data.full_graph = data._metaProperties.__tagstudio_full_graph;
  }

  const tags = await queryAll(conn, "MATCH (t:Tag) RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand, t.color AS color, t.label AS label, t.properties AS properties, t.disambiguation_id AS disambiguation_id ORDER BY t.id");
  data.tags = tags.map(function(row) {
    const tag = { id: uuidGraphId(row.id), name: str(row.name), shorthand: str(row.shorthand) === "" ? null : str(row.shorthand) };
    const color = str(row.color); if (color) tag.color = color;
    const label = str(row.label); if (label) tag.label = label;
    const rawProps = propsFromJson(row.properties);
    if (rawProps.__preset) { tag.preset = rawProps.__preset; delete rawProps.__preset; }
    if (Object.keys(rawProps).length) tag.properties = rawProps;
    const dis = uuidGraphId(row.disambiguation_id); if (dis) tag.disambiguation_id = dis;
    return tag;
  });

  const entries = await queryAll(conn, "MATCH (e:Entry) RETURN e.id AS id, e.canvas_path AS canvas_path, e.node_id AS node_id, e.node_type AS node_type, e.name AS name, e.properties AS properties ORDER BY e.id");
  data.entries = entries.map(function(row) { const entry = { id: uuidGraphId(row.id), canvas_path: str(row.canvas_path), node_id: str(row.node_id), node_type: str(row.node_type), name: str(row.name) }; const props = propsFromJson(row.properties); const avatar = takeEntryAvatar(props); if (avatar) entry.avatar = avatar; if (Object.keys(props).length) entry.properties = props; return entry; });



  const fields = await queryAll(conn, "MATCH (f:Field) RETURN f.entry_id AS entry_id, f.key AS key, f.name AS name, f.type AS type, f.value AS value ORDER BY f.entry_id, f.key");
  data.fields = fields.map(function(row) { return { entry_id: uuidGraphId(row.entry_id), key: str(row.key), name: str(row.name), type: str(row.type), value: str(row.value) }; });

  const parents = await queryAll(conn, "MATCH (p:Tag)-[r:IS_A]->(c:Tag) RETURN p.id AS parent_id, c.id AS child_id, r.label AS label, r.properties AS properties ORDER BY p.id, c.id");
  data.tag_parents = parents.map(function(row) {
    const rec = { parent_id: uuidGraphId(row.parent_id), child_id: uuidGraphId(row.child_id), relationType: hierarchyLabel(row.label) };
    const props = propsFromJson(row.properties); if (Object.keys(props).length) rec.properties = props;
    return rec;
  });



  const tagged = await queryAll(conn, "MATCH (a)-[r:TAGGED]->(b) RETURN a.id AS from_id, b.id AS to_id, r.label AS label, r.properties AS properties, labels(a) AS from_labels ORDER BY a.id, b.id");
  data.tag_entries = tagged.map(taggedProjectionRow);

  const instAttr = await queryAll(conn, "MATCH (s:Tag)-[r:INSTANCE_ATTR]->(a:Tag) RETURN r.entry_id AS entry_id, s.id AS subject_id, a.id AS attribute_id, r.rel_type AS rel_type, r.properties AS properties, r.sort_order AS sort_order ORDER BY r.entry_id, s.id, r.sort_order, a.id");
  data.tag_compositions = instAttr.map(function(row, index) { const rec = { entry_id: uuidGraphId(row.entry_id), subject_id: uuidGraphId(row.subject_id), attribute_id: uuidGraphId(row.attribute_id), rel_type: relationName(row.rel_type), sort_order: num(row.sort_order, index) }; const props = propsFromJson(row.properties); if (Object.keys(props).length) rec.properties = props; return rec; });

  const permAttr = await queryAll(conn, "MATCH (s:Tag)-[r:PERMANENT_ATTR]->(a:Tag) RETURN s.id AS subject_id, a.id AS attribute_id, r.rel_type AS rel_type, r.sort_order AS sort_order ORDER BY s.id, r.sort_order, a.id");
  data.tag_permanent_attributes = permAttr.map(function(row, index) { return { subject_id: uuidGraphId(row.subject_id), attribute_id: uuidGraphId(row.attribute_id), rel_type: relationName(row.rel_type), sort_order: num(row.sort_order, index) }; });

  const attrFlags = await queryAll(conn, "MATCH (e:Entry)-[r:ATTR_FLAG]->(t:Tag) RETURN e.id AS entry_id, t.id AS tag_id, r.properties AS properties ORDER BY e.id, t.id");
  data.tag_entry_attribute_flags = attrFlags.map(function(row) { const rec = { entry_id: uuidGraphId(row.entry_id), tag_id: uuidGraphId(row.tag_id) }; const props = propsFromJson(row.properties); if (Object.keys(props).length) rec.properties = props; return rec; });

  return normalizeCompatData(data);
}

// Synchronous counterpart used only after the single-threaded synchronous
// Ladybug runtime has initialized. It reconstructs the renderer's read-only
// projection from committed Ladybug rows; mutation methods never edit this
// object in place.
// Read transaction-local rows, then persist generated tags and graph metadata. Never mutate
// the frozen UI projection or enter a nested mutation.
function reconcileInstanceLinksSync(conn, data = loadCompatDataSync(conn), options = {}) {
  const result = reconcileInstanceGeneralLinks(data, options);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (t:Tag {id: row.id}) DETACH DELETE t",
    (result.removedPresets || []).map(tag => ({ id: uuidGraphId(tag.id) })));
  executeRowsSync(conn,
    "UNWIND $rows AS row CREATE (:Tag {id: row.id, name: row.name, shorthand: row.shorthand, color: row.color, label: row.label, properties: row.properties, disambiguation_id: row.disambiguation_id})",
    result.createdPresets.map(tagStorageRow));
  if (result.createdPresets.length) {
    // Match the shape and ordering of the next committed database read.
    data.tags = normalizeCompatData(data).tags.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  if (result.added.length || result.removed || result.createdPresets.length || result.metadataChanged || result.removedPresets?.length) {
    const meta = { ...data._metaProperties, __tagstudio_full_graph: data.full_graph };
    runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", {
      id: META_ID, properties: propsToJson(meta)
    });
    data._metaProperties = meta;
  }
  return result;
}

function loadCompatDataSync(conn) {
  const data = defaultCompatData();

  const metaRows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.version AS version, m.properties AS properties", { id: META_ID });
  if (metaRows[0]) {
    data.version = num(metaRows[0].version, DB_VERSION);
    data._metaProperties = propsFromJson(metaRows[0].properties);
    if (data._metaProperties.__tagstudio_full_graph) data.full_graph = data._metaProperties.__tagstudio_full_graph;
  }

  const tags = queryAllSync(conn, "MATCH (t:Tag) RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand, t.color AS color, t.label AS label, t.properties AS properties, t.disambiguation_id AS disambiguation_id ORDER BY t.id");
  data.tags = tags.map(function(row) {
    const tag = { id: uuidGraphId(row.id), name: str(row.name), shorthand: str(row.shorthand) === "" ? null : str(row.shorthand) };
    const color = str(row.color); if (color) tag.color = color;
    const label = str(row.label); if (label) tag.label = label;
    const rawProps = propsFromJson(row.properties);
    if (rawProps.__preset) { tag.preset = rawProps.__preset; delete rawProps.__preset; }
    if (Object.keys(rawProps).length) tag.properties = rawProps;
    const dis = uuidGraphId(row.disambiguation_id); if (dis) tag.disambiguation_id = dis;
    return tag;
  });

  const entries = queryAllSync(conn, "MATCH (e:Entry) RETURN e.id AS id, e.canvas_path AS canvas_path, e.node_id AS node_id, e.node_type AS node_type, e.name AS name, e.properties AS properties ORDER BY e.id");
  data.entries = entries.map(function(row) {
    const entry = { id: uuidGraphId(row.id), canvas_path: str(row.canvas_path), node_id: str(row.node_id), node_type: str(row.node_type), name: str(row.name) };
    const props = propsFromJson(row.properties); const avatar = takeEntryAvatar(props); if (avatar) entry.avatar = avatar; if (Object.keys(props).length) entry.properties = props;
    return entry;
  });



  const fields = queryAllSync(conn, "MATCH (f:Field) RETURN f.entry_id AS entry_id, f.key AS key, f.name AS name, f.type AS type, f.value AS value ORDER BY f.entry_id, f.key");
  data.fields = fields.map(function(row) { return { entry_id: uuidGraphId(row.entry_id), key: str(row.key), name: str(row.name), type: str(row.type), value: str(row.value) }; });

  const parents = queryAllSync(conn, "MATCH (p:Tag)-[r:IS_A]->(c:Tag) RETURN p.id AS parent_id, c.id AS child_id, r.label AS label, r.properties AS properties ORDER BY p.id, c.id");
  data.tag_parents = parents.map(function(row) {
    const rec = { parent_id: uuidGraphId(row.parent_id), child_id: uuidGraphId(row.child_id), relationType: hierarchyLabel(row.label) };
    const props = propsFromJson(row.properties); if (Object.keys(props).length) rec.properties = props;
    return rec;
  });



  const tagged = queryAllSync(conn, "MATCH (a)-[r:TAGGED]->(b) RETURN a.id AS from_id, b.id AS to_id, r.label AS label, r.properties AS properties, labels(a) AS from_labels ORDER BY a.id, b.id");
  data.tag_entries = tagged.map(taggedProjectionRow);

  const instAttr = queryAllSync(conn, "MATCH (s:Tag)-[r:INSTANCE_ATTR]->(a:Tag) RETURN r.entry_id AS entry_id, s.id AS subject_id, a.id AS attribute_id, r.rel_type AS rel_type, r.properties AS properties, r.sort_order AS sort_order ORDER BY r.entry_id, s.id, r.sort_order, a.id");
  data.tag_compositions = instAttr.map(function(row, index) {
    const rec = { entry_id: uuidGraphId(row.entry_id), subject_id: uuidGraphId(row.subject_id), attribute_id: uuidGraphId(row.attribute_id), rel_type: relationName(row.rel_type), sort_order: num(row.sort_order, index) };
    const props = propsFromJson(row.properties); if (Object.keys(props).length) rec.properties = props;
    return rec;
  });

  const permAttr = queryAllSync(conn, "MATCH (s:Tag)-[r:PERMANENT_ATTR]->(a:Tag) RETURN s.id AS subject_id, a.id AS attribute_id, r.rel_type AS rel_type, r.sort_order AS sort_order ORDER BY s.id, r.sort_order, a.id");
  data.tag_permanent_attributes = permAttr.map(function(row, index) { return { subject_id: uuidGraphId(row.subject_id), attribute_id: uuidGraphId(row.attribute_id), rel_type: relationName(row.rel_type), sort_order: num(row.sort_order, index) }; });

  const attrFlags = queryAllSync(conn, "MATCH (e:Entry)-[r:ATTR_FLAG]->(t:Tag) RETURN e.id AS entry_id, t.id AS tag_id, r.properties AS properties ORDER BY e.id, t.id");
  data.tag_entry_attribute_flags = attrFlags.map(function(row) {
    const rec = { entry_id: uuidGraphId(row.entry_id), tag_id: uuidGraphId(row.tag_id) };
    const props = propsFromJson(row.properties); if (Object.keys(props).length) rec.properties = props;
    return rec;
  });

  return normalizeCompatData(data);
}

// ---------------------------------------------------------------------------
// Transactional full replacement (migration/rebuild only)
// ---------------------------------------------------------------------------

async function saveCompatData(conn, data, beforeCommit) {
  // This is deliberately reserved for the one-time Neo4j migration and the
  // explicit rebuild command. Normal UI edits use the DB-first methods on
  // LadybugTagStudioCompatDb below and never replace the graph from a cache.
  await runStatement(conn, "BEGIN TRANSACTION");
  try {
    // A whole-graph replacement also recreates the singleton Meta(id: 0)
    // node. Delete it with the rest of the imported graph so an explicit
    // reload does not violate Meta's primary-key constraint on its next run.
    const tables = ["Meta", "Field", "Tag", "Entry"];
    for (const tableName of tables) {
      await runStatement(conn, "MATCH (n:" + tableName + ") DETACH DELETE n");
    }
    const normalized = await insertCompatData(conn, data);
    if (typeof beforeCommit === "function") await beforeCommit(conn, normalized);
    await runStatement(conn, "COMMIT");
    return normalized;
  } catch (error) {
    try { await runStatement(conn, "ROLLBACK"); } catch (rollbackError) {}
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Retired compatibility-delta helpers
// ---------------------------------------------------------------------------
//
// These private legacy helpers are not part of the runtime write path. The
// running plugin issues direct Cypher mutations and rebuilds `this.data` from
// committed Ladybug rows. They can be removed once old development fixtures
// no longer reference them.

function snapshotCompatData(data) {
  // A JSON clone makes the baseline independent from the mutable UI cache and
  // matches the values Ladybug can store (plain JSON primitives/objects).
  const source = data || defaultCompatData();
  return normalizeCompatData(JSON.parse(JSON.stringify(source)));
}

function freezeCompatProjection(value, seen) {
  if (!value || typeof value !== "object") return value;
  const visited = seen || new Set();
  if (visited.has(value)) return value;
  visited.add(value);
  Object.keys(value).forEach(function(key) { freezeCompatProjection(value[key], visited); });
  try { Object.freeze(value); } catch (error) {}
  return value;
}

function stableJson(value) {
  if (value === null) return "null";
  const valueType = typeof value;
  if (valueType === "string" || valueType === "boolean") return JSON.stringify(value);
  if (valueType === "number") return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  if (valueType === "bigint") return JSON.stringify(String(value));
  if (valueType === "undefined") return "null";
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (valueType === "object") {
    return "{" + Object.keys(value).sort().map(function(key) {
      return JSON.stringify(key) + ":" + stableJson(value[key]);
    }).join(",") + "}";
  }
  return JSON.stringify(String(value));
}

// ---------------------------------------------------------------------------
// Family-scoped Tag→Tag relations
// ---------------------------------------------------------------------------
//
// Ladybug stores all graph relations in IS_A and keeps the user-facing Neo4j
// relationship type in r.label.  A shared relation therefore needs no schema
// change: the canonical definition and its materialization manifest live in
// the existing Meta.properties JSON, while the visible edges remain ordinary
// IS_A rows.  Keeping the manifest separate is important: arbitrary user
// edge properties must round-trip unchanged and must not be polluted by an
// implementation-only marker.
const FAMILY_RELATIONS_META_KEY = "__tagstudio_family_relations";
// v4 re-adopts the persisted graph after the two-endpoint family model was
// introduced. This repairs v3 metadata that was saved without a definition
// for an already-existing relation, while retaining explicit unlabeled edges
// as local relations.
const FAMILY_RELATIONS_STATE_VERSION = 4;

function cloneJsonValue(value, fallback) {
  if (value === undefined) return fallback === undefined ? null : fallback;
  try { return JSON.parse(JSON.stringify(value)); } catch (error) { return fallback === undefined ? null : fallback; }
}

function normalizeFamilyRelationPolicy(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const rawLabels = Array.isArray(source.sharedTagRelationLabels)
    ? source.sharedTagRelationLabels
    : Array.isArray(source.labels) ? source.labels : ["is_a"];
  const labels = Array.from(new Set(rawLabels
    .map(function(value) { return String(value == null ? "" : value).trim(); })
    .filter(Boolean)
    .map(normalizeRelType)))
    .sort(function(a, b) { return a.localeCompare(b); });
  // A missing setting intentionally enables the historic hierarchy relation
  // as the first shared relation.  An explicitly empty array disables sharing.
  const hasExplicitLabels = Array.isArray(source.sharedTagRelationLabels) || Array.isArray(source.labels);
  const sharedTagRelationLabels = hasExplicitLabels ? labels : ["is_a"];
  const rawRules = source.familyIdentityRules && typeof source.familyIdentityRules === "object" && !Array.isArray(source.familyIdentityRules)
    ? source.familyIdentityRules : {};
  const familyIdentityRules = {};
  for (const rawLabel of Object.keys(rawRules).sort(function(a, b) { return a.localeCompare(b); })) {
    const label = String(rawLabel == null ? "" : rawLabel).trim();
    if (!label) continue;
    const rawKeys = Array.isArray(rawRules[rawLabel]) ? rawRules[rawLabel] : [rawRules[rawLabel]];
    const keys = Array.from(new Set(rawKeys
      .map(function(key) { return String(key == null ? "" : key).trim(); })
      .filter(Boolean)))
      .sort(function(a, b) { return a.localeCompare(b); });
    if (keys.length) familyIdentityRules[label] = keys;
  }
  return { sharedTagRelationLabels, familyIdentityRules };
}

function familyPolicySignature(policy) {
  return stableJson(normalizeFamilyRelationPolicy(policy));
}

function familyNeo4jLabel(tag) {
  // `Tag.label` stores an optional *additional* Neo4j label such as Person.
  // Plain (:Tag { ... }) nodes therefore load with an empty value here, but
  // their actual Neo4j label is still Tag and must participate in a family.
  return str(tag && tag.label).trim() || "Tag";
}

function familyIdentityKeysForTag(tag, policy) {
  const label = familyNeo4jLabel(tag);
  const rules = policy && policy.familyIdentityRules || {};
  return Array.isArray(rules[label]) && rules[label].length ? rules[label] : ["name"];
}

function familyIdentityValue(tag, key) {
  if (!tag || !key) return { present: false };
  if (key === "id") {
    return Object.prototype.hasOwnProperty.call(tag, "id") && tag.id !== undefined
      ? { present: true, value: tag.id } : { present: false };
  }
  if (key === "name") {
    return Object.prototype.hasOwnProperty.call(tag, "name") && tag.name !== undefined
      ? { present: true, value: tag.name } : { present: false };
  }
  const properties = tag.properties && typeof tag.properties === "object" && !Array.isArray(tag.properties)
    ? tag.properties : {};
  return Object.prototype.hasOwnProperty.call(properties, key) && properties[key] !== undefined
    ? { present: true, value: properties[key] } : { present: false };
}

function familySignatureForTag(tag, policy) {
  const label = familyNeo4jLabel(tag);
  const keys = familyIdentityKeysForTag(tag, policy);
  const values = [];
  for (const key of keys) {
    const identity = familyIdentityValue(tag, key);
    if (!identity.present) return null;
    values.push({ key, value: identity.value });
  }
  // stableJson preserves primitive types and recursively sorts object keys,
  // which gives exact, deterministic equality for imported Neo4j arrays and
  // structured values as well as the scalar values exposed by the inspector.
  return stableJson({ label, values });
}

function familySignatureMatchesPolicy(signature, policy) {
  try {
    const parsed = JSON.parse(String(signature || ""));
    const label = str(parsed && parsed.label).trim();
    const values = Array.isArray(parsed && parsed.values) ? parsed.values : [];
    const actualKeys = values.map(function(item) { return str(item && item.key); }).sort(function(a, b) { return a.localeCompare(b); });
    const expectedKeys = (policy && policy.familyIdentityRules && policy.familyIdentityRules[label]
      ? policy.familyIdentityRules[label] : ["name"]).slice().sort(function(a, b) { return a.localeCompare(b); });
    return !!label && stableJson(actualKeys) === stableJson(expectedKeys);
  } catch (error) {
    return false;
  }
}

function familyDefinitionEndpointKey(familySignature, tagId) {
  return familySignature ? "family:" + str(familySignature) : "tag:" + str(tagId);
}

function familyDefinitionKey(definition) {
  return familyDefinitionEndpointKey(definition && definition.sourceFamilySignature, definition && definition.sourceTagId) + "\u0000" +
    str(definition && definition.relationLabel) + "\u0000" +
    familyDefinitionEndpointKey(definition && definition.targetFamilySignature, definition && definition.targetTagId);
}

function familyMaterializationKey(row) {
  return str(row && row.sourceTagId) + "\u0000" +
    str(row && row.relationLabel) + "\u0000" + str(row && row.targetTagId);
}

function normalizeFamilyRelationState(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const version = Number.isInteger(Number(source.version)) ? Number(source.version) : 0;
  const definitionsByKey = new Map();
  for (const item of Array.isArray(source.definitions) ? source.definitions : []) {
    if (!item || typeof item !== "object") continue;
    // v1/v2 definitions used `familySignature` for the source and always
    // retained an exact target. Keep those readable long enough for the v3
    // refresh to adopt the visible graph edges into the richer shape.
    const sourceFamilySignature = str(item.sourceFamilySignature || item.familySignature).trim();
    const sourceTagId = sourceFamilySignature ? "" : uuidGraphId(item.sourceTagId);
    const targetFamilySignature = str(item.targetFamilySignature).trim();
    const relationLabel = relationName(item.relationLabel);
    const targetTagId = uuidGraphId(item.targetTagId);
    if ((!sourceFamilySignature && !sourceTagId) || (!targetFamilySignature && !targetTagId)) continue;
    definitionsByKey.set(familyDefinitionKey({ sourceFamilySignature, sourceTagId, relationLabel, targetFamilySignature, targetTagId }), {
      sourceFamilySignature: sourceFamilySignature || null,
      sourceTagId: sourceTagId || null,
      relationLabel,
      targetFamilySignature: targetFamilySignature || null,
      targetTagId: targetTagId || null,
      properties: cloneJsonValue(item.properties, {}) || {}
    });
  }
  const materializationsByKey = new Map();
  for (const item of Array.isArray(source.materializations) ? source.materializations : []) {
    if (!item || typeof item !== "object") continue;
    const sourceTagId = uuidGraphId(item.sourceTagId);
    const targetTagId = uuidGraphId(item.targetTagId);
    const relationLabel = relationName(item.relationLabel);
    if (!sourceTagId || !targetTagId) continue;
    materializationsByKey.set(familyMaterializationKey({ sourceTagId, targetTagId, relationLabel }), {
      sourceTagId,
      targetTagId,
      relationLabel
    });
  }
  const byDefinition = function(a, b) { return familyDefinitionKey(a).localeCompare(familyDefinitionKey(b)); };
  const byMaterialization = function(a, b) { return familyMaterializationKey(a).localeCompare(familyMaterializationKey(b)); };
  return {
    version,
    policySignature: str(source.policySignature),
    definitions: Array.from(definitionsByKey.values()).sort(byDefinition),
    materializations: Array.from(materializationsByKey.values()).sort(byMaterialization)
  };
}

function storageRowSignature(row) {
  const canonical = {};
  Object.keys(row || {}).sort().forEach(function(key) {
    // User metadata is stored as a JSON string in Ladybug.  Compare its
    // semantic content so a harmless JavaScript object-key ordering change
    // does not cause an unnecessary relationship replacement or SET.
    canonical[key] = key === "properties" ? propsFromJson(row[key]) : row[key];
  });
  return stableJson(canonical);
}

function tagStorageRow(tag) {
  if (!tag || !hasGraphId(tag.id)) return null;
  const props = Object.assign({}, tag.properties || {});
  if (tag.preset) props.__preset = tag.preset;
  return {
    id: uuidGraphId(tag.id),
    name: str(tag.name),
    shorthand: tag.shorthand == null ? "" : str(tag.shorthand),
    color: tag.color == null ? "" : str(tag.color),
    label: tag.label == null ? "" : str(tag.label),
    properties: propsToJson(props),
    disambiguation_id: tag.disambiguation_id == null ? "" : (uuidGraphId(tag.disambiguation_id) || "")
  };
}

function entryStorageRow(entry) {
  if (!entry || !hasGraphId(entry.id)) return null;
  const canonical = canonicalizeEntryName(entry);
  const properties = writeEntryAvatarProperties(canonical.properties, canonical.avatar || entryAvatarFromProperties(canonical.properties));
  return {
    id: uuidGraphId(canonical.id),
    canvas_path: str(canonical.canvas_path),
    node_id: str(canonical.node_id),
    node_type: str(canonical.node_type),
    name: str(canonical.name),
    properties: propsToJson(properties)
  };
}


function fieldStorageRow(field) {
  if (!field || !hasGraphId(field.entry_id)) return null;
  const entryId = uuidGraphId(field.entry_id), key = str(field.key);
  return { id: entryId + ":" + key, entry_id: entryId, key, name: str(field.name), type: str(field.type, "TEXT_LINE"), value: str(field.value) };
}

function isAStorageRow(row) {
  if (!row || !hasGraphId(row.parent_id) || !hasGraphId(row.child_id)) return null;
  return { parent_id: uuidGraphId(row.parent_id), child_id: uuidGraphId(row.child_id), label: hierarchyLabel(row.relationType != null ? row.relationType : row.label), properties: propsToJson(row.properties) };
}


function taggedStorageRow(row) {
  if (!row || !hasGraphId(row.entry_id) || !hasGraphId(row.tag_id)) return null;
  const properties = Object.assign({}, row.properties || {});
  const direction = row.direction === "incoming" || properties.__direction === "incoming" ? "incoming" : "outgoing";
  delete properties.__direction;
  return { entry_id: uuidGraphId(row.entry_id), tag_id: uuidGraphId(row.tag_id), label: tagEntryLabel(row.relationType != null ? row.relationType : row.label), properties: propsToJson(properties), direction };
}

function taggedProjectionRow(row) {
  const incoming = row.from_labels === "Tag" || Array.isArray(row.from_labels) && row.from_labels.includes("Tag");
  const properties = propsFromJson(row.properties);
  delete properties.__direction;
  return {
    entry_id: uuidGraphId(incoming ? row.to_id : row.from_id),
    tag_id: uuidGraphId(incoming ? row.from_id : row.to_id),
    relationType: tagEntryLabel(row.label),
    direction: incoming ? "incoming" : "outgoing",
    properties
  };
}

function instanceAttrStorageRow(row) {
  if (!row || !hasGraphId(row.subject_id) || !hasGraphId(row.attribute_id)) return null;
  return {
    entry_id: uuidGraphId(row.entry_id),
    subject_id: uuidGraphId(row.subject_id),
    attribute_id: uuidGraphId(row.attribute_id),
    rel_type: relationName(row.rel_type),
    properties: propsToJson(row.properties),
    sort_order: row.sort_order == null ? 0 : num(row.sort_order)
  };
}

function permanentAttrStorageRow(row) {
  if (!row || !hasGraphId(row.subject_id) || !hasGraphId(row.attribute_id)) return null;
  return { subject_id: uuidGraphId(row.subject_id), attribute_id: uuidGraphId(row.attribute_id), rel_type: relationName(row.rel_type), sort_order: row.sort_order == null ? 0 : num(row.sort_order) };
}

function attrFlagStorageRow(row) {
  if (!row || !hasGraphId(row.entry_id) || !hasGraphId(row.tag_id)) return null;
  return { entry_id: uuidGraphId(row.entry_id), tag_id: uuidGraphId(row.tag_id), properties: propsToJson(row.properties) };
}

function mappedStorageRows(rows, mapper, permittedIds, endpointKeys) {
  const out = [];
  for (const item of (Array.isArray(rows) ? rows : [])) {
    const row = mapper(item);
    if (!row) continue;
    if (permittedIds && endpointKeys && endpointKeys.some(function(key) { return !permittedIds.has(row[key]); })) continue;
    out.push(row);
  }
  return out;
}

function compatStorageRows(data) {
  const src = snapshotCompatData(data);
  const tags = mappedStorageRows(src.tags, tagStorageRow);
  const entries = mappedStorageRows(src.entries, entryStorageRow);
  const tagIds = new Set(tags.map(function(row) { return row.id; }));
  const entryIds = new Set(entries.map(function(row) { return row.id; }));
  return {
    meta: { id: META_ID, version: DB_VERSION, properties: propsToJson(src._metaProperties) },
    tags,
    entries,

    fields: mappedStorageRows(src.fields, fieldStorageRow, entryIds, ["entry_id"]),
    isA: mappedStorageRows(src.tag_parents, isAStorageRow, tagIds, ["parent_id", "child_id"]),

    tagged: mappedStorageRows(src.tag_entries, taggedStorageRow, null, null).filter(function(row) { return entryIds.has(row.entry_id) && tagIds.has(row.tag_id); }),
    instanceAttrs: mappedStorageRows(src.tag_compositions, instanceAttrStorageRow, tagIds, ["subject_id", "attribute_id"]),
    permanentAttrs: mappedStorageRows(src.tag_permanent_attributes, permanentAttrStorageRow, tagIds, ["subject_id", "attribute_id"]),
    attrFlags: mappedStorageRows(src.tag_entry_attribute_flags, attrFlagStorageRow, null, null).filter(function(row) { return entryIds.has(row.entry_id) && tagIds.has(row.tag_id); })
  };
}

function uniqueRowMap(rows, keyFor, name) {
  const result = new Map();
  for (const row of rows) {
    const key = String(keyFor(row));
    if (result.has(key)) {
      // A full save would fail on the same Ladybug primary key.  Failing here
      // keeps that corruption visible instead of silently choosing one value.
      throw new Error("Cannot persist duplicate " + name + " key: " + key);
    }
    result.set(key, row);
  }
  return result;
}

function diffUniqueRows(beforeRows, afterRows, keyFor, name) {
  const before = uniqueRowMap(beforeRows, keyFor, name);
  const after = uniqueRowMap(afterRows, keyFor, name);
  const removed = [], added = [], changed = [];
  before.forEach(function(row, key) {
    if (!after.has(key)) removed.push(row);
  });
  after.forEach(function(row, key) {
    const old = before.get(key);
    if (!old) added.push(row);
    else if (storageRowSignature(old) !== storageRowSignature(row)) changed.push(row);
  });
  return { removed, added, changed };
}

function relationMultiset(rows) {
  const result = new Map();
  for (const row of rows) {
    const key = storageRowSignature(row);
    const current = result.get(key);
    if (current) current.count++;
    else result.set(key, { row, count: 1 });
  }
  return result;
}

function diffRelationRows(beforeRows, afterRows) {
  const before = relationMultiset(beforeRows);
  const after = relationMultiset(afterRows);
  const deletes = [], creates = [];
  const keys = new Set();
  before.forEach(function(value, key) { keys.add(key); });
  after.forEach(function(value, key) { keys.add(key); });
  keys.forEach(function(key) {
    const old = before.get(key), next = after.get(key);
    const oldCount = old ? old.count : 0, nextCount = next ? next.count : 0;
    if (oldCount === nextCount) return;
    // Cypher's exact MATCH/DELETE removes every indistinguishable duplicate.
    // Recreate the requested multiplicity afterwards, preserving imported
    // duplicate relationships even though the compatibility cache has no
    // individual relationship-ID field.
    if (oldCount) deletes.push(old.row);
    for (let i = 0; i < nextCount; i++) creates.push(next.row);
  });
  return { deletes, creates };
}

function buildCompatDelta(beforeData, afterData) {
  const before = compatStorageRows(beforeData);
  const after = compatStorageRows(afterData);
  const delta = {
    before,
    after,
    metaChanged: storageRowSignature(before.meta) !== storageRowSignature(after.meta),
    tags: diffUniqueRows(before.tags, after.tags, function(row) { return row.id; }, "Tag"),
    entries: diffUniqueRows(before.entries, after.entries, function(row) { return row.id; }, "Entry"),

    fields: diffUniqueRows(before.fields, after.fields, function(row) { return row.id; }, "Field"),
    isA: diffRelationRows(before.isA, after.isA),
    tagged: diffRelationRows(before.tagged, after.tagged),
    instanceAttrs: diffRelationRows(before.instanceAttrs, after.instanceAttrs),
    permanentAttrs: diffRelationRows(before.permanentAttrs, after.permanentAttrs),
    attrFlags: diffRelationRows(before.attrFlags, after.attrFlags)
  };
  delta.changed = delta.metaChanged || [delta.tags, delta.entries, delta.fields].some(function(part) {
    return part.removed.length || part.added.length || part.changed.length;
  }) || [delta.isA, delta.tagged, delta.instanceAttrs, delta.permanentAttrs, delta.attrFlags].some(function(part) {
    return part.deletes.length || part.creates.length;
  });
  return delta;
}

// Scoped history patches already identify primary records that changed. Avoid
// cloning/normalizing two databases and comparing all untouched properties.
// Relationship buckets still use their full occurrence counts: Cypher deletes
// all indistinguishable duplicates, so the retained multiplicity must be rebuilt.
function buildCompatPatchDelta(before, after, patch, reverse) {
  const primary = { tags: [tagStorageRow, "Tag"], entries: [entryStorageRow, "Entry"], fields: [fieldStorageRow, "Field"] };
  const relations = { tag_parents: ["isA", isAStorageRow], tag_entries: ["tagged", taggedStorageRow],
    tag_compositions: ["instanceAttrs", instanceAttrStorageRow], tag_permanent_attributes: ["permanentAttrs", permanentAttrStorageRow],
    tag_entry_attribute_flags: ["attrFlags", attrFlagStorageRow] };
  const supported = new Set([...Object.keys(primary), ...Object.keys(relations), "full_graph", "_metaProperties", "version"]);
  if (patch.some(change => !supported.has(change.path[0]) || (primary[change.path[0]] && (change.path.length !== 1 || !change.removed)))) return null;
  const delta = { before: {}, after: {}, metaChanged: false };
  const endpointIds = data => ({ tags: new Set(data.tags.map(row => uuidGraphId(row.id))), entries: new Set(data.entries.map(row => uuidGraphId(row.id))) });
  const previousIds = endpointIds(before), nextIds = endpointIds(after);
  const tagEndpointsChanged = previousIds.tags.size !== nextIds.tags.size || [...previousIds.tags].some(id => !nextIds.tags.has(id));
  const entryEndpointsChanged = previousIds.entries.size !== nextIds.entries.size || [...previousIds.entries].some(id => !nextIds.entries.has(id));
  const permitted = (key, row, ids) => key === "fields" ? ids.entries.has(row.entry_id)
    : key === "tag_entries" || key === "tag_entry_attribute_flags" ? ids.entries.has(row.entry_id) && ids.tags.has(row.tag_id)
    : key === "tag_parents" ? ids.tags.has(row.parent_id) && ids.tags.has(row.child_id)
    : ids.tags.has(row.subject_id) && ids.tags.has(row.attribute_id);
  for (const [key, [mapper, name]] of Object.entries(primary)) {
    const changes = patch.filter(change => change.path[0] === key);
    let removed = changes.flatMap(change => (reverse ? change.added : change.removed).map(item => item.value));
    let added = changes.flatMap(change => (reverse ? change.removed : change.added).map(item => item.value));
    if (key === "fields" && entryEndpointsChanged) { removed = before.fields; added = after.fields; }
    // Keep exactly the same canonicalization as full imports, applied only to
    // changed primary records. Legacy/replacement patches retain the fallback.
    if (key !== "fields" && (removed.length || added.length)) {
      removed = normalizeCompatData({ [key]: removed })[key];
      added = normalizeCompatData({ [key]: added })[key];
    }
    const map = (rows, ids) => mappedStorageRows(rows, mapper).filter(row => key !== "fields" || permitted(key, row, ids));
    delta[key] = diffUniqueRows(map(removed, previousIds), map(added, nextIds), row => row.id, name);
  }
  for (const [key, [target, mapper]] of Object.entries(relations)) {
    if (before[key] === after[key] && !tagEndpointsChanged && !entryEndpointsChanged) {
      delta[target] = { deletes: [], creates: [] };
      continue;
    }
    const map = (data, ids) => mappedStorageRows(data[key], mapper).filter(row => permitted(key, row, ids));
    delta[target] = diffRelationRows(map(before, previousIds), map(after, nextIds));
  }
  if (patch.some(change => change.path[0] === "_metaProperties" || change.path[0] === "full_graph")) {
    const meta = data => ({ id: META_ID, version: DB_VERSION, properties: propsToJson(normalizeCompatData({
      full_graph: data.full_graph, _metaProperties: { ...data._metaProperties }
    })._metaProperties) });
    delta.before.meta = meta(before); delta.after.meta = meta(after);
    delta.metaChanged = storageRowSignature(delta.before.meta) !== storageRowSignature(delta.after.meta);
  }
  delta.changed = delta.metaChanged || Object.keys(primary).some(key => delta[key].removed.length || delta[key].added.length || delta[key].changed.length)
    || Object.values(relations).some(([key]) => delta[key].deletes.length || delta[key].creates.length);
  return delta;
}

async function applyRelationDeletes(conn, delta) {
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (p:Tag {id: row.parent_id})-[r:IS_A]->(c:Tag {id: row.child_id}) WHERE r.label = row.label AND r.properties = row.properties DELETE r",
    delta.isA.deletes);

  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id})-[r:TAGGED]->(t:Tag {id: row.tag_id}) WHERE r.label = row.label AND r.properties = row.properties DELETE r",
    delta.tagged.deletes.filter(function(row) { return row.direction === "outgoing"; }));
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (t:Tag {id: row.tag_id})-[r:TAGGED]->(e:Entry {id: row.entry_id}) WHERE r.label = row.label AND r.properties = row.properties DELETE r",
    delta.tagged.deletes.filter(function(row) { return row.direction === "incoming"; }));
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: row.attribute_id}) WHERE r.entry_id = row.entry_id AND r.rel_type = row.rel_type AND r.properties = row.properties AND r.sort_order = row.sort_order DELETE r",
    delta.instanceAttrs.deletes);
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: row.attribute_id}) WHERE r.rel_type = row.rel_type AND r.sort_order = row.sort_order DELETE r",
    delta.permanentAttrs.deletes);
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id})-[r:ATTR_FLAG]->(t:Tag {id: row.tag_id}) WHERE r.properties = row.properties DELETE r",
    delta.attrFlags.deletes);
}

async function applyPrimaryNodeDeletes(conn, delta) {
  // Delete owned fields before a removed parent is DETACH DELETE'd.
  await executeRows(conn, "UNWIND $rows AS row MATCH (f:Field {id: row.id}) DETACH DELETE f", delta.fields.removed);

  await executeRows(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.id}) DETACH DELETE e", delta.entries.removed);
  await executeRows(conn, "UNWIND $rows AS row MATCH (t:Tag {id: row.id}) DETACH DELETE t", delta.tags.removed);
}

async function applyPrimaryNodeUpserts(conn, delta) {
  if (delta.metaChanged) {
    await executeRows(conn,
      "UNWIND $rows AS row MERGE (m:Meta {id: row.id}) SET m.version = row.version, m.properties = row.properties",
      [delta.after.meta], 1);
  }
  const tags = delta.tags.added.concat(delta.tags.changed);
  await executeRows(conn,
    "UNWIND $rows AS row MERGE (t:Tag {id: row.id}) SET t.name = row.name, t.shorthand = row.shorthand, t.color = row.color, t.label = row.label, t.properties = row.properties, t.disambiguation_id = row.disambiguation_id",
    tags);
  const entries = delta.entries.added.concat(delta.entries.changed);
  await executeRows(conn,
    "UNWIND $rows AS row MERGE (e:Entry {id: row.id}) SET e.canvas_path = row.canvas_path, e.node_id = row.node_id, e.node_type = row.node_type, e.name = row.name, e.properties = row.properties",
    entries);
}

async function applyOwnedNodeChanges(conn, delta) {
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (f:Field {id: row.id}) SET f.entry_id = row.entry_id, f.key = row.key, f.name = row.name, f.type = row.type, f.value = row.value",
    delta.fields.changed);
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}) CREATE (f:Field {id: row.id, entry_id: row.entry_id, key: row.key, name: row.name, type: row.type, value: row.value}) CREATE (e)-[:HAS_FIELD]->(f)",
    delta.fields.added);
}

async function applyRelationCreates(conn, delta) {
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (p:Tag {id: row.parent_id}), (c:Tag {id: row.child_id}) CREATE (p)-[:IS_A {label: row.label, properties: row.properties}]->(c)",
    delta.isA.creates);

  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}), (t:Tag {id: row.tag_id}) CREATE (e)-[:TAGGED {label: row.label, properties: row.properties}]->(t)",
    delta.tagged.creates.filter(function(row) { return row.direction === "outgoing"; }));
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (t:Tag {id: row.tag_id}), (e:Entry {id: row.entry_id}) CREATE (t)-[:TAGGED {label: row.label, properties: row.properties}]->(e)",
    delta.tagged.creates.filter(function(row) { return row.direction === "incoming"; }));
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id}), (a:Tag {id: row.attribute_id}) CREATE (s)-[:INSTANCE_ATTR {entry_id: row.entry_id, rel_type: row.rel_type, properties: row.properties, sort_order: row.sort_order}]->(a)",
    delta.instanceAttrs.creates);
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id}), (a:Tag {id: row.attribute_id}) CREATE (s)-[:PERMANENT_ATTR {rel_type: row.rel_type, sort_order: row.sort_order}]->(a)",
    delta.permanentAttrs.creates);
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}), (t:Tag {id: row.tag_id}) CREATE (e)-[:ATTR_FLAG {properties: row.properties}]->(t)",
    delta.attrFlags.creates);
}

async function persistCompatDelta(conn, beforeData, afterData) {
  const delta = buildCompatDelta(beforeData, afterData);
  if (!delta.changed) return false;
  await runStatement(conn, "BEGIN TRANSACTION");
  try {
    // Delete exact typed relationships first. A primary-node deletion also
    // detaches any remaining edges, but explicit deletes preserve the desired
    // relationship multiset when only an edge or its metadata changed.
    await applyRelationDeletes(conn, delta);
    await applyPrimaryNodeDeletes(conn, delta);
    await applyPrimaryNodeUpserts(conn, delta);
    await applyOwnedNodeChanges(conn, delta);
    await applyRelationCreates(conn, delta);
    await runStatement(conn, "COMMIT");
    return true;
  } catch (error) {
    try { await runStatement(conn, "ROLLBACK"); } catch (rollbackError) {}
    throw error;
  }
}

function persistCompatDeltaSyncInTransaction(conn, beforeData, afterData, patch, reverse) {
  const delta = (patch && buildCompatPatchDelta(beforeData, afterData, patch, reverse)) || buildCompatDelta(beforeData, afterData);
  if (!delta.changed) return false;
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (p:Tag {id: row.parent_id})-[r:IS_A]->(c:Tag {id: row.child_id}) WHERE r.label = row.label AND r.properties = row.properties DELETE r", delta.isA.deletes);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id})-[r:TAGGED]->(t:Tag {id: row.tag_id}) WHERE r.label = row.label AND r.properties = row.properties DELETE r", delta.tagged.deletes.filter(function(row) { return row.direction === "outgoing"; }));
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (t:Tag {id: row.tag_id})-[r:TAGGED]->(e:Entry {id: row.entry_id}) WHERE r.label = row.label AND r.properties = row.properties DELETE r", delta.tagged.deletes.filter(function(row) { return row.direction === "incoming"; }));
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: row.attribute_id}) WHERE r.entry_id = row.entry_id AND r.rel_type = row.rel_type AND r.properties = row.properties AND r.sort_order = row.sort_order DELETE r", delta.instanceAttrs.deletes);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: row.attribute_id}) WHERE r.rel_type = row.rel_type AND r.sort_order = row.sort_order DELETE r", delta.permanentAttrs.deletes);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id})-[r:ATTR_FLAG]->(t:Tag {id: row.tag_id}) WHERE r.properties = row.properties DELETE r", delta.attrFlags.deletes);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (f:Field {id: row.id}) DETACH DELETE f", delta.fields.removed);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.id}) DETACH DELETE e", delta.entries.removed);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (t:Tag {id: row.id}) DETACH DELETE t", delta.tags.removed);
  if (delta.metaChanged) executeRowsSync(conn, "UNWIND $rows AS row MERGE (m:Meta {id: row.id}) SET m.version = row.version, m.properties = row.properties", [delta.after.meta], 1);
  executeRowsSync(conn, "UNWIND $rows AS row MERGE (t:Tag {id: row.id}) SET t.name = row.name, t.shorthand = row.shorthand, t.color = row.color, t.label = row.label, t.properties = row.properties, t.disambiguation_id = row.disambiguation_id", delta.tags.added.concat(delta.tags.changed));
  executeRowsSync(conn, "UNWIND $rows AS row MERGE (e:Entry {id: row.id}) SET e.canvas_path = row.canvas_path, e.node_id = row.node_id, e.node_type = row.node_type, e.name = row.name, e.properties = row.properties", delta.entries.added.concat(delta.entries.changed));
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (f:Field {id: row.id}) SET f.entry_id = row.entry_id, f.key = row.key, f.name = row.name, f.type = row.type, f.value = row.value", delta.fields.changed);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}) CREATE (f:Field {id: row.id, entry_id: row.entry_id, key: row.key, name: row.name, type: row.type, value: row.value}) CREATE (e)-[:HAS_FIELD]->(f)", delta.fields.added);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (p:Tag {id: row.parent_id}), (c:Tag {id: row.child_id}) CREATE (p)-[:IS_A {label: row.label, properties: row.properties}]->(c)", delta.isA.creates);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}), (t:Tag {id: row.tag_id}) CREATE (e)-[:TAGGED {label: row.label, properties: row.properties}]->(t)", delta.tagged.creates.filter(function(row) { return row.direction === "outgoing"; }));
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (t:Tag {id: row.tag_id}), (e:Entry {id: row.entry_id}) CREATE (t)-[:TAGGED {label: row.label, properties: row.properties}]->(e)", delta.tagged.creates.filter(function(row) { return row.direction === "incoming"; }));
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id}), (a:Tag {id: row.attribute_id}) CREATE (s)-[:INSTANCE_ATTR {entry_id: row.entry_id, rel_type: row.rel_type, properties: row.properties, sort_order: row.sort_order}]->(a)", delta.instanceAttrs.creates);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id}), (a:Tag {id: row.attribute_id}) CREATE (s)-[:PERMANENT_ATTR {rel_type: row.rel_type, sort_order: row.sort_order}]->(a)", delta.permanentAttrs.creates);
  executeRowsSync(conn, "UNWIND $rows AS row MATCH (e:Entry {id: row.entry_id}), (t:Tag {id: row.tag_id}) CREATE (e)-[:ATTR_FLAG {properties: row.properties}]->(t)", delta.attrFlags.creates);
  return true;
}

// ---------------------------------------------------------------------------
// Open / initialize the DB handle
// ---------------------------------------------------------------------------

async function neo4jRequest(config, statement, parameters) {
  const endpoint = neo4jHttpUrl(config);
  const auth = "Basic " + btoa(unescape(encodeURIComponent(String(config.username || config.user || "") + ":" + String(config.password || ""))));
  const targetUrl = endpoint.replace(/\/$/, "") + "/db/" + encodeURIComponent(config.database || "neo4j") + "/tx/commit";
  const bodyStr = JSON.stringify({ statements: [{ statement, parameters: parameters || {} }] });

  let obsidian;
  try { obsidian = require("obsidian"); } catch(e) {}

  let resultBody;
  let isOk = false;
  let statusText = "";
  let statusCode = 0;

  if (obsidian && obsidian.requestUrl) {
    try {
      const response = await obsidian.requestUrl({
        url: targetUrl,
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": auth },
        body: bodyStr,
        throw: false
      });
      statusCode = response.status;
      isOk = response.status >= 200 && response.status < 300;
      statusText = "HTTP " + statusCode;
      resultBody = response.json;
    } catch (e) {
      throw new Error("Neo4j HTTP import request failed: " + e.message);
    }
  } else {
    const response = await fetch(targetUrl, {
      method: "POST", headers: { "Content-Type": "application/json", "Authorization": auth },
      body: bodyStr
    });
    statusCode = response.status;
    statusText = response.statusText;
    isOk = response.ok;
    if (isOk || statusCode >= 400) {
      resultBody = await response.json();
    }
  }

  if (!isOk) {
    const errMsg = resultBody && resultBody.errors && resultBody.errors.length ? resultBody.errors[0].message : (statusCode + " " + statusText);
    throw new Error("Neo4j HTTP import request failed: " + errMsg);
  }

  if (resultBody.errors && resultBody.errors.length) throw new Error("Neo4j import failed: " + resultBody.errors[0].message);
  const result = resultBody.results && resultBody.results[0];
  return (result && result.data || []).map(function(row) {
    const out = {}; (result.columns || []).forEach(function(key, i) { out[key] = row.row[i]; }); return out;
  });
}

function neo4jHttpUrl(config) {
  if (config.httpUrl) return String(config.httpUrl).replace(/\/$/, "");
  const bolt = String(config.boltUrl || config.uri || config.url || "").trim();
  if (!bolt) throw new Error("neo4j-connection.json needs httpUrl or a Bolt URI");
  const parsed = new URL(bolt.replace(/^(?:bolt|neo4j)(\+s|\+ssc)?:/i, function(s) {
    return /\+(?:s|ssc):$/i.test(s) ? "https:" : "http:";
  }));
  const secure = parsed.protocol === "https:";
  const port = parsed.port && parsed.port !== "7687" ? parsed.port : (secure ? "7473" : "7474");
  return parsed.protocol + "//" + parsed.hostname + ":" + port;
}

function sourceId(props, neoId) {
  // Prefer the explicit .id property when available (this is what the
  // TagStudio export writes). If the node was created in Neo4j without
  // a custom id (e.g. a plain CREATE statement), fall back to the
  // internal Neo4j element ID. Since Neo4j → LadybugDB is an overwrite
  // import, IDs do not need to be preserved across the roundtrip.
  if (props && props.id !== undefined && props.id !== null && String(props.id).trim() !== "") return String(props.id).trim();
  if (neoId !== undefined && neoId !== null && String(neoId).trim() !== "") return String(neoId).trim();
  throw new Error("Neo4j node " + neoId + " has no usable id");
}

function isUuidV4(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function importedGraphId(sourceIdentity) {
  if (sourceIdentity === undefined || sourceIdentity === null) return newGraphId();
  const s = String(sourceIdentity).trim();
  if (isUuidV4(s)) return s.toLowerCase();
  if (/^\d+$/.test(s)) return newGraphId();
  return s || newGraphId();
}

function isLegacyExportedTag(props, labels) {
  // Before the explicit marker below was introduced, exports represented a
  // tag's custom label as its *only* Neo4j label (e.g. (:Person {...})).
  // Retain that round-trip compatibility for existing databases, but require
  // the persisted Tag identity fields so ordinary unrelated nodes are not
  // treated as Canvas Tag Studio data.
  return labels.length === 1 && props && props.id !== undefined && props.id !== null && String(props.id).trim() !== "" &&
    typeof (props && props.name) === "string";
}

function originalTagLabelsChanged(tag, currentLabels) {
  const full = tag.properties && Array.isArray(tag.properties.__tagstudio_full_labels) && tag.properties.__tagstudio_full_labels.length
    ? tag.properties.__tagstudio_full_labels : String(tag.label || "").split(",");
  const expected = full.map(function(label) { return String(label).trim().replace(/`/g, "").replace(/[^a-zA-Z0-9_]/g, "_"); })
    .filter(function(label) { return label && !/^canvas$/i.test(label); });
  expected.unshift("Tag");
  return stableJson(Array.from(new Set(expected)).sort()) !== stableJson(Array.from(new Set(currentLabels)).sort());
}

function readNeo4jSyncedData(nodes, rels) {
  const metaRows = nodes.filter(function(row) { return Array.isArray(row.labels) && row.labels.includes("TagStudioSync") && row.properties && row.properties.schema === NEO4J_SYNC_SCHEMA; });
  if (metaRows.length !== 1) throw new Error("Neo4j graph sync requires exactly one TagStudioSync node");
  const meta = metaRows[0].properties || {};
  if (meta.schema !== NEO4J_SYNC_SCHEMA || Number(meta.version) !== NEO4J_SYNC_VERSION) throw new Error("Unsupported Neo4j graph sync version");
  const parse = function(raw, description) {
    try { return JSON.parse(String(raw)); } catch (error) { throw new Error("Invalid Neo4j sync " + description); }
  };
  const data = defaultCompatData();
  data._metaProperties = parse(meta.meta_properties, "metadata");
  delete data._metaProperties.__tagstudio_full_graph;
  const graphSettings = parse(meta.graph_settings, "graph settings");
  data.full_graph = Object.assign({}, data.full_graph, graphSettings, { nodes: [], edges: [] });
  const byNeoId = new Map();
  const collections = { Tag: "tags", Entry: "entries", Field: "fields", GraphNode: "nodes" };
  const nativeIds = new Set();
  for (const row of nodes) {
    if (row === metaRows[0]) continue;
    const props = row.properties && typeof row.properties === "object" ? row.properties : {};
    if (!props.__tagstudio_record && !Object.keys(props).length) continue;
    const kind = props.__tagstudio_kind || ((row.labels || []).includes("Tag") ? "Tag"
      : (row.labels || []).includes("Entry") ? "Entry" : (row.labels || []).includes("Field") ? "Field" : "GraphNode");
    if (!collections[kind]) throw new Error("Unsupported Neo4j sync node kind " + kind);
    const record = props.__tagstudio_record ? parse(props.__tagstudio_record, kind + " record") : null;
    let next = record && typeof record === "object" ? record : null;
    if (!next) {
      const custom = Object.assign({}, props);
      for (const key of ["id", "__tagstudio_kind", "__tagstudio_record"]) delete custom[key];
      const id = props.id || "neo4j:" + row.neoId;
      next = kind === "Tag" ? { id, name: custom.name || "", properties: custom }
        : kind === "Entry" ? { id, canvas_path: custom.canvas_path || "", node_id: custom.node_id || "", node_type: custom.node_type || "", name: custom.name || "", properties: custom }
        : kind === "Field" ? { id, entry_id: custom.entry_id, key: custom.key, name: custom.name, type: custom.type, value: custom.value }
        : { id, labels: (row.labels || []).slice(), properties: custom };
    } else applyNeo4jVisibleEdits(kind, next, props);
    if (props.id != null) next.id = String(props.id);
    if (!next.id) throw new Error("Neo4j sync node is missing an id");
    const nodeId = String(next.id);
    if (kind === "Tag" && originalTagLabelsChanged(next, row.labels || [])) {
      const labels = (row.labels || []).filter(function(label) { return label !== "Tag"; });
      next.label = labels.join(",");
      if (next.properties && Array.isArray(next.properties.__tagstudio_full_labels)) next.properties.__tagstudio_full_labels = labels;
    }
    if (kind === "GraphNode") {
      const labels = (row.labels || []).filter(function(label) { return label !== "TagStudioGraphNode"; });
      next.labels = labels;
      data.full_graph.nodes.push(next);
    } else if (kind === "Field") {
      delete next.id;
      data.fields.push(next);
    } else {
      if (nativeIds.has(kind + ":" + next.id)) throw new Error("Duplicate Neo4j sync " + kind + " id " + next.id);
      nativeIds.add(kind + ":" + next.id);
      data[collections[kind]].push(next);
    }
    byNeoId.set(String(row.neoId), { kind, id: nodeId });
  }
  for (const row of rels) {
    const from = byNeoId.get(String(row.fromNeoId)), to = byNeoId.get(String(row.toNeoId));
    if (!from || !to) continue;
    const props = row.properties && typeof row.properties === "object" ? row.properties : {};
    const kind = props.__tagstudio_kind || (row.type === "INSTANCE_ATTR" ? "InstanceAttr"
      : row.type === "PERMANENT_ATTR" ? "PermanentAttr" : row.type === "ATTR_FLAG" ? "AttrFlag"
      : row.type === "HAS_FIELD" ? "HasField"
      : from.kind === "Tag" && to.kind === "Tag" ? "TagParent"
      : (from.kind === "Entry" && to.kind === "Tag") || (from.kind === "Tag" && to.kind === "Entry") ? "Tagged" : "GraphEdge");
    if (kind === "HasField") continue;
    const original = props.__tagstudio_record ? parse(props.__tagstudio_record, kind + " record") : null;
    const record = original && typeof original === "object" ? original : { properties: {} };
    if (original) applyNeo4jVisibleEdits(kind, record, props);
    else {
      record.properties = Object.assign({}, props);
      delete record.properties.__tagstudio_kind;
      delete record.properties.__tagstudio_record;
    }
    if (kind === "TagParent") {
      if (from.kind !== "Tag" || to.kind !== "Tag") throw new Error("Neo4j TagParent has invalid endpoints");
      record.parent_id = from.id; record.child_id = to.id;
      if (!original || neo4jRelationshipType(record.relationType) !== "`" + String(row.type).replace(/`/g, "``") + "`") record.relationType = row.type;
      data.tag_parents.push(record);
    } else if (kind === "Tagged") {
      const incoming = from.kind === "Tag" && to.kind === "Entry";
      if (!incoming && !(from.kind === "Entry" && to.kind === "Tag")) throw new Error("Neo4j Tagged edge has invalid endpoints");
      record.entry_id = incoming ? to.id : from.id; record.tag_id = incoming ? from.id : to.id;
      record.direction = incoming ? "incoming" : "outgoing";
      if (!original || neo4jRelationshipType(record.relationType) !== "`" + String(row.type).replace(/`/g, "``") + "`") record.relationType = row.type;
      data.tag_entries.push(record);
    } else if (kind === "InstanceAttr") {
      if (from.kind !== "Tag" || to.kind !== "Tag") throw new Error("Neo4j InstanceAttr has invalid endpoints");
      record.subject_id = from.id; record.attribute_id = to.id;
      data.tag_compositions.push(record);
    } else if (kind === "PermanentAttr") {
      if (from.kind !== "Tag" || to.kind !== "Tag") throw new Error("Neo4j PermanentAttr has invalid endpoints");
      record.subject_id = from.id; record.attribute_id = to.id;
      data.tag_permanent_attributes.push(record);
    } else if (kind === "AttrFlag") {
      if (from.kind !== "Entry" || to.kind !== "Tag") throw new Error("Neo4j AttrFlag has invalid endpoints");
      record.entry_id = from.id; record.tag_id = to.id;
      data.tag_entry_attribute_flags.push(record);
    } else if (kind === "GraphEdge") {
      record.id = String(record.id || "neo4j:" + row.neoId);
      record.source_id = from.id; record.target_id = to.id;
      if (!original || neo4jRelationshipType(record.relation_type) !== "`" + String(row.type).replace(/`/g, "``") + "`") record.relation_type = row.type;
      data.full_graph.edges.push(record);
    } else throw new Error("Unsupported Neo4j sync edge kind " + kind);
  }
  const normalized = normalizeCompatData(data);
  normalized._neo4jSyncVersion = NEO4J_SYNC_VERSION;
  normalized._sourceCounts = {
    meta: 1, tags: normalized.tags.length, entries: normalized.entries.length,
    relationships: normalized.fields.length + normalized.tag_parents.length + normalized.tag_entries.length
      + normalized.tag_compositions.length + normalized.tag_permanent_attributes.length + normalized.tag_entry_attribute_flags.length
  };
  return normalized;
}

async function readNeo4jCompatData(config) {
  const nodes = await neo4jRequest(config, "MATCH (n) RETURN id(n) AS neoId, labels(n) AS labels, properties(n) AS properties");
  const rels = await neo4jRequest(config, "MATCH (a)-[r]->(b) RETURN id(r) AS neoId, type(r) AS type, id(a) AS fromNeoId, id(b) AS toNeoId, properties(r) AS properties");
  if (nodes.some(function(row) { return Array.isArray(row.labels) && row.labels.includes("TagStudioSync") && row.properties && row.properties.schema === NEO4J_SYNC_SCHEMA; })) return readNeo4jSyncedData(nodes, rels);
  const allowedLabels = new Set(["Meta", "Tag", "Entry"]), allowedTypes = new Set(["IS_A", "TAGGED", "INSTANCE_ATTR", "PERMANENT_ATTR", "ATTR_FLAG"]);
  const byNeoId = new Map(), data = defaultCompatData();
  const idsByLabel = { Meta: new Set(), Tag: new Set(), Entry: new Set() };
  const sourceIdsByLabel = { Meta: new Set(), Tag: new Set(), Entry: new Set() };
  const entryIdsBySource = new Map(), tagIdsBySource = new Map();
  const pendingDisambiguation = [];
  let sourceRelationshipCount = 0;
  for (const row of nodes) {
    const labels = Array.isArray(row.labels) ? row.labels.map(String) : [];
    const props = row.properties && typeof row.properties === "object" ? Object.assign({}, row.properties) : {};
    delete props["<id>"];
    delete props["_id"];

    // Do not import any neo4j labels/nodes that have no properties
    if (Object.keys(props).length === 0) {
      continue;
    }

    const supported = labels.filter(function(label) { return allowedLabels.has(label); });
    const unknown = labels.filter(function(label) { return !allowedLabels.has(label); });

    const exportedTag = props.__tagstudio_kind === "Tag";
    if (!supported.length && exportedTag) supported.push("Tag");
    if (exportedTag) delete props.__tagstudio_kind;

    // A Neo4j database can contain graphs unrelated to Canvas Tag Studio.
    // Ignore those nodes (and, below, relationships that touch them) rather
    // than preventing an import of the compatible subgraph.  This must happen
    // before the nonempty-label validation because ordinary application nodes,
    // such as (:Person { ... }), normally have properties.
    if (!supported.length) {
      const sourceIdentity = sourceId(props, row.neoId);
      const id = importedGraphId(sourceIdentity);
      delete props.id;
      delete props["<id>"];
      delete props["_id"];
      for (const k of Object.keys(props)) {
        if (k.startsWith("__")) delete props[k];
      }
      data.full_graph.nodes.push({ id, labels, properties: props });
      data.full_graph.labels.push.apply(data.full_graph.labels, labels);
      byNeoId.set(String(row.neoId), { id, label: "Graph", sourceIdentity, graphId: id });
      continue;
    }
    
    // If it's a Tag node with custom Neo4j labels, map the custom label back to tag.label
    if (supported.length === 1 && supported[0] === "Tag" && unknown.length > 0) {
      props.__tagstudio_full_labels = labels.slice();
      if (props.label === undefined) {
        props.label = unknown[0];
      }
      unknown.length = 0; // Clear unknown so it passes validation
    }

    if (unknown.length && Object.keys(props).length) throw new Error("Neo4j contains unsupported nonempty label(s): " + unknown.join(", "));
    if (supported.length !== 1 || (unknown.length && Object.keys(props).length)) {
      throw new Error("Neo4j node " + row.neoId + " must have exactly one supported label");
    }
    const sourceIdentity = sourceId(props, row.neoId), label = supported[0];
    if (sourceIdsByLabel[label].has(sourceIdentity)) throw new Error("Neo4j contains duplicate " + label + " id " + sourceIdentity);
    sourceIdsByLabel[label].add(sourceIdentity);
    const id = label === "Meta" ? META_ID : importedGraphId(sourceIdentity);
    if (label === "Meta" && Number(sourceIdentity) !== META_ID) throw new Error("Neo4j Meta node must use id " + META_ID + " to preserve the compatibility schema");
    if (idsByLabel[label].has(id)) throw new Error("Neo4j contains duplicate " + label + " id " + id);
    idsByLabel[label].add(id);
    byNeoId.set(String(row.neoId), { id, label, sourceIdentity });
    if (label === "Meta") {
      delete props.id; delete props["<id>"]; delete props["_id"]; delete props.version; delete props.nextEntryId; delete props.nextTagId;
      data.version = DB_VERSION; data._metaProperties = props;
    } else if (label === "Tag") {
      const rawDisambiguation = props.disambiguation_id;
      delete props.disambiguation_id;
      delete props["<id>"];
      delete props["_id"];
      delete props.id;
      const tag = Object.assign({}, props, { id });
      data.tags.push(tag);
      tagIdsBySource.set(sourceIdentity, id);
      if (rawDisambiguation !== undefined && rawDisambiguation !== null && String(rawDisambiguation).trim() !== "") pendingDisambiguation.push({ tag, sourceIdentity: String(rawDisambiguation).trim() });
    } else {
      delete props["<id>"];
      delete props["_id"];
      delete props.id;
      data.entries.push(Object.assign({}, props, { id }));
      entryIdsBySource.set(sourceIdentity, id);
    }
  }
  // Neo4j → LadybugDB is a full overwrite. If the source database has no
  // Meta node yet (e.g. a brand-new or manually constructed Neo4j graph),
  // synthesize sensible defaults instead of aborting. Having more than one
  // Meta node is still a data-integrity error.
  if (idsByLabel.Meta.size === 0) {
    // No Meta node found — bootstrap defaults so the import can proceed.
    data.version = DB_VERSION;
    data._metaProperties = {};
    idsByLabel.Meta.add(META_ID);
  } else if (idsByLabel.Meta.size > 1) {
    throw new Error("Neo4j source contains multiple Meta nodes (" + idsByLabel.Meta.size + "); this indicates data corruption");
  }
  if (data.tags.length === 0 && data.entries.length === 0 && data.full_graph.nodes.length === 0 && nodes.length) throw new Error("Neo4j source has no graph data");
  for (const ref of pendingDisambiguation) {
    const disambiguationId = tagIdsBySource.get(ref.sourceIdentity);
    if (disambiguationId) ref.tag.disambiguation_id = disambiguationId;
  }
  for (const row of rels) {
    const props = row.properties && typeof row.properties === "object" ? Object.assign({}, row.properties) : {};
    delete props["<id>"];
    delete props["_id"];
    delete props.id;
    const from = byNeoId.get(String(row.fromNeoId)), to = byNeoId.get(String(row.toNeoId));
    // Relationships touching nodes from an unrelated Neo4j subgraph are not
    // part of the Canvas Tag Studio compatibility model.  Both endpoints are
    // present in the source query, so a missing mapping means one was ignored
    // above rather than that this is a dangling database relationship.
    if (!from || !to) continue;

    const endpointId = function(ref) {
      return String(ref.id != null ? ref.id : ref.graphId);
    };
    const genericType = str(row.type).trim() || "()";
    data.full_graph.edges.push({ id: "neo4j:" + str(row.neoId), source_id: endpointId(from), target_id: endpointId(to), relation_type: genericType, properties: props });
    
    let effectiveType = row.type;
    if (!allowedTypes.has(row.type)) {
      if (from.label === "Entry" && to.label === "Tag") {
        effectiveType = "TAGGED";
      } else if (from.label === "Tag" && to.label === "Entry") {
        effectiveType = "TAGGED";
      } else if (from.label === "Tag" && to.label === "Tag") {
        if (props.entry_id !== undefined) effectiveType = "INSTANCE_ATTR";
        else effectiveType = "IS_A";
      }
    }

    if (!allowedTypes.has(effectiveType)) {
      continue;
    }

    sourceRelationshipCount++;
    if (effectiveType === "IS_A") {
      if (from.label !== "Tag" || to.label !== "Tag") throw new Error("IS_A endpoints must be Tag nodes");
      const relationType = hierarchyLabel(props.relationType !== undefined ? props.relationType : (props.label !== undefined ? props.label : (row.type !== "IS_A" ? row.type : "()")));
      delete props.label; delete props.relationType;
      data.tag_parents.push({ parent_id: from.id, child_id: to.id, relationType, properties: props });
    } else if (effectiveType === "TAGGED") {
      const incoming = from.label === "Tag" && to.label === "Entry";
      if (!incoming && (from.label !== "Entry" || to.label !== "Tag")) throw new Error("TAGGED endpoints must connect Entry and Tag");
      const relationType = tagEntryLabel(props.relationType !== undefined ? props.relationType : (props.label !== undefined ? props.label : (row.type !== "TAGGED" ? row.type : "()")));
      delete props.label; delete props.relationType;
      const legacyIncoming = props.__direction === "incoming";
      delete props.__direction;
      data.tag_entries.push({ entry_id: incoming ? to.id : from.id, tag_id: incoming ? from.id : to.id, relationType, direction: incoming || legacyIncoming ? "incoming" : "outgoing", properties: props });
    } else if (effectiveType === "INSTANCE_ATTR") {
      if (from.label !== "Tag" || to.label !== "Tag") throw new Error("INSTANCE_ATTR endpoints must be Tag -> Tag");
      const rel_type = props.rel_type !== undefined ? normalizeRelType(props.rel_type) : (row.type !== "INSTANCE_ATTR" ? normalizeRelType(row.type) : "()");
      const entryId = entryIdsBySource.get(props.entry_id == null ? "" : String(props.entry_id).trim());
      if (!entryId) throw new Error("INSTANCE_ATTR references an unknown Entry id " + String(props.entry_id));
      props.entry_id = entryId;
      data.tag_compositions.push({ entry_id: entryId, subject_id: from.id, attribute_id: to.id, rel_type, properties: props });
    } else if (effectiveType === "PERMANENT_ATTR") {
      if (from.label !== "Tag" || to.label !== "Tag") throw new Error("PERMANENT_ATTR endpoints must be Tag -> Tag");
      const rel_type = props.rel_type !== undefined ? normalizeRelType(props.rel_type) : "()";
      data.tag_permanent_attributes.push({ subject_id: from.id, attribute_id: to.id, rel_type });
    } else {
      if (from.label !== "Entry" || to.label !== "Tag") throw new Error("ATTR_FLAG endpoints must be Entry -> Tag");
      data.tag_entry_attribute_flags.push({ entry_id: from.id, tag_id: to.id, properties: props });
    }
  }
  // Use idsByLabel.Meta.size (not a raw node count) so that a synthesized
  // default Meta node is included in the expected count for verification.
  data.full_graph.migrated_legacy_edges = true;
  data._sourceCounts = { meta: idsByLabel.Meta.size, tags: data.tags.length, entries: data.entries.length, relationships: sourceRelationshipCount };
  return normalizeCompatData(data);
}

async function importNeo4jCompatData(pluginDir) {
  if (!pluginDir) throw new Error("Missing plugin directory for Neo4j import");
  const config = JSON.parse(fs.readFileSync(path.join(pluginDir, "neo4j-connection.json"), "utf8"));
  return readNeo4jCompatData(config);
}

const RAW_NODE_TABLES = {
  Meta: ["id", "version", "properties"],
  Tag: ["id", "name", "shorthand", "color", "label", "properties", "disambiguation_id"],
  Entry: ["id", "canvas_path", "node_id", "node_type", "name", "properties"],
  
  Field: ["id", "entry_id", "key", "name", "type", "value"]
};
const RAW_REL_TABLES = {
  IS_A: { from: "Tag", to: "Tag", props: ["label", "properties"] },
  
  TAGGED: { from: "Entry", to: "Tag", props: ["label", "properties"] },
  
  HAS_FIELD: { from: "Entry", to: "Field", props: [] },
  INSTANCE_ATTR: { from: "Tag", to: "Tag", props: ["entry_id", "rel_type", "properties", "sort_order"] },
  PERMANENT_ATTR: { from: "Tag", to: "Tag", props: ["rel_type", "sort_order"] },
  ATTR_FLAG: { from: "Entry", to: "Tag", props: ["properties"] }
};

async function readRawLadybugMirror(conn) {
  const mirror = { schema: FULL_MIRROR_SCHEMA, version: FULL_MIRROR_VERSION, nodes: {}, relationships: {} };
  for (const [label, columns] of Object.entries(RAW_NODE_TABLES)) {
    mirror.nodes[label] = await queryAll(conn, "MATCH (n:" + label + ") RETURN " + columns.map(function(k) { return "n." + k + " AS " + k; }).join(", "));
  }
  for (const [type, spec] of Object.entries(RAW_REL_TABLES)) {
    const returns = ["a.id AS from_id", "b.id AS to_id"].concat(spec.props.map(function(k) { return "r." + k + " AS " + k; }));
    mirror.relationships[type] = await queryAll(conn, type === "TAGGED"
      ? "MATCH (a)-[r:TAGGED]->(b) RETURN " + returns.join(", ")
      : "MATCH (a:" + spec.from + ")-[r:" + type + "]->(b:" + spec.to + ") RETURN " + returns.join(", "));
  }
  return mirror;
}

function validateRawMirror(mirror) {
  if (!mirror || mirror.schema !== FULL_MIRROR_SCHEMA || ![1, FULL_MIRROR_VERSION].includes(Number(mirror.version))) throw new Error("Neo4j does not contain a supported LadybugDB full mirror");
  const ids = {};
  for (const [label, columns] of Object.entries(RAW_NODE_TABLES)) {
    const rows = mirror.nodes && mirror.nodes[label];
    if (!Array.isArray(rows)) throw new Error("Full mirror is missing node table " + label);
    ids[label] = new Set();
    for (const row of rows) {
      for (const column of columns) if (!Object.prototype.hasOwnProperty.call(row, column)) throw new Error(label + " row is missing " + column);
      const key = String(row.id);
      if (ids[label].has(key)) throw new Error("Full mirror contains duplicate " + label + " id " + key);
      ids[label].add(key);
    }
  }
  if ((mirror.nodes.Meta || []).length !== 1 || Number(mirror.nodes.Meta[0].id) !== META_ID) throw new Error("Full mirror must contain exactly one Meta node with id 0");
  for (const [type, spec] of Object.entries(RAW_REL_TABLES)) {
    const rows = mirror.relationships && mirror.relationships[type];
    if (!Array.isArray(rows)) throw new Error("Full mirror is missing relationship table " + type);
    for (const row of rows) {
      const validEndpoints = type === "TAGGED"
        ? (ids.Entry.has(String(row.from_id)) && ids.Tag.has(String(row.to_id))) || (ids.Tag.has(String(row.from_id)) && ids.Entry.has(String(row.to_id)))
        : ids[spec.from].has(String(row.from_id)) && ids[spec.to].has(String(row.to_id));
      if (!validEndpoints) throw new Error(type + " contains a dangling or incorrectly typed endpoint");
      for (const column of spec.props) if (!Object.prototype.hasOwnProperty.call(row, column)) throw new Error(type + " row is missing " + column);
      if (type === "INSTANCE_ATTR" && !ids.Entry.has(String(row.entry_id))) throw new Error("INSTANCE_ATTR references an unknown Entry id " + row.entry_id);
    }
  }
  return mirror;
}

async function readFullMirrorFromNeo4j(config) {
  const nodeRows = await neo4jRequest(config, "MATCH (n) RETURN id(n) AS neo_id, labels(n) AS labels, properties(n) AS properties");
  const relRows = await neo4jRequest(config, "MATCH (a)-[r]->(b) RETURN type(r) AS type, id(a) AS from_neo_id, id(b) AS to_neo_id, properties(r) AS properties");
  const mirror = { schema: null, version: null, nodes: {}, relationships: {} };
  Object.keys(RAW_NODE_TABLES).forEach(function(k) { mirror.nodes[k] = []; });
  Object.keys(RAW_REL_TABLES).forEach(function(k) { mirror.relationships[k] = []; });
  const endpoints = new Map();
  for (const row of nodeRows) {
    const labels = Array.isArray(row.labels) ? row.labels.map(String) : [];
    if (labels.length !== 1 || !RAW_NODE_TABLES[labels[0]]) throw new Error("Full mirror contains an unsupported or multiply-labelled node");
    const label = labels[0], props = Object.assign({}, row.properties || {});
    const rawPayload = props.__ladybug_raw_row;
    delete props.__ladybug_raw_row;
    if (label === "Meta") {
      mirror.schema = props.__ladybug_full_mirror_schema;
      mirror.version = props.__ladybug_full_mirror_version;
      delete props.__ladybug_full_mirror_schema;
      delete props.__ladybug_full_mirror_version;
    }
    let exact;
    try { exact = JSON.parse(String(rawPayload)); } catch (error) { throw new Error(label + " node has an invalid raw-row payload"); }
    for (const key of RAW_NODE_TABLES[label]) {
      if (!Object.prototype.hasOwnProperty.call(exact, key)) throw new Error(label + " node is missing raw column " + key);
      if (exact[key] == null) {
        if (Object.prototype.hasOwnProperty.call(props, key)) throw new Error(label + " node raw payload does not match " + key);
      } else if (!Object.prototype.hasOwnProperty.call(props, key) || stableJson(props[key]) !== stableJson(exact[key])) throw new Error(label + " node raw payload does not match " + key);
    }
    if (Object.keys(props).some(function(k) { return !RAW_NODE_TABLES[label].includes(k); })) throw new Error(label + " node contains unsupported raw columns");
    mirror.nodes[label].push(exact);
    endpoints.set(String(row.neo_id), { label, id: exact.id });
  }
  for (const row of relRows) {
    const type = String(row.type || ""), spec = RAW_REL_TABLES[type];
    if (!spec) throw new Error("Full mirror contains unsupported relationship type " + type);
    const from = endpoints.get(String(row.from_neo_id)), to = endpoints.get(String(row.to_neo_id));
    if (!from || !to || !(type === "TAGGED"
      ? (from.label === "Entry" && to.label === "Tag") || (from.label === "Tag" && to.label === "Entry")
      : from.label === spec.from && to.label === spec.to)) throw new Error(type + " has invalid endpoint labels");
    const props = Object.assign({}, row.properties || {});
    const rawPayload = props.__ladybug_raw_row;
    delete props.__ladybug_raw_row;
    let exact;
    try { exact = JSON.parse(String(rawPayload)); } catch (error) { throw new Error(type + " relationship has an invalid raw-row payload"); }
    if (String(exact.from_id) !== String(from.id) || String(exact.to_id) !== String(to.id)) throw new Error(type + " relationship raw payload has mismatched endpoints");
    for (const key of spec.props) {
      if (!Object.prototype.hasOwnProperty.call(exact, key)) throw new Error(type + " relationship is missing raw column " + key);
      if (exact[key] == null) {
        if (Object.prototype.hasOwnProperty.call(props, key)) throw new Error(type + " relationship raw payload does not match " + key);
      } else if (!Object.prototype.hasOwnProperty.call(props, key) || stableJson(props[key]) !== stableJson(exact[key])) throw new Error(type + " relationship raw payload does not match " + key);
    }
    if (Object.keys(props).some(function(k) { return !spec.props.includes(k); })) throw new Error(type + " relationship contains unsupported raw columns");
    mirror.relationships[type].push(exact);
  }
  return validateRawMirror(mirror);
}

function rawMirrorComparable(mirror) {
  const copy = JSON.parse(JSON.stringify(mirror));
  for (const rows of Object.values(copy.nodes || {})) rows.sort(function(a, b) { return stableJson(a).localeCompare(stableJson(b)); });
  for (const rows of Object.values(copy.relationships || {})) rows.sort(function(a, b) { return stableJson(a).localeCompare(stableJson(b)); });
  return stableJson(copy);
}

async function replaceLadybugFromRawMirror(conn, mirror) {
  validateRawMirror(mirror);
  await runStatement(conn, "BEGIN TRANSACTION");
  try {
    for (const tableName of ["Meta", "Field", "Tag", "Entry"]) await runStatement(conn, "MATCH (n:" + tableName + ") DETACH DELETE n");
    for (const [label, columns] of Object.entries(RAW_NODE_TABLES)) {
      await executeRows(conn, "UNWIND $rows AS row CREATE (:" + label + " {" + columns.map(function(k) { return k + ": row." + k; }).join(", ") + "})", mirror.nodes[label]);
    }
    for (const [type, spec] of Object.entries(RAW_REL_TABLES)) {
      const setClause = spec.props.length ? " SET " + spec.props.map(function(k) { return "r." + k + " = row." + k; }).join(", ") : "";
      if (type === "TAGGED") {
        const rows = mirror.relationships.TAGGED.map(function(row) {
          const properties = propsFromJson(row.properties);
          const legacy = Number(mirror.version) === 1;
          const reverse = (legacy && properties.__direction === "incoming") || (!legacy && mirror.nodes.Tag.some(function(tag) { return String(tag.id) === String(row.from_id); }));
          delete properties.__direction;
          return { from_id: reverse ? (legacy ? row.to_id : row.from_id) : row.from_id,
            to_id: reverse ? (legacy ? row.from_id : row.to_id) : row.to_id,
            label: row.label, properties: propsToJson(properties), reverse };
        });
        await executeRows(conn, "UNWIND $rows AS row MATCH (a:Entry {id: row.from_id}), (b:Tag {id: row.to_id}) CREATE (a)-[r:TAGGED]->(b)" + setClause, rows.filter(function(row) { return !row.reverse; }));
        await executeRows(conn, "UNWIND $rows AS row MATCH (a:Tag {id: row.from_id}), (b:Entry {id: row.to_id}) CREATE (a)-[r:TAGGED]->(b)" + setClause, rows.filter(function(row) { return row.reverse; }));
      } else {
        await executeRows(conn, "UNWIND $rows AS row MATCH (a:" + spec.from + " {id: row.from_id}), (b:" + spec.to + " {id: row.to_id}) CREATE (a)-[r:" + type + "]->(b)" + setClause, mirror.relationships[type]);
      }
    }
    const restored = await readRawLadybugMirror(conn);
    if (Number(mirror.version) === FULL_MIRROR_VERSION && rawMirrorComparable(restored) !== rawMirrorComparable(mirror)) throw new Error("LadybugDB full-mirror verification failed");
    await runStatement(conn, "COMMIT");
  } catch (error) {
    try { await runStatement(conn, "ROLLBACK"); } catch (rollbackError) {}
    throw error;
  }
}

async function verifyImportedSource(conn, source) {
  const counts = { meta: await countTable(conn, "Meta"), tags: await countTable(conn, "Tag"), entries: await countTable(conn, "Entry") };
  const relationRows = await queryAll(conn, "MATCH ()-[r]->() RETURN count(r) AS c");
  counts.relationships = num(relationRows[0] && relationRows[0].c);
  const expected = source._sourceCounts;
  if (!expected || Object.keys(expected).some(function(key) { return counts[key] !== expected[key]; })) throw new Error("LadybugDB import verification failed: expected " + JSON.stringify(expected) + ", got " + JSON.stringify(counts));

  const sameSet = function(name, actual, wanted) {
    const left = actual.map(function(row) { return JSON.stringify(row); }).sort();
    const right = wanted.map(function(row) { return JSON.stringify(row); }).sort();
    if (left.length !== right.length || left.some(function(value, index) { return value !== right[index]; })) {
      throw new Error("LadybugDB import verification failed for " + name);
    }
  };
  const metaRows = await queryAll(conn, "MATCH (m:Meta) RETURN m.id AS id, m.version AS version, m.properties AS properties");
  sameSet("Meta ID and metadata", metaRows.map(function(row) {
    return [num(row.id), num(row.version), str(row.properties)];
  }), [[META_ID, DB_VERSION, propsToJson(source._metaProperties)]]);
  const tagRows = await queryAll(conn, "MATCH (t:Tag) RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand, t.color AS color, t.label AS label, t.properties AS properties, t.disambiguation_id AS disambiguation_id");
  sameSet("Tag IDs and metadata", tagRows.map(function(row) {
    return [uuidGraphId(row.id), str(row.name), str(row.shorthand), str(row.color), str(row.label), str(row.properties), str(row.disambiguation_id)];
  }), (source.tags || []).map(function(tag) {
    // Use the exact schema mapping used by insertion.  In particular, a
    // top-level `preset` is persisted as `properties.__preset`, so comparing
    // the raw compatibility object would reject a successful import.
    const stored = tagStorageRow(tag);
    return [stored.id, stored.name, stored.shorthand, stored.color, stored.label, stored.properties, stored.disambiguation_id];
  }));
  const entryRows = await queryAll(conn, "MATCH (e:Entry) RETURN e.id AS id, e.canvas_path AS canvas_path, e.node_id AS node_id, e.node_type AS node_type, e.name AS name, e.properties AS properties");
  sameSet("Entry IDs and metadata", entryRows.map(function(row) {
    return [uuidGraphId(row.id), str(row.canvas_path), str(row.node_id), str(row.node_type), str(row.name), str(row.properties)];
  }), (source.entries || []).map(function(entry) {
    const stored = entryStorageRow(entry);
    return [stored.id, stored.canvas_path, stored.node_id, stored.node_type, stored.name, stored.properties];
  }));
  const isARows = await queryAll(conn, "MATCH (p:Tag)-[r:IS_A]->(c:Tag) RETURN p.id AS from_id, c.id AS to_id, r.label AS label, r.properties AS properties");
  sameSet("IS_A endpoints and metadata", isARows.map(function(row) { return [uuidGraphId(row.from_id), uuidGraphId(row.to_id), str(row.label), str(row.properties)]; }), (source.tag_parents || []).map(function(row) { return [uuidGraphId(row.parent_id), uuidGraphId(row.child_id), hierarchyLabel(row.relationType), propsToJson(row.properties)]; }));
  const taggedRows = await queryAll(conn, "MATCH (a)-[r:TAGGED]->(b) RETURN a.id AS from_id, b.id AS to_id, r.label AS label, r.properties AS properties");
  sameSet("TAGGED endpoints and metadata", taggedRows.map(function(row) { return [uuidGraphId(row.from_id), uuidGraphId(row.to_id), tagEntryLabel(row.label), str(row.properties)]; }), (source.tag_entries || []).map(function(row) { const incoming = row.direction === "incoming"; return [uuidGraphId(incoming ? row.tag_id : row.entry_id), uuidGraphId(incoming ? row.entry_id : row.tag_id), tagEntryLabel(row.relationType), propsToJson(row.properties)]; }));
  const instanceRows = await queryAll(conn, "MATCH (s:Tag)-[r:INSTANCE_ATTR]->(a:Tag) RETURN s.id AS from_id, a.id AS to_id, r.entry_id AS entry_id, r.rel_type AS rel_type, r.properties AS properties");
  sameSet("INSTANCE_ATTR endpoints and metadata", instanceRows.map(function(row) { return [uuidGraphId(row.from_id), uuidGraphId(row.to_id), uuidGraphId(row.entry_id), relationName(row.rel_type), str(row.properties)]; }), (source.tag_compositions || []).map(function(row) { return [uuidGraphId(row.subject_id), uuidGraphId(row.attribute_id), uuidGraphId(row.entry_id), relationName(row.rel_type), propsToJson(row.properties)]; }));
  const permanentRows = await queryAll(conn, "MATCH (s:Tag)-[r:PERMANENT_ATTR]->(a:Tag) RETURN s.id AS from_id, a.id AS to_id, r.rel_type AS rel_type");
  sameSet("PERMANENT_ATTR endpoints and metadata", permanentRows.map(function(row) { return [uuidGraphId(row.from_id), uuidGraphId(row.to_id), relationName(row.rel_type)]; }), (source.tag_permanent_attributes || []).map(function(row) { return [uuidGraphId(row.subject_id), uuidGraphId(row.attribute_id), relationName(row.rel_type)]; }));
  const flagRows = await queryAll(conn, "MATCH (e:Entry)-[r:ATTR_FLAG]->(t:Tag) RETURN e.id AS from_id, t.id AS to_id, r.properties AS properties");
  sameSet("ATTR_FLAG endpoints and metadata", flagRows.map(function(row) { return [uuidGraphId(row.from_id), uuidGraphId(row.to_id), str(row.properties)]; }), (source.tag_entry_attribute_flags || []).map(function(row) { return [uuidGraphId(row.entry_id), uuidGraphId(row.tag_id), propsToJson(row.properties)]; }));
  const dangling = await queryAll(conn, "MATCH (a)-[r]->(b) WHERE a IS NULL OR b IS NULL RETURN count(r) AS c");
  if (num(dangling[0] && dangling[0].c)) throw new Error("LadybugDB import created dangling relationships");
}

function alreadyExists(error) {
  return /exist|EEXIST/i.test(String(error && (error.message || error)));
}

function ensureFsDirectory(FS, directory) {
  try { FS.mkdir(directory); }
  catch (error) { if (!alreadyExists(error)) throw error; }
}

function syncFs(FS, populate) {
  if (!FS || typeof FS.syncfs !== "function") throw new Error("LadybugDB runtime does not expose IDBFS syncfs()");
  return new Promise(function(resolve, reject) {
    try {
      FS.syncfs(!!populate, function(error) {
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve();
      });
    } catch (error) { reject(error); }
  });
}

function vaultStoragePath(app) {
  const adapter = app && app.vault && app.vault.adapter;
  if (!adapter || typeof adapter.getBasePath !== "function") throw new Error("LadybugDB persistence requires the desktop vault adapter");
  const digest = crypto.createHash("sha256").update(String(adapter.getBasePath())).digest("hex");
  return "/tagstudio/" + digest;
}

async function mountPersistentFs(dbObj) {
  if (globalThis.__canvasTagStudioLadybugIdbfsProbe) {
    throw new Error("An isolated LadybugDB persistence diagnostic is running; retry Canvas Tag Studio after it finishes");
  }
  const FS = lbugModule && typeof lbugModule.getFS === "function" ? lbugModule.getFS() : null;
  if (!FS || typeof FS.mount !== "function" || !FS.filesystems || !FS.filesystems.IDBFS) {
    throw new Error("Bundled LadybugDB runtime lacks the required single-thread IDBFS backend");
  }
  const mountPath = vaultStoragePath(dbObj.app);
  ensureFsDirectory(FS, "/tagstudio");
  ensureFsDirectory(FS, mountPath);
  if (!mountedIdbfsPaths.has(mountPath)) {
    const { checkpointSafeIdbfsBackend } = require("./src/domain/services/idbfs-sync.js");
    FS.mount(checkpointSafeIdbfsBackend(FS.filesystems.IDBFS), {}, mountPath);
    mountedIdbfsPaths.add(mountPath);
    try {
      await syncFs(FS, true);
    } catch (error) {
      try { FS.unmount(mountPath); } catch (unmountError) {}
      mountedIdbfsPaths.delete(mountPath);
      throw error;
    }
  }
  dbObj._lbugFs = FS;
  dbObj._idbfsMountPath = mountPath;
  dbObj.dbPath = mountPath + "/" + DB_FILENAME;
}

function deleteIndexedDbDatabase(name) {
  return new Promise(function(resolve, reject) {
    const api = globalThis.indexedDB;
    if (!api || typeof api.deleteDatabase !== "function") {
      reject(new Error("IndexedDB is unavailable for LadybugDB recovery"));
      return;
    }
    let request;
    try { request = api.deleteDatabase(name); }
    catch (error) { reject(error); return; }
    request.onsuccess = function() { resolve(); };
    request.onerror = function(event) { reject(event && event.target && event.target.error || new Error("Could not delete corrupted LadybugDB storage")); };
    request.onblocked = function() { reject(new Error("Corrupted LadybugDB storage is still open; restart Obsidian and retry")); };
  });
}

async function resetMarkedPersistentStore(dbObj) {
  const markerPath = path.join(dbObj.pluginDir || "", RESET_MARKER_FILENAME);
  if (!markerPath || !fs.existsSync(markerPath)) return false;
  const storageName = vaultStoragePath(dbObj.app);
  await deleteIndexedDbDatabase(storageName);
  fs.unlinkSync(markerPath);
  console.warn("[TagStudio] Deleted corrupted LadybugDB database before startup", storageName);
  return true;
}

function schedulePersistentStoreReset(dbObj) {
  if (!dbObj || !dbObj.pluginDir) return;
  fs.writeFileSync(path.join(dbObj.pluginDir, RESET_MARKER_FILENAME), "LadybugDB WASM memory trap\n", "utf8");
}

async function checkpointAndSync(dbObj) {
  if (!dbObj || !dbObj._lbugConn || !dbObj._lbugFs || !dbObj._idbfsMountPath) return;
  await runStatement(dbObj._lbugConn, "CHECKPOINT");
  await syncFs(dbObj._lbugFs, false);
}

function backupCanvasEntryNames(dbObj, rows, storedVersion) {
  if (!rows.length) return null;
  if (!dbObj || !dbObj.pluginDir) throw new Error("Cannot back up Canvas entry names before migration");
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(dbObj.pluginDir, `tagstudio_canvas_entry_names_pre_v109_${timestamp}_${crypto.randomUUID()}.json`);
  const snapshot = { version: storedVersion,
    entries: rows.map((row) => ({ id: str(row.id), canvas_path: str(row.canvas_path), node_id: str(row.node_id), name: canvasEntryNameForBackup(row) })) };
  fs.writeFileSync(backupPath, JSON.stringify(snapshot, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  if (JSON.parse(fs.readFileSync(backupPath, "utf8")).entries.length !== rows.length) {
    throw new Error("Canvas entry name migration backup verification failed");
  }
  return backupPath;
}

async function migrateCanonicalEntryNames(conn, dbObj) {
  const metaRows = await queryAll(conn, "MATCH (m:Meta {id: $id}) RETURN m.version AS version, m.properties AS properties", { id: META_ID });
  const clearExistingCanvasNames = !!(metaRows[0] && propsFromJson(metaRows[0].properties)[CANVAS_MANUAL_NAMES_RESET_KEY] !== true);
  const entryRows = await queryAll(conn, "MATCH (e:Entry) RETURN e.id AS id, e.canvas_path AS canvas_path, e.name AS name, e.node_id AS node_id, e.node_type AS node_type, e.properties AS properties");
  const classified = entryRows.map((row) => ({ ...row, properties: propsFromJson(row.properties) }));
  if (clearExistingCanvasNames) markLegacyCanvasFileEntries(classified, dbObj);
  const namesToClear = clearExistingCanvasNames
    ? classified.filter((row) => isCanvasEntry(row) && canvasEntryNameForBackup(row)) : [];
  backupCanvasEntryNames(dbObj, namesToClear, num(metaRows[0] && metaRows[0].version));
  const updates = [];
  const storedEntriesById = new Map(entryRows.map((row) => [row.id, row]));
  const oldVersion = num(metaRows[0] && metaRows[0].version);
  for (const row of classified) {
    const originalProperties = row.properties;
    // Preserve pre-v108 standalone names that were stored only in the legacy
    // property while removing that property from the canonical Entry record.
    const legacyStandaloneName = oldVersion < 108 && !isCanvasEntry(row)
      ? str(originalProperties.name).trim() : "";
    const canonical = canonicalizeEntryName({ canvas_path: row.canvas_path, node_type: row.node_type,
      name: clearExistingCanvasNames && isCanvasEntry(row) ? "" : str(row.name).trim() || legacyStandaloneName,
      node_id: row.node_id, properties: originalProperties });
    const nextProperties = canonical.properties || {};
    const nextPropertiesJson = propsToJson(nextProperties);
    const storedRow = storedEntriesById.get(row.id);
    if (str(row.name) !== canonical.name || str(storedRow.properties, "{}") !== nextPropertiesJson) {
      updates.push({ id: uuidGraphId(row.id), name: canonical.name, properties: nextPropertiesJson });
    }
  }
  await runStatement(conn, "BEGIN TRANSACTION");
  const tagUpdates = [];
  let relationUpdateCount = 0;
  try {
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (e:Entry {id: row.id}) SET e.name = row.name, e.properties = row.properties",
    updates);

  const tagRows = await queryAll(conn, "MATCH (t:Tag) RETURN t.id AS id, t.properties AS properties");
  for (const row of tagRows) {
    const properties = propsFromJson(row.properties);
    const before = stableJson(properties);
    renameDisplayNameKeys(properties);
    if (before !== stableJson(properties)) tagUpdates.push({ id: uuidGraphId(row.id), properties: propsToJson(properties) });
  }
  await executeRows(conn,
    "UNWIND $rows AS row MATCH (t:Tag {id: row.id}) SET t.properties = row.properties",
    tagUpdates);

  const relationSpecs = [
    {
      read: "MATCH (a:Tag)-[r:IS_A]->(b:Tag) RETURN a.id AS source_id, b.id AS target_id, r.properties AS properties",
      write: "UNWIND $rows AS row MATCH (a:Tag {id: row.source_id})-[r:IS_A]->(b:Tag {id: row.target_id}) WHERE r.properties = row.old_properties SET r.properties = row.properties"
    },
    {
      read: "MATCH (a:Entry)-[r:TAGGED]->(b:Tag) RETURN a.id AS source_id, b.id AS target_id, r.properties AS properties",
      write: "UNWIND $rows AS row MATCH (a:Entry {id: row.source_id})-[r:TAGGED]->(b:Tag {id: row.target_id}) WHERE r.properties = row.old_properties SET r.properties = row.properties"
    },
    {
      read: "MATCH (a:Tag)-[r:TAGGED]->(b:Entry) RETURN a.id AS source_id, b.id AS target_id, r.properties AS properties",
      write: "UNWIND $rows AS row MATCH (a:Tag {id: row.source_id})-[r:TAGGED]->(b:Entry {id: row.target_id}) WHERE r.properties = row.old_properties SET r.properties = row.properties"
    },
    {
      read: "MATCH (a:Tag)-[r:INSTANCE_ATTR]->(b:Tag) RETURN a.id AS source_id, b.id AS target_id, r.properties AS properties",
      write: "UNWIND $rows AS row MATCH (a:Tag {id: row.source_id})-[r:INSTANCE_ATTR]->(b:Tag {id: row.target_id}) WHERE r.properties = row.old_properties SET r.properties = row.properties"
    },
    {
      read: "MATCH (a:Entry)-[r:ATTR_FLAG]->(b:Tag) RETURN a.id AS source_id, b.id AS target_id, r.properties AS properties",
      write: "UNWIND $rows AS row MATCH (a:Entry {id: row.source_id})-[r:ATTR_FLAG]->(b:Tag {id: row.target_id}) WHERE r.properties = row.old_properties SET r.properties = row.properties"
    }
  ];
  for (const spec of relationSpecs) {
    const relationUpdates = [];
    for (const row of await queryAll(conn, spec.read)) {
      const properties = propsFromJson(row.properties);
      const before = stableJson(properties);
      renameDisplayNameKeys(properties);
      if (before !== stableJson(properties)) {
        relationUpdates.push({
          source_id: uuidGraphId(row.source_id),
          target_id: uuidGraphId(row.target_id),
          old_properties: str(row.properties, "{}"),
          properties: propsToJson(properties)
        });
      }
    }
    await executeRows(conn, spec.write, relationUpdates);
    relationUpdateCount += relationUpdates.length;
  }

  if (metaRows[0]) {
    const properties = propsFromJson(metaRows[0].properties);
    if (clearExistingCanvasNames) properties[CANVAS_MANUAL_NAMES_RESET_KEY] = true;
    renameDisplayNameKeys(properties);
    await executeRows(conn,
      "UNWIND $rows AS row MATCH (m:Meta {id: row.id}) SET m.version = row.version, m.properties = row.properties",
      [{ id: META_ID, version: DB_VERSION, properties: propsToJson(properties) }]);
  }
  await runStatement(conn, "COMMIT");
  } catch (error) {
    await runStatement(conn, "ROLLBACK");
    throw error;
  }
  return clearExistingCanvasNames || updates.length > 0 || tagUpdates.length > 0 || relationUpdateCount > 0 || !!(metaRows[0] && num(metaRows[0].version) < DB_VERSION);
}

function unmountPersistentFs(dbObj) {
  if (!dbObj || !dbObj._lbugFs || !dbObj._idbfsMountPath) return;
  try {
    if (typeof dbObj._lbugFs.unmount === "function") dbObj._lbugFs.unmount(dbObj._idbfsMountPath);
  } catch (error) {}
  mountedIdbfsPaths.delete(dbObj._idbfsMountPath);
  dbObj._idbfsMountPath = null;
  dbObj._lbugFs = null;
}

async function resetLegacyPersistentDatabase(dbObj) {
  if (!dbObj || !dbObj._lbugFs || !dbObj.dbPath) throw new Error("LadybugDB legacy reset requires a mounted database file");
  await closeLadybug(dbObj);
  try { dbObj._lbugFs.unlink(dbObj.dbPath); }
  catch (error) { if (!/no such|enoent/i.test(String(error && (error.message || error)))) throw error; }
  // IDBFS does not make unlink durable until syncfs(false) completes.
  await syncFs(dbObj._lbugFs, false);
}

function isWasmMemoryTrap(error) {
  return /memory access out of bounds/i.test(String(error && (error.message || error)));
}

async function openAndLoad(dbObj, rebuild) {
  const { Database, Connection } = lbugModule;
  let db = new Database(dbObj.dbPath, DB_BUFFER_BYTES, 1);
  let conn = new Connection(db, 1);
  dbObj._lbugDb = db;
  dbObj._lbugConn = conn;

  await ensureSchema(conn);

  let wrote = await migrateTaggedDirection(conn);

  if (rebuild) {
    throw new Error("LadybugDB rebuild from Neo4j is not available during local startup");
  }

  const empty = await isDbEmpty(conn);
  const tagCount = await countTable(conn, "Tag");
  const entryCount = await countTable(conn, "Entry");

  const hasCurrentUuidSchema = empty || await hasUuidSchema(conn);

  // A healthy UUID database is authoritative. Only load its recovery export
  // when initialization or schema recovery can actually use it.
  if (empty || !hasCurrentUuidSchema || (tagCount === 0 && entryCount === 0)) {
    let seedSource = null;
    let seedData = (() => {
      try {
        const jsonPath = path.join(dbObj.pluginDir || "", "tagstudio_compat.json");
        if (fs.existsSync(jsonPath)) {
          const raw = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
          if (raw && ((raw.tags && raw.tags.length > 0) || (raw.entries && raw.entries.length > 0))) {
            seedSource = raw;
            return normalizeCompatData(raw);
          }
        }
      } catch (e) {}
      return null;
    })();
    const shouldSeed = empty || (seedData && tagCount === 0 && entryCount === 0);

    // A compatibility file is seeded with the current schema version, so reset
    // its Canvas names before that initial write can mark the migration done.
    if (seedData && (shouldSeed || !hasCurrentUuidSchema) && !(seedData._metaProperties && seedData._metaProperties[CANVAS_MANUAL_NAMES_RESET_KEY] === true)) {
      const sourceById = new Map([
        ...(Array.isArray(seedSource.entries) ? seedSource.entries : []),
        ...(Array.isArray(seedSource.canvas_nodes) ? seedSource.canvas_nodes : [])
      ].map((entry) => [str(entry && (entry.entry_id != null ? entry.entry_id : entry.id)), entry]));
      const sourceNames = seedData.entries.map((entry) => ({ ...entry,
        name: canvasEntryNameForBackup(sourceById.get(str(entry.id))) || entry.name }));
      markLegacyCanvasFileEntries(sourceNames, dbObj);
      const namesToClear = sourceNames.filter((entry) => isCanvasEntry(entry) && canvasEntryNameForBackup(entry));
      backupCanvasEntryNames(dbObj, namesToClear, 108);
      for (const entry of seedData.entries) {
        const source = sourceNames.find((row) => row.id === entry.id);
        if (source && isCanvasEntry(source)) {
          entry.name = "";
          entry.properties = source.properties;
        }
      }
      seedData._metaProperties = { ...seedData._metaProperties, [CANVAS_MANUAL_NAMES_RESET_KEY]: true };
    }

    if (seedData && (shouldSeed || !hasCurrentUuidSchema)) {
      seedData = await normalizeCanvasEntryImport(seedData, dbObj.app?.vault);
    }

    if (!empty && !hasCurrentUuidSchema) {
      // STRING primary keys are incompatible with the old counter-backed
      // tables. Close the WASM handles before removing the persisted file, then
      // sync the deletion so the next reload starts from a genuinely blank DB.
      console.warn("[TagStudio] Resetting legacy numeric-ID LadybugDB data for UUID schema");
      await resetLegacyPersistentDatabase(dbObj);
      db = new Database(dbObj.dbPath, DB_BUFFER_BYTES, 1);
      conn = new Connection(db, 1);
      dbObj._lbugDb = db;
      dbObj._lbugConn = conn;
      await ensureSchema(conn);
      await saveCompatData(conn, seedData || defaultCompatData());
      wrote = true;
    } else if (shouldSeed) {
      // Seed a vault-local database from tagstudio_compat.json if available.
      await saveCompatData(conn, seedData || defaultCompatData());
      wrote = true;
    }
  }

  if (await migrateCanonicalEntryNames(conn, dbObj)) wrote = true;
  let instanceLinks;
  runStatementSync(conn, "BEGIN TRANSACTION");
  try {
    if (removeLegacyRelationRegistrySync(conn)) wrote = true;
    instanceLinks = reconcileInstanceLinksSync(conn);
    runStatementSync(conn, "COMMIT");
  } catch (error) {
    runStatementSync(conn, "ROLLBACK");
    throw error;
  }
  if (instanceLinks.added.length || instanceLinks.removed || instanceLinks.createdPresets.length || instanceLinks.metadataChanged) wrote = true;

  // Expose only rows read back from Ladybug. In particular, do not expose the
  // Neo4j import object as a second live model between import and startup.
  if (typeof dbObj._refreshProjectionSync === "function") dbObj._refreshProjectionSync();
  else dbObj.data = await loadCompatData(conn);
  if (wrote) await checkpointAndSync(dbObj);
  if (wrote && dbObj.pluginDir) fs.writeFileSync(path.join(dbObj.pluginDir, "tagstudio_compat.json"), JSON.stringify(dbObj.data, null, 2) + "\n", "utf8");
  dbObj._needsFsSync = false;
  dbObj.fallbackMode = "ladybugdb";
  dbObj.enabled = true;
  dbObj._lastInitError = null;
  publishInstanceLinkChanges(dbObj, instanceLinks);
  return true;
}

async function closeLadybug(dbObj) {
  try { if (dbObj._lbugConn) { await dbObj._lbugConn.close(); dbObj._lbugConn = null; } } catch (e) {}
  try { if (dbObj._lbugDb)   { await dbObj._lbugDb.close();   dbObj._lbugDb   = null; } } catch (e) {}
}

// ---------------------------------------------------------------------------
// wrapCompatDb — public API (same signature as tagstudio-neo4j-db.js)
// ---------------------------------------------------------------------------

function wrapCompatDb(BaseClass) {
  class LadybugTagStudioCompatDb extends BaseClass {
    constructor(app, pluginId) {
      super(app, pluginId);
      this.fallbackMode = "ladybugdb";
      this.supportsAtomicTagDeletion = true;
      this._lbugDb = null;
      this._lbugConn = null;
      this._ready = false;
      this._rebuilding = false;
      this._lastInitError = null;
      this.dbPath = null;
      this._lbugFs = null;
      this._idbfsMountPath = null;
      this._needsFsSync = false;
      this._fsSyncChain = Promise.resolve();
      this._fsSyncQueued = false;
      this._fsSyncRevision = 0;
      this._fsSyncCompletedRevision = 0;
      this._syncMutationActive = false;
      this._committedProjection = null;
      this._projectionConnection = null;
      this._deferredCheckpoint = null;
      this._fsSyncError = null;
      this._closed = false;
      this._familyRelationPolicy = normalizeFamilyRelationPolicy();
    }

    _failInit(error) {
      const message = error && error.message ? error.message : String(error || "unknown error");
      console.error("LadybugDB init failed:", error);
      this._lastInitError = message;
      this.fallbackMode = "error";
      this.enabled = false;
      this._ready = false;
      this._needsFsSync = false;
      this.data = defaultCompatData();
      return false;
    }

    async initialize() {
      this._closed = false;
      const adapter = this.app.vault.adapter;
      if (adapter && typeof adapter.getBasePath === "function") {
        const basePath = adapter.getBasePath();
        const configDir = this.app.vault.configDir || ".obsidian";
        const pluginDir = path.join(basePath, configDir, "plugins", this.pluginId);
        this.pluginDir = pluginDir;
      }
      try {
        // Let Obsidian paint before cold-starting the in-process WASM runtime;
        // main.js starts it only after the workspace is available.
        this.data = defaultCompatData();
        this.fallbackMode = "memory";
        this.enabled = true;
        this._ready = true;
        this._lastInitError = "Embedded graph is starting after the workspace opens.";
        return true;
      } catch (error) {
        return this._failInit(error);
      }
    }

    async startEmbedded() {
      if (this._closed) return false;
      if (this.fallbackMode === "ladybugdb" && this.enabled) return true;
      if (this._startingPromise) return this._startingPromise;
      this._startingPromise = (async () => {
      try {
        if (!this.pluginDir) throw new Error("Missing vault base path for LadybugDB storage");
        await loadSyncLadybug(this.pluginDir);
        if (this._closed) throw new Error("LadybugDB startup was cancelled while loading the runtime");
        await resetMarkedPersistentStore(this);
        await lbugModule.init();
        if (this._closed) throw new Error("LadybugDB startup was cancelled during initialization");
        await mountPersistentFs(this);
        if (this._closed) throw new Error("LadybugDB startup was cancelled while mounting storage");
        try {
          await openAndLoad(this);
        } catch (openError) {
          if (!isWasmMemoryTrap(openError)) throw openError;
          // Once the WASM instance traps it cannot safely reopen a database.
          // Schedule deletion before initialization on the next app restart.
          schedulePersistentStoreReset(this);
          throw new Error("LadybugDB storage is corrupted; restart Obsidian once to recreate it from tagstudio_compat.json");
        }
        if (this._closed) throw new Error("LadybugDB startup was cancelled while loading data");
        this.migrateStandaloneHouseImageNodeIds();
        this.repairMissingHouseEntryAvatars();
        this._ready = true;
        return true;
      } catch (error) {
        await closeLadybug(this);
        unmountPersistentFs(this);
        return this._failInit(error);
      }
      })();
      try { return await this._startingPromise; } finally { this._startingPromise = null; }
    }

    _save() {
      // In Ladybug mode this method must never turn a mutated compatibility
      // snapshot into a database write. Every supported mutation has an
      // explicit synchronous Cypher implementation below. If a stale caller
      // reaches an inherited cache mutator, discard its uncommitted projection
      // rather than silently reintroducing the old diff/snapshot architecture.
      if (!this._rebuilding && this.fallbackMode === "ladybugdb" && this.enabled) {
        console.error("Canvas Tag Studio blocked a direct compatibility-cache write; use a DB-first mutation method instead.");
        try { this._refreshProjectionSync(); } catch (error) { console.error("LadybugDB projection refresh failed:", error); }
      }
    }

    _load() {
      // No-op: data loaded from DB during initialize().
    }

    _refreshProjectionSync() {
      if (!this._lbugConn) return this.data;
      const loaded = loadCompatDataSync(this._lbugConn);
      this.data = freezeCompatProjection(loaded);
      this._committedProjection = this.data;
      this._projectionConnection = this._lbugConn;
      // `data` is strictly a rendering/query projection. It is only assigned
      // from committed Ladybug rows, never used as a mutable pending-write log.
      return this.data;
    }

    _queueIdbfsSync(invalidate = true) {
      if (!this._lbugFs || !this._idbfsMountPath) return;
      this._needsFsSync = true;
      if (invalidate) this._fsSyncRevision++;
      if (this._fsSyncQueued) return;
      this._fsSyncQueued = true;
      const connection = this._lbugConn, filesystem = this._lbugFs;
      const run = async () => {
        const targetRevision = this._fsSyncRevision;
        let succeeded = false;
        try {
          if (this._lbugConn !== connection || this._lbugFs !== filesystem) throw new Error("A pending graph save belongs to a replaced database connection.");
          await syncFs(filesystem, false);
          if (this._lbugConn !== connection) return;
          succeeded = true;
          this._fsSyncError = null;
          this._fsSyncCompletedRevision = targetRevision;
          this._needsFsSync = this._fsSyncCompletedRevision < this._fsSyncRevision;
        } catch (error) {
          this._needsFsSync = true;
          this._fsSyncError = error;
          console.error("LadybugDB IDBFS sync failed:", error);
          this.plugin?.showInstanceLinkNotice?.("Graph changes are committed, but saving to disk failed. Retry saving before closing Obsidian.");
        } finally {
          this._fsSyncQueued = false;
          // A synchronous mutation may have checkpointed more data while this
          // browser IDBFS request was in flight. Queue one later sync rather
          // than overlapping Emscripten syncfs calls.
          if (succeeded && this._fsSyncCompletedRevision < this._fsSyncRevision) this._queueIdbfsSync(false);
        }
      };
      this._fsSyncChain = this._fsSyncChain.catch(function() {}).then(run);
    }

    _checkpointCommittedMutationSync() {
      if (!this._lbugConn || !this._lbugFs || !this._idbfsMountPath) return;
      if (!this._deferredCheckpoint) {
        const { DeferredDbCheckpoint } = require("./src/domain/services/deferred-db-checkpoint.js");
        this._deferredCheckpoint = new DeferredDbCheckpoint({
          getConnection: () => this._lbugConn,
          checkpoint: connection => {
            runStatementSync(connection, "CHECKPOINT");
            this._queueIdbfsSync();
          },
          onError: error => {
            console.error("LadybugDB checkpoint failed; graph changes still need saving:", error);
            this.plugin?.showInstanceLinkNotice?.("Graph changes are committed, but saving to disk failed. Retry saving before closing Obsidian.");
          }
        });
      }
      this._deferredCheckpoint.request();
    }

    _runDbMutationSync(label, action, options = {}) {
      require("./src/domain/services/graph/graph-history-service.js").assertGraphMutationScope(this);
      if (this._closed || this._rebuilding || this.fallbackMode !== "ladybugdb" || !this.enabled || !this._lbugConn) {
        throw new Error("LadybugDB is not ready for " + label);
      }
      if (this._syncMutationActive) throw new Error("Nested LadybugDB mutation is not allowed: " + label);
      this._syncMutationActive = true;
      try {
        if (this._projectionConnection !== this._lbugConn || !this._committedProjection) this._refreshProjectionSync();
        const committedBefore = this._committedProjection;
        this.data = committedBefore;
        const beforeUsage = getGlobalRelations(committedBefore);
        runStatementSync(this._lbugConn, "BEGIN TRANSACTION");
        let output, committedAfter, instanceLinks, removedRelations = [];
        try {
          output = action(this._lbugConn);
          committedAfter = loadCompatDataSync(this._lbugConn);
          instanceLinks = reconcileInstanceLinksSync(this._lbugConn, committedAfter, {
            previousData: committedBefore,
            replay: !!options.historySteps || !!this.plugin?._graphHistoryReplaying
          });
          const protectedEntries = require("./src/domain/services/graph/graph-history-service.js").canvasEntryCleanupScope(this);
          if (protectedEntries) {
            const emptyIds = require("./src/domain/services/graph/canvas-entry-lifecycle.js").emptiedCanvasEntries(committedBefore, committedAfter, protectedEntries);
            if (emptyIds.size) {
              executeRowsSync(this._lbugConn, "UNWIND $rows AS row MATCH (e:Entry {id: row.id}) DELETE e", [...emptyIds].map(id => ({ id })));
              committedAfter.entries = committedAfter.entries.filter(entry => !emptyIds.has(String(entry.id)));
            }
          }
          if (label !== "rename matching relations" && label !== "delete matching relations") {
            removedRelations = pruneUnusedRelationsData(beforeUsage, committedAfter);
            if (removedRelations.length) runParamsSync(this._lbugConn,
              "MATCH (m:Meta {id: $id}) SET m.properties = $properties", {
                id: META_ID, properties: propsToJson({ ...committedAfter._metaProperties, __tagstudio_full_graph: committedAfter.full_graph })
              });
          }
          runStatementSync(this._lbugConn, "COMMIT");
        } catch (error) {
          console.error("[TagStudio] LadybugDB mutation failed in '" + label + "':", error);
          try { runStatementSync(this._lbugConn, "ROLLBACK"); } catch (rollbackError) {}
          throw error;
        }
        const { createScopedPatch } = require("./src/domain/services/graph/graph-clipboard-patch.js");
        const patch = createScopedPatch(committedBefore, committedAfter);
        this.data = patch.length ? freezeCompatProjection(committedAfter) : committedBefore;
        this._committedProjection = this.data;
        this._projectionConnection = this._lbugConn;
        require("./src/domain/services/graph/graph-history-service.js").recordCommittedGraphPatch(this, committedBefore, patch, label);
        if (patch.length) this._checkpointCommittedMutationSync();
        publishInstanceLinkChanges(this, instanceLinks);
        if (options.skipUnusedRelationNotification && !this.plugin?._graphHistoryReplaying) require("./src/domain/services/graph/graph-history-service.js").collectRelationCleanup(this, removedRelations);
        if (!options.skipUnusedRelationNotification) publishUnusedRelationChanges(this, removedRelations);
        return output;
      } finally {
        this._syncMutationActive = false;
      }
    }

    _syncEnsureTag(conn, rawName) {
      const name = this._normalizeName(rawName);
      if (!name) return null;
      const existing = this._findTagByName(name);
      if (existing) return existing.id;
      // The cache is a committed projection, but a single transaction can
      // create more than one named tag. Consult Ladybug itself so repeated
      // names within that transaction never allocate duplicate Tag IDs.
      const rows = queryAllSync(conn,
        "MATCH (t:Tag) WHERE toLower(t.name) = $name RETURN t.id AS id LIMIT 1",
        { name: name.toLowerCase() });
      if (rows[0]) return num(rows[0].id);
      const id = newGraphId();
      runParamsSync(conn,
        "CREATE (:Tag {id: $id, name: $name, shorthand: $shorthand, color: $color, label: $label, properties: $properties, disambiguation_id: $disambiguation_id})",
        { id, name, shorthand: "", color: "", label: "", properties: propsToJson(newNodeProperties()), disambiguation_id: "" });
      return id;
    }

    _syncEnsureEntry(conn, entry) {
      if (!entry || !entry.canvas_path || entry.node_id == null) return null;
      const canvasPath = str(entry.canvas_path), nodeId = str(entry.node_id);
      const suppliedProperties = entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
      const lookupNodeId = canvasPath === VAULT_FILE_SENTINEL && !nodeId
        ? str(suppliedProperties.node_file)
        : nodeId;
      if (!lookupNodeId && canvasPath === VAULT_FILE_SENTINEL) return null;
      const existing = this._findEntry(canvasPath, lookupNodeId);
      const existingProperties = propsFromJson(existing && existing.properties);
      const row = {
        canvas_path: canvasPath,
        node_id: nodeId,
        node_type: str(entry.node_type) || str(existing && existing.node_type),
        name: existing ? str(existing.name) : "",
        properties: propsToJson(existing ? preserveNodeCreatedAt(existingProperties, suppliedProperties) : newNodeProperties(suppliedProperties))
      };
      if (existing) {
        row.id = existing.id;
        if (canvasPath === VAULT_FILE_SENTINEL && !nodeId && suppliedProperties.node_file) {
          const existingAvatar = normalizeEntryAvatar(existing.avatar) || entryAvatarFromProperties(existingProperties);
          const suppliedAvatar = entryAvatarFromProperties(suppliedProperties);
          const properties = Object.assign({}, existingProperties, { node_file: suppliedProperties.node_file });
          row.properties = propsToJson(writeEntryAvatarProperties(properties, existingAvatar || suppliedAvatar));
          runParamsSync(conn,
            "MATCH (e:Entry {id: $id}) SET e.canvas_path = $canvas_path, e.node_id = $node_id, e.node_type = $node_type, e.name = $name, e.properties = $properties",
            row);
        } else {
          runParamsSync(conn,
            "MATCH (e:Entry {id: $id}) SET e.canvas_path = $canvas_path, e.node_id = $node_id, e.node_type = $node_type, e.name = $name",
            row);
        }
        return existing.id;
      }
      const id = newGraphId();
      row.id = id;
      runParamsSync(conn,
        "CREATE (:Entry {id: $id, canvas_path: $canvas_path, node_id: $node_id, node_type: $node_type, name: $name, properties: $properties})",
        row);
      return id;
    }

    _syncEnsureTagged(conn, entryId, tagId, label, properties) {
      const nextProps = Object.assign({}, properties);
      delete nextProps.__direction;
      runParamsSync(conn,
        "MATCH (e:Entry {id: $entry_id}), (t:Tag {id: $tag_id}) WHERE NOT EXISTS { MATCH (e)-[:TAGGED]-(t) } CREATE (e)-[:TAGGED {label: $label, properties: $properties}]->(t)",
        { entry_id: entryId, tag_id: tagId, label: tagEntryLabel(label), properties: propsToJson(nextProps) });
    }

    _syncDeleteTagged(conn, entryId, tagId) {
      const params = { entry_id: entryId, tag_id: tagId };
      runParamsSync(conn, "MATCH (e:Entry {id: $entry_id})-[r:TAGGED]->(t:Tag {id: $tag_id}) DELETE r", params);
      runParamsSync(conn, "MATCH (t:Tag {id: $tag_id})-[r:TAGGED]->(e:Entry {id: $entry_id}) DELETE r", params);
    }

    _syncEnsureParent(conn, parentId, childId, label, properties) {
      runParamsSync(conn,
        "MATCH (p:Tag {id: $parent_id}), (c:Tag {id: $child_id}) WHERE NOT EXISTS { MATCH (p)-[:IS_A]->(c) } CREATE (p)-[:IS_A {label: $label, properties: $properties}]->(c)",
        { parent_id: parentId, child_id: childId, label: hierarchyLabel(label), properties: propsToJson(properties) });
    }


    _syncEnsureFlag(conn, entryId, tagId) {
      runParamsSync(conn,
        "MATCH (e:Entry {id: $entry_id}), (t:Tag {id: $tag_id}) WHERE NOT EXISTS { MATCH (e)-[:ATTR_FLAG]->(t) } CREATE (e)-[:ATTR_FLAG {properties: $properties}]->(t)",
        { entry_id: entryId, tag_id: tagId, properties: "{}" });
    }

    _syncDeleteFlag(conn, entryId, tagId) {
      runParamsSync(conn, "MATCH (e:Entry {id: $entry_id})-[r:ATTR_FLAG]->(t:Tag {id: $tag_id}) DELETE r", { entry_id: entryId, tag_id: tagId });
    }

    _syncNextInstanceOrder(entryId, subjectId) {
      const rows = (this.data && this.data.tag_compositions || []).filter(function(row) {
        return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(subjectId);
      });
      return rows.reduce(function(max, row, index) { return Math.max(max, num(row.sort_order, index)); }, -1) + 1;
    }

    _syncNextPermanentOrder(subjectId) {
      const rows = (this.data && this.data.tag_permanent_attributes || []).filter(function(row) {
        return num(row.subject_id) === num(subjectId);
      });
      return rows.reduce(function(max, row, index) { return Math.max(max, num(row.sort_order, index)); }, -1) + 1;
    }

    _syncEnsureInstanceAttribute(conn, entryId, subjectId, attributeId, relType, properties, sortOrder) {
      runParamsSync(conn,
        "MATCH (s:Tag {id: $subject_id}), (a:Tag {id: $attribute_id}) WHERE NOT EXISTS { MATCH (s)-[r:INSTANCE_ATTR]->(a) WHERE r.entry_id = $entry_id } CREATE (s)-[:INSTANCE_ATTR {entry_id: $entry_id, rel_type: $rel_type, properties: $properties, sort_order: $sort_order}]->(a)",
        { entry_id: entryId, subject_id: subjectId, attribute_id: attributeId, rel_type: normalizeRelType(relType), properties: propsToJson(properties), sort_order: sortOrder == null ? this._syncNextInstanceOrder(entryId, subjectId) : num(sortOrder) });
    }

    _syncEnsurePermanentAttribute(conn, subjectId, attributeId, relType, sortOrder) {
      runParamsSync(conn,
        "MATCH (s:Tag {id: $subject_id}), (a:Tag {id: $attribute_id}) WHERE NOT EXISTS { MATCH (s)-[:PERMANENT_ATTR]->(a) } CREATE (s)-[:PERMANENT_ATTR {rel_type: $rel_type, sort_order: $sort_order}]->(a)",
        { subject_id: subjectId, attribute_id: attributeId, rel_type: normalizeRelType(relType), sort_order: sortOrder == null ? this._syncNextPermanentOrder(subjectId) : num(sortOrder) });
    }

    // -------------------------------------------------------------------
    // Family-relation metadata and materialization helpers
    // -------------------------------------------------------------------

    _syncReadFamilyRelationEnvelope(conn) {
      const rows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
      const metaProperties = propsFromJson(rows[0] && rows[0].properties);
      return {
        metaProperties,
        state: normalizeFamilyRelationState(metaProperties[FAMILY_RELATIONS_META_KEY])
      };
    }

    _syncWriteFamilyRelationEnvelope(conn, envelope) {
      const metaProperties = Object.assign({}, envelope && envelope.metaProperties || {});
      metaProperties[FAMILY_RELATIONS_META_KEY] = normalizeFamilyRelationState(envelope && envelope.state);
      runParamsSync(conn,
        "MATCH (m:Meta {id: $id}) SET m.properties = $properties",
        { id: META_ID, properties: propsToJson(metaProperties) });
    }

    _syncFetchFamilyTags(conn) {
      const rows = queryAllSync(conn,
        "MATCH (t:Tag) RETURN t.id AS id, t.name AS name, t.label AS label, t.properties AS properties ORDER BY t.id");
      return rows.map(function(row) {
        return {
          id: uuidGraphId(row.id),
          name: str(row.name),
          label: str(row.label),
          properties: propsFromJson(row.properties)
        };
      }).filter(function(tag) { return !!tag.id; });
    }

    _syncFetchFamilyEdges(conn) {
      const rows = queryAllSync(conn,
        "MATCH (p:Tag)-[r:IS_A]->(c:Tag) RETURN p.id AS parent_id, c.id AS child_id, r.label AS label, r.properties AS properties ORDER BY p.id, c.id, r.label, r.properties");
      return rows.map(function(row) {
        return {
          parentId: uuidGraphId(row.parent_id),
          childId: uuidGraphId(row.child_id),
          relationLabel: hierarchyLabel(row.label),
          properties: propsFromJson(row.properties)
        };
      }).filter(function(edge) { return !!edge.parentId && !!edge.childId; });
    }

    _syncFamilyTagMap(conn) {
      const tags = this._syncFetchFamilyTags(conn);
      return new Map(tags.map(function(tag) { return [tag.id, tag]; }));
    }

    _syncIsSharedFamilySource(tag, relationLabel, policy) {
      if (!tag) return null;
      const label = normalizeRelType(relationLabel);
      if (!(policy.sharedTagRelationLabels || []).includes(label)) return null;
      return familySignatureForTag(tag, policy);
    }

    _syncHasSharedFamilyEndpoint(tagsById, parentId, childId, relationLabel, policy) {
      const source = tagsById.get(uuidGraphId(parentId));
      const target = tagsById.get(uuidGraphId(childId));
      return !!this._syncIsSharedFamilySource(source, relationLabel, policy) ||
        !!this._syncIsSharedFamilySource(target, relationLabel, policy);
    }

    _syncDeleteHierarchyRelation(conn, parentId, childId, relationLabel) {
      runParamsSync(conn,
        "MATCH (p:Tag {id: $parent_id})-[r:IS_A]->(c:Tag {id: $child_id}) WHERE r.label = $label DELETE r",
        { parent_id: parentId, child_id: childId, label: hierarchyLabel(relationLabel) });
    }

    _syncCreateHierarchyRelation(conn, parentId, childId, relationLabel, properties) {
      runParamsSync(conn,
        "MATCH (p:Tag {id: $parent_id}), (c:Tag {id: $child_id}) WHERE NOT EXISTS { MATCH (p)-[r:IS_A]->(c) WHERE r.label = $label } CREATE (p)-[:IS_A {label: $label, properties: $properties}]->(c)",
        {
          parent_id: parentId,
          child_id: childId,
          label: hierarchyLabel(relationLabel),
          properties: propsToJson(properties)
        });
    }

    _syncSetFamilyDefinition(conn, state, policy, parentId, childId, relationLabel, properties, tagsById) {
      const tags = tagsById || this._syncFamilyTagMap(conn);
      const normalizedLabel = normalizeRelType(relationLabel);
      const sourceTagId = uuidGraphId(parentId);
      const targetTagId = uuidGraphId(childId);
      if (!sourceTagId || !targetTagId) return false;
      const sourceFamilySignature = this._syncIsSharedFamilySource(tags.get(sourceTagId), normalizedLabel, policy);
      const targetFamilySignature = this._syncIsSharedFamilySource(tags.get(targetTagId), normalizedLabel, policy);
      if (!sourceFamilySignature && !targetFamilySignature) return false;
      const definition = {
        sourceFamilySignature: sourceFamilySignature || null,
        sourceTagId: sourceFamilySignature ? null : sourceTagId,
        relationLabel: normalizedLabel,
        targetFamilySignature: targetFamilySignature || null,
        targetTagId: targetFamilySignature ? null : targetTagId,
        properties: cloneJsonValue(properties, {}) || {}
      };
      const key = familyDefinitionKey(definition);
      const definitions = new Map((state.definitions || []).map(function(item) { return [familyDefinitionKey(item), item]; }));
      definitions.set(key, definition);
      state.definitions = Array.from(definitions.values()).sort(function(a, b) {
        return familyDefinitionKey(a).localeCompare(familyDefinitionKey(b));
      });
      // This endpoint may currently be a local edge or a materialized edge.
      // Remove it before reconciliation so a property edit cannot be masked by
      // the endpoint-only uniqueness of older database versions.
      this._syncDeleteHierarchyRelation(conn, sourceTagId, targetTagId, normalizedLabel);
      return true;
    }

    _syncRemoveFamilyDefinition(state, sourceTagId, targetTagId, relationLabel, tagsById, policy) {
      const normalizedLabel = normalizeRelType(relationLabel);
      const sourceId = uuidGraphId(sourceTagId);
      const targetId = uuidGraphId(targetTagId);
      const tags = tagsById || new Map();
      const before = state.definitions.length;
      state.definitions = state.definitions.filter((definition) => {
        if (definition.relationLabel !== normalizedLabel) return true;
        return !this._syncFamilyDefinitionMaterializes(definition, sourceId, targetId, tags, policy);
      });
      return state.definitions.length !== before;
    }

    _syncFamilyDefinitionEndpointMatches(familySignature, exactTagId, candidateTagId, tagsById, policy) {
      if (familySignature) {
        const candidate = tagsById.get(uuidGraphId(candidateTagId));
        return !!candidate && familySignatureForTag(candidate, policy) === familySignature;
      }
      return !!exactTagId && exactTagId === uuidGraphId(candidateTagId);
    }

    _syncFamilyDefinitionMaterializes(definition, sourceTagId, targetTagId, tagsById, policy) {
      return this._syncFamilyDefinitionEndpointMatches(
        definition.sourceFamilySignature, definition.sourceTagId, sourceTagId, tagsById, policy) &&
        this._syncFamilyDefinitionEndpointMatches(
          definition.targetFamilySignature, definition.targetTagId, targetTagId, tagsById, policy);
    }

    _syncIsManagedFamilyRelation(state, sourceTagId, targetTagId, relationLabel) {
      const key = familyMaterializationKey({
        sourceTagId: uuidGraphId(sourceTagId),
        targetTagId: uuidGraphId(targetTagId),
        relationLabel: normalizeRelType(relationLabel)
      });
      return (state.materializations || []).some(function(row) { return familyMaterializationKey(row) === key; });
    }

    _syncAdoptFamilyDefinitions(conn, state, policy, preserveExisting) {
      const tagsById = this._syncFamilyTagMap(conn);
      const definitions = new Map();
      // Before v3 a definition could only represent a source family. Do not
      // retain that stale canonical form alongside the newly adopted
      // two-endpoint definition.
      if (preserveExisting && state.version >= FAMILY_RELATIONS_STATE_VERSION) {
        for (const definition of state.definitions || []) {
          if ((policy.sharedTagRelationLabels || []).includes(normalizeRelType(definition.relationLabel)) &&
            (!definition.sourceFamilySignature || familySignatureMatchesPolicy(definition.sourceFamilySignature, policy)) &&
            (!definition.targetFamilySignature || familySignatureMatchesPolicy(definition.targetFamilySignature, policy))) {
            definitions.set(familyDefinitionKey(definition), definition);
          }
        }
      }
      for (const edge of this._syncFetchFamilyEdges(conn)) {
        if (!(policy.sharedTagRelationLabels || []).includes(normalizeRelType(edge.relationLabel))) continue;
        const source = tagsById.get(edge.parentId);
        const target = tagsById.get(edge.childId);
        const sourceFamilySignature = this._syncIsSharedFamilySource(source, edge.relationLabel, policy);
        const targetFamilySignature = this._syncIsSharedFamilySource(target, edge.relationLabel, policy);
        if (!sourceFamilySignature && !targetFamilySignature) continue;
        const definition = {
          sourceFamilySignature: sourceFamilySignature || null,
          sourceTagId: sourceFamilySignature ? null : edge.parentId,
          relationLabel: relationName(edge.relationLabel),
          targetFamilySignature: targetFamilySignature || null,
          targetTagId: targetFamilySignature ? null : edge.childId,
          properties: cloneJsonValue(edge.properties, {}) || {}
        };
        // Edge traversal is ordered, so imported conflicts resolve
        // deterministically to the last (source-id-sorted) visible edge.
        definitions.set(familyDefinitionKey(definition), definition);
      }
      state.definitions = Array.from(definitions.values()).sort(function(a, b) {
        return familyDefinitionKey(a).localeCompare(familyDefinitionKey(b));
      });
      return tagsById;
    }

    _syncReconcileFamilyRelations(conn, envelope, policy, tagsById) {
      const state = envelope.state;
      const tags = tagsById || this._syncFamilyTagMap(conn);
      const activeDefinitions = (state.definitions || []).filter(function(definition) {
        const sourceExists = definition.sourceFamilySignature
          ? Array.from(tags.values()).some(function(tag) { return familySignatureForTag(tag, policy) === definition.sourceFamilySignature; })
          : tags.has(definition.sourceTagId);
        const targetExists = definition.targetFamilySignature
          ? Array.from(tags.values()).some(function(tag) { return familySignatureForTag(tag, policy) === definition.targetFamilySignature; })
          : tags.has(definition.targetTagId);
        return (policy.sharedTagRelationLabels || []).includes(normalizeRelType(definition.relationLabel)) && sourceExists && targetExists;
      });
      const expected = new Map();
      for (const definition of activeDefinitions) {
        const sourceTagIds = definition.sourceFamilySignature
          ? Array.from(tags.values()).filter(function(tag) {
            return familySignatureForTag(tag, policy) === definition.sourceFamilySignature;
          }).map(function(tag) { return tag.id; })
          : [definition.sourceTagId];
        const targetTagIds = definition.targetFamilySignature
          ? Array.from(tags.values()).filter(function(tag) {
            return familySignatureForTag(tag, policy) === definition.targetFamilySignature;
          }).map(function(tag) { return tag.id; })
          : [definition.targetTagId];
        for (const sourceTagId of sourceTagIds) {
          for (const targetTagId of targetTagIds) {
            if (!sourceTagId || !targetTagId || sourceTagId === targetTagId) continue;
            const materialization = {
              sourceTagId,
              targetTagId,
              relationLabel: definition.relationLabel,
              properties: cloneJsonValue(definition.properties, {}) || {}
            };
            expected.set(familyMaterializationKey(materialization), materialization);
          }
        }
      }
      // All prior managed edges are replaced inside the enclosing transaction.
      // A local relation with a different label is never touched; a relation
      // with the same shared label is by definition managed after adoption.
      for (const materialization of state.materializations || []) {
        this._syncDeleteHierarchyRelation(conn, materialization.sourceTagId, materialization.targetTagId, materialization.relationLabel);
      }
      for (const materialization of expected.values()) {
        this._syncCreateHierarchyRelation(conn,
          materialization.sourceTagId,
          materialization.targetTagId,
          materialization.relationLabel,
          materialization.properties);
      }
      state.definitions = activeDefinitions.sort(function(a, b) {
        return familyDefinitionKey(a).localeCompare(familyDefinitionKey(b));
      });
      state.materializations = Array.from(expected.values()).map(function(item) {
        return {
          sourceTagId: item.sourceTagId,
          targetTagId: item.targetTagId,
          relationLabel: item.relationLabel
        };
      }).sort(function(a, b) { return familyMaterializationKey(a).localeCompare(familyMaterializationKey(b)); });
      state.version = FAMILY_RELATIONS_STATE_VERSION;
    }

    _syncRefreshFamilyRelations(conn, options) {
      const opts = options || {};
      const policy = this._familyRelationPolicy;
      const policySignature = familyPolicySignature(policy);
      const envelope = this._syncReadFamilyRelationEnvelope(conn);
      const shouldAdopt = !!opts.adopt || envelope.state.version !== FAMILY_RELATIONS_STATE_VERSION ||
        envelope.state.policySignature !== policySignature || !envelope.state.policySignature;
      const tagsById = shouldAdopt
        ? this._syncAdoptFamilyDefinitions(conn, envelope.state, policy, true)
        : this._syncFamilyTagMap(conn);
      envelope.state.policySignature = policySignature;
      this._syncReconcileFamilyRelations(conn, envelope, policy, tagsById);
      this._syncWriteFamilyRelationEnvelope(conn, envelope);
      return envelope;
    }

    configureFamilyRelations(rawPolicy, options) {
      const policy = normalizeFamilyRelationPolicy(rawPolicy);
      const opts = options || {};
      const previousPolicy = this._familyRelationPolicy;
      this._familyRelationPolicy = policy;
      try {
        const result = this._runDbMutationSync("configure family relations", (conn) => {
          this._syncRefreshFamilyRelations(conn, opts);
          return true;
        });
        if (!result) this._familyRelationPolicy = previousPolicy;
        return result;
      } catch (error) {
        this._familyRelationPolicy = previousPolicy;
        throw error;
      }
    }

    acceptUnusedFamilyRelationPolicy(rawPolicy) {
      const policy = normalizeFamilyRelationPolicy(rawPolicy);
      const previous = this._familyRelationPolicy;
      if (stableJson({ ...policy, sharedTagRelationLabels: [] }) !== stableJson({ ...previous, sharedTagRelationLabels: [] })) return false;
      if (policy.sharedTagRelationLabels.some(label => !previous.sharedTagRelationLabels.includes(label))) return false;
      const removed = new Set(previous.sharedTagRelationLabels.filter(label => !policy.sharedTagRelationLabels.includes(label)).map(label => label.toLowerCase()));
      if (getGlobalRelations(this.data).some(group => removed.has(str(group.name).toLowerCase()))) return false;
      // The transaction already pruned unused definitions/materializations.
      // The next family edit updates the persisted policy signature normally.
      this._familyRelationPolicy = policy;
      return true;
    }

    reconcileFamilyRelations(options) {
      return this.configureFamilyRelations(this._familyRelationPolicy, options || {});
    }

    _syncDecoratedTagById(tagId) {
      return this._decorateTag(this._findTagById(tagId));
    }

    // ---------------------------------------------------------------------
    // DB-first public mutators. These override every inherited method that
    // used to edit this.data followed by _save(). Each executes Cypher in the
    // current click, commits it, then rebuilds the read-only projection.
    // ---------------------------------------------------------------------

    _unchangedEntryId(specification) {
      if (this._closed || this._rebuilding || this._syncMutationActive || !this.enabled
        || this.fallbackMode !== "ladybugdb" || !this._lbugConn
        || this._projectionConnection !== this._lbugConn || this.data !== this._committedProjection) return null;
      require("./src/domain/services/graph/graph-history-service.js").assertGraphMutationScope(this);
      const lookup = specification.canvas_path === VAULT_FILE_SENTINEL && !specification.node_id
        ? str(specification.properties.node_file) : specification.node_id;
      const existing = this._findEntry(specification.canvas_path, lookup);
      if (!existing || str(existing.canvas_path) !== str(specification.canvas_path) || str(existing.node_id) !== specification.node_id
        || str(existing.node_type) !== (str(specification.node_type) || str(existing.node_type))) return null;
      if (specification.canvas_path !== VAULT_FILE_SENTINEL || specification.node_id) return existing.id;
      const currentProperties = propsFromJson(existing.properties);
      const avatar = normalizeEntryAvatar(existing.avatar) || entryAvatarFromProperties(currentProperties)
        || entryAvatarFromProperties(specification.properties);
      const expected = writeEntryAvatarProperties({ ...currentProperties, node_file: specification.properties.node_file }, avatar);
      return stableJson(currentProperties) === stableJson(expected) ? existing.id : null;
    }

    ensureEntryForNode(canvasPath, node) {
      if (!canvasPath || !node || node.id === null || node.id === undefined) return null;
      const nodeId = str(node.id);
      const housePath = this.housePath || (this.plugin && this.plugin.housePath);
      const targetPath = node.type === "file" ? (node.file || nodeId) : (canvasPath === VAULT_FILE_SENTINEL ? nodeId : null);
      const isHouseImage = housePath && targetPath
        && isPathInGalleryFolder(targetPath, housePath)
        && isGraphNodeImagePath(targetPath);
      const isStandaloneHouseImage = isHouseImage && canvasPath === VAULT_FILE_SENTINEL;
      let properties = {};
      if (isHouseImage) {
        properties = writeEntryAvatarProperties({}, {
          imagePath: targetPath,
          crop: { x: 0, y: 0, width: 1, height: 1 },
          shape: "circle"
        });
        if (/\.canvas$/i.test(canvasPath)) properties[CANVAS_DEFAULT_AVATAR_KEY] = str(targetPath);
        if (isStandaloneHouseImage) properties.node_file = str(targetPath);
      }
      const specification = {
        canvas_path: canvasPath,
        node_id: isStandaloneHouseImage ? "" : nodeId,
        node_type: node.type || "",
        name: "",
        properties
      };
      // An ensure call during a sidebar read must not create an empty commit,
      // reload the graph or schedule disk persistence. Only trust a projection
      // belonging to the active connection, and retain mutation scope guards.
      const unchanged = this._unchangedEntryId(specification);
      if (unchanged) return unchanged;
      return this._runDbMutationSync("ensure entry", conn => this._syncEnsureEntry(conn, specification));
    }

    ensureVaultFileEntry(vaultPath, suffix) {
      const ids = this._ensureVaultFileEntriesBatch([vaultPath], suffix);
      return ids[0] || null;
    }

    ensureVaultFileEntries(vaultPaths) {
      return this._ensureVaultFileEntriesBatch(vaultPaths, null);
    }

    _ensureVaultFileEntriesBatch(vaultPaths, suffix) {
      const paths = Array.from(new Set((vaultPaths || []).map(function(path) { return str(path).trim(); }).filter(Boolean)));
      if (!paths.length) return [];
      const housePath = this.housePath || (this.plugin && this.plugin.housePath);
      const specs = paths.map((normalized) => {
        const file = this.app && this.app.vault && this.app.vault.getAbstractFileByPath(normalized);
        const isFolder = !!(file && file.children);
        const isHouseImage = housePath && isPathInGalleryFolder(normalized, housePath) && isGraphNodeImagePath(normalized);
        const properties = isHouseImage
          ? Object.assign(writeEntryAvatarProperties({}, {
            imagePath: normalized,
            crop: { x: 0, y: 0, width: 1, height: 1 },
            shape: "circle"
          }), { node_file: normalized })
          : {};
        return { normalized, isFolder, isHouseImage, properties, specification: {
          canvas_path: VAULT_FILE_SENTINEL, node_id: isHouseImage ? "" : normalized,
          node_type: isFolder ? "folder" : (str(suffix) || "file"), name: "", properties
        } };
      });
      const unchangedIds = specs.map(spec => this._unchangedEntryId(spec.specification));
      if (unchangedIds.every(Boolean)) return unchangedIds;
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(before));
      const reusedIds = new Map();
      for (const spec of specs) {
        if (!spec.isHouseImage) continue;
        const avatarMatches = (before.entries || []).filter((entry) => {
          const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
          return avatar && str(avatar.imagePath) === spec.normalized;
        });
        if (avatarMatches.length !== 1 || entryVaultFilePath(avatarMatches[0]) === spec.normalized) continue;
        const entry = after.entries.find((candidate) => str(candidate.id) === str(avatarMatches[0].id));
        const existingAvatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties)
          || { imagePath: spec.normalized, crop: { x: 0, y: 0, width: 1, height: 1 }, shape: "circle" };
        entry.canvas_path = VAULT_FILE_SENTINEL;
        entry.node_id = "";
        entry.node_type = spec.isFolder ? "folder" : (str(suffix) || "file");
        entry.name = synchronizedEntryName(entry, this._basename(spec.normalized), spec.normalized);
        entry.avatar = existingAvatar;
        entry.properties = writeEntryAvatarProperties(Object.assign({}, entry.properties || {}, { node_file: spec.normalized }), existingAvatar);
        reusedIds.set(spec.normalized, str(entry.id));
      }
      return this._runDbMutationSync("ensure House vault entries", (conn) => {
        if (reusedIds.size) persistCompatDeltaSyncInTransaction(conn, before, after);
        return specs.map((spec, index) => unchangedIds[index] || reusedIds.get(spec.normalized) || this._syncEnsureEntry(conn, spec.specification));
      });
    }

    consolidateHouseImageEntries(vaultPaths) {
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(before));
      const result = consolidateHouseImageEntriesData(after, this.housePath || (this.plugin && this.plugin.housePath), vaultPaths);
      if (!result.canonicalized && !result.removed) return result;
      this._runDbMutationSync("consolidate House image entries", (conn) => {
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return true;
      });
      return result;
    }

    applyHouseMigrationCleanupPlan(plan) {
      if (!plan || !plan.canApply) return false;
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(before));
      applyHouseMigrationCleanupData(after, plan);
      this._runDbMutationSync("apply House migration cleanup", (conn) => {
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return true;
      });
      return true;
    }

    applyApprovedMissingHouseEntryDeletions(report, approvedEntryIds) {
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(before));
      const result = applyApprovedMissingEntryDeletionsData(after, report, approvedEntryIds);
      this._runDbMutationSync("delete approved missing House entries", (conn) => {
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return true;
      });
      return result;
    }

    applyReviewedMissingHouseEntryActions(report, actions) {
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(before));
      const result = applyReviewedMissingEntryActionsData(after, report, actions);
      this._runDbMutationSync("apply reviewed missing House entry actions", (conn) => {
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return true;
      });
      return result;
    }

    applyHouseFilesystemProjection(plan) {
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(before));
      if (!applyHouseFilesystemProjectionData(after, plan)) return false;
      this._runDbMutationSync("apply hierarchical House projection", (conn) => {
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return true;
      });
      return true;
    }
    applyHouseCliProjection(projectedData) {
      if (!projectedData || typeof projectedData !== "object" || !Array.isArray(projectedData.entries)) return false;
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(projectedData));
      this._runDbMutationSync("apply House CLI transaction", (conn) => {
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return true;
      });
      return true;
    }
    applyHouseIconRecovery(plan) {
      if (!plan || !plan.canApply) return false;
      const before = JSON.parse(JSON.stringify(this.data || defaultCompatData()));
      const after = JSON.parse(JSON.stringify(before));
      if (!applyHouseIconRecoveryData(after, plan)) return false;
      this._runDbMutationSync("repair House icons from clone", (conn) => {
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return true;
      });
      return true;
    }

    createGraphEntry(name) {
      const entryName = String(name || "").trim();
      return this._runDbMutationSync("create graph entry", (conn) => {
        const id = newGraphId();
        runParamsSync(conn,
          "CREATE (:Entry {id: $id, canvas_path: $canvas_path, node_id: $node_id, node_type: $node_type, name: $name, properties: $properties})",
          { id, canvas_path: "", node_id: id, node_type: "graph", name: entryName, properties: propsToJson(newNodeProperties()) });
        return { id, name: entryName };
      });
    }

    updateEntryById(entryId, updates) {
      if (!hasGraphId(entryId)) return false;
      const next = updates && typeof updates === "object" ? updates : {};
      return this._runDbMutationSync("update entry", (conn) => {
        const id = uuidGraphId(entryId);
        const rows = queryAllSync(conn, "MATCH (e:Entry {id: $id}) RETURN e.name AS name, e.properties AS properties, e.canvas_path AS canvas_path, e.node_id AS node_id", { id });
        if (!rows[0]) return false;
        const name = Object.prototype.hasOwnProperty.call(next, "name") ? str(next.name) : str(rows[0].name);
        const currentProperties = propsFromJson(rows[0].properties);
        const currentAvatar = entryAvatarFromProperties(currentProperties);
        const preservedSystemProperties = Object.fromEntries(Object.entries(currentProperties)
          .filter(function(pair) { return ENTRY_SYSTEM_PROPERTY_KEYS.includes(pair[0]) || pair[0] === ENTRY_NAME_OVERRIDE_KEY; }));
        let properties = Object.prototype.hasOwnProperty.call(next, "properties")
          ? preserveNodeCreatedAt(currentProperties, Object.assign({}, preservedSystemProperties, next.properties || {}))
          : currentProperties;
        delete properties.name;
        delete properties.display_name;
        if (Object.prototype.hasOwnProperty.call(next, "properties")) {
          const suppliedAvatar = entryAvatarFromProperties(properties);
          let resolvedAvatar = suppliedAvatar || currentAvatar;
          // If both the supplied and stored avatars are null, attempt to recover
          // the avatar from the canonical House image path. This handles the
          // case where an earlier buggy save stripped the avatar from the DB;
          // the custom-property save would otherwise permanently cement the loss.
          if (!resolvedAvatar) {
            const housePath = this.housePath || (this.plugin && this.plugin.housePath);
            const entryNodeId = str(rows[0].node_id);
            const entryCanvasPath = str(rows[0].canvas_path);
            const entryPath = entryCanvasPath === VAULT_FILE_SENTINEL && !entryNodeId
              ? str(properties.node_file || currentProperties.node_file)
              : entryNodeId;
            if (housePath && entryCanvasPath === VAULT_FILE_SENTINEL
                && isPathInGalleryFolder(entryPath, housePath)
                && isGraphNodeImagePath(entryPath)) {
              resolvedAvatar = { imagePath: entryPath, crop: { x: 0, y: 0, width: 1, height: 1 }, shape: "rect" };
            }
          }
          properties = writeEntryAvatarProperties(properties, resolvedAvatar);
        }
        if (Object.prototype.hasOwnProperty.call(next, "avatar")) {
          properties = writeEntryAvatarProperties(properties, normalizeEntryAvatar(next.avatar));
          delete properties[CANVAS_DEFAULT_AVATAR_KEY];
        }
        runParamsSync(conn,
          "MATCH (e:Entry {id: $id}) SET e.name = $name, e.properties = $properties",
          { id, name, properties: propsToJson(properties) });
        return true;
      });
    }

    repairMissingHouseEntryAvatars() {
      const housePath = this.housePath || (this.plugin && this.plugin.housePath);
      if (!housePath) return 0;
      const candidates = (this.data.entries || []).filter(function(entry) {
        const entryPath = entryVaultFilePath(entry, VAULT_FILE_SENTINEL);
        return entry && entry.canvas_path === VAULT_FILE_SENTINEL
          && isPathInGalleryFolder(entryPath, housePath)
          && isGraphNodeImagePath(entryPath)
          && !normalizeEntryAvatar(entry.avatar)
          && !entryAvatarFromProperties(entry.properties);
      });
      if (!candidates.length) return 0;
      return this._runDbMutationSync("repair missing House entry avatars", (conn) => {
        for (const entry of candidates) {
          const rows = queryAllSync(conn, "MATCH (e:Entry {id: $id}) RETURN e.properties AS properties", { id: uuidGraphId(entry.id) });
          if (!rows.length) continue;
          const avatar = {
            imagePath: entryVaultFilePath(entry, VAULT_FILE_SENTINEL),
            crop: { x: 0, y: 0, width: 1, height: 1 },
            shape: "circle"
          };
          runParamsSync(conn, "MATCH (e:Entry {id: $id}) SET e.properties = $properties", {
            id: uuidGraphId(entry.id),
            properties: propsToJson(writeEntryAvatarProperties(propsFromJson(rows[0].properties), avatar))
          });
        }
        return candidates.length;
      });
    }

    migrateStandaloneHouseImageNodeIds() {
      const housePath = this.housePath || (this.plugin && this.plugin.housePath);
      if (!housePath) return 0;
      const candidates = (this.data.entries || []).filter(function(entry) {
        return entry && str(entry.node_id)
          && migrateStandaloneHouseImageEntry(Object.assign({}, entry), housePath, VAULT_FILE_SENTINEL);
      });
      if (!candidates.length) return 0;
      return this._runDbMutationSync("migrate standalone House image entries", (conn) => {
        for (const entry of candidates) {
          const next = Object.assign({}, entry, { properties: propsFromJson(propsToJson(entry.properties)) });
          migrateStandaloneHouseImageEntry(next, housePath, VAULT_FILE_SENTINEL);
          runParamsSync(conn,
            "MATCH (e:Entry {id: $id}) SET e.node_id = $node_id, e.properties = $properties",
            { id: uuidGraphId(entry.id), node_id: "", properties: propsToJson(next.properties) });
        }
        return candidates.length;
      });
    }

    deleteEntryById(entryId) {
      if (!hasGraphId(entryId)) return false;
      return this._runDbMutationSync("delete entry", (conn) => {
        const id = num(entryId);
        runParamsSync(conn, "MATCH (e:Entry {id: $id})-[:HAS_FIELD]->(f:Field) DETACH DELETE f", { id });
        runParamsSync(conn, "MATCH ()-[r:INSTANCE_ATTR]->() WHERE r.entry_id = $id DELETE r", { id });
        runParamsSync(conn, "MATCH (e:Entry {id: $id}) DETACH DELETE e", { id });

        const rows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
        const meta = propsFromJson(rows[0] && rows[0].properties);
        if (meta && meta.__tagstudio_full_graph && typeof meta.__tagstudio_full_graph === "object") {
          const fg = meta.__tagstudio_full_graph;
          const strId = str(entryId);
          if (Array.isArray(fg.nodes)) {
            fg.nodes = fg.nodes.filter((n) => str(n.id) !== strId);
          }
          if (Array.isArray(fg.edges)) {
            fg.edges = fg.edges.filter((edge) => str(edge.source_id) !== strId && str(edge.target_id) !== strId);
          }
          runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", { id: META_ID, properties: propsToJson(meta) });
        }
        return true;
      });
    }

    onRename(oldPath, newPath, options = {}) {
      const oldValue = str(oldPath), newValue = str(newPath);
      if (!oldValue || !newValue || oldValue === newValue) return false;
      const preserveEntryNameIds = new Set((options && options.preserveEntryNameIds || []).map(str));
      return this._runDbMutationSync("rename entries", (conn) => {
        const oldPrefix = oldValue + "/", newPrefix = newValue + "/";
        const rows = [];
        for (const entry of this.data.entries || []) {
          const next = Object.assign({}, entry, { properties: propsFromJson(propsToJson(entry.properties)) });
          let changed = false;
          if (next.canvas_path === VAULT_FILE_SENTINEL) {
            const currentPath = entryVaultFilePath(next, VAULT_FILE_SENTINEL);
            const nextPath = renamedVaultPath(currentPath, oldValue, newValue);
            if (nextPath !== currentPath) {
              if (str(next.node_id)) {
                next.node_id = nextPath;
              } else {
                const avatar = normalizeEntryAvatar(next.avatar) || entryAvatarFromProperties(next.properties);
                next.properties.node_file = nextPath;
                if (avatar && avatar.imagePath === currentPath) {
                  next.properties = writeEntryAvatarProperties(next.properties, Object.assign({}, avatar, { imagePath: nextPath }));
                }
              }
              if (next.name && currentPath === oldValue && !preserveEntryNameIds.has(str(next.id)) && !entryHasNameOverride(next)) next.name = this._basename(newValue);
              changed = true;
            }
          } else if (next.canvas_path === oldValue) {
            next.canvas_path = newValue; changed = true;
          } else if (str(next.canvas_path).startsWith(oldPrefix)) {
            next.canvas_path = newPrefix + str(next.canvas_path).slice(oldPrefix.length); changed = true;
          }
          if (renameEntryManagedFilePaths(next, oldValue, newValue)) changed = true;
          if (changed) rows.push({ id: next.id, canvas_path: str(next.canvas_path), node_id: str(next.node_id), name: str(next.name), properties: propsToJson(next.properties) });
        }
        executeRowsSync(conn,
          "UNWIND $rows AS row MATCH (e:Entry {id: row.id}) SET e.canvas_path = row.canvas_path, e.node_id = row.node_id, e.name = row.name, e.properties = row.properties",
          rows);
        return rows.length > 0;
      });
    }

    addTagToEntry(entryId, tagName) {
      if (!hasGraphId(entryId) || !tagName) return null;
      const raw = str(tagName);
      if (raw.includes("/") || raw.includes(":")) return null;
      const name = raw.trim();
      if (!name) return null;
      const tagId = this._runDbMutationSync("tag entry", (conn) => {
        if (!(this.data.entries || []).some(function(entry) { return num(entry.id) === num(entryId); })) return null;
        const id = this._syncEnsureTag(conn, name);
        if (id === null) return null;
        this._syncEnsureTagged(conn, num(entryId), id, "", {});
        return id;
      });
      return tagId === null ? null : this._syncDecoratedTagById(tagId);
    }

    transferEntrySubgraph(sourceId, destinationId) {
      if (!hasGraphId(sourceId) || !hasGraphId(destinationId)) return false;
      return this._runDbMutationSync("transfer entry subgraph", (conn) => {
        const rows = (this.data.tag_entries || []).filter(row => String(row.entry_id) === String(sourceId));
        if (rows.length === 0) return false;
        let changed = false;
        for (const row of rows) {
          this._syncDeleteTagged(conn, num(sourceId), num(row.tag_id));
          this._syncEnsureTagged(conn, num(destinationId), num(row.tag_id), row.relationType || row.label || "()", row.properties || {});
          changed = true;
        }
        return changed;
      });
    }

    addTagToEntryById(entryId, tagId) {
      if (!hasGraphId(entryId) || !hasGraphId(tagId)) return null;
      const resolvedTagId = this._runDbMutationSync("tag entry by id", (conn) => {
        if (!(this.data.entries || []).some(function(entry) { return num(entry.id) === num(entryId); })) return null;
        const existingTag = this._findTagById(num(tagId));
        if (!existingTag) return null;
        this._syncEnsureTagged(conn, num(entryId), num(tagId), "", {});
        return num(tagId);
      });
      return resolvedTagId === null ? null : this._syncDecoratedTagById(resolvedTagId);
    }

    _syncResolveAttributeTag(conn, reference) {
      if (hasGraphId(reference)) {
        const tag = this._findTagById(num(reference));
        return tag ? tag.id : null;
      }
      return this._syncEnsureTag(conn, reference);
    }

    addInstanceAttribute(entryId, subjectTagId, attributeNameOrId, relType) {
      if (!hasGraphId(entryId) || !hasGraphId(subjectTagId)) return null;
      const attributeId = this._runDbMutationSync("add instance attribute", (conn) => {
        const subject = this._findTagById(num(subjectTagId));
        if (!subject || !(this.data.entries || []).some(function(entry) { return num(entry.id) === num(entryId); })) return null;
        const attrId = this._syncResolveAttributeTag(conn, attributeNameOrId);
        if (!hasGraphId(attrId) || num(attrId) === num(subjectTagId)) return null;
        this._syncEnsureTagged(conn, num(entryId), num(subjectTagId), "", {});
        // Composition attributes are never also materialized as flat tags.
        this._syncDeleteTagged(conn, num(entryId), num(attrId));
        const existing = (this.data.tag_compositions || []).find(function(row) {
          return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(subjectTagId) && num(row.attribute_id) === num(attrId);
        });
        if (existing) {
          if (relType != null) runParamsSync(conn,
            "MATCH (s:Tag {id: $subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: $attribute_id}) WHERE r.entry_id = $entry_id SET r.rel_type = $rel_type",
            { entry_id: num(entryId), subject_id: num(subjectTagId), attribute_id: num(attrId), rel_type: normalizeRelType(relType) });
        } else {
          this._syncEnsureInstanceAttribute(conn, num(entryId), num(subjectTagId), num(attrId), relType == null ? DEFAULT_REL_TYPE : relType, {}, null);
        }
        return num(attrId);
      });
      return attributeId === null ? null : this._syncDecoratedTagById(attributeId);
    }

    setInstanceAttributeRelType(entryId, subjectTagId, attributeTagId, relType) {
      if (!hasGraphId(entryId) || !hasGraphId(subjectTagId) || !hasGraphId(attributeTagId)) return false;
      return this._runDbMutationSync("set instance attribute relation", (conn) => {
        const exists = (this.data.tag_compositions || []).some(function(row) {
          return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(subjectTagId) && num(row.attribute_id) === num(attributeTagId);
        });
        if (!exists) return false;
        runParamsSync(conn,
          "MATCH (s:Tag {id: $subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: $attribute_id}) WHERE r.entry_id = $entry_id SET r.rel_type = $rel_type",
          { entry_id: num(entryId), subject_id: num(subjectTagId), attribute_id: num(attributeTagId), rel_type: normalizeRelType(relType) });
        return true;
      });
    }

    _syncInstanceCascadeIds(entryId, firstTagId) {
      const visited = new Set();
      const queue = [num(firstTagId)];
      while (queue.length) {
        const tagId = queue.shift();
        if (visited.has(tagId)) continue;
        visited.add(tagId);
        for (const row of this.data.tag_compositions || []) {
          if (num(row.entry_id) === num(entryId) && num(row.subject_id) === tagId) queue.push(num(row.attribute_id));
        }
        for (const row of this.data.tag_permanent_attributes || []) {
          if (num(row.subject_id) === tagId) queue.push(num(row.attribute_id));
        }
      }
      return visited;
    }

    _syncPermanentCascadeIds(firstTagId) {
      const visited = new Set();
      const queue = [num(firstTagId)];
      while (queue.length) {
        const tagId = queue.shift();
        if (visited.has(tagId)) continue;
        visited.add(tagId);
        for (const row of this.data.tag_permanent_attributes || []) {
          if (num(row.subject_id) === tagId) queue.push(num(row.attribute_id));
        }
      }
      return visited;
    }

    removeInstanceAttribute(entryId, subjectTagId, attributeTagId) {
      if (!hasGraphId(entryId) || !hasGraphId(subjectTagId) || !hasGraphId(attributeTagId)) return false;
      return this._runDbMutationSync("remove instance attribute", (conn) => {
        const exists = (this.data.tag_compositions || []).some(function(row) {
          return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(subjectTagId) && num(row.attribute_id) === num(attributeTagId);
        });
        if (!exists) return false;
        runParamsSync(conn,
          "MATCH (s:Tag {id: $subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: $attribute_id}) WHERE r.entry_id = $entry_id DELETE r",
          { entry_id: num(entryId), subject_id: num(subjectTagId), attribute_id: num(attributeTagId) });
        for (const tagId of this._syncInstanceCascadeIds(entryId, attributeTagId)) {
          runParamsSync(conn, "MATCH (s:Tag {id: $tag_id})-[r:INSTANCE_ATTR]->() WHERE r.entry_id = $entry_id DELETE r", { entry_id: num(entryId), tag_id: tagId });
          runParamsSync(conn, "MATCH (s:Tag {id: $tag_id})-[r:PERMANENT_ATTR]->() DELETE r", { tag_id: tagId });
        }
        const remaining = queryAllSync(conn,
          "MATCH ()-[r:INSTANCE_ATTR]->(a:Tag {id: $attribute_id}) WHERE r.entry_id = $entry_id RETURN count(r) AS c",
          { entry_id: num(entryId), attribute_id: num(attributeTagId) });
        if (!num(remaining[0] && remaining[0].c)) this._syncDeleteTagged(conn, num(entryId), num(attributeTagId));
        return true;
      });
    }

    addPermanentAttribute(subjectTagId, attributeNameOrId, relType) {
      if (!hasGraphId(subjectTagId)) return null;
      const attributeId = this._runDbMutationSync("add permanent attribute", (conn) => {
        if (!this._findTagById(num(subjectTagId))) return null;
        const attrId = this._syncResolveAttributeTag(conn, attributeNameOrId);
        if (!hasGraphId(attrId) || num(attrId) === num(subjectTagId)) return null;
        const existing = (this.data.tag_permanent_attributes || []).find(function(row) {
          return num(row.subject_id) === num(subjectTagId) && num(row.attribute_id) === num(attrId);
        });
        if (existing) {
          if (relType != null) runParamsSync(conn,
            "MATCH (s:Tag {id: $subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: $attribute_id}) SET r.rel_type = $rel_type",
            { subject_id: num(subjectTagId), attribute_id: num(attrId), rel_type: normalizeRelType(relType) });
        } else {
          this._syncEnsurePermanentAttribute(conn, num(subjectTagId), num(attrId), relType == null ? DEFAULT_REL_TYPE : relType, null);
        }
        return num(attrId);
      });
      return attributeId === null ? null : this._syncDecoratedTagById(attributeId);
    }

    setPermanentAttributeRelType(subjectTagId, attributeTagId, relType) {
      if (!hasGraphId(subjectTagId) || !hasGraphId(attributeTagId)) return false;
      return this._runDbMutationSync("set permanent attribute relation", (conn) => {
        const exists = (this.data.tag_permanent_attributes || []).some(function(row) {
          return num(row.subject_id) === num(subjectTagId) && num(row.attribute_id) === num(attributeTagId);
        });
        if (!exists) return false;
        runParamsSync(conn,
          "MATCH (s:Tag {id: $subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: $attribute_id}) SET r.rel_type = $rel_type",
          { subject_id: num(subjectTagId), attribute_id: num(attributeTagId), rel_type: normalizeRelType(relType) });
        return true;
      });
    }

    removePermanentAttribute(subjectTagId, attributeTagId) {
      if (!hasGraphId(subjectTagId) || !hasGraphId(attributeTagId)) return false;
      return this._runDbMutationSync("remove permanent attribute", (conn) => {
        const exists = (this.data.tag_permanent_attributes || []).some(function(row) {
          return num(row.subject_id) === num(subjectTagId) && num(row.attribute_id) === num(attributeTagId);
        });
        if (!exists) return false;
        runParamsSync(conn, "MATCH (s:Tag {id: $subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: $attribute_id}) DELETE r", { subject_id: num(subjectTagId), attribute_id: num(attributeTagId) });
        for (const tagId of this._syncPermanentCascadeIds(attributeTagId)) {
          runParamsSync(conn, "MATCH (s:Tag {id: $tag_id})-[r:PERMANENT_ATTR]->() DELETE r", { tag_id: tagId });
        }
        return true;
      });
    }

    _syncIsAttributeDescendant(entryId, ancestorId, maybeDescendantId, visited) {
      if (!hasGraphId(ancestorId) || !hasGraphId(maybeDescendantId)) return false;
      if (num(ancestorId) === num(maybeDescendantId)) return true;
      const seen = visited || new Set();
      if (seen.has(num(ancestorId))) return false;
      seen.add(num(ancestorId));
      const children = [];
      for (const row of this.data.tag_compositions || []) {
        if (num(row.entry_id) === num(entryId) && num(row.subject_id) === num(ancestorId)) children.push(num(row.attribute_id));
      }
      for (const row of this.data.tag_permanent_attributes || []) {
        if (num(row.subject_id) === num(ancestorId)) children.push(num(row.attribute_id));
      }
      for (const childId of children) {
        if (childId === num(maybeDescendantId) || this._syncIsAttributeDescendant(entryId, childId, maybeDescendantId, seen)) return true;
      }
      return false;
    }

    _syncSetInstanceOrder(conn, entryId, subjectId, rows) {
      const ordered = rows.filter(function(row) { return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(subjectId); });
      executeRowsSync(conn,
        "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: row.attribute_id}) WHERE r.entry_id = row.entry_id SET r.sort_order = row.sort_order",
        ordered.map(function(row, index) { return { entry_id: num(entryId), subject_id: num(subjectId), attribute_id: num(row.attribute_id), sort_order: index }; }));
    }

    _syncSetPermanentOrder(conn, subjectId, rows) {
      const ordered = rows.filter(function(row) { return num(row.subject_id) === num(subjectId); });
      executeRowsSync(conn,
        "UNWIND $rows AS row MATCH (s:Tag {id: row.subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: row.attribute_id}) SET r.sort_order = row.sort_order",
        ordered.map(function(row, index) { return { subject_id: num(subjectId), attribute_id: num(row.attribute_id), sort_order: index }; }));
    }

    moveInstanceAttribute(entryId, attributeId, fromSubjectId, toSubjectId, beforeAttributeId) {
      if (!hasGraphId(entryId) || !hasGraphId(attributeId) || !hasGraphId(fromSubjectId) || !hasGraphId(toSubjectId)) return false;
      return this._runDbMutationSync("move instance attribute", (conn) => {
        if (num(attributeId) === num(toSubjectId) || this._syncIsAttributeDescendant(entryId, attributeId, toSubjectId)) return false;
        const rows = (this.data.tag_compositions || []).map(function(row) { return Object.assign({}, row); });
        const index = rows.findIndex(function(row) { return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(fromSubjectId) && num(row.attribute_id) === num(attributeId); });
        if (index < 0) return false;
        if (num(fromSubjectId) !== num(toSubjectId) && rows.some(function(row) { return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(toSubjectId) && num(row.attribute_id) === num(attributeId); })) return false;
        const moved = rows.splice(index, 1)[0];
        moved.subject_id = num(toSubjectId);
        let insertAt = rows.length;
        if (beforeAttributeId != null) {
          const beforeIndex = rows.findIndex(function(row) { return num(row.entry_id) === num(entryId) && num(row.subject_id) === num(toSubjectId) && num(row.attribute_id) === num(beforeAttributeId); });
          if (beforeIndex >= 0) insertAt = beforeIndex;
        }
        if (insertAt === rows.length) {
          for (let i = rows.length - 1; i >= 0; i--) {
            if (num(rows[i].entry_id) === num(entryId) && num(rows[i].subject_id) === num(toSubjectId)) { insertAt = i + 1; break; }
          }
        }
        rows.splice(insertAt, 0, moved);
        if (num(fromSubjectId) !== num(toSubjectId)) {
          runParamsSync(conn, "MATCH (s:Tag {id: $subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: $attribute_id}) WHERE r.entry_id = $entry_id DELETE r", { entry_id: num(entryId), subject_id: num(fromSubjectId), attribute_id: num(attributeId) });
          this._syncEnsureInstanceAttribute(conn, num(entryId), num(toSubjectId), num(attributeId), moved.rel_type, moved.properties, moved.sort_order);
        }
        this._syncSetInstanceOrder(conn, entryId, fromSubjectId, rows);
        if (num(fromSubjectId) !== num(toSubjectId)) this._syncSetInstanceOrder(conn, entryId, toSubjectId, rows);
        return true;
      });
    }

    movePermanentAttribute(attributeId, fromSubjectId, toSubjectId, beforeAttributeId, entryId) {
      if (!hasGraphId(attributeId) || !hasGraphId(fromSubjectId) || !hasGraphId(toSubjectId)) return false;
      return this._runDbMutationSync("move permanent attribute", (conn) => {
        if (num(attributeId) === num(toSubjectId) || this._syncIsAttributeDescendant(entryId, attributeId, toSubjectId)) return false;
        const rows = (this.data.tag_permanent_attributes || []).map(function(row) { return Object.assign({}, row); });
        const index = rows.findIndex(function(row) { return num(row.subject_id) === num(fromSubjectId) && num(row.attribute_id) === num(attributeId); });
        if (index < 0) return false;
        if (num(fromSubjectId) !== num(toSubjectId) && rows.some(function(row) { return num(row.subject_id) === num(toSubjectId) && num(row.attribute_id) === num(attributeId); })) return false;
        const moved = rows.splice(index, 1)[0];
        moved.subject_id = num(toSubjectId);
        let insertAt = rows.length;
        if (beforeAttributeId != null) {
          const beforeIndex = rows.findIndex(function(row) { return num(row.subject_id) === num(toSubjectId) && num(row.attribute_id) === num(beforeAttributeId); });
          if (beforeIndex >= 0) insertAt = beforeIndex;
        }
        if (insertAt === rows.length) {
          for (let i = rows.length - 1; i >= 0; i--) {
            if (num(rows[i].subject_id) === num(toSubjectId)) { insertAt = i + 1; break; }
          }
        }
        rows.splice(insertAt, 0, moved);
        if (num(fromSubjectId) !== num(toSubjectId)) {
          runParamsSync(conn, "MATCH (s:Tag {id: $subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: $attribute_id}) DELETE r", { subject_id: num(fromSubjectId), attribute_id: num(attributeId) });
          this._syncEnsurePermanentAttribute(conn, num(toSubjectId), num(attributeId), moved.rel_type, moved.sort_order);
        }
        this._syncSetPermanentOrder(conn, fromSubjectId, rows);
        if (num(fromSubjectId) !== num(toSubjectId)) this._syncSetPermanentOrder(conn, toSubjectId, rows);
        return true;
      });
    }

    setTagShownInAttributes(entryId, tagId, shown) {
      if (!hasGraphId(entryId) || !hasGraphId(tagId)) return false;
      return this._runDbMutationSync("set attribute visibility", (conn) => {
        const has = (this.data.tag_entry_attribute_flags || []).some(function(row) { return num(row.entry_id) === num(entryId) && num(row.tag_id) === num(tagId); });
        if (shown && !has) this._syncEnsureFlag(conn, num(entryId), num(tagId));
        else if (!shown && has) this._syncDeleteFlag(conn, num(entryId), num(tagId));
        return !!shown;
      });
    }

    promoteAttributeToTopLevel(entryId, attributeId, fromSubjectId, scope) {
      if (!hasGraphId(entryId) || !hasGraphId(attributeId) || !hasGraphId(fromSubjectId) || num(attributeId) === num(fromSubjectId)) return false;
      return this._runDbMutationSync("promote attribute", (conn) => {
        const isPermanent = scope === "permanent";
        const sourceRows = isPermanent ? (this.data.tag_permanent_attributes || []) : (this.data.tag_compositions || []);
        const prior = sourceRows.find((row) => isPermanent
          ? num(row.subject_id) === num(fromSubjectId) && num(row.attribute_id) === num(attributeId)
          : num(row.entry_id) === num(entryId) && num(row.subject_id) === num(fromSubjectId) && num(row.attribute_id) === num(attributeId));
        if (!prior) return false;
        const relType = normalizeRelType(prior.rel_type);
        const instanceChildren = (this.data.tag_compositions || []).filter((row) =>
          num(row.entry_id) === num(entryId) && num(row.subject_id) === num(attributeId) && num(row.attribute_id) !== num(fromSubjectId));
        const permanentChildren = (this.data.tag_permanent_attributes || []).filter((row) =>
          num(row.subject_id) === num(attributeId) && num(row.attribute_id) !== num(fromSubjectId));

        if (isPermanent) {
          runParamsSync(conn, "MATCH (s:Tag {id: $subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: $attribute_id}) DELETE r", { subject_id: num(fromSubjectId), attribute_id: num(attributeId) });
        } else {
          runParamsSync(conn, "MATCH (s:Tag {id: $subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: $attribute_id}) WHERE r.entry_id = $entry_id DELETE r", { entry_id: num(entryId), subject_id: num(fromSubjectId), attribute_id: num(attributeId) });
        }

        this._syncEnsureTagged(conn, num(entryId), num(attributeId), "", {});
        this._syncDeleteTagged(conn, num(entryId), num(fromSubjectId));
        this._syncEnsureFlag(conn, num(entryId), num(attributeId));
        this._syncDeleteFlag(conn, num(entryId), num(fromSubjectId));
        this._syncEnsureInstanceAttribute(conn, num(entryId), num(attributeId), num(fromSubjectId), relType, {}, null);

        for (const child of instanceChildren) {
          if (this._syncIsAttributeDescendant(entryId, child.attribute_id, fromSubjectId)) continue;
          runParamsSync(conn,
            "MATCH (s:Tag {id: $subject_id})-[r:INSTANCE_ATTR]->(a:Tag {id: $attribute_id}) WHERE r.entry_id = $entry_id DELETE r",
            { entry_id: num(entryId), subject_id: num(attributeId), attribute_id: num(child.attribute_id) });
          this._syncEnsureInstanceAttribute(conn, num(entryId), num(fromSubjectId), num(child.attribute_id), child.rel_type, child.properties, child.sort_order);
        }
        for (const child of permanentChildren) {
          if (this._syncIsAttributeDescendant(entryId, child.attribute_id, fromSubjectId)) continue;
          runParamsSync(conn,
            "MATCH (s:Tag {id: $subject_id})-[r:PERMANENT_ATTR]->(a:Tag {id: $attribute_id}) DELETE r",
            { subject_id: num(attributeId), attribute_id: num(child.attribute_id) });
          this._syncEnsurePermanentAttribute(conn, num(fromSubjectId), num(child.attribute_id), child.rel_type, child.sort_order);
        }
        return true;
      });
    }

    _syncOptionNames(options, singularKey, pluralKey, ownName) {
      const raw = [];
      if (Object.prototype.hasOwnProperty.call(options, singularKey)) raw.push.apply(raw, str(options[singularKey]).split(","));
      if (Object.prototype.hasOwnProperty.call(options, pluralKey)) {
        const values = Array.isArray(options[pluralKey]) ? options[pluralKey] : [options[pluralKey]];
        for (const value of values) raw.push.apply(raw, str(value).split(","));
      }
      const seen = new Set(), ownLower = str(ownName).toLowerCase();
      return raw.map((value) => this._normalizeName(value)).filter((value) => {
        const lower = value.toLowerCase();
        if (!value || lower === ownLower || seen.has(lower)) return false;
        seen.add(lower);
        return true;
      });
    }


    _syncWriteTag(conn, tag) {
      runParamsSync(conn,
        "MATCH (t:Tag {id: $id}) SET t.name = $name, t.shorthand = $shorthand, t.color = $color, t.label = $label, t.properties = $properties, t.disambiguation_id = $disambiguation_id",
        tagStorageRow(tag));
    }

    _syncApplyTagRelations(conn, tagId, tagName, options, replace) {
      const hasParents = Object.prototype.hasOwnProperty.call(options, "parent_name") || Object.prototype.hasOwnProperty.call(options, "parent_names");
      if (hasParents) {
        if (replace && options.parent_mode === "replace") runParamsSync(conn, "MATCH ()-[r:IS_A]->(t:Tag {id: $id}) DELETE r", { id: tagId });
        for (const name of this._syncOptionNames(options, "parent_name", "parent_names", tagName)) {
          const parentId = this._syncEnsureTag(conn, name);
          if (hasGraphId(parentId) && num(parentId) !== num(tagId)) this._syncEnsureParent(conn, num(parentId), tagId, "is_a", {});
        }
      }
      const hasChildren = Object.prototype.hasOwnProperty.call(options, "child_name") || Object.prototype.hasOwnProperty.call(options, "child_names");
      if (hasChildren) {
        if (replace && options.child_mode === "replace") runParamsSync(conn, "MATCH (t:Tag {id: $id})-[r:IS_A]->() DELETE r", { id: tagId });
        for (const name of this._syncOptionNames(options, "child_name", "child_names", tagName)) {
          const childId = this._syncEnsureTag(conn, name);
          if (hasGraphId(childId) && num(childId) !== num(tagId)) this._syncEnsureParent(conn, tagId, num(childId), "is_a", {});
        }
      }
      const hasMeta = Object.prototype.hasOwnProperty.call(options, "meta_tag_name") || Object.prototype.hasOwnProperty.call(options, "meta_tag_names");
      if (hasMeta) {
        if (replace && options.meta_mode === "replace") runParamsSync(conn, "MATCH (t:Tag {id: $id})-[r:META_OF]->() DELETE r", { id: tagId });
        for (const name of this._syncOptionNames(options, "meta_tag_name", "meta_tag_names", tagName)) {
          const metaId = this._syncEnsureTag(conn, name);
          if (hasGraphId(metaId) && num(metaId) !== num(tagId)) this._syncEnsureMetaOf(conn, tagId, num(metaId));
        }
      }
    }

    upsertTagDefinition(tagName, options) {
      const opts = options || {};
      const tagId = this._runDbMutationSync("upsert tag definition", (conn) => {
        const name = this._normalizeName(tagName);
        if (!name) return null;
        const requestedPreset = String(opts.preset == null ? "" : opts.preset).trim();
        
        const { resolveTagSelectionIdentity } = require("./src/domain/services/tag-selection-identity.js");
        const identity = resolveTagSelectionIdentity(this.data.tags, name, opts, newGraphId);
        let id = identity.id;
        let isNew = !identity.existing;
        // Keep plain-tag creation's existing DB defaults and optional field updates.
        if (!requestedPreset && !opts.forceNewInstance && !identity.existing) {
          id = this._syncEnsureTag(conn, name);
          isNew = false;
        }

        if (!hasGraphId(id)) return null;
        
        let existing = this._findTagById(id);
        if (isNew) {
          existing = { id, name: name, shorthand: null, preset: requestedPreset || null };
          // Note: do NOT push to this.data.tags here — the data projection is
          // frozen. The DB commit + _refreshProjectionSync will update it.
          const newProps = newNodeProperties();
          if (requestedPreset) newProps.__preset = requestedPreset;
          runParamsSync(conn,
            "CREATE (:Tag {id: $id, name: $name, shorthand: $shorthand, color: $color, label: $label, properties: $properties, disambiguation_id: $disambiguation_id})",
            { id: id, name: name, shorthand: "", color: "", label: "", properties: propsToJson(newProps), disambiguation_id: "" });
          // For a brand new tag, the CREATE already wrote all fields so we
          // skip _syncWriteTag to avoid a MATCH on an uncommitted node.
          if (Object.prototype.hasOwnProperty.call(opts, "aliases")) this._syncReplaceAliases(conn, id, opts.aliases, name);
          this._syncApplyTagRelations(conn, id, name, opts, false);
          this._syncRefreshFamilyRelations(conn);
          return id;
        } else if (!existing) {
          const createdRows = queryAllSync(conn, "MATCH (t:Tag {id: $id}) RETURN t.properties AS properties", { id });
          existing = { id, name: name, shorthand: null, preset: opts.preset || null, properties: propsFromJson(createdRows[0] && createdRows[0].properties) };
        }
        
        const next = Object.assign({}, existing);
        if (Object.prototype.hasOwnProperty.call(opts, "shorthand")) next.shorthand = this._normalizeName(opts.shorthand) || null;
        if (Object.prototype.hasOwnProperty.call(opts, "preset")) next.preset = requestedPreset || null;
        this._syncWriteTag(conn, next);
        if (Object.prototype.hasOwnProperty.call(opts, "aliases")) this._syncReplaceAliases(conn, id, opts.aliases, next.name);
        this._syncApplyTagRelations(conn, id, next.name, opts, false);
        this._syncRefreshFamilyRelations(conn);
        return id;
      });
      return tagId === null ? null : this._syncDecoratedTagById(tagId);
    }

    mergeDuplicatePresetTags() {
      return this._runDbMutationSync("merge duplicate preset tags", (conn) => {
        const before = snapshotCompatData(this.data);
        const after = snapshotCompatData(this.data);
        const result = mergeDuplicatePresetTagsData(after);
        if (!result.merged) return result;
        persistCompatDeltaSyncInTransaction(conn, before, after);
        this._syncRefreshFamilyRelations(conn);
        return result;
      });
    }

    clearAllEntryNameValues() {
      const { backupEntryNameValues, clearEntryNameValues } = require("./src/domain/services/entry-name-reset.js");
      this._refreshProjectionSync();
      const backup = backupEntryNameValues(this);
      return this._runDbMutationSync("clear all Entry name values", (conn) => {
        const before = snapshotCompatData(this.data);
        const after = snapshotCompatData(this.data);
        clearEntryNameValues(after);
        persistCompatDeltaSyncInTransaction(conn, before, after);
        return backup;
      });
    }

    deleteGlobalRelation(name) {
      return this._runDbMutationSync("delete matching relations", (conn) => {
        const before = snapshotCompatData(this.data);
        const after = snapshotCompatData(this.data);
        const { deleteGlobalRelationsData } = require("./src/domain/services/global-relation-rename-service.js");
        const result = deleteGlobalRelationsData(after, name);
        if (result.ok) persistCompatDeltaSyncInTransaction(conn, before, after);
        return result;
      });
    }

    renameGlobalRelation(oldName, name) {
      return this._runDbMutationSync("rename matching relations", (conn) => {
        const before = snapshotCompatData(this.data);
        const after = snapshotCompatData(this.data);
        const { renameGlobalRelationsData } = require("./src/domain/services/global-relation-rename-service.js");
        const result = renameGlobalRelationsData(after, oldName, name);
        if (result.ok) persistCompatDeltaSyncInTransaction(conn, before, after);
        return result;
      });
    }

    renameNamedNode(reference, name, updates = {}) {
      return this._runDbMutationSync("rename matching nodes", (conn) => {
        const before = snapshotCompatData(this.data);
        const after = snapshotCompatData(this.data);
        const { renameNamedNodesData } = require("./src/domain/services/named-node-rename-service.js");
        const result = renameNamedNodesData(after, reference, name, updates);
        if (result.ok) persistCompatDeltaSyncInTransaction(conn, before, after);
        return result;
      });
    }

    updateTagDefinitionById(tagId, options) {
      if (!hasGraphId(tagId)) return null;
      const opts = options || {};
      const updatedId = this._runDbMutationSync("update tag definition", (conn) => {
        const existing = this._findTagById(num(tagId));
        if (!existing) return null;
        const next = Object.assign({}, existing);
        if (Object.prototype.hasOwnProperty.call(opts, "name")) {
          const name = this._normalizeName(opts.name);
          if (!name) return null;
          const duplicate = (this.data.tags || []).find(function(tag) { return num(tag.id) !== num(tagId) && str(tag.name).toLowerCase() === name.toLowerCase(); });
          if (duplicate) return null;
          next.name = name;
        }
        if (Object.prototype.hasOwnProperty.call(opts, "shorthand")) next.shorthand = this._normalizeName(opts.shorthand) || null;
        if (Object.prototype.hasOwnProperty.call(opts, "color")) next.color = opts.color || null;
        if (Object.prototype.hasOwnProperty.call(opts, "label")) next.label = opts.label || null;
        if (Object.prototype.hasOwnProperty.call(opts, "properties")) next.properties = preserveNodeCreatedAt(existing.properties, opts.properties);
        if (Object.prototype.hasOwnProperty.call(opts, "preset")) {
          next.preset = str(opts.preset).trim() || null;
          delete next.__preset;
          next.properties = Object.assign({}, next.properties || {});
          delete next.properties.__preset;
        }
        this._syncWriteTag(conn, next);
        if (Object.prototype.hasOwnProperty.call(opts, "aliases")) this._syncReplaceAliases(conn, num(tagId), opts.aliases, next.name);
        this._syncApplyTagRelations(conn, num(tagId), next.name, opts, true);
        this._syncRefreshFamilyRelations(conn);
        return num(tagId);
      });
      return updatedId === null ? null : this._syncDecoratedTagById(updatedId);
    }

    deleteTagDefinitionById(tagId) {
      if (!hasGraphId(tagId)) return null;
      const deleted = this._runDbMutationSync("delete tag", (conn) => {
        const tag = this._findTagById(num(tagId));
        if (!tag) return null;
        const deletedId = uuidGraphId(tagId);
        runParamsSync(conn, "MATCH (t:Tag) WHERE t.disambiguation_id = $id SET t.disambiguation_id = ''", { id: deletedId });
        runParamsSync(conn, "MATCH (t:Tag {id: $id}) DETACH DELETE t", { id: deletedId });
        const metaRows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
        const metadata = propsFromJson(metaRows[0] && metaRows[0].properties);
        const graph = metadata.__tagstudio_full_graph;
        if (graph) {
          const isDeleted = value => uuidGraphId(String(value || "").replace(/^tag:/, "")) === deletedId;
          graph.nodes = (graph.nodes || []).filter(row => !isDeleted(row.id));
          graph.edges = (graph.edges || []).filter(row => !isDeleted(row.source_id) && !isDeleted(row.target_id));
          runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", { id: META_ID, properties: propsToJson(metadata) });
        }
        const envelope = this._syncReadFamilyRelationEnvelope(conn);
        envelope.state.definitions = envelope.state.definitions.filter(function(definition) {
          // Exact endpoints cannot survive their tag's deletion. A family
          // endpoint intentionally remains: its other current/future members
          // still define the same relation.
          return definition.sourceTagId !== deletedId && definition.targetTagId !== deletedId;
        });
        this._syncReconcileFamilyRelations(conn, envelope, this._familyRelationPolicy);
        this._syncWriteFamilyRelationEnvelope(conn, envelope);
        return { id: num(tagId), name: tag.name };
      });
      return deleted;
    }

    removeTagFromEntry(entryId, tagId) {
      if (!hasGraphId(entryId) || !hasGraphId(tagId)) return false;
      return this._runDbMutationSync("remove tag from entry", (conn) => {
        this._syncDeleteTagged(conn, num(entryId), num(tagId));
        runParamsSync(conn,
          "MATCH (s:Tag)-[r:INSTANCE_ATTR]->(a:Tag) WHERE r.entry_id = $entry_id AND (s.id = $tag_id OR a.id = $tag_id) DELETE r",
          { entry_id: num(entryId), tag_id: num(tagId) });
        this._syncDeleteFlag(conn, num(entryId), num(tagId));
        return true;
      });
    }

    upsertField(entryId, fieldKey, value, fieldType) {
      if (!hasGraphId(entryId) || !fieldKey) return false;
      const key = str(fieldKey).trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
      if (!key) return false;
      return this._runDbMutationSync("upsert field", (conn) => {
        if (!(this.data.entries || []).some(function(entry) { return num(entry.id) === num(entryId); })) return false;
        const type = str(fieldType, "TEXT_LINE");
        const stored = type === "BOOLEAN" ? (value === true || str(value).toLowerCase() === "true" ? "true" : "false") : str(value);
        const id = num(entryId) + ":" + key;
        runParamsSync(conn, "MATCH (f:Field {id: $id}) DETACH DELETE f", { id });
        runParamsSync(conn,
          "MATCH (e:Entry {id: $entry_id}) CREATE (f:Field {id: $id, entry_id: $entry_id, key: $key, name: $name, type: $type, value: $value}) CREATE (e)-[:HAS_FIELD]->(f)",
          { id, entry_id: num(entryId), key, name: str(fieldKey).trim(), type, value: stored });
        return true;
      });
    }

    updateTagLabel(tagId, label) {
      if (!hasGraphId(tagId)) return false;
      return this._runDbMutationSync("update tag label", (conn) => {
        if (!this._findTagById(num(tagId))) return false;
        runParamsSync(conn, "MATCH (t:Tag {id: $id}) SET t.label = $label", { id: num(tagId), label: str(label) });
        this._syncRefreshFamilyRelations(conn);
        return true;
      });
    }

    getFullGraphState() {
      return this.data && this.data.full_graph ? this.data.full_graph : defaultCompatData().full_graph;
    }

    moveGraphPathRelationships(options) {
      const opts = options || {};
      const sourceId = uuidGraphId(opts.sourceId), destinationId = uuidGraphId(opts.destinationId);
      const relationshipType = normalizeRelType(opts.relationshipType);
      if (!sourceId || (opts.destinationId != null && (!destinationId || !str(opts.relationshipType).trim())) || !opts.fullGraphState) return false;
      const next = normalizeCompatData(Object.assign({}, this.data || defaultCompatData(), { full_graph: opts.fullGraphState })).full_graph;
      return this._runDbMutationSync("move graph path", (conn) => {
        const sourceIsTag = !!this._findTagById(sourceId);
        const destinationIsTag = !!this._findTagById(destinationId);
        const destinationIsEntry = (this.data.entries || []).some(function(entry) { return uuidGraphId(entry.id) === destinationId; });
        if (sourceIsTag) {
          const oldParents = (this.data.tag_parents || []).filter(function(row) { return uuidGraphId(row.child_id) === sourceId; });
          const tagsById = this._syncFamilyTagMap(conn);
          const envelope = this._syncReadFamilyRelationEnvelope(conn);
          for (const row of oldParents) {
            const label = normalizeRelType(hierarchyLabel(row.relationType != null ? row.relationType : row.label));
            if (this._syncHasSharedFamilyEndpoint(tagsById, row.parent_id, sourceId, label, this._familyRelationPolicy) ||
                this._syncIsManagedFamilyRelation(envelope.state, row.parent_id, sourceId, label)) {
              this._syncRemoveFamilyDefinition(envelope.state, row.parent_id, sourceId, label, tagsById, this._familyRelationPolicy);
            }
            this._syncDeleteHierarchyRelation(conn, uuidGraphId(row.parent_id), sourceId, label);
          }
          runParamsSync(conn, "MATCH (e:Entry)-[r:TAGGED]->(t:Tag {id: $source_id}) DELETE r", { source_id: sourceId });
          runParamsSync(conn, "MATCH (t:Tag {id: $source_id})-[r:TAGGED]->(e:Entry) DELETE r", { source_id: sourceId });
          if (destinationIsTag) this._syncCreateHierarchyRelation(conn, destinationId, sourceId, hierarchyLabel(relationshipType), {});
          else if (destinationIsEntry) this._syncEnsureTagged(conn, destinationId, sourceId, relationshipType, {});
          envelope.state.policySignature = familyPolicySignature(this._familyRelationPolicy);
          this._syncReconcileFamilyRelations(conn, envelope, this._familyRelationPolicy, tagsById);
          this._syncWriteFamilyRelationEnvelope(conn, envelope);
        }
        const rows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
        const meta = propsFromJson(rows[0] && rows[0].properties);
        meta.__tagstudio_full_graph = next;
        runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", { id: META_ID, properties: propsToJson(meta) });
        return true;
      });
    }

    insertTagBetweenEdge(options) {
      const { prepareEdgeInsertion } = require("./src/domain/services/graph/graph-edge-insertion.js");
      const baseline = this._committedProjection || this.data;
      const preview = prepareEdgeInsertion(baseline, options);
      if (!preview.ok) return preview;
      try {
        return this._runDbMutationSync("insert tag between nodes", (conn) => {
          const before = this.data;
          const result = before === baseline ? preview : prepareEdgeInsertion(before, options);
          if (!result.ok) throw Object.assign(new Error(result.message), { insertionFailure: result });
          persistCompatDeltaSyncInTransaction(conn, before, result.data);
          this._syncRefreshFamilyRelations(conn);
          const { data, ...outcome } = result;
          return outcome;
        });
      } catch (error) {
        if (error.insertionFailure) return error.insertionFailure;
        throw error;
      }
    }

    applyGraphClipboardPatch(patch, reverse = false, options = {}) {
      return this.applyGraphHistoryPatch(patch, reverse, options);
    }

    applyGraphHistoryPatch(patch, reverse = false, options = {}) {
      const previousPolicy = this._familyRelationPolicy;
      if (options.familyPolicy) this._familyRelationPolicy = normalizeFamilyRelationPolicy(options.familyPolicy);
      try {
        return this._runDbMutationSync("graph clipboard edit", (conn) => {
          const { applyScopedPatch, applyScopedPatchSequence } = require("./src/domain/services/graph/graph-clipboard-patch.js");
          const { validateClipboardPatch } = require("./src/domain/services/graph/graph-clipboard-data.js");
          const before = this.data;
          const after = options.historySteps ? applyScopedPatchSequence(before, options.historySteps, reverse) : applyScopedPatch(before, patch, reverse);
          validateClipboardPatch(before, after);
          persistCompatDeltaSyncInTransaction(conn, before, after, options.historySteps ? null : patch, reverse);
          const family = after._metaProperties?.__tagstudio_family_relations;
          if (options.familyPolicy && (this._familyRelationPolicy.sharedTagRelationLabels.length || family?.definitions?.length || family?.materializations?.length)) this._syncRefreshFamilyRelations(conn);
          return true;
        }, { skipUnusedRelationNotification: true, historySteps: options.historySteps });
      } catch (error) {
        this._familyRelationPolicy = previousPolicy;
        throw error;
      }
    }

    setFullGraphState(state) {
      const next = normalizeCompatData(Object.assign({}, this.data || defaultCompatData(), { full_graph: state })).full_graph;
      return this._runDbMutationSync("update full graph", (conn) => {
        const rows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
        const meta = propsFromJson(rows[0] && rows[0].properties);
        meta.__tagstudio_full_graph = next;
        runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", { id: META_ID, properties: propsToJson(meta) });
        return true;
      });
    }

    updateTagProperties(tagId, properties) {
      if (!hasGraphId(tagId)) return false;
      return this._runDbMutationSync("update tag properties", (conn) => {
        if (!this._findTagById(num(tagId))) return false;
        runParamsSync(conn, "MATCH (t:Tag {id: $id}) SET t.properties = $properties", { id: num(tagId), properties: propsToJson(preserveNodeCreatedAt(this._findTagById(num(tagId)).properties, properties)) });
        this._syncRefreshFamilyRelations(conn);
        return true;
      });
    }

    updateLabelPropertyTemplates(templates, order) {
      const nextTemplates = templates && typeof templates === "object" && !Array.isArray(templates) ? templates : {};
      return this._runDbMutationSync("update label property templates", (conn) => {
        const rows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
        const meta = propsFromJson(rows[0] && rows[0].properties);
        if (Object.keys(nextTemplates).length) meta[LABEL_PROPERTY_TEMPLATES_KEY] = nextTemplates;
        else delete meta[LABEL_PROPERTY_TEMPLATES_KEY];
        if (order && Object.keys(order).length) meta.__tagstudio_label_property_template_order = order;
        else delete meta.__tagstudio_label_property_template_order;
        runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", {
          id: META_ID,
          properties: propsToJson(meta)
        });
        return true;
      });
    }

    updateEntryProperties(entryId, properties) {
      if (!hasGraphId(entryId)) return false;
      return this._runDbMutationSync("update entry properties", (conn) => {
        if (!(this.data.entries || []).some(function(entry) { return num(entry.id) === num(entryId); })) return false;
        const rows = queryAllSync(conn, "MATCH (e:Entry {id: $id}) RETURN e.properties AS properties", { id: num(entryId) });
        if (!rows.length) return false;
        const current = propsFromJson(rows[0].properties);
        const avatar = takeEntryAvatar(current);
        let next = preserveNodeCreatedAt(current, propsFromJson(properties));
        const hasStoredCrop = [ENTRY_AVATAR_CROP_X_KEY, ENTRY_AVATAR_CROP_Y_KEY, ENTRY_AVATAR_CROP_WIDTH_KEY, ENTRY_AVATAR_CROP_HEIGHT_KEY, ENTRY_AVATAR_SHAPE_KEY]
          .some(function(key) { return Object.prototype.hasOwnProperty.call(next, key); });
        const suppliedAvatar = takeEntryAvatar(next);
        const nextAvatar = suppliedAvatar && (!avatar || suppliedAvatar.imagePath !== avatar.imagePath || hasStoredCrop)
          ? suppliedAvatar
          : avatar;
        next = writeEntryAvatarProperties(next, nextAvatar);
        runParamsSync(conn, "MATCH (e:Entry {id: $id}) SET e.properties = $properties", { id: num(entryId), properties: propsToJson(next) });
        return true;
      });
    }

    updateEntryAvatar(entryId, avatar) {
      if (!hasGraphId(entryId)) return false;
      return this._runDbMutationSync("update entry avatar", (conn) => {
        const rows = queryAllSync(conn, "MATCH (e:Entry {id: $id}) RETURN e.properties AS properties", { id: num(entryId) });
        if (!rows.length) return false;
        const properties = writeEntryAvatarProperties(propsFromJson(rows[0].properties), avatar);
        delete properties[CANVAS_DEFAULT_AVATAR_KEY];
        runParamsSync(conn, "MATCH (e:Entry {id: $id}) SET e.properties = $properties", { id: num(entryId), properties: propsToJson(properties) });
        return true;
      });
    }

    updateEntryTagRecord(entryId, tagId, updates) {
      const opts = updates || {};
      return this._runDbMutationSync("update entry tag edge", (conn) => {
        const rec = (this.data.tag_entries || []).find(function(row) { return str(row.entry_id) === String(entryId) && (str(row.tag_id) === String(tagId) || num(row.tag_id) === num(tagId)); });
        if (!rec) return false;
        const direction = opts.direction === "incoming" ? "incoming" : (opts.direction === "outgoing" ? "outgoing" : rec.direction);
        const label = tagEntryLabel(Object.prototype.hasOwnProperty.call(opts, "relationType") ? opts.relationType : (Object.prototype.hasOwnProperty.call(opts, "label") ? opts.label : rec.relationType));
        let nextProps = Object.assign({}, rec.properties);
        if (Object.prototype.hasOwnProperty.call(opts, "properties")) nextProps = Object.assign({}, opts.properties);
        delete nextProps.__direction;
        this._syncDeleteTagged(conn, uuidGraphId(entryId), uuidGraphId(tagId));
        const edgeQuery = direction === "incoming"
          ? "MATCH (t:Tag {id: $tag_id}), (e:Entry {id: $entry_id}) CREATE (t)-[:TAGGED {label: $label, properties: $properties}]->(e)"
          : "MATCH (e:Entry {id: $entry_id}), (t:Tag {id: $tag_id}) CREATE (e)-[:TAGGED {label: $label, properties: $properties}]->(t)";
        runParamsSync(conn, edgeQuery, { entry_id: uuidGraphId(entryId), tag_id: uuidGraphId(tagId), label, properties: propsToJson(nextProps) });
        return true;
      });
    }

    updateTagParentRecord(parentId, childId, updates) {
      const opts = updates || {};
      return this._runDbMutationSync("update hierarchy edge", (conn) => {
        const rec = (this.data.tag_parents || []).find(function(row) { return num(row.parent_id) === num(parentId) && num(row.child_id) === num(childId); });
        if (!rec) return false;
        const oldLabel = normalizeRelType(hierarchyLabel(rec.relationType));
        const label = Object.prototype.hasOwnProperty.call(opts, "relationType")
          ? normalizeRelType(hierarchyLabel(opts.relationType)) : (Object.prototype.hasOwnProperty.call(opts, "label") ? normalizeRelType(hierarchyLabel(opts.label)) : oldLabel);
        const nextProperties = Object.prototype.hasOwnProperty.call(opts, "properties")
          ? cloneJsonValue(opts.properties, {}) || {} : cloneJsonValue(rec.properties, {}) || {};
        const envelope = this._syncReadFamilyRelationEnvelope(conn);
        const tagsById = this._syncFamilyTagMap(conn);
        const wasShared = this._syncHasSharedFamilyEndpoint(tagsById, parentId, childId, oldLabel, this._familyRelationPolicy) ||
          this._syncIsManagedFamilyRelation(envelope.state, parentId, childId, oldLabel);
        const willShare = this._syncHasSharedFamilyEndpoint(tagsById, parentId, childId, label, this._familyRelationPolicy);
        if (wasShared || willShare) {
          if (wasShared) this._syncRemoveFamilyDefinition(envelope.state, parentId, childId, oldLabel, tagsById, this._familyRelationPolicy);
          this._syncDeleteHierarchyRelation(conn, uuidGraphId(parentId), uuidGraphId(childId), oldLabel);
          if (willShare) this._syncSetFamilyDefinition(conn, envelope.state, this._familyRelationPolicy, parentId, childId, label, nextProperties, tagsById);
          else this._syncCreateHierarchyRelation(conn, uuidGraphId(parentId), uuidGraphId(childId), label, nextProperties);
          envelope.state.policySignature = familyPolicySignature(this._familyRelationPolicy);
          this._syncReconcileFamilyRelations(conn, envelope, this._familyRelationPolicy, tagsById);
          this._syncWriteFamilyRelationEnvelope(conn, envelope);
          return true;
        }
        runParamsSync(conn,
          "MATCH (p:Tag {id: $parent_id})-[r:IS_A]->(c:Tag {id: $child_id}) SET r.label = $label, r.properties = $properties",
          { parent_id: num(parentId), child_id: num(childId), label: hierarchyLabel(label), properties: propsToJson(nextProperties) });
        return true;
      });
    }

    addTagParent(parentId, childId, options) {
      if (!hasGraphId(parentId) || !hasGraphId(childId) || num(parentId) === num(childId)) return false;
      const opts = options || {};
      return this._runDbMutationSync("add hierarchy edge", (conn) => {
        const parentTag = this._findTagById(num(parentId));
        const childTag = this._findTagById(num(childId));
        console.log("[TagStudio] addTagParent check:", { parentId, childId, parentTag: parentTag && parentTag.name, childTag: childTag && childTag.name, totalTags: this.data.tags.length });
        if (!parentTag || !childTag) return false;
        const label = normalizeRelType(Object.prototype.hasOwnProperty.call(opts, "relationType") ? opts.relationType : (Object.prototype.hasOwnProperty.call(opts, "label") ? opts.label : "()"));
        const tagsById = this._syncFamilyTagMap(conn);
        // Graph drag/drop supplies exactEndpoints so a relation is created
        // only between the UUIDs the user selected, rather than being
        // materialized across same-label, same-name family members.
        if (!opts.exactEndpoints && this._syncHasSharedFamilyEndpoint(tagsById, parentId, childId, label, this._familyRelationPolicy)) {
          const envelope = this._syncReadFamilyRelationEnvelope(conn);
          if (!this._syncSetFamilyDefinition(conn, envelope.state, this._familyRelationPolicy, parentId, childId, label, opts.properties || {}, tagsById)) return false;
          envelope.state.policySignature = familyPolicySignature(this._familyRelationPolicy);
          this._syncReconcileFamilyRelations(conn, envelope, this._familyRelationPolicy, tagsById);
          this._syncWriteFamilyRelationEnvelope(conn, envelope);
          return true;
        }
        if ((this.data.tag_parents || []).some(function(row) { return num(row.parent_id) === num(parentId) && num(row.child_id) === num(childId); })) return false;
        this._syncEnsureParent(conn, num(parentId), num(childId), hierarchyLabel(label), opts.properties || {});
        return true;
      });
    }

    removeTagParent(parentId, childId) {
      if (!hasGraphId(parentId) || !hasGraphId(childId)) return false;
      return this._runDbMutationSync("remove hierarchy edge", (conn) => {
        const rec = (this.data.tag_parents || []).find(function(row) { return num(row.parent_id) === num(parentId) && num(row.child_id) === num(childId); });
        if (!rec) return false;
        const label = normalizeRelType(hierarchyLabel(rec.relationType));
        const envelope = this._syncReadFamilyRelationEnvelope(conn);
        const tagsById = this._syncFamilyTagMap(conn);
        const shared = this._syncHasSharedFamilyEndpoint(tagsById, parentId, childId, label, this._familyRelationPolicy) ||
          this._syncIsManagedFamilyRelation(envelope.state, parentId, childId, label);
        if (shared) {
          this._syncRemoveFamilyDefinition(envelope.state, parentId, childId, label, tagsById, this._familyRelationPolicy);
          this._syncDeleteHierarchyRelation(conn, uuidGraphId(parentId), uuidGraphId(childId), label);
          envelope.state.policySignature = familyPolicySignature(this._familyRelationPolicy);
          this._syncReconcileFamilyRelations(conn, envelope, this._familyRelationPolicy, tagsById);
          this._syncWriteFamilyRelationEnvelope(conn, envelope);
          return true;
        }
        runParamsSync(conn, "MATCH (p:Tag {id: $parent_id})-[r:IS_A]->(c:Tag {id: $child_id}) DELETE r", { parent_id: num(parentId), child_id: num(childId) });
        return true;
      });
    }

    swapEntryTagDirection(entryId, tagId) {
      const rec = (this.data.tag_entries || []).find(function(row) { return str(row.entry_id) === String(entryId) && (str(row.tag_id) === String(tagId) || num(row.tag_id) === num(tagId)); });
      if (!rec) return false;
      return this.updateEntryTagRecord(entryId, tagId, { direction: rec.direction === "incoming" ? "outgoing" : "incoming" });
    }

    swapTagParent(parentId, childId) {
      return this._runDbMutationSync("swap hierarchy edge", (conn) => {
        if (!hasGraphId(parentId) || !hasGraphId(childId)) return false;
        const rec = (this.data.tag_parents || []).find(function(row) { return num(row.parent_id) === num(parentId) && num(row.child_id) === num(childId); });
        if (!rec || (this.data.tag_parents || []).some(function(row) { return num(row.parent_id) === num(childId) && num(row.child_id) === num(parentId); })) return false;
        const label = normalizeRelType(hierarchyLabel(rec.relationType));
        const envelope = this._syncReadFamilyRelationEnvelope(conn);
        const tagsById = this._syncFamilyTagMap(conn);
        const shared = this._syncHasSharedFamilyEndpoint(tagsById, parentId, childId, label, this._familyRelationPolicy) ||
          this._syncIsManagedFamilyRelation(envelope.state, parentId, childId, label);
        if (shared) {
          this._syncRemoveFamilyDefinition(envelope.state, parentId, childId, label, tagsById, this._familyRelationPolicy);
          this._syncDeleteHierarchyRelation(conn, uuidGraphId(parentId), uuidGraphId(childId), label);
          const nextShared = this._syncSetFamilyDefinition(conn, envelope.state, this._familyRelationPolicy,
            childId, parentId, label, rec.properties || {}, tagsById);
          if (nextShared) {
            envelope.state.policySignature = familyPolicySignature(this._familyRelationPolicy);
            this._syncReconcileFamilyRelations(conn, envelope, this._familyRelationPolicy, tagsById);
            this._syncWriteFamilyRelationEnvelope(conn, envelope);
            return true;
          }
          this._syncCreateHierarchyRelation(conn, uuidGraphId(childId), uuidGraphId(parentId), label, rec.properties || {});
          envelope.state.policySignature = familyPolicySignature(this._familyRelationPolicy);
          this._syncReconcileFamilyRelations(conn, envelope, this._familyRelationPolicy, tagsById);
          this._syncWriteFamilyRelationEnvelope(conn, envelope);
          return true;
        }
        runParamsSync(conn, "MATCH (p:Tag {id: $parent_id})-[r:IS_A]->(c:Tag {id: $child_id}) DELETE r", { parent_id: num(parentId), child_id: num(childId) });
        this._syncEnsureParent(conn, num(childId), num(parentId), rec.relationType || "()", rec.properties || {});
        return true;
      });
    }

    clearEntryTagsAndInstanceCompositions(entryId) {
      if (!hasGraphId(entryId)) return false;
      return this._runDbMutationSync("clear entry tag state", (conn) => {
        if (!(this.data.entries || []).some(function(entry) { return num(entry.id) === num(entryId); })) return false;
        runParamsSync(conn, "MATCH (e:Entry {id: $entry_id})-[r:TAGGED]->(:Tag) DELETE r", { entry_id: uuidGraphId(entryId) });
        runParamsSync(conn, "MATCH (:Tag)-[r:TAGGED]->(e:Entry {id: $entry_id}) DELETE r", { entry_id: uuidGraphId(entryId) });
        runParamsSync(conn, "MATCH ()-[r:INSTANCE_ATTR]->() WHERE r.entry_id = $entry_id DELETE r", { entry_id: num(entryId) });
        runParamsSync(conn, "MATCH (e:Entry {id: $entry_id})-[r:ATTR_FLAG]->() DELETE r", { entry_id: num(entryId) });
        return true;
      });
    }

    async _flushLadybug() {
      if (!(this.fallbackMode === "ladybugdb" && this.enabled && this.data)) return;
      do {
        this._deferredCheckpoint?.flush();
        if (this._needsFsSync && !this._fsSyncQueued) this._queueIdbfsSync(false);
        await this._fsSyncChain;
        if (this._fsSyncError) throw this._fsSyncError;
      } while (this._deferredCheckpoint?.dirty || this._needsFsSync || this._fsSyncQueued);
    }

    /**
     * Export the committed embedded graph as a Tag Studio compatibility
     * snapshot.  This deliberately bypasses the inherited JSON adapter:
     * `this.data` is a renderer cache, while the active Ladybug connection is
     * the authoritative source for a backup.
     */
    async exportBackup() {
      if (!this.enabled || this.fallbackMode !== "ladybugdb" || !this._lbugConn) {
        throw new Error("LadybugDB is not ready.");
      }
      if (!this.pluginDir) throw new Error("Missing plugin directory for LadybugDB backup.");
      if (this._rebuilding) throw new Error("LadybugDB is busy importing or exporting a graph");

      this._rebuilding = true;
      let temporaryPath = null;
      try {
        // Wait for every pending synchronous mutation to reach IndexedDB,
        // then checkpoint before taking a fresh, database-derived snapshot.
        await this._flushLadybug();
        await checkpointAndSync(this);
        const snapshot = await loadCompatData(this._lbugConn);
        const serialized = JSON.stringify(snapshot, null, 2) + "\n";
        const verified = normalizeCompatData(JSON.parse(serialized));
        if (stableJson(verified) !== stableJson(snapshot)) {
          throw new Error("LadybugDB backup verification failed");
        }

        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        const backupPath = path.join(this.pluginDir, "tagstudio_compat.backup_" + timestamp + ".json");
        temporaryPath = backupPath + "." + crypto.randomUUID() + ".tmp";
        fs.writeFileSync(temporaryPath, serialized, "utf8");
        fs.renameSync(temporaryPath, backupPath);
        temporaryPath = null;

        // Keep the rendering projection aligned with the exact committed
        // snapshot that was exported, rather than retaining a stale cache.
        this.data = freezeCompatProjection(snapshot);
        return path.basename(backupPath);
      } finally {
        if (temporaryPath) {
          try { fs.unlinkSync(temporaryPath); } catch (error) {}
        }
        this._rebuilding = false;
      }
    }

    async close() {
      const previouslyClosed = this._closed;
      this._closed = true;
      try {
        if (this.fallbackMode === "ladybugdb") await this._flushLadybug();
      } catch (error) {
        this._closed = previouslyClosed;
        throw error;
      }
      try { await closeLadybug(this); } finally { unmountPersistentFs(this); }
    }

    async searchEntriesLive(canvasPath, query) {
      if (this._rebuilding || this.fallbackMode !== "ladybugdb" || !this.enabled || !this._lbugConn) return null;
      const trimmed = (query || "").trim();
      if (!trimmed) return [];
      try {
        const connection = this._lbugConn;
        const hits = await _lbugSearch(connection, canvasPath || null, trimmed);
        if (this._lbugConn !== connection || this._closed) return null;
        if (/^cypher:/i.test(trimmed)) {
          this._committedProjection = null;
          this._projectionConnection = null;
        }
        const entriesById = new Map((this.data && this.data.entries || []).map(function(entry) { return [String(entry.id), entry]; }));
        return hits.map(function(hit) {
          if (hit.canvas_path !== VAULT_FILE_SENTINEL || hit.node_id) return hit;
          const entry = entriesById.get(String(hit.entry_id));
          const nodeId = entryVaultFilePath(entry, VAULT_FILE_SENTINEL);
          return nodeId ? Object.assign({}, hit, { node_id: nodeId }) : hit;
        }).filter(function(hit) { return !!hit.node_id && !!hit.canvas_path; });
      } catch (err) {
        console.error("[TagStudio] LadybugDB search error:", err);
        if (/^cypher:/i.test(trimmed)) throw err;
        return null;
      }
    }

    async collectDescendantIds(tagId) {
      const id = num(tagId);
      if (this._rebuilding || !hasGraphId(tagId) || !this._lbugConn) return new Set();
      try {
        const rows = await queryAll(this._lbugConn, "MATCH (a:Tag {id: $id})-[:IS_A*0..30]->(d:Tag) RETURN DISTINCT d.id AS id", { id });
        return new Set(rows.map(function(r) { return uuidGraphId(r.id); }).filter(Boolean));
      } catch (e) { return null; }
    }

    async rebuildFromNeo4j() {
      if (!this.enabled) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB rebuild is already in progress");
      this._rebuilding = true;
      let needsFamilyReconcile = false;
      try {
        // Flush the current local graph first, then fully preflight Neo4j
        // before beginning the replacement transaction. A fetch/validation
        // failure therefore leaves the existing local graph intact.
        await this._flushLadybug();
        const imported = await importNeo4jCompatData(this.pluginDir);
        const source = await normalizeCanvasEntryImport(imported, this.app.vault);
        
        // Legacy visual exports omitted Meta and flags; retain them only for
        // those older graphs. Graph-sync v2 carries both in Neo4j itself.
        if (source._neo4jSyncVersion !== NEO4J_SYNC_VERSION) {
          source._metaProperties = Object.assign({}, this.data._metaProperties, source._metaProperties);
          const validEntries = new Set(source.entries.map(e => e.id));
          const validTags = new Set(source.tags.map(t => t.id));
          source.tag_entry_attribute_flags = this.data.tag_entry_attribute_flags.filter(f =>
            validEntries.has(f.entry_id) && validTags.has(f.tag_id)
          );
        }

        await saveCompatData(this._lbugConn, source, function(activeConn) { return verifyImportedSource(activeConn, source); });
        await checkpointAndSync(this);
        // Do not retain the import object as a competing in-memory source of
        // truth. Re-read the rows that actually committed before exposing the
        // compatibility projection to the UI.
        this._refreshProjectionSync();
        this._needsFsSync = false;
        needsFamilyReconcile = true;
        return true;
      } finally {
        this._rebuilding = false;
        if (needsFamilyReconcile) {
          // A Neo4j reload replaces relation rows.  Re-adopt the source edges
          // only after the rebuild lock is released so this is its own
          // database-authoritative transaction.
          this.reconcileFamilyRelations({ adopt: true });
        }
      }
    }

    async reloadFromCompatJson(filePath) {
      if (!this.enabled || !this._lbugConn) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB import is already in progress");
      const targetPath = filePath || path.join(this.pluginDir, "tagstudio_compat.json");
      if (!fs.existsSync(targetPath)) throw new Error("tagstudio_compat.json not found at " + targetPath);
      this._rebuilding = true;
      try {
        const raw = JSON.parse(fs.readFileSync(targetPath, "utf8"));
        const normalized = await normalizeCanvasEntryImport(normalizeCompatData(raw), this.app.vault);
        normalized._sourceCounts = {
          meta: 1,
          tags: (normalized.tags || []).length,
          entries: (normalized.entries || []).length,
          relationships: (normalized.fields || []).length
            + (normalized.tag_parents || []).length
            + (normalized.tag_entries || []).length
            + (normalized.tag_compositions || []).length
            + (normalized.tag_permanent_attributes || []).length
            + (normalized.tag_entry_attribute_flags || []).length
        };
        await saveCompatData(this._lbugConn, normalized, function(activeConn) { return verifyImportedSource(activeConn, normalized); });
        await checkpointAndSync(this);
        if (typeof this._refreshProjectionSync === "function") this._refreshProjectionSync();
        this._needsFsSync = false;
        return normalized;
      } finally {
        this._rebuilding = false;
      }
    }

    /** Restore only the lost historical is_a hierarchy; never reload or sync Neo4j. */
    async restoreHistoricalIsAHierarchy() {
      if (!this.enabled || !this._lbugConn) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB import is already in progress");
      const backupPath = path.join(this.pluginDir, HISTORICAL_IS_A_BACKUP);
      if (!fs.existsSync(backupPath)) throw new Error("Historical hierarchy backup not found: " + HISTORICAL_IS_A_BACKUP);

      let backupData;
      try {
        backupData = JSON.parse(fs.readFileSync(backupPath, "utf8"));
      } catch (error) {
        throw new Error("Could not read historical hierarchy backup: " + error.message);
      }
      this._refreshProjectionSync();
      const prepared = prepareHistoricalIsARecovery(backupData, this.data.tags, this.data.tag_parents);
      if (prepared.stats.candidates === 0) throw new Error("Historical hierarchy backup contains no is_a relations");

      let snapshotPath = null;
      if (prepared.restoreRows.length) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        snapshotPath = path.join(this.pluginDir, "tagstudio_compat.recovery_pre_is_a_restore_" + timestamp + ".json");
        fs.writeFileSync(snapshotPath, JSON.stringify(this.data, null, 2) + "\n", "utf8");
        this._runDbMutationSync("restore historical is_a hierarchy", (conn) => {
          for (const row of prepared.restoreRows) {
            this._syncEnsureParent(conn, row.parent_id, row.child_id, row.relationType, row.properties);
          }
          return true;
        });
      }
      return Object.assign({ backupPath, snapshotPath }, prepared.stats);
    }

    /** Remove exact duplicate generic graph relations without touching Neo4j. */
    async removeDuplicateFullGraphRelations(relationType) {
      if (!this.enabled || !this._lbugConn) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB import is already in progress");
      const type = String(relationType || "").trim();
      if (!type) throw new Error("A relation type is required");
      this._refreshProjectionSync();
      const state = JSON.parse(JSON.stringify(this.data.full_graph || defaultCompatData().full_graph));
      const result = removeDuplicateFullGraphRelations(state, type);
      let snapshotPath = null;
      if (result.removed) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        snapshotPath = path.join(this.pluginDir, "tagstudio_compat.recovery_pre_" + type.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") + "_dedupe_" + timestamp + ".json");
        fs.writeFileSync(snapshotPath, JSON.stringify(this.data, null, 2) + "\n", "utf8");
        this.setFullGraphState(state);
      }
      return { relationType: type, removed: result.removed, snapshotPath };
    }

    previewDuplicateUntaggedEntries() {
      if (!this.enabled || !this._lbugConn) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB import is already in progress");
      this._refreshProjectionSync();
      const plan = planDuplicateUntaggedEntryCleanup(this.data);
      return {
        candidateCount: plan.candidateIds.length,
        candidateIds: plan.candidateIds,
        retainedTaggedWinnerCount: plan.retainedTaggedEntryIds.length,
        retainedTaggedEntryIds: plan.retainedTaggedEntryIds,
        duplicateGroupCount: plan.groups.length
      };
    }

    async removeDuplicateUntaggedEntries(expectedCandidateIds) {
      const preview = this.previewDuplicateUntaggedEntries();
      const expected = Array.isArray(expectedCandidateIds)
        ? Array.from(new Set(expectedCandidateIds.map(String))).sort()
        : null;
      if (expected && JSON.stringify(expected) !== JSON.stringify(preview.candidateIds)) {
        throw new Error("Cleanup candidates changed after confirmation; run the command again");
      }
      if (preview.candidateCount === 0) {
        return {
          candidates: 0,
          deletedEntries: 0,
          retainedTaggedWinners: preview.retainedTaggedWinnerCount,
          deletedEntryIds: [],
          snapshotPath: null
        };
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const snapshotPath = path.join(this.pluginDir, "tagstudio_compat.recovery_pre_untagged_duplicate_cleanup_" + timestamp + ".json");
      try {
        fs.writeFileSync(snapshotPath, JSON.stringify(this.data, null, 2) + "\n", "utf8");
      } catch (error) {
        throw new Error("Recovery snapshot failed; no Entries were deleted: " + error.message);
      }

      const candidateIds = preview.candidateIds.slice();
      const candidateIdSet = new Set(candidateIds);
      const retainedTaggedEntryIds = preview.retainedTaggedEntryIds.slice();
      this._runDbMutationSync("remove duplicate untagged entries", (conn) => {
        for (const rawId of candidateIds) {
          const id = uuidGraphId(rawId);
          runParamsSync(conn, "MATCH (e:Entry {id: $id})-[:HAS_FIELD]->(f:Field) DETACH DELETE f", { id });
          runParamsSync(conn, "MATCH ()-[r:INSTANCE_ATTR]->() WHERE r.entry_id = $id DELETE r", { id });
          runParamsSync(conn, "MATCH (e:Entry {id: $id}) DETACH DELETE e", { id });
        }

        const metaRows = queryAllSync(conn, "MATCH (m:Meta {id: $id}) RETURN m.properties AS properties", { id: META_ID });
        const meta = propsFromJson(metaRows[0] && metaRows[0].properties);
        const fullGraph = meta && meta.__tagstudio_full_graph;
        if (fullGraph && typeof fullGraph === "object") {
          if (Array.isArray(fullGraph.nodes)) {
            fullGraph.nodes = fullGraph.nodes.filter(function(node) {
              return !candidateIdSet.has(str(node && node.id));
            });
          }
          if (Array.isArray(fullGraph.edges)) {
            fullGraph.edges = fullGraph.edges.filter(function(edge) {
              return !candidateIdSet.has(str(edge && edge.source_id)) && !candidateIdSet.has(str(edge && edge.target_id));
            });
          }
          runParamsSync(conn, "MATCH (m:Meta {id: $id}) SET m.properties = $properties", {
            id: META_ID,
            properties: propsToJson(meta)
          });
        }

        for (const rawId of candidateIds) {
          const remaining = queryAllSync(conn, "MATCH (e:Entry {id: $id}) RETURN e.id AS id LIMIT 1", { id: uuidGraphId(rawId) });
          if (remaining.length) throw new Error("Entry " + rawId + " was not deleted");
        }
        for (const rawId of retainedTaggedEntryIds) {
          const retained = queryAllSync(conn, "MATCH (e:Entry {id: $id})-[:TAGGED]-(:Tag) RETURN e.id AS id LIMIT 1", { id: uuidGraphId(rawId) });
          if (!retained.length) throw new Error("Tagged winner " + rawId + " was not retained with its TAGGED relationship");
        }
        return true;
      });

      return {
        candidates: candidateIds.length,
        deletedEntries: candidateIds.length,
        retainedTaggedWinners: retainedTaggedEntryIds.length,
        deletedEntryIds: candidateIds,
        snapshotPath
      };
    }

    async exportFullToNeo4j() {
      if (!this.enabled || !this._lbugConn) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB rebuild is already in progress");
      this._rebuilding = true;
      try {
        const config = JSON.parse(fs.readFileSync(path.join(this.pluginDir, "neo4j-connection.json"), "utf8"));
        await this._flushLadybug();
        const mirror = validateRawMirror(await readRawLadybugMirror(this._lbugConn));
        await neo4jRequest(config, "MATCH (n) DETACH DELETE n");
        for (const [label, columns] of Object.entries(RAW_NODE_TABLES)) {
          const rows = mirror.nodes[label].map(function(source) {
            const row = Object.assign({}, source);
            row.__ladybug_raw_row = JSON.stringify(source);
            if (label === "Meta") {
              row.__ladybug_full_mirror_schema = FULL_MIRROR_SCHEMA;
              row.__ladybug_full_mirror_version = FULL_MIRROR_VERSION;
            }
            return row;
          });
          if (rows.length) await neo4jRequest(config, "UNWIND $rows AS row CREATE (n:" + label + ") SET n = row", { rows });
        }
        for (const [type, spec] of Object.entries(RAW_REL_TABLES)) {
          const rows = mirror.relationships[type];
          if (!rows.length) continue;
          const props = " SET r = row.props";
          const exportRows = rows.map(function(row) { const relProps = { __ladybug_raw_row: JSON.stringify(row) }; spec.props.forEach(function(k) { relProps[k] = row[k]; }); return { from_id: row.from_id, to_id: row.to_id, props: relProps }; });
          if (type === "TAGGED") {
            const tagIds = new Set(mirror.nodes.Tag.map(function(row) { return String(row.id); }));
            for (const [from, to, selected] of [
              ["Entry", "Tag", exportRows.filter(function(row) { return !tagIds.has(String(row.from_id)); })],
              ["Tag", "Entry", exportRows.filter(function(row) { return tagIds.has(String(row.from_id)); })]
            ]) if (selected.length) await neo4jRequest(config,
              "UNWIND $rows AS row MATCH (a:" + from + " {id: row.from_id}), (b:" + to + " {id: row.to_id}) CREATE (a)-[r:TAGGED]->(b)" + props,
              { rows: selected });
          } else await neo4jRequest(config,
            "UNWIND $rows AS row MATCH (a:" + spec.from + " {id: row.from_id}), (b:" + spec.to + " {id: row.to_id}) CREATE (a)-[r:" + type + "]->(b)" + props,
            { rows: exportRows });
        }
        return true;
      } finally {
        this._rebuilding = false;
      }
    }

    async restoreFullFromNeo4j() {
      if (!this.enabled || !this._lbugConn) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB rebuild is already in progress");
      this._rebuilding = true;
      try {
        const config = JSON.parse(fs.readFileSync(path.join(this.pluginDir, "neo4j-connection.json"), "utf8"));
        await this._flushLadybug();
        // Fetch and validate the complete source before opening the destructive
        // LadybugDB transaction. Invalid or simplified Neo4j graphs therefore
        // leave the database untouched.
        const mirror = await readFullMirrorFromNeo4j(config);
        await replaceLadybugFromRawMirror(this._lbugConn, mirror);
        await checkpointAndSync(this);
        this._refreshProjectionSync();
        this._needsFsSync = false;
        return true;
      } finally {
        this._rebuilding = false;
      }
    }

    async exportToNeo4j() {
      if (!this.enabled) throw new Error("LadybugDB is not ready");
      if (this._rebuilding) throw new Error("LadybugDB rebuild is already in progress");
      // Export must use the fully materialized graph, even if an older plugin
      // session left the family metadata stale. Re-adopting visible configured
      // edges is idempotent and commits before Neo4j is cleared below.
      // Export-only callers may supply a snapshot without opening LadybugDB;
      // they already provide the committed data to export. Real plugin exports
      // have the live projection required for reconciliation.
      if (this.fallbackMode === "ladybugdb" && this._lbugConn) {
        this.reconcileFamilyRelations({ adopt: true });
      }
      this._rebuilding = true;
      try {
        const config = JSON.parse(fs.readFileSync(path.join(this.pluginDir, "neo4j-connection.json"), "utf8"));
        
        // Ensure projection is up to date
        await this._flushLadybug();
        
        // Export can be invoked against an in-memory snapshot as well as the
        // live projection. Normalize here so legacy edge `label` fields are
        // migrated before relationship types are generated.
        const data = snapshotCompatData(this.data);
        validateNeo4jSyncSource(data);
        await neo4jRequest(config, "MATCH (n) DETACH DELETE n");
        
        const metaProperties = Object.assign({}, data._metaProperties || {});
        delete metaProperties.__tagstudio_full_graph;
        const graphSettings = {
          labels: data.full_graph.labels,
          migrated_legacy_edges: data.full_graph.migrated_legacy_edges
        };
        await neo4jRequest(config, "CREATE (:TagStudioSync {id: $id, schema: $schema, version: $version, meta_properties: $meta, graph_settings: $graph})", {
          id: "__tagstudio_sync__", schema: NEO4J_SYNC_SCHEMA, version: NEO4J_SYNC_VERSION,
          meta: JSON.stringify(metaProperties), graph: JSON.stringify(graphSettings)
        });

        const isBannedNeoLabel = function(label) { return /^(canvas)$/i.test(String(label).trim()); };
        
        // 2. Tags
        if (data.tags.length) {
          const byNodeLabel = {};
          for (const t of data.tags) {
            let nodeLabels = [];
            const fullLabels = t.properties && Array.isArray(t.properties.__tagstudio_full_labels) ? t.properties.__tagstudio_full_labels : null;
            if (fullLabels && fullLabels.length) {
              nodeLabels = fullLabels.map(function(label) { return String(label).trim().replace(/`/g, "").replace(/[^a-zA-Z0-9_]/g, "_"); }).filter(function(l) { return l && !isBannedNeoLabel(l); });
            } else if (t.label) {
              const parsed = String(t.label).split(",").map(function(label) { return String(label).trim().replace(/`/g, "").replace(/[^a-zA-Z0-9_]/g, "_"); }).filter(function(l) { return l && !isBannedNeoLabel(l); });
              if (parsed.length) {
                nodeLabels = parsed;
              }
            }
            if (!nodeLabels.includes("Tag")) nodeLabels.unshift("Tag");
            const nodeLabel = nodeLabels.map(function(l) { return "`" + l + "`"; }).join(":");
            if (!byNodeLabel[nodeLabel]) byNodeLabel[nodeLabel] = [];
            byNodeLabel[nodeLabel].push(t);
          }

          for (const nodeLabel of Object.keys(byNodeLabel)) {
            await neo4jRequest(config, `UNWIND $tags AS tag CREATE (t:${nodeLabel} { id: tag.id }) SET t += tag.props`, {
              tags: byNodeLabel[nodeLabel].map(t => {
                const props = neo4jSyncRecord("Tag", t, neo4jSyncVisible("Tag", t));
                return { id: String(t.id), props };
              })
            });
          }
        }
        
        // 3. Entries
        if (data.entries.length) {
          await neo4jRequest(config, "UNWIND $entries AS entry CREATE (e:Entry { id: entry.id }) SET e += entry.props", {
            entries: data.entries.map(e => {
              const props = neo4jSyncRecord("Entry", e, neo4jSyncVisible("Entry", e));
              return { id: String(e.id), props };
            })
          });
        }

        if (data.fields.length) {
          await neo4jRequest(config, "UNWIND $fields AS field MATCH (e:Entry {id: field.entry_id}) CREATE (f:Field {id: field.id}) SET f += field.props CREATE (e)-[:HAS_FIELD]->(f)", {
            fields: data.fields.map(function(field) { return {
              id: String(field.entry_id) + ":" + String(field.key), entry_id: String(field.entry_id),
              props: neo4jSyncRecord("Field", field, neo4jSyncVisible("Field", field))
            }; })
          });
        }

        const fullGraph = data.full_graph || {};
        const graphNodeGroups = new Map();
        for (const node of fullGraph.nodes || []) {
          const labels = (Array.isArray(node.labels) ? node.labels : []).map(function(label) { return String(label).replace(/`/g, "").replace(/[^a-zA-Z0-9_]/g, "_"); }).filter(function(l) { return l && !isBannedNeoLabel(l); });
          const labelKey = labels.length ? labels.map(function(label) { return "`" + label + "`"; }).join(":") : "`TagStudioGraphNode`";
          if (!graphNodeGroups.has(labelKey)) graphNodeGroups.set(labelKey, []);
          graphNodeGroups.get(labelKey).push(node);
        }
        for (const [labels, graphNodes] of graphNodeGroups) {
          await neo4jRequest(config, `UNWIND $nodes AS node CREATE (n:${labels} { id: node.id }) SET n += node.props`, {
            nodes: graphNodes.map(function(node) {
              const props = neo4jSyncRecord("GraphNode", node, neo4jSyncVisible("GraphNode", node));
              return { id: String(node.id), props };
            })
          });
        }
        const graphEdgeGroups = new Map();
        for (const edge of fullGraph.edges || []) {
          const type = neo4jRelationshipType(edge.relation_type || "()");
          if (!graphEdgeGroups.has(type)) graphEdgeGroups.set(type, []);
          graphEdgeGroups.get(type).push(edge);
        }
        for (const [type, edges] of graphEdgeGroups) {
          await neo4jRequest(config, `UNWIND $edges AS edge MATCH (a { id: edge.source }), (b { id: edge.target }) CREATE (a)-[r:${type}]->(b) SET r += edge.props`, {
            edges: edges.map(function(edge) {
              const props = neo4jSyncRecord("GraphEdge", edge, neo4jSyncVisible("GraphEdge", edge));
              return { source: String(edge.source_id), target: String(edge.target_id), props };
            })
          });
        }
        
        // 4. Tag relations. `relationType` is the Neo4j relationship type,
        // not a relationship property.
        if (data.tag_parents.length) {
          const groups = new Map();
          for (const row of data.tag_parents) {
            const type = neo4jRelationshipType(row.relationType);
            if (!groups.has(type)) groups.set(type, []);
            const props = neo4jSyncRecord("TagParent", row, neo4jSyncVisible("TagParent", row));
            groups.get(type).push({ parent_id: row.parent_id, child_id: row.child_id, props });
          }
          for (const [type, rels] of groups) {
            await neo4jRequest(config, `UNWIND $rels AS rel MATCH (p:Tag { id: rel.parent_id }), (c:Tag { id: rel.child_id }) CREATE (p)-[r:${type}]->(c) SET r += rel.props`, { rels });
          }
        }
        
        // 5. Entry membership relations use the same dynamic relationship
        // type and never serialize it into the relationship properties.
        if (data.tag_entries.length) {
          const groups = new Map();
          for (const row of data.tag_entries) {
            const type = neo4jRelationshipType(row.relationType);
            if (!groups.has(type)) groups.set(type, []);
            const props = neo4jSyncRecord("Tagged", row, neo4jSyncVisible("Tagged", row));
            groups.get(type).push({ entry_id: row.entry_id, tag_id: row.tag_id, incoming: row.direction === "incoming", props });
          }
          for (const [type, rels] of groups) {
            const outgoing = rels.filter(function(row) { return !row.incoming; });
            const incoming = rels.filter(function(row) { return row.incoming; });
            if (outgoing.length) await neo4jRequest(config, `UNWIND $rels AS rel MATCH (e:Entry { id: rel.entry_id }), (t:Tag { id: rel.tag_id }) CREATE (e)-[r:${type}]->(t) SET r += rel.props`, { rels: outgoing });
            if (incoming.length) await neo4jRequest(config, `UNWIND $rels AS rel MATCH (e:Entry { id: rel.entry_id }), (t:Tag { id: rel.tag_id }) CREATE (t)-[r:${type}]->(e) SET r += rel.props`, { rels: incoming });
          }
        }
        
        if (data.tag_compositions.length) {
          await neo4jRequest(config, "UNWIND $rels AS rel MATCH (s:Tag {id: rel.subject_id}), (a:Tag {id: rel.attribute_id}) CREATE (s)-[r:INSTANCE_ATTR]->(a) SET r += rel.props", {
            rels: data.tag_compositions.map(function(row) { return {
              subject_id: row.subject_id, attribute_id: row.attribute_id,
              props: neo4jSyncRecord("InstanceAttr", row, neo4jSyncVisible("InstanceAttr", row))
            }; })
          });
        }

        // 7. PERMANENT_ATTR
        if (data.tag_permanent_attributes.length) {
          await neo4jRequest(config, "UNWIND $rels AS rel MATCH (s:Tag { id: rel.subject_id }), (a:Tag { id: rel.attribute_id }) CREATE (s)-[r:PERMANENT_ATTR]->(a) SET r += rel.props", {
            rels: data.tag_permanent_attributes.map(r => {
              const props = neo4jSyncRecord("PermanentAttr", r, neo4jSyncVisible("PermanentAttr", r));
              return {
                subject_id: r.subject_id,
                attribute_id: r.attribute_id,
                props
              };
            })
          });
        }
        
        if (data.tag_entry_attribute_flags.length) {
          await neo4jRequest(config, "UNWIND $rels AS rel MATCH (e:Entry {id: rel.entry_id}), (t:Tag {id: rel.tag_id}) CREATE (e)-[r:ATTR_FLAG]->(t) SET r += rel.props", {
            rels: data.tag_entry_attribute_flags.map(function(row) { return {
              entry_id: row.entry_id, tag_id: row.tag_id,
              props: neo4jSyncRecord("AttrFlag", row, neo4jSyncVisible("AttrFlag", row))
            }; })
          });
        }
        
        return true;
      } finally {
        this._rebuilding = false;
      }
    }
  }

  return LadybugTagStudioCompatDb;
}


// ---------------------------------------------------------------------------
// Cypher search engine (adapted from Neo4j wrapper for LadybugDB)
// Key difference: hierarchy traversal uses [:IS_A*0..30] instead of
// arbitrary-typed paths, since all structural edges are in the IS_A table.
// ---------------------------------------------------------------------------

function _tokenizeQuery(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "(") { tokens.push({ type: "LPAREN" }); i++; continue; }
    if (ch === ")") { tokens.push({ type: "RPAREN" }); i++; continue; }
    // Prefix negation applies to a shortcut, quoted term, or parenthesized
    // expression. Hyphens within a tag name remain part of the name.
    if (ch === "-" || ch === "!") { tokens.push({ type: "NOT" }); i++; continue; }
    if (ch === '"' || ch === "'") {
      const quote = ch; i++;
      let val = "";
      while (i < source.length && source[i] !== quote) { val += source[i++]; }
      if (i < source.length) i++;
      tokens.push({ type: "TERM", value: val }); continue;
    }
    let word = "";
    while (i < source.length && !/[\s()]/.test(source[i])) {
      if ((source[i] === '"' || source[i] === "'") && word.endsWith(":")) {
        const quote = source[i++];
        while (i < source.length && source[i] !== quote) word += source[i++];
        if (i < source.length) i++;
      } else {
        word += source[i++];
      }
    }
    const upper = word.toUpperCase();
    if (upper === "AND") { tokens.push({ type: "AND" }); continue; }
    if (upper === "OR")  { tokens.push({ type: "OR"  }); continue; }
    if (upper === "NOT") { tokens.push({ type: "NOT" }); continue; }
    tokens.push({ type: "TERM", value: word });
  }
  return tokens;
}

function _toRpn(tokens) {
  const output = [], ops = [], prec = { OR: 1, AND: 2, NOT: 3 }, rightAssoc = { NOT: true };
  for (const t of tokens) {
    if (t.type === "TERM") { output.push(t); continue; }
    if (t.type === "LPAREN") { ops.push(t); continue; }
    if (t.type === "RPAREN") {
      while (ops.length && ops[ops.length - 1].type !== "LPAREN") output.push(ops.pop());
      ops.pop(); continue;
    }
    const p = prec[t.type] || 0;
    while (ops.length) {
      const top = ops[ops.length - 1], tp = prec[top.type] || 0;
      if (top.type !== "LPAREN" && (tp > p || (tp === p && !rightAssoc[t.type]))) output.push(ops.pop());
      else break;
    }
    ops.push(t);
  }
  while (ops.length) output.push(ops.pop());
  return output;
}

function _isSingleTerm(tokens) {
  return tokens.length === 1 && tokens[0].type === "TERM";
}

function _termToCypherPredicate(termValue) {
  const key = termValue.toLowerCase();
  const params = {};

  if (key === "untagged")  return { clause: "NOT EXISTS { MATCH (e)-[:TAGGED]-(:Tag) }", params };
  if (key === "tagged")    return { clause: "EXISTS { MATCH (e)-[:TAGGED]-(:Tag) }", params };
  if (key === "is:folder") return { clause: "e.node_type = 'folder'", params };
  if (key === "is:file")   return { clause: "e.node_type <> 'folder'", params };

  if (key.startsWith("name:") || key.startsWith("file:") || key.startsWith("filename:")) {
    const offset = key.startsWith("filename:") ? 9 : 5;
    let pat = termValue.slice(offset).replace(/^["']|["']$/g, "");
    const pk = "_name_" + Math.random().toString(36).slice(2);
    params[pk] = pat.toLowerCase();
    return { clause: "toLower(coalesce(e.name, e.node_id, '')) CONTAINS $" + pk, params };
  }
  if (key.startsWith("filetype:") || key.startsWith("type:")) {
    const offset = key.startsWith("filetype:") ? 9 : 5;
    const pat = termValue.slice(offset).replace(/^["']|["']$/g, "").toLowerCase();
    const pk = "_ext_" + Math.random().toString(36).slice(2);
    params[pk] = pat;
    return { clause: "(toLower(e.node_id) ENDS WITH ('.' + $" + pk + ") OR toLower(replace(e.properties,'\\\\','/')) CONTAINS ('.' + $" + pk + " + '\"'))", params };
  }
  if (key.startsWith("path:") || key.startsWith("folder:")) {
    const offset = key.startsWith("path:") ? 5 : 7;
    const pat = termValue.slice(offset).replace(/^["']|["']$/g, "").replace(/\\/g, "/").toLowerCase();
    const pk = "_path_" + Math.random().toString(36).slice(2);
    params[pk] = pat;
    return { clause: "(toLower(replace(e.node_id,'\\\\','/')) STARTS WITH ($" + pk + " + '/') OR toLower(replace(e.node_id,'\\\\','/')) = $" + pk + " OR toLower(replace(e.properties,'\\\\','/')) CONTAINS ('\"node_file\":\"' + $" + pk + "))", params };
  }
  if (key.startsWith("directpath:")) {
    const pat = termValue.slice(11).replace(/^["']|["']$/g, "").replace(/\\/g, "/").toLowerCase();
    const pk = "_dpath_" + Math.random().toString(36).slice(2);
    params[pk] = pat;
    return { clause: "(toLower(replace(e.node_id,'\\\\','/')) =~ ('.*/' + $" + pk + " + '$') OR toLower(replace(e.properties,'\\\\','/')) CONTAINS ('/' + $" + pk + " + '\"'))", params };
  }
  if (key.startsWith("rel:")) {
    const pat = termValue.slice(4).replace(/^["']|["']$/g, "").toLowerCase().replace(/[^a-z0-9]/g, "_");
    const pk = "_rel_" + Math.random().toString(36).slice(2);
    params[pk] = pat;
    return { clause: "(EXISTS { MATCH (e)-[:HAS_FIELD]->(f:Field) WHERE toLower(f.key) = $" + pk + " } OR EXISTS { MATCH (e)-[:TAGGED]-(s:Tag)-[r:INSTANCE_ATTR|PERMANENT_ATTR]->(at:Tag) WHERE toLower(replace(replace(coalesce(r.rel_type,''),'-','_'),' ','_')) = $" + pk + " AND (r.entry_id IS NULL OR r.entry_id = e.id) })", params };
  }

  // SubjectTag:AttributeTag composition
  const colonIdx = key.indexOf(":");
  if (colonIdx > 0 && !key.startsWith("direct:") && !key.startsWith("tags:") && !key.startsWith("is:") && !key.startsWith("file:") && !key.startsWith("filename:") && !key.startsWith("name:") && !key.startsWith("filetype:") && !key.startsWith("type:") && !key.startsWith("directpath:") && !key.startsWith("path:") && !key.startsWith("folder:") && !key.startsWith("rel:")) {
    const subjStr = termValue.slice(0, colonIdx).trim().toLowerCase();
    const attrStr = termValue.slice(colonIdx + 1).trim().toLowerCase();
    if (subjStr && attrStr) {
      const pSubj = "_subj_" + Math.random().toString(36).slice(2);
      const pAttr = "_attr_" + Math.random().toString(36).slice(2);
      params[pSubj] = subjStr; params[pAttr] = attrStr;
      if (attrStr === "*" || attrStr === "?") {
        return { clause: "EXISTS { MATCH (e)-[:TAGGED]-(s:Tag)-[r:INSTANCE_ATTR]->(a:Tag) WHERE (toLower(s.name) = $" + pSubj + " OR toLower(coalesce(s.shorthand,'')) = $" + pSubj + ") AND r.entry_id = e.id }", params };
      }
      return { clause: "EXISTS { MATCH (e)-[:TAGGED]-(s:Tag)-[r:INSTANCE_ATTR]->(a:Tag) WHERE (toLower(s.name) = $" + pSubj + " OR toLower(coalesce(s.shorthand,'')) = $" + pSubj + ") AND (toLower(a.name) = $" + pAttr + " OR toLower(coalesce(a.shorthand,'')) = $" + pAttr + ") AND r.entry_id = e.id }", params };
    }
  }

  // Standard tag (exact → descendants → substring)
  let isDirect = false;
  let name = termValue.trim();
  if (/^tags:/i.test(name)) name = name.slice(5).trim();
  if (/^direct:/i.test(name)) { isDirect = true; name = name.slice(7).trim(); }
  if (/^tags:/i.test(name)) name = name.slice(5).trim();
  name = name.replace(/^["']|["']$/g, "").trim();
  const pk = "_tag_" + Math.random().toString(36).slice(2);
  params[pk] = name.toLowerCase();

  if (isDirect) {
    return { clause: "EXISTS { MATCH (e)-[:TAGGED]-(t:Tag) WHERE toLower(t.name) = $" + pk + " OR toLower(coalesce(t.shorthand,'')) = $" + pk + " }", params };
  }
  return { clause: "EXISTS { MATCH (e)-[:TAGGED]-(t:Tag) WHERE (toLower(t.name) = $" + pk + " OR toLower(coalesce(t.shorthand,'')) = $" + pk + " OR EXISTS { MATCH (seed:Tag)-[:IS_A*1..30]->(t) WHERE toLower(seed.name) = $" + pk + " OR toLower(coalesce(seed.shorthand,'')) = $" + pk + " }) }", params };
}

function _rpnToClause(rpn) {
  const clauseStack = [], mergedParams = {};
  for (const token of rpn) {
    if (token.type === "TERM") {
      const { clause, params } = _termToCypherPredicate(token.value);
      Object.assign(mergedParams, params);
      clauseStack.push("(" + clause + ")"); continue;
    }
    if (token.type === "NOT") { const val = clauseStack.length > 0 ? clauseStack.pop() : "false"; clauseStack.push("NOT " + val); continue; }
    const right = clauseStack.length > 0 ? clauseStack.pop() : "false";
    const left  = clauseStack.length > 0 ? clauseStack.pop() : "false";
    if (token.type === "AND") clauseStack.push("(" + left + " AND " + right + ")");
    else if (token.type === "OR") clauseStack.push("(" + left + " OR " + right + ")");
  }
  return { clause: clauseStack.length > 0 ? clauseStack[clauseStack.length - 1] : "true", params: mergedParams };
}

function _normalizeCypherQuery(cypher) {
  const STD_COLS = "e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id";
  const bareReturnRe = /\bRETURN\s+(?:DISTINCT\s*)?$/i;
  if (bareReturnRe.test(cypher)) {
    const stripped = cypher.replace(bareReturnRe, "").trimEnd();
    return stripped + " WITH DISTINCT e RETURN " + STD_COLS;
  }
  const hasReturn = /\bRETURN\b/i.test(cypher);
  if (!hasReturn) return cypher.trimEnd() + " RETURN " + STD_COLS;
  const needNodeId = !/\bnode_id\b/.test(cypher);
  const needCanvasPath = !/\bcanvas_path\b/.test(cypher);
  const needEntryId = !/\bentry_id\b/.test(cypher);
  if (!needNodeId && !needCanvasPath && !needEntryId) return cypher;
  const extra = [needNodeId ? "e.node_id AS node_id" : null, needCanvasPath ? "e.canvas_path AS canvas_path" : null, needEntryId ? "e.id AS entry_id" : null].filter(Boolean).join(", ");
  return cypher.trimEnd() + ", " + extra;
}

async function _lbugSearch(conn, canvasPath, query) {
  const scopeClause = canvasPath ? " AND e.canvas_path = $canvasPath" : "";

  if (/^cypher:/i.test(query)) {
    const rawCypher = query.slice(7).trim();
    if (!rawCypher) return [];
    if (/\b(?:apoc\.|db\.|USING\s+PERIODIC\s+COMMIT|ON\s+CREATE\s+SET)\b/i.test(rawCypher)) {
      throw new Error("Unsupported Neo4j-specific Cypher syntax. Use LadybugDB Cypher only.");
    }
    const normalizedCypher = _normalizeCypherQuery(rawCypher);
    const params = canvasPath ? { canvasPath } : {};
    const rows = await queryAll(conn, normalizedCypher, params);
    return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: r.tag_name != null ? str(r.tag_name) : undefined, field_key: r.field_key != null ? str(r.field_key) : undefined, field_value: r.field_value != null ? str(r.field_value) : undefined }; });
  }

  const fieldMatch = /^field:([^=]+)=(.*)$/i.exec(query);
  if (fieldMatch) {
    const fieldKey = fieldMatch[1].trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    const valueLike = fieldMatch[2].trim().toLowerCase();
    const params = { fieldKey, valueLike }; if (canvasPath) params.canvasPath = canvasPath;
    const rows = await queryAll(conn, "MATCH (e:Entry)-[:HAS_FIELD]->(f:Field) WHERE f.key = $fieldKey AND toLower(coalesce(f.value,'')) CONTAINS $valueLike" + scopeClause + " RETURN DISTINCT e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id, f.key AS field_key, f.value AS field_value", params);
    return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), field_key: str(r.field_key), field_value: str(r.field_value) }; });
  }

  const onlyMatch = /^only\s+(.+)$/i.exec(query);
  if (onlyMatch) {
    const onlyTerm = onlyMatch[1].trim().toLowerCase();
    const params = { onlyTerm }; if (canvasPath) params.canvasPath = canvasPath;
    const rows = await queryAll(conn, "MATCH (seed:Tag) WHERE toLower(seed.name) = $onlyTerm OR toLower(coalesce(seed.shorthand,'')) = $onlyTerm WITH collect(seed) AS seeds UNWIND seeds AS seed MATCH (seed)-[:IS_A*0..30]->(allowed:Tag) WITH collect(DISTINCT allowed.id) AS allowedIds MATCH (e:Entry)-[:TAGGED]-(t:Tag) WHERE true" + scopeClause + " WITH e, allowedIds, collect(t.id) AS entryTagIds WHERE size(entryTagIds) > 0 AND all(tid IN entryTagIds WHERE tid IN allowedIds) AND any(tid IN entryTagIds WHERE tid IN allowedIds) RETURN e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id", params);
    return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: "ONLY " + onlyTerm }; });
  }

  if (/^untagged$/i.test(query) || /^is:untagged$/i.test(query)) {
    const params = {}; if (canvasPath) params.canvasPath = canvasPath;
    const rows = await queryAll(conn, "MATCH (e:Entry) WHERE NOT EXISTS { MATCH (e)-[:TAGGED]-(:Tag) }" + scopeClause + " RETURN e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id", params);
    return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: "UNTAGGED" }; });
  }
  if (/^tagged$/i.test(query) || /^is:tagged$/i.test(query)) {
    const params = {}; if (canvasPath) params.canvasPath = canvasPath;
    const rows = await queryAll(conn, "MATCH (e:Entry) WHERE EXISTS { MATCH (e)-[:TAGGED]-(:Tag) }" + scopeClause + " RETURN e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id", params);
    return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: "TAGGED" }; });
  }

  const tokens = _tokenizeQuery(query);
  const singleTerm = _isSingleTerm(tokens) ? tokens[0].value : query;
  const isSingleTagFilter = /^(?:tags:|direct:)/i.test(singleTerm) && tokens.every(token => token.type === "TERM");
  const hasOperators = tokens.some(function(t) { return t.type === "AND" || t.type === "OR" || t.type === "NOT" || t.type === "LPAREN" || t.type === "RPAREN" || (t.type === "TERM" && (String(t.value || "").includes(":") || ["untagged", "tagged", "is:file", "is:folder"].includes(String(t.value || "").toLowerCase()))); });

  if (hasOperators && !isSingleTagFilter) {
    const rpn = _toRpn(tokens);
    const { clause, params } = _rpnToClause(rpn);
    // LadybugDB can ignore parameters bound inside correlated EXISTS.
    // Bind them in the outer query so tag predicates still filter each Entry.
    const names = Object.keys(params);
    const bindings = names.length ? "WITH " + names.map(name => "$" + name + " AS " + name).join(", ") + " " : "";
    const predicate = clause.replace(/\$(\w+)/g, (_, name) => name);
    if (canvasPath) params.canvasPath = canvasPath;
    const rows = await queryAll(conn, bindings + "MATCH (e:Entry) WHERE " + predicate + scopeClause + " RETURN DISTINCT e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id", params);
    return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: query }; });
  }

  const termKey = singleTerm.toLowerCase();

  const hasDirect = /^(tags:)?direct:/i.test(termKey);
  const hasTags   = /^tags:/i.test(termKey);
  if (hasDirect || hasTags) {
    let name = singleTerm.trim();
    if (/^tags:/i.test(name)) name = name.slice(5).trim();
    if (/^direct:/i.test(name)) name = name.slice(7).trim();
    if (/^tags:/i.test(name)) name = name.slice(5).trim();
    name = name.replace(/^["']|["']$/g, "").trim();
    const nameLower = name.toLowerCase();
    const params = { nameLower }; if (canvasPath) params.canvasPath = canvasPath;
    if (hasDirect) {
      const rows = await queryAll(conn, "MATCH (seed:Tag) WHERE toLower(seed.name) = $nameLower OR toLower(coalesce(seed.shorthand,'')) = $nameLower MATCH (e:Entry)-[:TAGGED]-(seed) WHERE true" + scopeClause + " RETURN e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id, seed.name AS tag_name", params);
      return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: str(r.tag_name) }; });
    }
    const rows = await queryAll(conn, "MATCH (seed:Tag) WHERE toLower(seed.name) = $nameLower OR toLower(coalesce(seed.shorthand,'')) = $nameLower MATCH (seed)-[:IS_A*0..30]->(d:Tag) MATCH (e:Entry)-[:TAGGED]-(d) WHERE true" + scopeClause + " RETURN DISTINCT e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id, seed.name AS tag_name", params);
    return rows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: str(r.tag_name) }; });
  }

  // Exact match with descendants first
  const nameLower = termKey.replace(/^["']|["']$/g, "");
  const exactParams = { nameLower }; if (canvasPath) exactParams.canvasPath = canvasPath;
  const exactRows = await queryAll(conn, "MATCH (seed:Tag) WHERE toLower(seed.name) = $nameLower OR toLower(coalesce(seed.shorthand,'')) = $nameLower MATCH (seed)-[:IS_A*0..30]->(d:Tag) MATCH (e:Entry)-[:TAGGED]-(d) WHERE true" + scopeClause + " RETURN DISTINCT e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id, seed.name AS tag_name", exactParams);
  if (exactRows.length > 0) return exactRows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: str(r.tag_name) }; });

  // Substring fallback
  const subParams = { q: nameLower }; if (canvasPath) subParams.canvasPath = canvasPath;
  const subRows = await queryAll(conn, "MATCH (e:Entry)-[:TAGGED]-(t:Tag) WHERE (toLower(t.name) CONTAINS $q OR toLower(coalesce(t.shorthand,'')) CONTAINS $q)" + scopeClause + " RETURN DISTINCT e.node_id AS node_id, e.canvas_path AS canvas_path, e.id AS entry_id, t.name AS tag_name", subParams);
  return subRows.map(function(r) { return { node_id: str(r.node_id), canvas_path: str(r.canvas_path), entry_id: num(r.entry_id), tag_name: str(r.tag_name) }; });
}

// ---------------------------------------------------------------------------
// Exports (same shape as tagstudio-neo4j-db.js)
// ---------------------------------------------------------------------------

module.exports = {
  removeLegacyRelationRegistrySync,
  reconcileInstanceLinksSync,
  isAvailable: function() { return !!lbugModule; },
  getLoadError: function() { return lbugLoadError; },
  defaultCompatData,
  normalizeCompatData,
  ensureSchema,
  migrateTaggedDirection,
  hasUuidSchema,
  loadCompatData,
  loadCompatDataSync,
  saveCompatData,
  migrateCanonicalEntryNames,
  verifyImportedSource,
  openAndLoad,
  closeLadybug,
  resetLegacyPersistentDatabase,
  readNeo4jCompatData,
  importNeo4jCompatData,
  readRawLadybugMirror,
  readFullMirrorFromNeo4j,
  replaceLadybugFromRawMirror,
  validateRawMirror,
  wrapCompatDb,
  vaultStoragePath,
  planDuplicateUntaggedEntryCleanup,
  normalizeFamilyRelationPolicy,
  familySignatureForTag,
  normalizeFamilyRelationState,
  DB_VERSION,
  FULL_MIRROR_SCHEMA,
  FULL_MIRROR_VERSION
};
