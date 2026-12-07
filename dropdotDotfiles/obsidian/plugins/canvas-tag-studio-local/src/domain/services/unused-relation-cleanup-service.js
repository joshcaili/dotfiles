const { getGlobalRelations, relationName } = require("./global-relation-rename-service.js");

const key = (name) => relationName(name).toLowerCase();

// Clear saved settings references when a relation loses its last connection.
function pruneUnusedRelationsData(beforeUsage, data) {
  const used = new Set(getGlobalRelations(data).map((group) => key(group.name)));
  const removed = beforeUsage.filter((group) => !used.has(key(group.name)) && key(group.name) !== "hasinstance")
    .map((group) => group.name);
  if (!removed.length) return [];
  const removedKeys = new Set(removed.map(key));
  const family = data._metaProperties?.__tagstudio_family_relations;
  for (const field of ["definitions", "materializations"]) {
    if (Array.isArray(family?.[field])) family[field] = family[field].filter((row) => !removedKeys.has(key(row.relationLabel)));
  }
  if (data._metaProperties?.__tagstudio_full_graph && data.full_graph) data._metaProperties.__tagstudio_full_graph = data.full_graph;
  return removed;
}

// Runs after persistence succeeds, outside the synchronous mutation guard.
// One disconnect can issue several saves; combine their notifications.
function publishUnusedRelationChanges(db, names) {
  if (db.plugin?._graphHistoryReplaying) return;
  if (require("./graph/graph-history-service.js").collectRelationCleanup(db, names)) return;
  if (!names.length || !db.plugin || typeof db.plugin.handleUnusedRelationTypesRemoved !== "function") return;
  let pending = db._unusedRelationCleanupQueue;
  if (!pending || pending.connection !== db._lbugConn || pending.jsonPath !== db.jsonPath) {
    if (db._unusedRelationCleanupTimer != null) clearTimeout(db._unusedRelationCleanupTimer);
    pending = { connection: db._lbugConn, jsonPath: db.jsonPath, names: new Map() };
    db._unusedRelationCleanupQueue = pending;
    db._unusedRelationCleanupTimer = null;
  }
  for (const name of names) pending.names.set(key(name), name);
  if (db._unusedRelationCleanupTimer != null) return;
  db._unusedRelationCleanupTimer = setTimeout(() => {
    db._unusedRelationCleanupTimer = null;
    db._unusedRelationCleanupQueue = null;
    if (db._closed || db._rebuilding || db.plugin._tagStudioUnloading || db.plugin.db !== db
      || pending.connection !== db._lbugConn || pending.jsonPath !== db.jsonPath) return;
    const used = new Set(getGlobalRelations(db.data || {}).map((group) => key(group.name)));
    const removed = [...pending.names].filter(([name]) => !used.has(name)).map(([, name]) => name);
    if (!removed.length) return;
    Promise.resolve(db.plugin.handleUnusedRelationTypesRemoved(removed, db)).catch((error) => {
      console.error("Canvas Tag Studio failed to update unused relation settings:", error);
    });
  }, 0);
}

module.exports = { pruneUnusedRelationsData, publishUnusedRelationChanges };
