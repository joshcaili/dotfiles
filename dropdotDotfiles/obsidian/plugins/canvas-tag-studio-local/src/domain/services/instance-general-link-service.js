const { newNodeProperties } = require("../node-created-at.js");
const { tagPreset } = require("./preset-tag-duplicate-service.js");
const { randomUUID } = require("crypto");

const AUTO_INSTANCE_LINK = "__tagstudio_auto_instance_link";
const CUT_INSTANCE_SUPPRESSIONS = "__tagstudio_cut_instance_link_suppressions";
const cleanId = (value) => String(value == null ? "" : value).replace(/^(entry|tag|graph):/, "");
const nameKey = (value) => String(value == null ? "" : value).trim().toLocaleLowerCase();
function isInstanceLink(edge) {
  return [edge && edge.relation_type, edge && edge.relationType, edge && edge.rel_type,
    edge && edge.properties && edge.properties.relationType]
    .some((value) => String(value || "").trim().toLowerCase() === "hasinstance");
}
function isAutomaticInstanceLink(edge) {
  return !!(edge && edge.properties && edge.properties[AUTO_INSTANCE_LINK] === true);
}

// Undirected entry connectivity, without general/instance links. Starting from
// all entries makes this one traversal even when many entries share tags.
function entryConnectedIds(data, entryIds = (data.entries || []).map((entry) => entry.id)) {
  const adjacency = new Map();
  const add = (a, b, row) => {
    if (isInstanceLink(row)) return;
    a = cleanId(a); b = cleanId(b);
    if (!a || !b) return;
    if (!adjacency.has(a)) adjacency.set(a, new Set());
    if (!adjacency.has(b)) adjacency.set(b, new Set());
    adjacency.get(a).add(b); adjacency.get(b).add(a);
  };
  for (const r of data.tag_entries || []) add(r.entry_id, r.tag_id, r);
  for (const r of data.tag_parents || []) add(r.parent_id, r.child_id, r);
  for (const r of data.tag_meta_tags || []) add(r.tag_id, r.meta_tag_id, r);
  for (const r of data.tag_entry_attribute_flags || []) add(r.entry_id, r.tag_id, r);
  for (const r of data.tag_compositions || []) {
    add(r.subject_id, r.attribute_id, r);
    add(r.entry_id, r.subject_id, r);
  }
  for (const r of data.tag_permanent_attributes || []) add(r.subject_id, r.attribute_id, r);
  for (const r of data.full_graph && data.full_graph.edges || []) add(r.source_id, r.target_id, r);
  const queue = entryIds.map(cleanId).filter(Boolean), seen = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    for (const id of adjacency.get(queue[i]) || []) {
      if (!seen.has(id)) { seen.add(id); queue.push(id); }
    }
  }
  return seen;
}

function reconcileInstanceGeneralLinks(data, { replay = false, previousData = null } = {}) {
  // Undo/redo already contains the generated records and their original IDs.
  // Reconciliation here would change the state history is restoring.
  const createdPresets = [];
  if (replay) return { added: [], removed: 0, createdPresets };
  const storedSuppressions = data._metaProperties?.[CUT_INSTANCE_SUPPRESSIONS];
  const existingTags = new Set((data.tags || []).map(tag => cleanId(tag.id)));
  const deletedTags = (previousData?.tags || []).filter(tag => !existingTags.has(cleanId(tag.id)));
  const remainingGeneralNames = new Set((data.tags || []).filter(tag => tagPreset(tag)).map(tag => nameKey(tag.name)));
  const deletedGeneralNames = new Set(deletedTags.filter(tag => tagPreset(tag))
    .map(tag => nameKey(tag.name)).filter(name => !remainingGeneralNames.has(name)));
  // Explicitly deleting a preset leaves its instances intact. Suppress automatic
  // recreation for those existing instances, including on subsequent saves.
  const remainingSuppressions = [...new Set([
    ...(storedSuppressions || []).map(cleanId).filter(id => existingTags.has(id)),
    ...(data.tags || []).filter(tag => !tagPreset(tag) && deletedGeneralNames.has(nameKey(tag.name))).map(tag => cleanId(tag.id))
  ])];
  const metadataChanged = JSON.stringify(remainingSuppressions) !== JSON.stringify(storedSuppressions || []);
  if (metadataChanged) {
    data._metaProperties ||= {};
    data._metaProperties[CUT_INSTANCE_SUPPRESSIONS] = remainingSuppressions;
  }
  const suppressed = new Set(remainingSuppressions);
  const generals = new Map(), desired = new Map();
  // Matching a general to its instance establishes an association. Its
  // stored arrow can point either way after the user presses Swap.
  const associationKey = (a, b) => JSON.stringify([cleanId(a), cleanId(b)].sort());
  for (const tag of data.tags || []) {
    const key = nameKey(tag.name);
    // A cut preset still reserves its name; do not replace it with a new one.
    if (!key || !tagPreset(tag)) continue;
    if (!generals.has(key)) generals.set(key, []);
    generals.get(key).push(tag);
  }
  for (const tag of data.tags || []) {
    const key = nameKey(tag.name);
    if (!key || tagPreset(tag) || suppressed.has(cleanId(tag.id))) continue;
    let matches = generals.get(key) || [];
    if (!matches.length) {
      const general = { id: randomUUID(), name: String(tag.name).trim(), shorthand: null, preset: "preset" };
      general.properties = newNodeProperties(general.properties);
      data.tags.push(general);
      createdPresets.push(general);
      matches = [general];
      generals.set(key, matches);
    }
    if (matches.length !== 1) continue;
    const general = matches[0];
    if (suppressed.has(cleanId(general.id))) continue;
    const source = cleanId(general.id), target = cleanId(tag.id);
    if (source !== target) desired.set(associationKey(source, target), { source, target, name: general.name });
  }
  const pair = (edge) => associationKey(edge.source_id, edge.target_id);
  const edges = data.full_graph && data.full_graph.edges || [];
  const manual = new Set(edges.filter((edge) => isInstanceLink(edge) && !isAutomaticInstanceLink(edge)).map(pair));
  // Respect equivalent legacy/native manual relationships, too.
  for (const row of [...(data.tag_parents || []), ...(data.tag_compositions || []), ...(data.tag_permanent_attributes || [])]) {
    if (isInstanceLink(row)) manual.add(associationKey(row.parent_id || row.subject_id, row.child_id || row.attribute_id));
  }
  const seen = new Set(manual), added = [];
  let removed = 0;
  const retained = edges.filter((edge) => {
    if (!isAutomaticInstanceLink(edge)) return true;
    const key = pair(edge);
    if (!isInstanceLink(edge) || !desired.has(key) || seen.has(key)) { removed++; return false; }
    seen.add(key); return true;
  });
  for (const [key, match] of desired) {
    if (seen.has(key)) continue;
    const edge = { id: randomUUID(), source_id: match.source, target_id: match.target,
      relation_type: "hasInstance", properties: { [AUTO_INSTANCE_LINK]: true } };
    retained.push(edge);
    added.push({ ...match, edgeId: edge.id });
  }
  if (added.length || removed) {
    if (!data.full_graph) data.full_graph = { nodes: [], edges: [] };
    data.full_graph.edges = retained;
  }
  // Only clean up names affected by an actual instance deletion. Never sweep
  // unrelated standalone presets during startup, cuts, or history replay.
  const deletedInstanceNames = new Set(deletedTags.filter(tag => !tagPreset(tag)).map(tag => nameKey(tag.name)));
  const removedPresets = [];
  if (deletedInstanceNames.size) {
    const { connectionRecords } = require("./graph/graph-clipboard-data.js");
    const records = connectionRecords(data);
    for (const tag of data.tags || []) {
      const id = cleanId(tag.id), key = nameKey(tag.name);
      if (!tagPreset(tag) || !deletedInstanceNames.has(key)) continue;
      if ((data.tags || []).some(other => !tagPreset(other) && nameKey(other.name) === key)) continue;
      const references = records.some(record => record.source === id || record.target === id)
        || (data.tag_meta_tags || []).some(row => [row.tag_id, row.meta_tag_id].some(value => cleanId(value) === id))
        || (data.tag_entry_attribute_flags || []).some(row => cleanId(row.tag_id) === id)
        || (data.tags || []).some(other => cleanId(other.disambiguation_id) === id)
        || ["definitions", "materializations"].some(bucket =>
          (data._metaProperties?.__tagstudio_family_relations?.[bucket] || []).some(row =>
            [row.sourceTagId, row.targetTagId].some(value => cleanId(value) === id)));
      if (!references) removedPresets.push(tag);
    }
    if (removedPresets.length) {
      const ids = new Set(removedPresets.map(tag => cleanId(tag.id)));
      data.tags = data.tags.filter(tag => !ids.has(cleanId(tag.id)));
      if (data.tag_aliases) data.tag_aliases = data.tag_aliases.filter(row => !ids.has(cleanId(row.tag_id)));
    }
  }
  return { added, removed, createdPresets, ...(metadataChanged ? { metadataChanged: true } : {}),
    ...(removedPresets.length ? { removedPresets } : {}) };
}

// Called only after persistence succeeds. Coalesce multi-step UI operations and
// omit links removed again before their notification is displayed.
function publishInstanceLinkChanges(db, result) {
  if (!db.plugin || (!result.added.length && !result.removed && !result.removedPresets?.length)) return;
  if (!db._pendingInstanceLinks) db._pendingInstanceLinks = new Map();
  if (!db._pendingRemovedPresets) db._pendingRemovedPresets = new Map();
  for (const tag of result.removedPresets || []) db._pendingRemovedPresets.set(cleanId(tag.id), tag.name);
  for (const link of result.added) db._pendingInstanceLinks.set(link.edgeId, link);
  if (db._instanceLinkRefreshTimer != null) return;
  db._instanceLinkRefreshTimer = setTimeout(() => {
    db._instanceLinkRefreshTimer = null;
    const pending = db._pendingInstanceLinks;
    db._pendingInstanceLinks = new Map();
    if (db._closed || db.plugin._tagStudioUnloading) return;
    const existing = new Set((db.data.full_graph && db.data.full_graph.edges || []).map((edge) => edge.id));
    const groups = new Map();
    const removedPresets = db._pendingRemovedPresets;
    db._pendingRemovedPresets = new Map();
    for (const [id, link] of pending) {
      if (!existing.has(id)) continue;
      const group = groups.get(link.source) || { name: link.name, count: 0 };
      group.count++; groups.set(link.source, group);
    }
    const existingTags = new Set((db.data.tags || []).map(tag => cleanId(tag.id)));
    const messages = [...groups.values()].map(({ name, count }) =>
      `Attached ${count} instance${count === 1 ? "" : "s"} to general tag “${name}”.`);
    for (const [id, name] of removedPresets) {
      if (!existingTags.has(id)) messages.push(`“${name}” has been deleted from the database because its last instance was deleted.`);
    }
    if (messages.length) {
      const message = messages.join("\n");
      // The external DB wrapper loads this module through Node, where the
      // Obsidian module is available only to the plugin's bundled code.
      if (typeof db.plugin.showInstanceLinkNotice === "function") db.plugin.showInstanceLinkNotice(message);
      else {
        const { Notice } = require("obsidian");
        new Notice(message);
      }
    }
    if (typeof db.plugin.refreshSidebarViews === "function") db.plugin.refreshSidebarViews();
    if (typeof db.plugin.refreshFullGraphPages === "function") db.plugin.refreshFullGraphPages();
  }, 0);
}
module.exports = { AUTO_INSTANCE_LINK, CUT_INSTANCE_SUPPRESSIONS, isInstanceLink, isAutomaticInstanceLink, entryConnectedIds,
  reconcileInstanceGeneralLinks, publishInstanceLinkChanges };
