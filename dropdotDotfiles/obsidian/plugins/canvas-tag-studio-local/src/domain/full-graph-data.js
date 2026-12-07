const { graphRelationName } = require("./services/global-relation-rename-service.js");

function fullGraphNativeKey(type, id) {
  return `${type}:${id}`;
}

function fullGraphGraphKey(id) {
  return `graph:${id}`;
}

function buildSharedFullGraphData(options = {}) {
const data = options.data || {};
  const { normalizeEntryAvatar, entryAvatarFromProperties } = require("./utils/entry-avatar.js");
  const state = options.state || {};
  const hiddenLabels = new Set(options.hiddenNodeLabels || []);
  const hiddenRelations = new Set(options.hiddenEdgeRelations || []);
  const imageProperty = String(options.imageProperty || "");
  const nodes = [];
  const edges = [];
  const nodeMap = new Map();
  const attrs = { x: 0, y: 0, vx: 0, vy: 0, radius: 6, weight: 0, _isNew: true, pinned: false };
  const cleanProperties = (value) => {
    const properties = Object.assign({}, value || {});
    delete properties["<id>"];
    delete properties._id;
    delete properties.id;
    return properties;
  };
  const imageAttrs = (properties) => imageProperty && Object.prototype.hasOwnProperty.call(properties, imageProperty)
    ? { imageReference: properties[imageProperty] }
    : {};
  const add = (node) => {
    if (!(node.labels || []).some((label) => !hiddenLabels.has(label))) return;
    nodeMap.set(node.id, node);
    if (node.rawId) nodeMap.set(node.rawId, node);
    nodes.push(node);
  };

  for (const tag of data.tags || []) {
    const properties = cleanProperties(tag.properties);
    const customLabels = tag.label ? String(tag.label).split(",").map((label) => label.trim()).filter(Boolean) : [];
    const labels = Array.isArray(properties.__tagstudio_full_labels)
      ? properties.__tagstudio_full_labels
      : customLabels.length ? customLabels : ["Tag"];
    add(Object.assign({
      id: fullGraphNativeKey("tag", tag.id), rawId: String(tag.id), entityType: "tag",
      labels, structuralLabel: labels[0] || "Tag", name: tag.name || String(tag.id), properties,
      hasPreset: !!(tag.preset || tag.__preset || properties.preset || properties.__preset)
    }, imageAttrs(properties), attrs));
  }
  for (const entry of data.entries || []) {
    const properties = cleanProperties(entry.properties);
    add(Object.assign({
      id: fullGraphNativeKey("entry", entry.id), rawId: String(entry.id), entityType: "entry",
      labels: ["Entry"], structuralLabel: "Entry", name: String(entry.name || "").trim(),
      properties, _isEntry: true,
      avatar: normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties)
    }, imageAttrs(properties), attrs));
  }
  for (const record of state.nodes || []) {
    const properties = cleanProperties(record.properties);
    const labels = record.labels || [];
    add(Object.assign({
      id: fullGraphGraphKey(record.id), rawId: String(record.id), entityType: "graph",
      labels, structuralLabel: labels[0] || "", name: record.name || properties.name || String(record.id), properties
    }, imageAttrs(properties), attrs));
  }
  const seenEdges = new Set();
  const fullGraphEndpointPairs = new Set();
  const membershipPair = (entryId, tagId) => `${fullGraphNativeKey("entry", entryId)}|${fullGraphNativeKey("tag", tagId)}`;
  const nativeMembershipPairs = new Set((data.tag_entries || []).map((record) => membershipPair(record.entry_id, record.tag_id)));
  const fullGraphMembershipLabels = new Set();
  for (const record of state.edges || []) {
    const incoming = record.relation_type === "()" && record.properties?.direction === "incoming";
    const source = nodeMap.get(incoming ? record.target_id : record.source_id);
    const target = nodeMap.get(incoming ? record.source_id : record.target_id);
    const relationType = graphRelationName(record);
    if (!source || !target) continue;
    const entry = source.entityType === "entry" ? source : target.entityType === "entry" ? target : null;
    const tag = source.entityType === "tag" ? source : target.entityType === "tag" ? target : null;
    const pair = entry && tag ? membershipPair(entry.rawId, tag.rawId) : null;
    // Old compatibility snapshots can contain an empty, unlabeled copy of a
    // native membership. Let the physical TAGGED edge supply its direction.
    // A graph edge with its own properties remains an explicit relationship.
    if (relationType === "()" && pair && nativeMembershipPairs.has(pair)
      && !Object.keys(cleanProperties(record.properties)).length) continue;
    // Full Graph records are authoritative for a directed endpoint pair.
    // Legacy tag relations are fallback projections of the same connection;
    // after editing the Full Graph relation type, rendering both would leave
    // the old label visibly stacked underneath the new one.
    fullGraphEndpointPairs.add(`${source.id}|${target.id}`);
    if (pair) fullGraphMembershipLabels.add(`${pair}|${relationType}`);
    if (hiddenRelations.has(relationType)) continue;
    
    seenEdges.add(`${source.id}|${target.id}|${relationType}`);
    
    const touchesEntry = source.entityType === "entry" || target.entityType === "entry";
    edges.push({
      id: record.id, source, target, relationType,
      edgeKind: touchesEntry ? "entry" : "global",
      storageKind: "full_graph",
      properties: cleanProperties(record.properties)
    });
  }

  for (const record of data.tag_entries || []) {
    const entry = nodeMap.get(fullGraphNativeKey("entry", record.entry_id));
    const tag = nodeMap.get(fullGraphNativeKey("tag", record.tag_id));
    const source = record.direction === "incoming" ? tag : entry;
    const target = record.direction === "incoming" ? entry : tag;
    const relationType = String(record.relationType || "").trim() || "()";
    if (!source || !target || fullGraphEndpointPairs.has(`${source.id}|${target.id}`)
      || fullGraphMembershipLabels.has(`${membershipPair(record.entry_id, record.tag_id)}|${relationType}`)
      || hiddenRelations.has(relationType)) continue;
    const edgeId = `${source.id}|${target.id}|${relationType}`;
    if (seenEdges.has(edgeId)) continue;
    seenEdges.add(edgeId);
    edges.push({
      id: edgeId, source, target, relationType,
      edgeKind: "entry", storageKind: "legacy", properties: cleanProperties(record.properties)
    });
  }

  for (const record of data.tag_parents || []) {
    const source = nodeMap.get(fullGraphNativeKey("tag", record.parent_id));
    const target = nodeMap.get(fullGraphNativeKey("tag", record.child_id));
    const relationType = String(record.relationType || "").trim() || "is_a";
    if (!source || !target || fullGraphEndpointPairs.has(`${source.id}|${target.id}`) || hiddenRelations.has(relationType)) continue;
    const edgeId = `${source.id}|${target.id}|${relationType}`;
    if (seenEdges.has(edgeId)) continue;
    seenEdges.add(edgeId);
    edges.push({
      id: edgeId, source, target, relationType,
      edgeKind: "global", storageKind: "legacy", properties: cleanProperties(record.properties)
    });
  }

  return { nodes, edges };
}

module.exports = { buildSharedFullGraphData, fullGraphNativeKey, fullGraphGraphKey };
