// Targeted recovery for the accidentally deleted hand-warmer Entry. Run via
// Obsidian's eval API so the live database, vault index and IDBFS stay in sync.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { vaultStoragePath } = require('../../tagstudio-ladybugdb.js');
const { clone, createScopedPatch } = require('../../src/domain/services/graph/graph-clipboard-patch.js');
const { validateClipboardPatch, cleanId } = require('../../src/domain/services/graph/graph-clipboard-data.js');
const { withoutGraphHistory } = require('../../src/domain/services/graph/graph-history-service.js');

async function recover(plugin) {
  const id = '2706e47b-663e-461b-9f77-f5a938463246';
  const folder = 'House/fourhearthandwarmer.2026-09-01_19-56-34';
  const icon = 'icons/fourhearthandwarmer.2026-09-01_19-56-34.jpeg';
  const originalIcon = 'icons copy/fourhearthandwarmer.2026-09-01_19-56-34.jpeg';
  const db = plugin.db, vault = plugin.app.vault;
  const databasePath = vaultStoragePath(plugin.app) + '/tagstudio.lbug.db';
  if (!db?.enabled || db.dbPath !== databasePath) throw Error('Recovery requires the vault database at its original storage path.');
  const connection = db._lbugConn;
  const assertScope = () => {
    if (plugin.db !== db || db.dbPath !== databasePath || db._lbugConn !== connection) throw Error('Database changed during recovery.');
  };
  if (db.data.entries.some(e => e.id === id)) throw Error('Entry already exists; nothing was overwritten.');
  if (vault.getAbstractFileByPath(folder) || vault.getAbstractFileByPath(icon)) throw Error('A recovery target already exists; nothing was overwritten.');
  const sourcePath = path.join(db.pluginDir, 'tagstudio_compat.json');
  const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  const entry = source.entries.find(e => e.id === id);
  if (entry?.properties?.node_file !== folder || entry?.avatar?.imagePath !== icon) throw Error('Recovery source does not match the deleted Entry.');
  const original = vault.getAbstractFileByPath(originalIcon);
  if (!original) throw Error('The original icon copy is unavailable.');
  const bytes = await vault.readBinary(original);
  const digest = value => crypto.createHash('sha256').update(Buffer.from(value)).digest('hex');
  const safetyBackup = await db.exportBackup();
  assertScope();
  const before = db.data, after = clone(before);
  after.entries.push(clone(entry));
  const endpoints = new Set([...after.entries, ...after.tags, ...(after.full_graph?.nodes || [])].map(e => cleanId(e.id)));
  for (const [bucket, fields] of [
    ['tag_entries', ['entry_id', 'tag_id']], ['fields', ['entry_id']],
    ['tag_compositions', ['entry_id', 'subject_id', 'attribute_id']],
    ['tag_entry_attribute_flags', ['entry_id', 'tag_id']]
  ]) {
    after[bucket] ||= [];
    for (const row of source[bucket] || []) {
      if (cleanId(row.entry_id) !== id) continue;
      if (fields.some(field => row[field] != null && !endpoints.has(cleanId(row[field])))) throw Error(`A ${bucket} endpoint is missing; recovery stopped.`);
      after[bucket].push(clone(row));
    }
  }
  const edgeIds = new Set(after.full_graph.edges.map(e => e.id));
  for (const edge of source.full_graph.edges) {
    if (![edge.source_id, edge.target_id].some(value => cleanId(value) === id)) continue;
    if (!endpoints.has(cleanId(edge.source_id)) || !endpoints.has(cleanId(edge.target_id))) throw Error('An incident graph endpoint is missing.');
    if (edgeIds.has(edge.id)) throw Error('An incident graph edge ID already exists.');
    after.full_graph.edges.push(clone(edge));
  }
  validateClipboardPatch(before, after);
  const patch = createScopedPatch(before, after);
  let madeFolder = false, madeIcon = false, committed = false;
  plugin._houseFilesystemWatcherMutationDepth++;
  plugin._houseFilesystemBulkMutationDepth++;
  try {
    if (!vault.getAbstractFileByPath('House')) throw Error('House root is unavailable.');
    await vault.createFolder(folder); madeFolder = true;
    await vault.createBinary(icon, bytes); madeIcon = true;
    assertScope();
    if (!withoutGraphHistory(() => db.applyGraphHistoryPatch(patch))) throw Error('Database recovery did not commit.');
    committed = true;
    await db._flushLadybug();
    const restored = db.data.entries.find(e => e.id === id);
    const restoredIcon = vault.getAbstractFileByPath(icon);
    if (!restored || !restoredIcon || digest(await vault.readBinary(restoredIcon)) !== digest(bytes)) throw Error('Recovery verification failed.');
    const report = { entryId: id, sourcePath, safetyBackup, folder, icon, originalIcon, iconSha256: digest(bytes),
      patch, verified: true, recoveredAt: new Date().toISOString() };
    const reportPath = path.join(db.pluginDir, `entry-recovery-${report.recoveredAt.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    plugin.refreshFullGraphPages?.(); plugin.refreshSidebarViews?.(); plugin.scheduleGalleryRefresh?.();
    return { entryId: id, folder, icon, verified: true, reportPath, safetyBackup };
  } catch (error) {
    if (!committed) {
      if (madeIcon) await vault.delete(vault.getAbstractFileByPath(icon));
      if (madeFolder) await vault.delete(vault.getAbstractFileByPath(folder));
    }
    throw error;
  } finally {
    plugin._houseFilesystemWatcherMutationDepth--;
    plugin._houseFilesystemBulkMutationDepth--;
  }
}
module.exports = { recover };
