const { newNodeProperties } = require("./node-created-at.js");
const { fullGraphNativeKey, fullGraphGraphKey } = require("./full-graph-data.js");
const { stripLegacyRelationRegistry } = require("./services/global-relation-rename-service.js");

function cloneFullGraphState(db) {
  if (!db || typeof db.getFullGraphState !== "function") return null;
  const state = JSON.parse(JSON.stringify(db.getFullGraphState()));
  stripLegacyRelationRegistry({ full_graph: state });
  return state;
}

function stablePropertiesKey(value) {
  if (value == null || typeof value !== "object") return "{}";
  const normalize = (item) => {
    if (Array.isArray(item)) return item.map(normalize);
    if (!item || typeof item !== "object") return item;
    return Object.keys(item).sort().reduce((out, key) => {
      out[key] = normalize(item[key]);
      return out;
    }, {});
  };
  return JSON.stringify(normalize(value));
}

/** Remove exact full-graph relation duplicates, treating relation names case-insensitively. */
function removeDuplicateFullGraphRelations(state, relationType) {
  if (!state || !Array.isArray(state.edges)) return { removed: 0, state };
  const targetType = String(relationType || "").trim().toLowerCase();
  const seen = new Set();
  let removed = 0;
  const edges = state.edges.filter((edge) => {
    const normalizedType = String(edge && edge.relation_type || "").trim().toLowerCase();
    if (targetType && normalizedType !== targetType) return true;
    const key = `${String(edge && edge.source_id)}\u0000${String(edge && edge.target_id)}\u0000${normalizedType}\u0000${stablePropertiesKey(edge && edge.properties)}`;
    if (seen.has(key)) {
      removed++;
      return false;
    }
    seen.add(key);
    return true;
  });
  state.edges = edges;
  stripLegacyRelationRegistry({ full_graph: state });
  return { removed, state };
}

function createFullGraphNode(db, label, name, options = {}) {
  if (!db?.data || typeof db.applyGraphHistoryPatch !== "function") return createFullGraphNodeInDb(db, label, name, options);
  return require("./services/graph/graph-edit-preparation.js").runPreparedGraphEdit(db, "Create graph node", staged =>
    createFullGraphNodeInDb(staged, label, name, options));
}

function createFullGraphNodeAndEdge(db, source, label, name, relationType, options = {}) {
  return require("./services/graph/graph-edit-preparation.js").runPreparedGraphEdit(db, "Create and connect graph node", staged => {
    const endpoint = options.resolveSource ? options.resolveSource(staged.data) : source;
    const created = createFullGraphNodeInDb(staged, label, name, options);
    if (!created) return null;
    const state = cloneFullGraphState(staged);
    state.edges.push({ id: require("crypto").randomUUID(), source_id: String(endpoint.rawId ?? endpoint.id).replace(/^(tag|entry|graph):/, ""),
      target_id: String(created.record.id), relation_type: String(relationType || "()").trim() || "()", properties: {} });
    if (!staged.setFullGraphState(state)) return null;
    return created;
  });
}

function createFullGraphNodeInDb(db, label, name, options = {}) {
  const normalizedLabel = String(label || "").trim();
  const normalizedName = String(name || "").trim();
  if (!db || !normalizedLabel || !normalizedName || typeof db.setFullGraphState !== "function") return null;

  const state = cloneFullGraphState(db);
  if (!state) return null;
  if (!Array.isArray(state.nodes)) state.nodes = [];
  if (!Array.isArray(state.labels)) state.labels = [];

  let record;
  let nodeId;
  if (normalizedLabel === "Tag") {
    if (typeof db.upsertTagDefinition !== "function") return null;
    const tagOptions = options && options.tagOptions && typeof options.tagOptions === "object"
      ? {
        preset: options.tagOptions.preset == null ? null : String(options.tagOptions.preset),
        forceNewInstance: !!options.tagOptions.forceNewInstance
      }
      : {};
    record = db.upsertTagDefinition(normalizedName, tagOptions);
    if (record) nodeId = fullGraphNativeKey("tag", record.id);
  } else if (normalizedLabel === "Entry") {
    if (typeof db.createGraphEntry !== "function") return null;
    record = db.createGraphEntry(normalizedName);
    if (record) nodeId = fullGraphNativeKey("entry", record.id);
  } else {
    const id = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `node_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    record = { id, name: normalizedName };
    nodeId = fullGraphGraphKey(id);
    state.nodes.push({ id, name: normalizedName, labels: [normalizedLabel], properties: newNodeProperties({ name: normalizedName }) });
  }
  if (!record || !nodeId) return null;

  state.labels = Array.from(new Set([...state.labels, normalizedLabel]));
  if (!db.setFullGraphState(state)) {
    if (normalizedLabel === "Entry" && record && typeof db.deleteEntryById === "function") db.deleteEntryById(record.id);
    return null;
  }
  return { record, nodeId, label: normalizedLabel, name: normalizedName };
}

function positionFullGraphNode(renderer, nodeId, position) {
  if (!renderer || !position || !Array.isArray(renderer.nodes)) return false;
  const node = renderer.nodes.find((item) => item.id === nodeId);
  if (!node) return false;
  node.x = position.x;
  node.y = position.y;
  node.targetX = position.x;
  node.targetY = position.y;
  node.vx = 0;
  node.vy = 0;
  node.pinned = true;
  return true;
}

function reverseFullGraphEdge(state, edgeId) {
  if (!state || !Array.isArray(state.edges) || edgeId == null) return { ok: false, reason: "missing" };
  const edge = state.edges.find((item) => String(item.id) === String(edgeId));
  if (!edge) return { ok: false, reason: "missing" };

  const sourceId = String(edge.source_id);
  const targetId = String(edge.target_id);
  const relationType = String(edge.relation_type || "").trim() || "()";
  const collision = state.edges.some((item) =>
    String(item.id) !== String(edge.id) &&
    String(item.source_id) === targetId &&
    String(item.target_id) === sourceId &&
    (String(item.relation_type || "").trim() || "()") === relationType
  );
  if (collision) return { ok: false, reason: "duplicate" };

  // Reverse the selected record in place so its identity, properties, and
  // relation type remain attached to the same edge.
  edge.source_id = targetId;
  edge.target_id = sourceId;
  return { ok: true, edge };
}

function updateFullGraphEdge(state, edgeId, relationType, properties) {
  if (!state || !Array.isArray(state.edges) || edgeId == null) return { ok: false, reason: "missing" };
  const edge = state.edges.find((item) => String(item.id) === String(edgeId));
  if (!edge) return { ok: false, reason: "missing" };
  const nextRelationType = String(relationType == null ? "" : relationType).trim() || "()";
  edge.relation_type = nextRelationType;
  edge.properties = Object.assign({}, properties || {});
  stripLegacyRelationRegistry({ full_graph: state });
  return { ok: true, edge };
}

function removeFullGraphEdge(state, edgeId) {
  if (!state || !Array.isArray(state.edges) || edgeId == null) return { ok: false, reason: "missing" };
  const index = state.edges.findIndex((item) => String(item.id) === String(edgeId));
  if (index < 0) return { ok: false, reason: "missing" };
  const edge = state.edges[index];
  state.edges.splice(index, 1);
  return { ok: true, edge };
}

module.exports = {
  cloneFullGraphState,
  createFullGraphNode,
  createFullGraphNodeAndEdge,
  positionFullGraphNode,
  reverseFullGraphEdge,
  updateFullGraphEdge,
  removeFullGraphEdge,
  removeDuplicateFullGraphRelations
};
