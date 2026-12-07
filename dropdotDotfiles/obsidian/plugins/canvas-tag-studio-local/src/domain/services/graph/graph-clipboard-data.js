const { newNodeProperties } = require("../../node-created-at.js");
const { randomUUID } = require("crypto");
const { tagPreset } = require("../preset-tag-duplicate-service.js");
const { isAutomaticInstanceLink, CUT_INSTANCE_SUPPRESSIONS } = require("../instance-general-link-service.js");
const { graphRelationName, relationName } = require("../global-relation-rename-service.js");
const { clone, equal, stable } = require("./graph-clipboard-patch.js");
const { validateCanvasEntryPatch } = require("./canvas-entry-lifecycle.js");
const cleanId = value => String(value ?? "").replace(/^(tag|entry|graph):/, "");
const graphBucket = bucket => bucket === "full_graph" || bucket === "full_graph_state";

function connectionRecords(data) {
  const records = [];
  const add = (bucket, row, source, target, name) => records.push({ bucket, row, source: cleanId(source), target: cleanId(target), name });
  for (const bucket of ["full_graph", "full_graph_state"]) {
    for (const row of data[bucket]?.edges || []) {
      const incoming = row.relation_type === "()" && row.properties?.direction === "incoming";
      add(bucket, row, incoming ? row.target_id : row.source_id, incoming ? row.source_id : row.target_id, graphRelationName(row));
    }
  }
  for (const row of data.tag_parents || []) add("tag_parents", row, row.parent_id, row.child_id, relationName(row.relationType ?? row.label, "is_a"));
  for (const row of data.tag_entries || []) {
    const incoming = row.direction === "incoming" || row.properties?.__direction === "incoming";
    add("tag_entries", row, incoming ? row.tag_id : row.entry_id, incoming ? row.entry_id : row.tag_id, relationName(row.relationType ?? row.label));
  }
  for (const bucket of ["tag_compositions", "instance_attr", "tag_permanent_attributes", "permanent_attr"]) {
    for (const row of data[bucket] || []) add(bucket, row, row.subject_id ?? row.parent_id, row.attribute_id ?? row.child_id, relationName(row.rel_type ?? row.relationType));
  }
  return records;
}

function captureTagSubtree(data, sourceId, options = {}) {
  sourceId = cleanId(sourceId);
  const tags = new Map((data.tags || []).map(tag => [String(tag.id), tag]));
  if (!tags.has(sourceId)) throw new Error("Select exactly one persisted Tag node.");
  const connections = connectionRecords(data).filter(record =>
    (!options.relationType || record.name.toLowerCase() === options.relationType.toLowerCase())
    && (!options.allowedIds || options.allowedIds.has(record.source) && options.allowedIds.has(record.target)));
  const outgoing = new Map();
  for (const record of connections) {
    if (!tags.has(record.source) || !tags.has(record.target) || isAutomaticInstanceLink(record.row)) continue;
    if (!outgoing.has(record.source)) outgoing.set(record.source, []);
    outgoing.get(record.source).push(record.target);
  }
  const ids = new Set([sourceId]), queue = [sourceId];
  for (let index = 0; index < queue.length; index++) {
    for (const id of outgoing.get(queue[index]) || []) if (!ids.has(id)) { ids.add(id); queue.push(id); }
  }
  const incomingNames = [...new Map(connections.filter(record => record.target === sourceId && !ids.has(record.source)
    && !isAutomaticInstanceLink(record.row)).map(record => [record.name.toLowerCase(), record.name])).values()];
  return clone({ ...(options.relationType ? { relationType: options.relationType } : {}), sourceId, ids: [...ids], tags: [...ids].map(id => tags.get(id)), incomingNames,
    aliases: (data.tag_aliases || []).filter(row => ids.has(cleanId(row.tag_id))),
    records: connections.filter(record => ids.has(record.source) && ids.has(record.target) && !isAutomaticInstanceLink(record.row)),
    nodes: ["full_graph", "full_graph_state"].flatMap(bucket => (data[bucket]?.nodes || []).filter(node => ids.has(cleanId(node.id))).map(row => ({ bucket, row }))),
    family: data._metaProperties?.__tagstudio_family_relations ? {
      definitions: (data._metaProperties.__tagstudio_family_relations.definitions || []).filter(row =>
        (!options.relationType || relationName(row.relationLabel).toLowerCase() === options.relationType.toLowerCase()) && (!row.sourceTagId || ids.has(cleanId(row.sourceTagId))) && (!row.targetTagId || ids.has(cleanId(row.targetTagId)))),
      materializations: (data._metaProperties.__tagstudio_family_relations.materializations || []).filter(row => (!options.relationType || relationName(row.relationLabel).toLowerCase() === options.relationType.toLowerCase()) && ids.has(cleanId(row.sourceTagId)) && ids.has(cleanId(row.targetTagId)))
    } : null });
}

function familyEndpointMatches(tag, signature, exactId) {
  if (!signature) return tag && String(tag.id) === cleanId(exactId);
  if (!tag) return false;
  try {
    const identity = JSON.parse(signature);
    return identity.label === (String(tag.label || "").trim() || "Tag") && (identity.values || []).every(item => {
      const properties = item.key === "id" || item.key === "name" ? tag : tag.properties || {};
      return Object.hasOwn(properties, item.key) && equal(properties[item.key], item.value);
    });
  } catch (_) { return false; }
}
function definitionMatches(definition, source, target, name, tags) {
  return relationName(definition.relationLabel).toLowerCase() === name.toLowerCase()
    && familyEndpointMatches(tags.get(source), definition.sourceFamilySignature || definition.familySignature, definition.sourceTagId)
    && familyEndpointMatches(tags.get(target), definition.targetFamilySignature, definition.targetTagId);
}

function removeConnections(data, predicate) {
  const removed = connectionRecords(data).filter(predicate);
  for (const bucket of new Set(removed.map(record => record.bucket))) {
    const rows = new Set(removed.filter(record => record.bucket === bucket).map(record => record.row));
    if (graphBucket(bucket)) data[bucket].edges = data[bucket].edges.filter(row => !rows.has(row));
    else data[bucket] = data[bucket].filter(row => !rows.has(row));
  }
  return removed;
}

function prepareTagCut(data, snapshot) {
  const next = clone(data), ids = new Set(snapshot.ids);
  const entries = new Set((data.entries || []).map(row => String(row.id)));
  const removed = removeConnections(next, record =>
    (!snapshot.relationType || record.name.toLowerCase() === snapshot.relationType.toLowerCase()) && (
    isAutomaticInstanceLink(record.row) && (ids.has(record.source) || ids.has(record.target))
    || record.target === snapshot.sourceId && !ids.has(record.source)
    || record.source === snapshot.sourceId && entries.has(record.target)));
  next._metaProperties = next._metaProperties || {};
  if (!snapshot.relationType) next._metaProperties[CUT_INSTANCE_SUPPRESSIONS] = [...new Set([...(next._metaProperties[CUT_INSTANCE_SUPPRESSIONS] || []), ...ids])];
  // Exact managed definitions must not rematerialize an attachment just cut.
  const family = next._metaProperties.__tagstudio_family_relations;
  const tags = new Map((data.tags || []).map(tag => [String(tag.id), tag]));
  const matches = row => removed.some(record => record.source === cleanId(row.sourceTagId)
    && record.target === cleanId(row.targetTagId) && record.name.toLowerCase() === relationName(row.relationLabel).toLowerCase());
  if (family) {
    const removedDefinitions = (family.definitions || []).filter(row => removed.some(record => definitionMatches(row, record.source, record.target, record.name, tags)));
    const managed = (source, target, name) => removedDefinitions.some(definition => definitionMatches(definition, source, target, name, tags));
    // A shared definition owns all its materializations. Remove that definition
    // and its managed edges together so later family reconciliation cannot undo cut.
    family.materializations = (family.materializations || []).filter(row => !matches(row) && !managed(cleanId(row.sourceTagId), cleanId(row.targetTagId), relationName(row.relationLabel)));
    family.definitions = (family.definitions || []).filter(row => !removedDefinitions.includes(row));
    removeConnections(next, record => managed(record.source, record.target, record.name));
  }
  return next;
}

function appendRecord(data, bucket, row, reusedEndpoints) {
  const rows = graphBucket(bucket) ? data[bucket].edges : (data[bucket] = data[bucket] || []);
  if (reusedEndpoints) {
    const withoutId = value => { const copy = { ...value }; delete copy.id; return copy; };
    if (rows.some(value => equal(withoutId(value), withoutId(row)))) return;
  }
  rows.push(row);
}

/** Limit copied records to the fixed-relation subtree at the target surface. */
function restrictTagClipboard(clipboard, relationType) {
  if (!relationType || clipboard.snapshot.relationType === relationType) return clipboard;
  if (clipboard.mode === "cut") {
    // Existing cut identities and their other stored internal edges remain in
    // place. Only the new root attachment is owned by the destination surface.
    return { ...clipboard, snapshot: { ...clipboard.snapshot, relationType } };
  }
  const snapshot = clipboard.snapshot;
  const data = { tags: snapshot.tags, tag_parents: [], tag_entries: [],
    full_graph: { nodes: [], edges: [] }, full_graph_state: { nodes: [], edges: [] },
    tag_aliases: snapshot.aliases || [],
    _metaProperties: snapshot.family ? { __tagstudio_family_relations: snapshot.family } : {} };
  for (const { bucket, row } of snapshot.records) {
    if (bucket === "full_graph" || bucket === "full_graph_state") data[bucket].edges.push(row);
    else if (Array.isArray(data[bucket])) data[bucket].push(row);
  }
  for (const { bucket, row } of snapshot.nodes) data[bucket].nodes.push(row);
  return { ...clipboard, snapshot: captureTagSubtree(data, snapshot.sourceId, { relationType }) };
}

function prepareTagPaste(data, clipboard, destinationId, relationshipType, createId = randomUUID, options = {}) {
  const next = clone(data), snapshot = clipboard.snapshot;
  const link = options.link && clipboard.mode !== "cut";
  next.full_graph = next.full_graph || { nodes: [], edges: [], labels: ["Tag", "Entry"] };
  next._metaProperties = next._metaProperties || {};
  const tags = new Map((next.tags || []).map(tag => [String(tag.id), tag]));
  const entries = new Set((next.entries || []).map(entry => String(entry.id)));
  if (destinationId != null && !tags.has(destinationId) && !entries.has(destinationId)) throw new Error("Select a Tag or Entry destination, or paste into empty space.");
  const mapping = new Map();
  for (const tag of snapshot.tags) {
    const oldId = String(tag.id);
    if (clipboard.mode === "cut" || link || tagPreset(tag)) {
      if (!tags.has(oldId)) throw new Error("A clipboard Tag no longer exists. Copy or cut it again.");
      if (clipboard.mode === "copy" && tagPreset(tags.get(oldId)) !== tagPreset(tag)) throw new Error("A clipboard preset has changed. Copy it again.");
      mapping.set(oldId, oldId);
    } else mapping.set(oldId, createId());
  }
  const rootId = mapping.get(snapshot.sourceId);
  if (destinationId === rootId || clipboard.mode === "cut" && snapshot.ids.includes(destinationId)) throw new Error("Cannot paste a cut subtree beneath itself or a descendant.");
  const remap = value => {
    const id = mapping.get(cleanId(value));
    if (!id) return value;
    const prefix = String(value).match(/^(tag|entry|graph):/);
    return prefix ? `${prefix[0]}${id}` : id;
  };
  if (clipboard.mode === "copy" && !link) {
    for (const tag of snapshot.tags) {
      if (mapping.get(String(tag.id)) === String(tag.id)) continue;
      const copied = { ...clone(tag), id: remap(tag.id), properties: newNodeProperties(tag.properties) };
      if (copied.disambiguation_id) copied.disambiguation_id = remap(copied.disambiguation_id);
      next.tags.push(copied);
    }
    for (const { bucket, row: node } of snapshot.nodes) if (remap(node.id) !== node.id) next[bucket].nodes.push({ ...clone(node), id: remap(node.id), properties: newNodeProperties(node.properties) });
    for (const original of snapshot.aliases || []) if (remap(original.tag_id) !== original.tag_id) {
      next.tag_aliases ||= [];
      next.tag_aliases.push({ ...clone(original), tag_id: remap(original.tag_id) });
    }
    const copiedEdgeIds = new Map();
    for (const record of snapshot.records) {
      const row = clone(record.row);
      const reused = remap(record.source) === record.source && remap(record.target) === record.target;
      for (const field of ["source_id", "target_id", "parent_id", "child_id", "subject_id", "attribute_id"]) if (Object.hasOwn(row, field)) row[field] = remap(row[field]);
      if (row.id != null) {
        if (!copiedEdgeIds.has(String(row.id))) copiedEdgeIds.set(String(row.id), createId());
        row.id = copiedEdgeIds.get(String(row.id));
      }
      appendRecord(next, record.bucket, row, reused);
    }
    const family = next._metaProperties.__tagstudio_family_relations;
    if (family && snapshot.family) for (const field of ["definitions", "materializations"]) {
      family[field] = family[field] || [];
      for (const original of snapshot.family[field]) {
        const copied = { ...clone(original), sourceTagId: remap(original.sourceTagId), targetTagId: remap(original.targetTagId) };
        if (!family[field].some(row => equal(row, copied))) family[field].push(copied);
      }
    }
  } else if (clipboard.mode === "cut") {
    // Shared descendants keep their other parents. Only the cut root changes attachment.
    removeConnections(next, record => (!snapshot.relationType || record.name.toLowerCase() === snapshot.relationType.toLowerCase()) && (
      record.target === rootId && !snapshot.ids.includes(record.source)
      && !isAutomaticInstanceLink(record.row) || record.source === rootId && entries.has(record.target)));
    next._metaProperties[CUT_INSTANCE_SUPPRESSIONS] = (next._metaProperties[CUT_INSTANCE_SUPPRESSIONS] || []).filter(id => !snapshot.ids.includes(id));
  }
  if (destinationId != null) {
    const type = relationName(relationshipType);
    const equivalent = connectionRecords(next).some(record => record.source === destinationId && record.target === rootId
      && record.name.toLowerCase() === type.toLowerCase() && !Object.keys(record.row.properties || {}).length);
    if (!equivalent) {
      if (tags.has(destinationId)) {
        next.tag_parents.push({ parent_id: destinationId, child_id: rootId, relationType: type, properties: {} });
        next.full_graph.edges.push({ id: createId(), source_id: destinationId, target_id: rootId, relation_type: "is_a", properties: { relationType: type } });
      } else {
        next.tag_entries.push({ entry_id: destinationId, tag_id: rootId, relationType: type, direction: "outgoing", properties: {} });
        next.full_graph.edges.push({ id: createId(), source_id: destinationId, target_id: rootId, relation_type: "()", properties: { relationType: type } });
      }
      if (next.full_graph_state) next.full_graph_state.edges.push(clone(next.full_graph.edges.at(-1)));
    }
  }
  return { data: next, rootId, ids: [...mapping.values()] };
}

/** Entry attachment traversal is deliberately different from Tag subtree traversal:
 * membership seeds either direction, instances expand outgoing, presets are leaves.
 * Entry-scoped attribute rows belonging to another card never cross this boundary.
 */
function captureEntryAttachments(data, sourceId) {
  sourceId = cleanId(sourceId);
  const entry = (data.entries || []).find(row => String(row.id) === sourceId);
  if (!entry) throw new Error("Select exactly one persisted Entry/card.");
  const tags = new Map((data.tags || []).map(tag => [String(tag.id), tag]));
  const records = connectionRecords(data).filter(record => !isAutomaticInstanceLink(record.row)
    && (record.row.entry_id == null || cleanId(record.row.entry_id) === sourceId));
  const ids = new Set(), queue = [];
  const include = id => { if (tags.has(id) && !ids.has(id)) { ids.add(id); queue.push(id); } };
  for (const record of records) {
    if (record.source === sourceId) include(record.target);
    if (record.target === sourceId) include(record.source);
    if (cleanId(record.row.entry_id) === sourceId) { include(record.source); include(record.target); }
  }
  for (const row of data.tag_entry_attribute_flags || []) if (cleanId(row.entry_id) === sourceId) include(cleanId(row.tag_id));
  const outgoing = new Map();
  for (const record of records) {
    if (!tags.has(record.source) || !tags.has(record.target)) continue;
    if (!outgoing.has(record.source)) outgoing.set(record.source, []);
    outgoing.get(record.source).push(record.target);
  }
  for (let i = 0; i < queue.length; i++) {
    if (tagPreset(tags.get(queue[i]))) continue;
    for (const target of outgoing.get(queue[i]) || []) include(target);
  }
  const endpoints = new Set([sourceId, ...ids]);
  const family = data._metaProperties?.__tagstudio_family_relations;
  return clone({ sourceId, entry, ids: [...ids], tags: [...ids].map(id => tags.get(id)),
    records: records.filter(record => endpoints.has(record.source) && endpoints.has(record.target)),
    nodes: ["full_graph", "full_graph_state"].flatMap(bucket => (data[bucket]?.nodes || [])
      .filter(row => ids.has(cleanId(row.id))).map(row => ({ bucket, row }))),
    fields: (data.fields || []).filter(row => cleanId(row.entry_id) === sourceId),
    flags: (data.tag_entry_attribute_flags || []).filter(row => cleanId(row.entry_id) === sourceId),
    aliases: (data.tag_aliases || []).filter(row => ids.has(cleanId(row.tag_id))),
    // Shared family definitions already exist. Only exact local definitions
    // need copying; cloning a family signature would change unrelated cards.
    family: family ? {
      definitions: (family.definitions || []).filter(row => ids.has(cleanId(row.sourceTagId)) && ids.has(cleanId(row.targetTagId))
        && !row.familySignature && !row.sourceFamilySignature && !row.targetFamilySignature),
      materializations: (family.materializations || []).filter(row => ids.has(cleanId(row.sourceTagId)) && ids.has(cleanId(row.targetTagId)))
    } : null });
}

function prepareEntryCut(data, snapshot) {
  const next = clone(data), sourceId = snapshot.sourceId;
  if (!(next.entries || []).some(row => String(row.id) === sourceId)) throw new Error("The source Entry no longer exists.");
  if (!equal(captureEntryAttachments(data, sourceId), snapshot)) throw new Error("The source attachments changed before they could be cut. Cut again.");
  const owned = new Set(snapshot.records.map(record => `${record.bucket}:${stable(record.row)}`));
  removeConnections(next, record => owned.has(`${record.bucket}:${stable(record.row)}`) && (
    record.source === sourceId || record.target === sourceId || cleanId(record.row.entry_id) === sourceId));
  next.fields = (next.fields || []).filter(row => cleanId(row.entry_id) !== sourceId);
  next.tag_entry_attribute_flags = (next.tag_entry_attribute_flags || []).filter(row => cleanId(row.entry_id) !== sourceId);
  return next;
}

function prepareEntryPaste(data, clipboard, destinationIds, createId = randomUUID, options = {}) {
  const next = clone(data), snapshot = clipboard.snapshot;
  const link = options.link && clipboard.mode !== "cut";
  const destinations = [...new Set((destinationIds || []).map(cleanId))];
  if (!destinations.length || clipboard.mode === "cut" && destinations.length !== 1) {
    throw new Error(clipboard.mode === "cut" ? "Select one destination Entry/card for cut data." : "Select at least one destination Entry/card.");
  }
  const entries = new Set((next.entries || []).map(row => String(row.id)));
  if (options.allowTagDestination) for (const tag of next.tags || []) entries.add(String(tag.id));
  if (destinations.some(id => !entries.has(id))) throw new Error("Select persisted Entry/card destinations.");
  const tags = new Map((next.tags || []).map(tag => [String(tag.id), tag]));
  for (const tag of snapshot.tags) {
    const current = tags.get(String(tag.id));
    if ((clipboard.mode === "cut" || link || tagPreset(tag)) && !current) throw new Error("A clipboard node no longer exists. Copy or cut it again.");
    if (tagPreset(tag) && (tagPreset(current) !== tagPreset(tag) || current.name !== tag.name)) throw new Error("A clipboard preset has changed. Copy it again.");
    if (clipboard.mode === "cut" && tagPreset(current) !== tagPreset(tag)) throw new Error("A cut node's instance identity has changed.");
  }
  next.tags ||= [];
  next.full_graph ||= { nodes: [], edges: [], labels: ["Tag", "Entry"] };
  const pastedIds = [];
  for (const destinationId of destinations) {
    const mapping = new Map([[snapshot.sourceId, destinationId]]);
    for (const tag of snapshot.tags) mapping.set(String(tag.id), clipboard.mode === "cut" || link || tagPreset(tag) ? String(tag.id) : createId());
    const remap = value => {
      const id = mapping.get(cleanId(value));
      if (!id) return value;
      const prefix = String(value).match(/^(tag|entry|graph):/);
      return prefix ? `${prefix[0]}${id}` : id;
    };
    for (const tag of snapshot.tags) {
      const id = mapping.get(String(tag.id));
      pastedIds.push(id);
      if (id === String(tag.id)) continue;
      const copied = { ...clone(tag), id, properties: newNodeProperties(tag.properties) };
      if (copied.disambiguation_id) copied.disambiguation_id = remap(copied.disambiguation_id);
      next.tags.push(copied);
    }
    for (const { bucket, row } of snapshot.nodes) if (remap(row.id) !== row.id) {
      next[bucket] ||= { nodes: [], edges: [] };
      next[bucket].nodes.push({ ...clone(row), id: remap(row.id), properties: newNodeProperties(row.properties) });
    }
    const edgeIds = new Map();
    for (const record of snapshot.records) {
      const row = clone(record.row);
      const scoped = cleanId(row.entry_id) === snapshot.sourceId || options.allowTagDestination && record.moveWithRoot;
      // Moves and reference pastes only attach the root/scoped rows. Existing
      // shared internal edges retain their current values and identities.
      if ((clipboard.mode === "cut" || link) && record.source !== snapshot.sourceId && record.target !== snapshot.sourceId && !scoped) continue;
      for (const field of ["entry_id", "tag_id", "source_id", "target_id", "parent_id", "child_id", "subject_id", "attribute_id"]) {
        if (Object.hasOwn(row, field)) row[field] = remap(row[field]);
      }
      if (row.id != null && clipboard.mode === "copy") {
        if (!edgeIds.has(String(row.id))) edgeIds.set(String(row.id), createId());
        row.id = edgeIds.get(String(row.id));
      }
      if (graphBucket(record.bucket)) next[record.bucket] ||= { nodes: [], edges: [] };
      appendRecord(next, record.bucket, row, true);
    }
    for (const original of snapshot.fields) {
      next.fields = (next.fields || []).filter(row => !(cleanId(row.entry_id) === destinationId && row.key === original.key));
      next.fields.push({ ...clone(original), entry_id: destinationId });
    }
    for (const original of snapshot.flags) {
      const tagId = remap(original.tag_id);
      next.tag_entry_attribute_flags = (next.tag_entry_attribute_flags || []).filter(row => !(cleanId(row.entry_id) === destinationId && cleanId(row.tag_id) === cleanId(tagId)));
      next.tag_entry_attribute_flags.push({ ...clone(original), entry_id: destinationId, tag_id: tagId });
    }
    if (clipboard.mode === "copy") {
      for (const original of snapshot.aliases) if (remap(original.tag_id) !== original.tag_id) {
        appendRecord(next, "tag_aliases", { ...clone(original), tag_id: remap(original.tag_id) }, true);
      }
      const rootFamilyRecord = row => cleanId(row.sourceTagId) === snapshot.sourceId || cleanId(row.targetTagId) === snapshot.sourceId;
      if (snapshot.family && (!link || ["definitions", "materializations"].some(field => snapshot.family[field].some(rootFamilyRecord)))) {
        next._metaProperties ||= {};
        const family = next._metaProperties.__tagstudio_family_relations ||= { definitions: [], materializations: [] };
        for (const field of ["definitions", "materializations"]) for (const original of snapshot.family[field]) {
          if (link && !rootFamilyRecord(original)) continue;
          family[field] ||= [];
          const row = { ...clone(original), sourceTagId: remap(original.sourceTagId), targetTagId: remap(original.targetTagId) };
          if (!family[field].some(existing => equal(existing, row))) family[field].push(row);
        }
      }
    }
  }
  return { data: next, ids: pastedIds, destinationIds: destinations };
}

/** A branch has a root endpoint, but never owns or clones that root node. */
function captureNodeBranch(data, sourceId, options = {}) {
  sourceId = cleanId(sourceId);
  const sourceTag = (data.tags || []).find(row => String(row.id) === sourceId);
  const sourceEntry = (data.entries || []).find(row => String(row.id) === sourceId);
  if (!sourceTag && !sourceEntry) throw new Error("Select one persisted Tag or Entry node.");
  // Reuse normal directed subtree traversal. A temporary traversal seed lets
  // Entry roots participate without making them clipboard-owned descendants.
  const traversal = { ...data, tags: sourceTag ? data.tags : [...(data.tags || []), { id: sourceId }] };
  const sourceEntryId = sourceEntry ? sourceId : options.entryId != null ? cleanId(options.entryId) : null;
  if (sourceEntryId && !(data.entries || []).some(entry => String(entry.id) === sourceEntryId)) throw new Error("The source card context no longer exists.");
  for (const bucket of ["tag_compositions", "instance_attr"]) traversal[bucket] = (data[bucket] || [])
    .filter(row => row.entry_id == null || cleanId(row.entry_id) === (sourceEntryId || sourceId));
  const snapshot = captureTagSubtree(traversal, sourceId, options);
  const ids = new Set(snapshot.ids.filter(id => id !== sourceId));
  snapshot.ids = [...ids];
  snapshot.tags = snapshot.tags.filter(row => String(row.id) !== sourceId);
  snapshot.nodes = snapshot.nodes.filter(({ row }) => cleanId(row.id) !== sourceId);
  snapshot.records = snapshot.records.filter(record => record.target !== sourceId
    && ids.has(record.target) && (record.source === sourceId || ids.has(record.source)));
  if (!snapshot.records.some(record => record.source === sourceId)) throw new Error("The selected node has no outgoing branch to copy or cut.");
  // Restrict the snapshot to nodes actually reachable without going back into
  // the root (including aliases), and leave all root scalar data behind.
  snapshot.aliases = clone((data.tag_aliases || []).filter(row => ids.has(cleanId(row.tag_id))));
  snapshot.fields = []; snapshot.flags = [];
  snapshot.sourceType = sourceTag ? "tag" : "entry";
  if (sourceTag && sourceEntryId) snapshot.sourceEntryId = sourceEntryId;
  snapshot.incomingNames = [];
  const tags = new Map((data.tags || []).map(tag => [String(tag.id), tag]));
  const definitions = data._metaProperties?.__tagstudio_family_relations?.definitions || [];
  // Snapshot managed relations as exact pairs: substituting the root must not
  // inherit its family identity or broaden the destination's family rules.
  snapshot.family = { definitions: [], materializations: [] };
  for (const record of snapshot.records) {
    if (!definitions.some(definition => definitionMatches(definition, record.source, record.target, record.name, tags))) continue;
    const row = { sourceTagId: record.source, targetTagId: record.target, relationLabel: record.name,
      properties: clone(record.row.properties || {}) };
    if (!snapshot.family.definitions.some(item => equal(item, row))) snapshot.family.definitions.push(row);
  }
  if (!snapshot.family.definitions.length) snapshot.family = null;
  return snapshot;
}

function prepareBranchCut(data, snapshot) {
  const next = clone(data), owned = new Set(snapshot.records.filter(record => record.source === snapshot.sourceId
    || cleanId(record.row.entry_id) === (snapshot.sourceEntryId || snapshot.sourceId)).map(record => `${record.bucket}:${stable(record.row)}`));
  const removed = removeConnections(next, record => owned.has(`${record.bucket}:${stable(record.row)}`));
  if (!removed.length) throw new Error("The source branch changed. Cut it again.");
  const family = next._metaProperties?.__tagstudio_family_relations;
  if (family) {
    const tags = new Map((data.tags || []).map(tag => [String(tag.id), tag]));
    const affected = (family.definitions || []).filter(definition => removed.some(record => definitionMatches(definition,
      record.source, record.target, record.name, tags)));
    family.definitions = (family.definitions || []).filter(definition => !affected.includes(definition));
    // Retain other materialized pairs as exact definitions rather than
    // deleting a shared definition's unrelated edges or recreating the cut.
    for (const record of connectionRecords(next)) if (affected.some(definition => definitionMatches(definition,
      record.source, record.target, record.name, tags))) {
      const row = { sourceFamilySignature: null, targetFamilySignature: null, sourceTagId: record.source,
        targetTagId: record.target, relationLabel: record.name, properties: clone(record.row.properties || {}) };
      if (!family.definitions.some(item => equal(item, row))) family.definitions.push(row);
    }
    family.materializations = (family.materializations || []).filter(row => !removed.some(record => record.source === cleanId(row.sourceTagId)
      && record.target === cleanId(row.targetTagId) && record.name.toLowerCase() === relationName(row.relationLabel).toLowerCase()));
  }
  return next;
}

function prepareBranchPaste(data, clipboard, destinationId, createId = randomUUID, relationType = null, options = {}) {
  destinationId = cleanId(destinationId);
  const destinationTag = (data.tags || []).some(row => String(row.id) === destinationId);
  if (!destinationId || !destinationTag && !(data.entries || []).some(row => String(row.id) === destinationId)) {
    throw new Error("Select one persisted Tag or Entry destination for the branch.");
  }
  if (clipboard.mode === "cut" && clipboard.snapshot.ids.includes(destinationId)) throw new Error("Cannot move a branch beneath one of its descendants.");
  let snapshot = clone(clipboard.snapshot);
  if (relationType && clipboard.mode === "copy") {
    // Recompute destination fixed-relation scope from the immutable snapshot.
    const scoped = { tags: [...snapshot.tags, { id: snapshot.sourceId }], entries: snapshot.sourceEntryId ? [{ id: snapshot.sourceEntryId }] : [], full_graph: { nodes: [], edges: [] },
      _metaProperties: { __tagstudio_family_relations: snapshot.family }, tag_aliases: snapshot.aliases };
    for (const { bucket, row } of snapshot.records) {
      if (graphBucket(bucket)) { scoped[bucket] ||= { nodes: [], edges: [] }; scoped[bucket].edges.push(row); }
      else (scoped[bucket] ||= []).push(row);
    }
    for (const { bucket, row } of snapshot.nodes) { scoped[bucket] ||= { nodes: [], edges: [] }; scoped[bucket].nodes.push(row); }
    snapshot = captureNodeBranch(scoped, snapshot.sourceId, { relationType, entryId: snapshot.sourceEntryId });
  }
  const root = snapshot.sourceId;
  const destinationEntryId = destinationTag && snapshot.sourceEntryId
    ? cleanId(options.destinationEntryId || snapshot.sourceEntryId) : null;
  if (destinationEntryId && !(data.entries || []).some(entry => String(entry.id) === destinationEntryId)) throw new Error("The destination card context no longer exists.");
  snapshot.records = snapshot.records.map(record => {
    record.moveWithRoot = cleanId(record.row.entry_id) === (snapshot.sourceEntryId || root);
    const row = clone(record.row);
    // The card owns scoped attributes even when their selected root is a Tag.
    // Use the omitted root as the remapping endpoint before translating storage.
    if (record.moveWithRoot) row.entry_id = root;
    if (record.source === root) {
      if (graphBucket(record.bucket)) {
        row.source_id = root; row.target_id = record.target;
        row.relation_type = destinationTag ? "is_a" : "()";
        row.properties = { ...row.properties, relationType: record.name };
        delete row.properties.direction;
      } else if (!destinationTag || ["tag_parents", "tag_entries"].includes(record.bucket)) {
        return { ...record, bucket: destinationTag ? "tag_parents" : "tag_entries", row: destinationTag
          ? { parent_id: root, child_id: record.target, relationType: record.name, properties: clone(row.properties || {}) }
          : { entry_id: root, tag_id: record.target, relationType: record.name, direction: "outgoing", properties: clone(row.properties || {}) } };
      } else {
        for (const field of ["subject_id", "parent_id"]) if (Object.hasOwn(row, field)) row[field] = root;
      }
    }
    if (destinationEntryId && record.moveWithRoot) {
      row.entry_id = destinationEntryId;
    } else if (destinationTag && cleanId(row.entry_id) === root) {
      delete row.entry_id;
      return { ...record, bucket: "tag_permanent_attributes", row };
    }
    return { ...record, row };
  });
  // An Entry cannot be a tag-family endpoint. Internal managed definitions
  // still transfer; Tag destinations substitute the omitted root normally.
  if (!destinationTag && snapshot.family) snapshot.family.definitions = snapshot.family.definitions.filter(row => cleanId(row.sourceTagId) !== root);
  if (snapshot.family && !snapshot.family.definitions.length) snapshot.family = null;
  const result = prepareEntryPaste(data, { ...clipboard, snapshot }, [destinationId], createId, { ...options, allowTagDestination: true });
  if (clipboard.mode === "cut" && snapshot.family?.definitions.length) {
    result.data._metaProperties ||= {};
    const family = result.data._metaProperties.__tagstudio_family_relations ||= { definitions: [], materializations: [] };
    for (const original of snapshot.family.definitions) if (cleanId(original.sourceTagId) === root) {
      const row = { ...clone(original), sourceTagId: destinationId };
      if (!family.definitions.some(item => equal(item, row))) family.definitions.push(row);
    }
  }
  return result;
}

// Never let history remove a new Tag that somebody has subsequently connected.
function validateClipboardPatch(before, after) {
  validateCanvasEntryPatch(before, after);
  const oldIds = new Set((before.tags || []).map(tag => String(tag.id)));
  const tagIds = new Set((after.tags || []).map(tag => String(tag.id)));
  const deleted = new Set([...oldIds].filter(id => !tagIds.has(id)));
  const remainingIds = new Set([...tagIds, ...(after.entries || []).map(row => String(row.id)),
    ...["full_graph", "full_graph_state"].flatMap(bucket => (after[bucket]?.nodes || []).map(row => cleanId(row.id)))]);
  const oldEndpoints = [...oldIds, ...(before.entries || []).map(row => String(row.id)),
    ...["full_graph", "full_graph_state"].flatMap(bucket => (before[bucket]?.nodes || []).map(row => cleanId(row.id)))];
  const deletedEndpoints = new Set(oldEndpoints.filter(id => !remainingIds.has(id)));
  if (connectionRecords(after).some(record => deletedEndpoints.has(record.source) || deletedEndpoints.has(record.target))) {
    throw new Error("Graph history conflicts with a newer connection to a removed node.");
  }
  if ((after.fields || []).some(row => deletedEndpoints.has(String(row.entry_id)))
    || (after.tag_entry_attribute_flags || []).some(row => deletedEndpoints.has(String(row.entry_id)))) {
    throw new Error("Graph history conflicts with a newer Entry reference.");
  }
  if (connectionRecords(after).some(record => deleted.has(record.source) || deleted.has(record.target))) throw new Error("Graph history conflicts with a newer connection.");
  for (const bucket of ["tag_aliases", "tag_meta_tags", "tag_entry_attribute_flags"]) {
    if ((after[bucket] || []).some(row => deleted.has(String(row.tag_id)) || deleted.has(String(row.meta_tag_id)))) throw new Error("Graph history conflicts with a newer Tag reference.");
  }
  if ((after.tags || []).some(tag => deleted.has(String(tag.disambiguation_id)))) throw new Error("Graph history conflicts with a newer Tag reference.");
  const family = after._metaProperties?.__tagstudio_family_relations;
  if ([...(family?.definitions || []), ...(family?.materializations || [])].some(row => deleted.has(cleanId(row.sourceTagId)) || deleted.has(cleanId(row.targetTagId)))) throw new Error("Graph history conflicts with a newer family reference.");
  const endpointIds = remainingIds;
  const oldRows = new Set(connectionRecords(before).map(record => stable(record.row)));
  for (const record of connectionRecords(after)) {
    if (!oldRows.has(stable(record.row)) && (!endpointIds.has(record.source) || !endpointIds.has(record.target))) throw new Error("A graph endpoint no longer exists.");
  }
}

module.exports = { restrictTagClipboard, cleanId, connectionRecords, captureTagSubtree, prepareTagCut, prepareTagPaste,
  captureEntryAttachments, prepareEntryCut, prepareEntryPaste, validateClipboardPatch,
  captureNodeBranch, prepareBranchCut, prepareBranchPaste };
