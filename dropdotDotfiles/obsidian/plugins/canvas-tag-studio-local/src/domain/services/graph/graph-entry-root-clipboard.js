const { randomUUID } = require("crypto");
const { clone, equal, stable } = require("./graph-clipboard-patch.js");
const { cleanId, connectionRecords, captureTagSubtree, captureEntryAttachments, prepareEntryPaste } = require("./graph-clipboard-data.js");
const { isAutomaticInstanceLink } = require("../instance-general-link-service.js");

// Cmd+A explicitly includes the Entry itself. Ordinary Entry clipboards still
// transfer attachments into a destination without copying its container.
function captureEntryRoot(data, sourceId, options = {}) {
  sourceId = cleanId(sourceId);
  const base = captureEntryAttachments(data, sourceId);
  const tree = captureTagSubtree({ ...data, tags: [...data.tags, { id: sourceId }] }, sourceId, options);
  const ids = new Set(tree.ids.filter(id => id !== sourceId)), endpoints = new Set([sourceId, ...ids]);
  const records = connectionRecords(data).filter(record => !isAutomaticInstanceLink(record.row)
    && (!options.relationType || record.name.toLowerCase() === options.relationType.toLowerCase())
    && (record.row.entry_id == null || cleanId(record.row.entry_id) === sourceId));
  const family = data._metaProperties?.__tagstudio_family_relations;
  return clone({ ...base, includeRoot: true, ...(options.relationType ? { relationType: options.relationType } : {}),
    ids: [...ids], tags: data.tags.filter(tag => ids.has(String(tag.id))),
    records: records.filter(record => endpoints.has(record.source) && endpoints.has(record.target)),
    aliases: (data.tag_aliases || []).filter(row => ids.has(cleanId(row.tag_id))),
    flags: base.flags.filter(row => ids.has(cleanId(row.tag_id))),
    nodes: ["full_graph", "full_graph_state"].flatMap(bucket => (data[bucket]?.nodes || [])
      .filter(row => ids.has(cleanId(row.id))).map(row => ({ bucket, row }))),
    rootNodes: ["full_graph", "full_graph_state"].flatMap(bucket => (data[bucket]?.nodes || [])
      .filter(row => cleanId(row.id) === sourceId).map(row => ({ bucket, row }))),
    rootRecords: records.filter(record => (record.source === sourceId && !endpoints.has(record.target))
      || (record.target === sourceId && !endpoints.has(record.source))),
    family: family ? {
      definitions: (family.definitions || []).filter(row => ids.has(cleanId(row.sourceTagId)) && ids.has(cleanId(row.targetTagId))
        && !row.familySignature && !row.sourceFamilySignature && !row.targetFamilySignature),
      materializations: (family.materializations || []).filter(row => ids.has(cleanId(row.sourceTagId)) && ids.has(cleanId(row.targetTagId)))
    } : null
  });
}
function prepareEntryRootCut(data, snapshot) {
  const current = captureEntryRoot(data, snapshot.sourceId, snapshot.relationType
    ? { relationType: snapshot.relationType, allowedIds: new Set([snapshot.sourceId, ...snapshot.ids]) } : {});
  if (!equal(current, snapshot)) throw new Error("The source Entry branch changed before it could be cut. Cut again.");
  const next = clone(data), owned = new Set(snapshot.rootRecords.map(record => `${record.bucket}:${stable(record.row)}`));
  for (const bucket of new Set(snapshot.rootRecords.map(record => record.bucket))) {
    const graph = bucket === "full_graph" || bucket === "full_graph_state";
    if (graph) next[bucket].edges = next[bucket].edges.filter(row => !owned.has(`${bucket}:${stable(row)}`));
    else next[bucket] = next[bucket].filter(row => !owned.has(`${bucket}:${stable(row)}`));
  }
  return next;
}
function prepareEntryRootPaste(data, clipboard, destinationIds, createId = randomUUID, options = {}) {
  let next = clone(data);
  const snapshot = clipboard.snapshot, destinations = [...new Set(destinationIds.map(cleanId))];
  const existing = new Set([...next.entries, ...next.tags].map(row => String(row.id)));
  if (!destinations.length || destinations.some(id => !existing.has(id))) throw new Error("Select persisted Tag or Entry destinations.");
  if (clipboard.mode === "cut" && destinations.length !== 1) throw new Error("Select one destination for cut nodes.");
  const reuse = clipboard.mode === "cut" || options.link;
  if (reuse && !next.entries.some(row => String(row.id) === snapshot.sourceId)) throw new Error("The clipboard Entry no longer exists.");
  if (reuse && destinations.some(id => id === snapshot.sourceId || snapshot.ids.includes(id))) throw new Error("Cannot paste an Entry beneath itself or its descendants.");
  const ids = [];
  for (const destination of destinations) {
    const rootId = reuse ? snapshot.sourceId : createId();
    if (!reuse) {
      next.entries.push({ ...clone(snapshot.entry), id: rootId, canvas_path: "", node_id: rootId, node_type: "graph" });
      const copied = prepareEntryPaste(next, clipboard, [rootId], createId);
      next = copied.data; ids.push(...copied.ids);
      for (const { bucket, row } of snapshot.rootNodes) {
        next[bucket] ||= { nodes: [], edges: [] };
        const prefix = String(row.id).match(/^(entry|graph):/)?.[0] || "";
        next[bucket].nodes.push({ ...clone(row), id: prefix + rootId });
      }
    } else {
      // Validate preset/instance identities without overwriting fields or
      // internal edges edited since the Entry was cut or copied for linking.
      prepareEntryPaste(next, clipboard, [rootId], createId, options);
      ids.push(...snapshot.ids);
    }
    ids.push(rootId);
    const original = snapshot.rootRecords.find(record => record.target === snapshot.sourceId) || snapshot.rootRecords[0];
    const incoming = !original || original.target === snapshot.sourceId;
    const source = incoming ? destination : rootId, target = incoming ? rootId : destination;
    const name = original?.name || snapshot.relationType || "()";
    const properties = { ...clone(original?.row.properties || {}), relationType: name };
    delete properties.direction; delete properties.__direction;
    if (!connectionRecords(next).some(record => record.source === source && record.target === target && record.name === name && equal(record.row.properties || {}, properties))) {
      const row = { id: createId(), source_id: source, target_id: target, relation_type: "()", properties };
      next.full_graph ||= { nodes: [], edges: [], labels: ["Tag", "Entry"] };
      next.full_graph.edges.push(row);
      if (next.full_graph_state) next.full_graph_state.edges.push(clone(row));
    }
  }
  return { data: next, ids, destinationIds: destinations };
}
module.exports = { captureEntryRoot, prepareEntryRootCut, prepareEntryRootPaste };
