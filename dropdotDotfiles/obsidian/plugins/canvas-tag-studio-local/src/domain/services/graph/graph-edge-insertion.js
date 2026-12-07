const { randomUUID } = require("crypto");
const { clone, equal } = require("./graph-clipboard-patch.js");
const { connectionRecords, validateClipboardPatch, cleanId } = require("./graph-clipboard-data.js");
const { resolveTagSelectionIdentity } = require("../tag-selection-identity.js");
const { isAutomaticInstanceLink } = require("../instance-general-link-service.js");

const VISIBLE_TAG_MESSAGE = "This tag is already in this graph. Create a new instance instead";
const fail = (reason, message) => ({ ok: false, reason, message });
const endpointId = node => cleanId(node && typeof node === "object" ? node.rawId ?? node.id : node);

/** Capture the persisted record, rather than a renderer object that can change. */
function captureInsertionEdge(data, edge) {
  if (!edge?.source || !edge?.target) return null;
  const source = endpointId(edge.source), target = endpointId(edge.target);
  let records = connectionRecords(data);
  if (edge.storageKind === "full_graph") {
    records = records.filter(record => ["full_graph", "full_graph_state"].includes(record.bucket)
      && String(record.row.id) === String(edge.id));
  } else {
    const buckets = edge.edgeKind === "instance_attr" ? ["tag_compositions", "instance_attr"]
      : edge.edgeKind === "permanent_attr" ? ["tag_permanent_attributes", "permanent_attr"]
        : ["tagged", "entry"].includes(edge.edgeKind) || edge.source._isEntry || edge.target._isEntry
          || edge.source.entityType === "entry" || edge.target.entityType === "entry" ? ["tag_entries"] : ["tag_parents"];
    records = records.filter(record => buckets.includes(record.bucket)
      && record.source === source && record.target === target
      && (edge.entry_id == null || cleanId(record.row.entry_id) === cleanId(edge.entry_id)));
  }
  if (records.length !== 1) return null;
  const record = records[0];
  return { bucket: record.bucket, row: clone(record.row), source, target, relationType: edge.relationType ?? record.name };
}

function generatedEdge(data, record) {
  if (isAutomaticInstanceLink(record.row)) return true;
  const family = data._metaProperties?.__tagstudio_family_relations;
  return (family?.materializations || []).some(row => cleanId(row.sourceTagId) === record.source
    && cleanId(row.targetTagId) === record.target
    && String(row.relationLabel || "").trim().toLowerCase() === record.name.toLowerCase());
}

/** Prepare a complete edit without mutating the database or allocating persisted nodes. */
function prepareEdgeInsertion(data, options) {
  const { edgeReference: ref, selection = {}, visibleTagIds = [] } = options || {};
  if (!ref) return fail("missing_edge", "This edge cannot be inserted into.");
  const records = connectionRecords(data).filter(record => record.bucket === ref.bucket && equal(record.row, ref.row));
  if (records.length !== 1) return fail("stale_edge", "The edge changed. Choose it again.");
  const record = records[0];
  if (generatedEdge(data, record)) return fail("generated_edge", "This generated relationship cannot be edited independently.");
  const source = cleanId(ref.source), target = cleanId(ref.target);
  const tagIds = new Set((data.tags || []).map(tag => cleanId(tag.id)));
  const entryIds = new Set((data.entries || []).map(entry => cleanId(entry.id)));
  const graphIds = new Set([...(data.full_graph?.nodes || []), ...(data.full_graph_state?.nodes || [])].map(node => cleanId(node.id)));
  const exists = id => tagIds.has(id) || entryIds.has(id) || graphIds.has(id);
  if (record.source !== source || record.target !== target || !exists(source) || !exists(target) || source === target) return fail("invalid_edge", "The edge endpoints are no longer valid.");
  const graphBucket = ["full_graph", "full_graph_state"].includes(record.bucket);
  if (!graphBucket) {
    const membership = record.bucket === "tag_entries";
    if (membership ? !(entryIds.has(source) && tagIds.has(target) || tagIds.has(source) && entryIds.has(target))
      : !tagIds.has(source) || !tagIds.has(target)) return fail("invalid_edge", "Invalid relationship endpoints.");
    if (["tag_compositions", "instance_attr"].includes(record.bucket) && !entryIds.has(cleanId(record.row.entry_id))) {
      return fail("invalid_edge", "The attribute Entry context no longer exists.");
    }
  }
  const identity = resolveTagSelectionIdentity(data.tags, selection.tagName, {
    preset: selection.presetName, forceNewInstance: !!selection.forceNewInstance
  });
  if (!identity) return fail("invalid_tag", "Choose a tag first.");
  const id = cleanId(identity.id);
  if (new Set(Array.from(visibleTagIds, cleanId)).has(id) || id === source || id === target) {
    return fail("visible_tag", VISIBLE_TAG_MESSAGE);
  }
  const relation = String(options.relationType ?? ref.relationType ?? record.name).trim() || "()";
  const next = clone(data);
  if (!identity.existing) {
    next.tags.push({ id, name: identity.name, shorthand: null, preset: identity.preset || null,
      properties: identity.preset ? { __preset: identity.preset } : {} });
  }
  const rows = graphBucket ? next[record.bucket].edges : next[record.bucket];
  const index = rows.findIndex(row => equal(row, ref.row));
  const properties = clone(record.row.properties || {});
  // These fields encode membership projection, not user metadata for both halves.
  delete properties.__direction;
  if (Object.hasOwn(properties, "relationType")) properties.relationType = relation;
  if (Object.hasOwn(properties, "label")) properties.label = relation;
  if (graphBucket && record.row.relation_type === "()") delete properties.direction;
  const segments = [[source, id], [id, target]];
  const replacements = [];
  for (const [from, to] of segments) {
    let row;
    if (graphBucket) {
      let storageType = record.row.relation_type;
      const props = clone(properties);
      let sourceId = from, targetId = to;
      if (["is_a", "()"].includes(storageType)) {
        storageType = entryIds.has(from) || entryIds.has(to) ? "()" : "is_a";
        if (storageType === "()" && entryIds.has(to)) {
          sourceId = to; targetId = from; props.direction = "incoming";
        }
        props.relationType = relation;
        if (Object.hasOwn(props, "label")) props.label = relation;
      } else {
        storageType = relation;
        if (Object.hasOwn(props, "relationType")) props.relationType = relation;
        if (Object.hasOwn(props, "label")) props.label = relation;
      }
      row = { ...clone(record.row), id: randomUUID(), source_id: sourceId, target_id: targetId,
        relation_type: storageType, properties: props };
      replacements.push(row);
    } else if (record.bucket === "tag_entries") {
      if (entryIds.has(from) || entryIds.has(to)) {
        row = { ...clone(record.row), id: randomUUID(), entry_id: entryIds.has(from) ? from : to,
          tag_id: entryIds.has(from) ? to : from, direction: entryIds.has(from) ? "outgoing" : "incoming",
          relationType: relation === "()" ? "" : relation, label: relation === "()" ? "" : relation, properties: clone(properties) };
        replacements.push(row);
      } else {
        next.tag_parents ||= [];
        next.tag_parents.push({ id: randomUUID(), parent_id: from, child_id: to,
          relationType: relation, label: relation, properties: clone(properties) });
      }
    } else if (record.bucket === "tag_parents") {
      row = { ...clone(record.row), id: randomUUID(), parent_id: from, child_id: to,
        relationType: relation, label: relation, properties: clone(properties) };
      replacements.push(row);
    } else {
      row = { ...clone(record.row), id: randomUUID(), rel_type: relation, properties: clone(properties) };
      if (Object.hasOwn(row, "subject_id")) { row.subject_id = from; row.attribute_id = to; }
      else { row.parent_id = from; row.child_id = to; }
      replacements.push(row);
    }
  }
  rows.splice(index, 1, ...replacements);
  const allRecords = connectionRecords(next);
  for (const [from, to] of segments) {
    const matches = allRecords.filter(candidate => candidate.source === from && candidate.target === to
      && candidate.name.toLowerCase() === relation.toLowerCase()
      && (record.row.entry_id == null || candidate.row.entry_id == null
        || cleanId(candidate.row.entry_id) === cleanId(record.row.entry_id)));
    if (matches.length > 1) return fail("duplicate_connection", "The selected tag already has one of these connections.");
  }
  try { validateClipboardPatch(data, next); }
  catch (error) { return fail("invalid_connection", error.message); }
  return { ok: true, data: next, tagId: id, created: !identity.existing, message: `Inserted tag "${identity.name}".` };
}

module.exports = { captureInsertionEdge, prepareEdgeInsertion, VISIBLE_TAG_MESSAGE };
