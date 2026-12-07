"use strict";

const HISTORICAL_IS_A_BACKUP = "tagstudio_compat.backup_2026-08-21T16-16-52-695Z.json";

function isHistoricalIsARelation(row) {
  if (!row || typeof row !== "object") return false;
  const label = row.relationType !== undefined ? row.relationType : row.label;
  return String(label == null ? "" : label).trim().toLowerCase() === "is_a";
}

function hierarchyKey(parentId, childId) {
  return String(parentId) + "\u0000" + String(childId);
}

function cloneProperties(properties) {
  if (!properties || typeof properties !== "object") return {};
  return JSON.parse(JSON.stringify(properties));
}

/**
 * Select exactly the historical is_a hierarchy rows which can be safely added
 * to the currently committed graph. This is deliberately additive: an edge
 * with the same directed endpoints is considered already present regardless
 * of its stored label, because Ladybug stores one hierarchy edge per pair.
 */
function prepareHistoricalIsARecovery(backupData, activeTags, fullGraphEdges) {
  const activeTagIds = new Set((activeTags || []).map((tag) => String(tag && tag.id)).filter(Boolean));
  const existingKeys = new Set((fullGraphEdges || []).filter(e => e && e.relation_type === "is_a").map((row) => hierarchyKey(row && row.source_id, row && row.target_id)));
  const sourceKeys = new Set();
  const restoreRows = [];
  const stats = { candidates: 0, restored: 0, alreadyPresent: 0, skippedMissingEndpoints: 0, skippedDuplicateSource: 0 };

  for (const row of (backupData && backupData.tag_parents) || []) {
    if (!isHistoricalIsARelation(row)) continue;
    stats.candidates++;
    const parentId = String(row.parent_id == null ? "" : row.parent_id).trim();
    const childId = String(row.child_id == null ? "" : row.child_id).trim();
    const key = hierarchyKey(parentId, childId);
    if (!parentId || !childId || !activeTagIds.has(parentId) || !activeTagIds.has(childId)) {
      stats.skippedMissingEndpoints++;
      continue;
    }
    if (sourceKeys.has(key)) {
      stats.skippedDuplicateSource++;
      continue;
    }
    sourceKeys.add(key);
    if (existingKeys.has(key)) {
      stats.alreadyPresent++;
      continue;
    }
    restoreRows.push({
      parent_id: parentId,
      child_id: childId,
      relationType: row.relationType !== undefined ? row.relationType : row.label,
      properties: cloneProperties(row.properties)
    });
  }
  stats.restored = restoreRows.length;
  return { restoreRows, stats };
}

module.exports = { HISTORICAL_IS_A_BACKUP, isHistoricalIsARelation, prepareHistoricalIsARecovery };
