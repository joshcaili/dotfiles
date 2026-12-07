const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const { syncGalleryFileEntries } = require('../src/domain/services/gallery/gallery-file-entry-sync-service.js');
const paths = require('../src/gallery/gallery-path.js');
const ROOT = 'attachments/GalleryCards';
const PDF = `${ROOT}/CSC401 Midterm Review Sheet.pdf`;
const DOCX = `${ROOT}/CSC401 Midterm Review Sheet.docx`;
const SENTINEL = '__tagstudio_vault_file__';

function fixture() {
  const files = [PDF, DOCX, `${ROOT}/nested/notes.txt`, `${ROOT}/.hidden`, `${ROOT}/ignored.txt`, 'elsewhere/outside.pdf'].map(path => ({ path, name: path.split('/').pop() }));
  const folders = [{ path: ROOT, children: [] }, { path: `${ROOT}/nested`, children: [] }];
  const vault = {
    getFiles: () => files,
    getAbstractFileByPath: path => [...files, ...folders].find(file => file.path === path)
  };
  const db = new InlineTagStudioCompatDb({ vault }, 'fixture');
  db.fallbackMode = 'ladybugdb';
  db.data = db._defaultData();
  db.data.entries.push({ id: 'existing', canvas_path: SENTINEL, node_id: DOCX, node_type: 'file', name: 'Custom title', properties: { custom: 'keep' } });
  db.data.tags.push({ id: 'tag', name: 'tagged' });
  db.data.tag_entries.push({ entry_id: 'existing', tag_id: 'tag' });
  let saves = 0;
  db._save = () => { saves++; };
  const plugin = { db, app: { vault }, galleryPath: ROOT, isIgnoredVaultPath: path => path.endsWith('/ignored.txt'), resolveFolderBackedHouseEntryId: () => undefined };
  return { plugin, db, files, folders, saves: () => saves };
}

test('backfill registers PDF and nested files, preserves existing Entry identity and tags, and is idempotent', () => {
  const f = fixture();
  const previous = structuredClone(f.db.data.entries[0]);
  const tags = structuredClone(f.db.data.tag_entries);
  const result = syncGalleryFileEntries(f.plugin);
  assert.deepEqual(result.paths, [PDF, `${ROOT}/nested/notes.txt`]);
  assert.equal(result.created, 2);
  assert.equal(f.saves(), 1, 'one batch write');
  assert.deepEqual(f.db.data.entries[0], previous);
  assert.deepEqual(f.db.data.tag_entries, tags);
  assert(f.db.searchAllCanvasEntries('untagged').some(hit => hit.node_id === PDF));
  assert.equal(syncGalleryFileEntries(f.plugin).created, 0);
  assert.equal(f.saves(), 1, 'no-op backfill never writes');
});

test('new files and moves into the path are registered after the first scan', () => {
  const f = fixture();
  syncGalleryFileEntries(f.plugin);
  f.files.push({ path: `${ROOT}/new.pdf`, name: 'new.pdf' });
  f.files.find(file => file.path === 'elsewhere/outside.pdf').path = `${ROOT}/moved.pdf`;
  assert.deepEqual(syncGalleryFileEntries(f.plugin).paths, [`${ROOT}/moved.pdf`, `${ROOT}/new.pdf`]);
});

test('managed House icons and node_file-backed existing entries are never duplicated', () => {
  const f = fixture();
  f.db.data.entries.push({ id: 'migrated', canvas_path: SENTINEL, node_id: '', properties: { node_file: PDF } });
  f.plugin.resolveFolderBackedHouseEntryId = path => path.endsWith('notes.txt') ? 'folder-owner' : undefined;
  assert.equal(syncGalleryFileEntries(f.plugin).created, 0);
  f.plugin.resolveFolderBackedHouseEntryId = path => path.endsWith('notes.txt') ? null : undefined;
  assert.equal(syncGalleryFileEntries(f.plugin).created, 0, 'an unassigned managed icon also stays with House handling');
});

test('unready databases, unloading, empty and invalid paths never write', () => {
  for (const override of [{ galleryPath: '' }, { galleryPath: 'missing' }, { galleryPath: PDF }, { _tagStudioUnloading: true }]) {
    const f = fixture(); Object.assign(f.plugin, override);
    assert.equal(syncGalleryFileEntries(f.plugin).created, 0);
    assert.equal(f.saves(), 0);
  }
  for (const mode of ['memory', 'error']) {
    const f = fixture(); f.db.fallbackMode = mode;
    assert.equal(syncGalleryFileEntries(f.plugin).created, 0);
    assert.equal(f.saves(), 0);
  }
});

test('queued scans coalesce bursts, use the latest path and reapply an active search after backfill', () => {
  const timers = new Map(); let next = 0, submitted = 0, refreshes = 0;
  const host = pluginMethods(['syncGalleryFileEntries', 'scheduleGalleryEntrySync'], { globals: {
    setTimeout(fn) { timers.set(++next, fn); return next; }, clearTimeout(id) { timers.delete(id); }
  } });
  const f = fixture(); Object.assign(host, f.plugin, { refreshSidebarViews() {}, refreshFullGraphPages() {} });
  host.app.workspace = { getLeavesOfType: () => [{ view: { searchEditorView: { state: { doc: { toString: () => 'untagged' } } }, submitQuery() { submitted++; }, renderGallery() { refreshes++; } } }] };
  host.scheduleGalleryEntrySync({ path: PDF });
  host.scheduleGalleryEntrySync({ path: DOCX });
  assert.equal(timers.size, 1);
  const run = [...timers.values()][0]; timers.clear(); run();
  assert.equal(submitted, 1);
  assert.equal(refreshes, 0);
  host.scheduleGalleryEntrySync(); host.galleryPath = 'missing';
  [...timers.values()][0]();
  assert.equal(submitted, 1);
  assert.equal(f.saves(), 1);
});
