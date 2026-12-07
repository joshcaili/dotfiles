const { normalizeGalleryPath, isPathInGalleryFolder } = require('../../../gallery/gallery-path.js');
const { entryVaultFilePath } = require('../../utils/entry-vault-path.js');

const VAULT_FILE_SENTINEL = '__tagstudio_vault_file__';

// Reconcile only missing standalone file identities. Existing names, tags,
// properties and House folder/avatar ownership remain authoritative.
function syncGalleryFileEntries(plugin) {
  const result = { scanned: 0, created: 0, paths: [] };
  const db = plugin.db;
  const root = normalizeGalleryPath(plugin.galleryPath);
  if (!root || !db?.enabled || plugin._tagStudioUnloading
    || (db.fallbackMode && db.fallbackMode !== 'ladybugdb')) return result;
  const vault = plugin.app.vault;
  const folder = vault.getAbstractFileByPath(root);
  if (!folder || !Array.isArray(folder.children)) return result;
  const registered = new Set((db.data?.entries || [])
    .filter(entry => entry.canvas_path === VAULT_FILE_SENTINEL)
    .map(entry => normalizeGalleryPath(entryVaultFilePath(entry))).filter(Boolean));
  const missing = new Set();
  for (const file of vault.getFiles()) {
    const path = normalizeGalleryPath(file.path);
    if (!isPathInGalleryFolder(path, root) || path.split('/').some(part => part.startsWith('.'))
      || plugin.isIgnoredVaultPath?.(path)) continue;
    result.scanned++;
    if (registered.has(path)) continue;
    // Managed icons already belong to their House folder Entry, or are waiting
    // for the House watcher to assign one. Never make a second icon-file Entry.
    if (plugin.resolveFolderBackedHouseEntryId?.(path) !== undefined) continue;
    missing.add(path);
  }
  if (!missing.size) return result;
  const paths = [...missing];
  const ids = typeof db.ensureVaultFileEntries === 'function'
    ? db.ensureVaultFileEntries(paths)
    : paths.map(path => db.ensureVaultFileEntry(path, 'file'));
  for (let index = 0; index < paths.length; index++) {
    if (ids[index]) result.paths.push(paths[index]);
  }
  result.created = result.paths.length;
  return result;
}

module.exports = { syncGalleryFileEntries };
