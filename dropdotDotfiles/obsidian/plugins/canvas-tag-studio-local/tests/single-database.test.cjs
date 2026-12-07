const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const ladybugPath = path.join(root, 'tagstudio-ladybugdb.js');

// Exercise the real persistence lifecycle with an isolated IDBFS host, without
// opening Obsidian's IndexedDB or adding test-only production exports.
function persistenceHost(FS = {}) {
  const source = fs.readFileSync(ladybugPath, 'utf8');
  const context = vm.createContext({ require: Module.createRequire(ladybugPath), module: { exports: {} },
    __dirname: root, console, setTimeout, clearTimeout, FS });
  const api = vm.runInContext(`${source}\nlbugModule = { getFS: () => FS };\n({ vaultStoragePath, mountPersistentFs, unmountPersistentFs, resetMarkedPersistentStore, backupCanvasEntryNames });`, context);
  return { api, context };
}

test('one vault keeps its original IndexedDB mount and database filename across reopen', async () => {
  const basePath = '/isolated-vault';
  const app = { vault: { adapter: { getBasePath: () => basePath } } };
  const expected = '/tagstudio/' + crypto.createHash('sha256').update(basePath).digest('hex');
  const directories = [], mounts = [], syncs = [], files = new Map();
  const originalFile = expected + '/tagstudio.lbug.db';
  const storedBytes = Buffer.from('existing vault database');
  const FS = { filesystems: { IDBFS: {} }, mkdir: directory => directories.push(directory),
    mount(backend, options, location) {
      assert.equal(Object.getPrototypeOf(backend), FS.filesystems.IDBFS);
      assert.equal(typeof backend.syncfs, 'function');
      mounts.push(location);
    },
    unmount(location) { assert.equal(location, expected); files.clear(); },
    syncfs(populate, callback) { syncs.push(populate); if (populate) files.set(originalFile, storedBytes); callback(); } };
  const { api } = persistenceHost(FS);
  const db = { app };
  for (let i = 0; i < 2; i++) {
    await api.mountPersistentFs(db);
    assert.equal(db.dbPath, originalFile);
    assert.equal(files.get(db.dbPath), storedBytes);
    api.unmountPersistentFs(db);
    assert.equal(db._idbfsMountPath, null);
  }
  assert.deepEqual(mounts, [expected, expected]);
  assert.deepEqual(syncs, [true, true]);
  assert.deepEqual(directories, ['/tagstudio', expected, '/tagstudio', expected]);
  assert.notEqual(api.vaultStoragePath({ vault: { adapter: { getBasePath: () => '/another-vault' } } }), expected);
});

test('startup reset targets only the vault store and consumes its marker after success', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'single-database-reset-'));
  const marker = path.join(directory, '.reset-ladybugdb-on-start');
  const app = { vault: { adapter: { getBasePath: () => directory } } };
  const db = { app, pluginDir: directory };
  const { api, context } = persistenceHost();
  const deleted = [];
  context.indexedDB = { deleteDatabase(name) {
    deleted.push(name);
    const request = {};
    queueMicrotask(() => request.onsuccess());
    return request;
  } };
  try {
    assert.equal(await api.resetMarkedPersistentStore(db), false);
    fs.writeFileSync(marker, 'reset');
    await api.resetMarkedPersistentStore(db);
    assert.deepEqual(deleted, [api.vaultStoragePath(app)]);
    assert.equal(fs.existsSync(marker), false);
    fs.writeFileSync(marker, 'retry');
    context.indexedDB.deleteDatabase = () => { throw new Error('storage unavailable'); };
    await assert.rejects(api.resetMarkedPersistentStore(db), /storage unavailable/);
    assert.equal(fs.existsSync(marker), true);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('new entry-name recovery backups retain entries without profile metadata', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'single-database-backup-'));
  const { api } = persistenceHost();
  const { backupEntryNameValues } = require('../src/domain/services/entry-name-reset.js');
  const entries = [{ id: 'entry', canvas_path: 'test.canvas', node_id: 'card', name: 'Saved name' }];
  try {
    const migrationBackup = api.backupCanvasEntryNames({ pluginDir: directory }, entries, 108);
    const clearingBackup = backupEntryNameValues({ pluginDir: directory, data: { version: 110, entries } }).backupPath;
    for (const name of [migrationBackup, clearingBackup]) {
      const snapshot = JSON.parse(fs.readFileSync(name, 'utf8'));
      assert.equal(Object.hasOwn(snapshot, 'profileId'), false);
      assert.equal(snapshot.version, name === migrationBackup ? 108 : 110);
      assert.equal(snapshot.entries[0].name, 'Saved name');
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('targeted recovery checks the original vault path without requiring profile state', async () => {
  const { recover } = require('../tools/maintenance/recover_deleted_house_entry.cjs');
  const { vaultStoragePath } = require('../tagstudio-ladybugdb.js');
  const app = { vault: { adapter: { getBasePath: () => '/isolated-vault' } } };
  const db = { enabled: true, dbPath: vaultStoragePath(app) + '/tagstudio.lbug.db',
    data: { entries: [{ id: '2706e47b-663e-461b-9f77-f5a938463246' }] } };
  await assert.rejects(recover({ app, db }), /Entry already exists/);
  db.dbPath = '/another-database';
  await assert.rejects(recover({ app, db }), /original storage path/);
});

test('saving settings drops legacy profile fields while retaining ordinary configuration', async () => {
  const { saveSettings } = pluginMethods(['saveSettings']);
  let saved;
  await saveSettings.call({ databaseProfiles: [{ id: 'legacy', name: 'Legacy' }], activeDatabaseProfileId: 'legacy',
    clipboardVaultId: 'vault-id', galleryPath: 'Media', housePath: 'House', ignoredTags: ['private'],
    saveData: async value => { saved = value; } });
  assert.equal(Object.hasOwn(saved, 'databaseProfiles'), false);
  assert.equal(Object.hasOwn(saved, 'activeDatabaseProfileId'), false);
  assert.equal(saved.clipboardVaultId, 'vault-id');
  assert.equal(saved.galleryPath, 'Media');
  assert.equal(saved.housePath, 'House');
  assert.deepEqual(saved.ignoredTags, ['private']);
});

const opened = [];
class Modal {
  constructor(app) { this.app = app; }
  open() { opened.push(this); }
  close() {}
}
const host = { Modal, SuggestModal: Modal, FuzzySuggestModal: Modal, Notice: class {} };
const contents = `module.exports = {
  ...require('../src/components/CanvasFilterSettingTabUI.tsx'),
  ...require('../src/components/ConfirmImportModalUI.tsx'),
  ...require('../src/modals/suggest-modals.js'),
  ...require('../src/plugin/register-commands.js')
};`;
const bundle = require('esbuild').buildSync({ stdin: { contents, resolveDir: __dirname }, bundle: true,
  platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text;
const uiModule = new Module(path.join(__dirname, 'single-database-bundled.cjs'), module);
uiModule.filename = path.join(__dirname, 'single-database-bundled.cjs');
uiModule.paths = module.paths;
uiModule.require = name => name === 'obsidian' ? host : Module.prototype.require.call(uiModule, name);
uiModule._compile(bundle, uiModule.filename);
const { CanvasFilterSettingTabUI, ConfirmImportModalUI, SyncDirectionModal, registerTagStudioCommands } = uiModule.exports;
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

test('settings and overwrite confirmation render without profile properties or methods', () => {
  const markup = renderToStaticMarkup(React.createElement(CanvasFilterSettingTabUI, { plugin: {}, app: {},
    onManageIgnoredTags() {}, mountPathEditor() {}, tagStudioFormatFamilyIdentityRules: () => '',
    tagStudioParseFamilyIdentityRules: () => [], tagStudioNormalizeGlobalTagAddEdgeReturnMode: () => 'continue' }));
  assert.match(markup, /Data Management/);
  assert.match(markup, /Manage ignored tags/);
  assert.doesNotMatch(markup, /database profile/i);
  const confirmation = renderToStaticMarkup(React.createElement(ConfirmImportModalUI, { onCancel() {}, onConfirm() {} }));
  assert.match(confirmation, /erase ALL data/);
  assert.match(confirmation, /LadybugDB database/);
  assert.doesNotMatch(confirmation, /profile/i);
});

test('command registration omits profile switching and retains graph and sync commands', () => {
  const commands = [];
  registerTagStudioCommands({ addCommand: command => commands.push(command), _graphHistoryKeysRegistered: true }, { import_obsidian: host });
  assert.ok(commands.some(command => command.id === 'tagstudio-graph-undo'));
  assert.ok(commands.some(command => /sync/i.test(command.name)));
  assert.ok(commands.every(command => !/profile/i.test(command.id + command.name)));
});

test('Neo4j import and mirror restore still confirm and execute against the single database', async () => {
  let imported = 0, restored = 0, refreshed = 0;
  const plugin = { db: { fallbackMode: 'ladybugdb', rebuildFromNeo4j: async () => { imported++; },
    restoreFullFromNeo4j: async () => { restored++; } }, refreshSidebarViews: () => { refreshed++; } };
  const picker = new SyncDirectionModal({}, plugin);
  await picker.onChooseSuggestion({ value: 'import' });
  assert.equal(imported, 0);
  await opened.pop().onConfirm();
  await picker.onChooseSuggestion({ value: 'restore-full' });
  const confirmation = opened.pop();
  assert.doesNotMatch(confirmation.message, /profile/i);
  assert.equal(restored, 0);
  await confirmation.onConfirm();
  assert.equal(imported, 1);
  assert.equal(restored, 1);
  assert.equal(refreshed, 2);
});
