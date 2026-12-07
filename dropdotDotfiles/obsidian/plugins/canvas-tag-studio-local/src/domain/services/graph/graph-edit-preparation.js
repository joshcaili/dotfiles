const { InlineTagStudioCompatDb } = require("../../db/InlineTagStudioCompatDb.js");
const { clone, createScopedPatch } = require("./graph-clipboard-patch.js");

function createGraphEditDraft(db, independent = false) {
  const staged = new InlineTagStudioCompatDb(db.app, db.pluginId);
  staged.housePath = db.housePath || db.plugin?.housePath;
  staged._graphEditBaseline = independent && !Object.isFrozen(db.data) ? clone(db.data) : db.data;
  staged._graphEditScope = { connection: db._lbugConn, path: db.jsonPath };
  staged.data = { ...staged._defaultData(), ...clone(staged._graphEditBaseline) };
  staged._save = () => {};
  staged.runGraphEditBatch = (label, operation) => operation(staged);
  if (db.fallbackMode === "ladybugdb") {
    const ensureVaultFileEntry = staged.ensureVaultFileEntry.bind(staged);
    staged.ensureVaultFileEntry = (vaultPath, suffix, options) => {
      const id = ensureVaultFileEntry(vaultPath, suffix, options);
      const entry = staged.data.entries.find(row => row.id === id);
      if (entry && entry.node_type !== "folder") entry.node_type = String(suffix || "file");
      return id;
    };
    const familyTags = () => new Map(staged.data.tags.map(tag => [String(tag.id), { ...tag,
      properties: { ...tag.properties, ...(tag.preset ? { __preset: tag.preset } : {}) } }]));
    const familyState = () => {
      staged.data._metaProperties ||= {};
      return staged.data._metaProperties.__tagstudio_family_relations ||= { definitions: [], materializations: [] };
    };
    const projectFamilyEdges = () => {
      const state = familyState();
      if (!db._syncReconcileFamilyRelations || (!state.definitions.length && !state.materializations.length)) return;
      // Reuse Ladybug's family rules against the draft only. Subsequent
      // callbacks can address sibling edges before the real transaction.
      const projection = Object.create(db);
      projection._syncDeleteHierarchyRelation = (_, parentId, childId, label) => {
        staged.data.tag_parents = staged.data.tag_parents.filter(row => String(row.parent_id) !== String(parentId)
          || String(row.child_id) !== String(childId) || (row.relationType || "()") !== label);
      };
      projection._syncCreateHierarchyRelation = (_, parentId, childId, label, properties) => {
        if (staged.data.tag_parents.some(row => String(row.parent_id) === String(parentId)
          && String(row.child_id) === String(childId) && (row.relationType || "()") === label)) return;
        staged.data.tag_parents.push({ parent_id: String(parentId), child_id: String(childId), relationType: label,
          ...(Object.keys(properties || {}).length ? { properties: clone(properties) } : {}) });
      };
      projection._syncReconcileFamilyRelations(null, { state }, db._familyRelationPolicy, familyTags());
    };
    const setFamilyDefinition = (parentId, childId, relationLabel, properties) => {
      if (!db._syncIsSharedFamilySource) return false;
      const tags = familyTags();
      const sourceFamilySignature = db._syncIsSharedFamilySource(tags.get(String(parentId)), relationLabel, db._familyRelationPolicy);
      const targetFamilySignature = db._syncIsSharedFamilySource(tags.get(String(childId)), relationLabel, db._familyRelationPolicy);
      if (!sourceFamilySignature && !targetFamilySignature) return false;
      const definition = { sourceFamilySignature, sourceTagId: sourceFamilySignature ? null : String(parentId),
        targetFamilySignature, targetTagId: targetFamilySignature ? null : String(childId), relationLabel, properties: clone(properties || {}) };
      const key = row => JSON.stringify([row.sourceFamilySignature || null, row.sourceTagId || null, row.relationLabel,
        row.targetFamilySignature || null, row.targetTagId || null]);
      const state = familyState();
      state.definitions = state.definitions.filter(row => key(row) !== key(definition));
      state.definitions.push(definition);
      staged.data.tag_parents = staged.data.tag_parents.filter(row => String(row.parent_id) !== String(parentId)
        || String(row.child_id) !== String(childId) || (row.relationType || "()") !== relationLabel);
      return true;
    };
    staged.addTagParent = (parentId, childId, options = {}) => {
      if (!staged._findTagById(parentId) || !staged._findTagById(childId) || String(parentId) === String(childId)) return false;
      const relationType = String(options.relationType ?? options.label ?? "()").trim() || "()";
      const shared = !options.exactEndpoints && setFamilyDefinition(parentId, childId, relationType, options.properties);
      if (shared) { projectFamilyEdges(); return true; }
      const existing = staged.data.tag_parents.find(row => String(row.parent_id) === String(parentId) && String(row.child_id) === String(childId));
      if (existing) {
        if (!shared) return false;
        existing.relationType = relationType;
        existing.properties = clone(options.properties || {});
        return true;
      }
      staged.data.tag_parents.push({ parent_id: String(parentId), child_id: String(childId), relationType,
        ...(Object.keys(options.properties || {}).length ? { properties: clone(options.properties) } : {}) });
      return true;
    };
    const updateParent = staged.updateTagParentRecord.bind(staged);
    staged.updateTagParentRecord = (parentId, childId, updates = {}) => {
      const row = staged.data.tag_parents.find(item => String(item.parent_id) === String(parentId) && String(item.child_id) === String(childId));
      if (!row) return updateParent(parentId, childId, updates);
      const oldLabel = row.relationType || "()";
      const label = Object.hasOwn(updates, "relationType") ? updates.relationType : updates.label;
      const relationLabel = label === undefined ? oldLabel : String(label || "()").trim() || "()";
      const properties = Object.hasOwn(updates, "properties") ? clone(updates.properties || {}) : clone(row.properties || {});
      db._syncRemoveFamilyDefinition?.(familyState(), parentId, childId, oldLabel, familyTags(), db._familyRelationPolicy);
      setFamilyDefinition(parentId, childId, relationLabel, properties);
      row.relationType = relationLabel;
      if (Object.keys(properties).length) row.properties = properties;
      else delete row.properties;
      projectFamilyEdges();
      return true;
    };
    const removeParent = staged.removeTagParent.bind(staged);
    staged.removeTagParent = (parentId, childId) => {
      const previous = staged.data.tag_parents.length;
      const row = staged.data.tag_parents.find(item => String(item.parent_id) === String(parentId) && String(item.child_id) === String(childId));
      if (row) db._syncRemoveFamilyDefinition?.(familyState(), parentId, childId, row.relationType || "()", familyTags(), db._familyRelationPolicy);
      staged.data.tag_parents = staged.data.tag_parents.filter(row => String(row.parent_id) !== String(parentId) || String(row.child_id) !== String(childId));
      const changed = removeParent(parentId, childId) || previous !== staged.data.tag_parents.length;
      projectFamilyEdges();
      return changed;
    };
    staged.addTagToEntryById = (entryId, tagId) => {
      if (!staged.data.entries.some(row => String(row.id) === String(entryId)) || !staged._findTagById(tagId)) return false;
      if (staged.data.tag_entries.some(row => String(row.entry_id) === String(entryId) && String(row.tag_id) === String(tagId))) return true;
      staged.data.tag_entries.push({ entry_id: String(entryId), tag_id: String(tagId), direction: "outgoing", label: "()" });
      return true;
    };
  }
  return staged;
}

function finishGraphEditDraft(staged, result) {
  const baseline = staged._graphEditBaseline;
  if (result && typeof result.then === "function") throw new Error("Prepare asynchronous graph inputs before staging a graph edit.");
  if (result === false || result === null || result?.ok === false) return { result, patch: [] };
  const { directCanvasEntries, emptyCanvasEntryIds } = require("./canvas-entry-lifecycle.js");
  const previousIds = new Set((baseline.entries || []).map(entry => String(entry.id)));
  const emptyNew = emptyCanvasEntryIds(staged.data, directCanvasEntries(staged.data).filter(entry => !previousIds.has(String(entry.id))));
  if (emptyNew.size) staged.data.entries = staged.data.entries.filter(entry => !emptyNew.has(String(entry.id)));
  const retainedIds = new Set((staged.data.tags || []).map(tag => String(tag.id)));
  const deletedIds = new Set((baseline.tags || []).filter(tag => !retainedIds.has(String(tag.id))).map(tag => String(tag.id)));
  if (deletedIds.size) {
    const deleted = value => deletedIds.has(String(value || "").replace(/^tag:/, ""));
    for (const bucket of ["full_graph", "full_graph_state"]) {
      if (staged.data[bucket]) staged.data[bucket].nodes = (staged.data[bucket].nodes || []).filter(row => !deleted(row.id));
    }
    const family = staged.data._metaProperties?.__tagstudio_family_relations;
    for (const field of ["definitions", "materializations"]) {
      if (family?.[field]) family[field] = family[field].filter(row => !deleted(row.sourceTagId) && !deleted(row.targetTagId));
    }
  }
  for (const key of Object.keys(staged.data)) {
    if (!Object.hasOwn(baseline, key) && Array.isArray(staged.data[key]) && !staged.data[key].length) delete staged.data[key];
  }
  return { result, patch: createScopedPatch(baseline, staged.data) };
}

function prepareGraphEdit(db, callback) {
  const staged = createGraphEditDraft(db);
  return finishGraphEditDraft(staged, callback(staged));
}

function commitGraphEditDraft(db, staged, result) {
  const scope = staged._graphEditScope;
  if (db._lbugConn !== scope.connection || db.jsonPath !== scope.path || db._closed
    || (db.plugin && db.plugin.db !== db)) {
    throw new Error("The active database changed before the prepared graph edit could save.");
  }
  const prepared = finishGraphEditDraft(staged, result);
  if (prepared.patch.length) {
    const options = db._familyRelationPolicy ? { familyPolicy: db._familyRelationPolicy } : {};
    if (!db.applyGraphHistoryPatch(prepared.patch, false, options)) throw new Error("Could not save the prepared graph edit.");
  }
  return prepared.result;
}

function runPreparedGraphEdit(db, label, callback) {
  const run = () => {
    db._lastGraphEditChanged = false;
    const prepared = prepareGraphEdit(db, callback);
    if (prepared.patch.length) {
      const options = db._familyRelationPolicy ? { familyPolicy: db._familyRelationPolicy } : {};
      if (!db.applyGraphHistoryPatch(prepared.patch, false, options)) throw new Error(`Could not save ${label}.`);
      db._lastGraphEditChanged = true;
    }
    return prepared.result;
  };
  return db.plugin ? require("./graph-history-service.js").runGraphOperation(db.plugin, label, run) : run();
}

module.exports = { createGraphEditDraft, commitGraphEditDraft, prepareGraphEdit, runPreparedGraphEdit };
