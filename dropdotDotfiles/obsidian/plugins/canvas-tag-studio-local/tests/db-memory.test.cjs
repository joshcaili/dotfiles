const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { loadSource } = require('./helpers/load-source.cjs');
const runtime = require('../vendor/ladybug-idbfs-sync.cjs');
const ladybug = require('../tagstudio-ladybugdb.js');
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const { CANVAS_MANUAL_NAMES_RESET_KEY } = require('../src/domain/utils/entry-name.js');

function statement(connection, query) {
  const result = connection.query(query);
  try { assert.ok(result.isSuccess(), result.getErrorMessage()); }
  finally { result.close(); }
}

// Exercise public startup/backup APIs with the shipped database engine. The
// runtime adapter uses only in-memory databases and a disposable vault folder.
async function startupFixture(t, { initial, recovery, legacy = false } = {}) {
  await runtime.init();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-filter-db-memory-'));
  const pluginDir = path.join(directory, '.obsidian', 'plugins', 'memory-test');
  const recoveryPath = path.join(pluginDir, 'tagstudio_compat.json');
  fs.mkdirSync(pluginDir, { recursive: true });
  if (recovery !== undefined) fs.writeFileSync(recoveryPath, typeof recovery === 'string' ? recovery : JSON.stringify(recovery));
  let preloaded = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
  const connection = new runtime.Connection(preloaded, 1);
  try {
    if (legacy) {
      statement(connection, 'CREATE NODE TABLE Tag(id INT64, name STRING, shorthand STRING, color STRING, label STRING, properties STRING, disambiguation_id INT64, PRIMARY KEY(id))');
      statement(connection, 'CREATE NODE TABLE Entry(id INT64, canvas_path STRING, node_id STRING, node_type STRING, name STRING, properties STRING, PRIMARY KEY(id))');
      await ladybug.ensureSchema(connection);
      statement(connection, "CREATE (:Tag {id: 1, name: 'Legacy', properties: '{}'})");
    } else {
      await ladybug.ensureSchema(connection);
      if (initial) await ladybug.saveCompatData(connection, initial);
    }
  } finally { connection.close(); }
  let reads = 0, resets = 0;
  const FS = { filesystems: { IDBFS: {} }, mkdir() {}, mount() {}, unmount() {},
    unlink() { resets++; }, syncfs(populate, callback) { callback(); } };
  const runtimePath = path.join(pluginDir, 'vendor', 'ladybug-idbfs-sync.cjs');
  const api = loadSource('tagstudio-ladybugdb.js', { mocks: {
    fs: { ...fs, readFileSync(file, ...args) {
      if (file === recoveryPath) reads++;
      return fs.readFileSync(file, ...args);
    } },
    [runtimePath]: { ...runtime, getFS: () => FS, Database: class {
      constructor() {
        const database = preloaded || new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
        preloaded = null;
        return database;
      }
    } }
  } });
  const app = { vault: { adapter: { getBasePath: () => directory }, getAbstractFileByPath: () => null, getFiles: () => [] } };
  const db = new (api.wrapCompatDb(InlineTagStudioCompatDb))(app, 'memory-test');
  t.after(async () => {
    try { await db.close(); }
    finally { preloaded?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
  });
  await db.initialize();
  assert.equal(await db.startEmbedded(), true, db._lastInitError);
  return { db, pluginDir, reads: () => reads, resets: () => resets };
}

for (const kind of ['entries', 'tags']) test(`healthy UUID startup with ${kind} skips the recovery export and freezes the canonical projection`, async t => {
  const initial = ladybug.defaultCompatData();
  initial[kind].push(kind === 'entries'
    ? { id: randomUUID(), canvas_path: 'cards.canvas', node_id: 'card', node_type: 'text', name: '', properties: { custom: ['retained'] } }
    : { id: randomUUID(), name: 'Preset', preset: 'Template', properties: { custom: ['retained'] } });
  const f = await startupFixture(t, { initial, recovery: '{invalid recovery JSON' });
  assert.equal(f.reads(), 0);
  assert.deepEqual(f.db.data, ladybug.loadCompatDataSync(f.db._lbugConn));
  assert.ok(Object.isFrozen(f.db.data));
  assert.ok(Object.isFrozen(f.db.data[kind][0].properties.custom));
  assert.equal(f.db.data, f.db._committedProjection);
});

test('empty startup seeds recovery entries and backs up their raw Canvas names before clearing them', async t => {
  const entryId = randomUUID();
  const recovery = { ...ladybug.defaultCompatData(), _metaProperties: {},
    entries: [{ id: entryId, canvas_path: 'cards.canvas', node_id: 'card', node_type: 'text', display_name: 'Saved Canvas heading' }] };
  const f = await startupFixture(t, { recovery });
  assert.equal(f.reads(), 1);
  assert.equal(f.db.data.entries[0].id, entryId);
  assert.equal(f.db.data.entries[0].name, '');
  assert.equal(f.db.data._metaProperties[CANVAS_MANUAL_NAMES_RESET_KEY], true);
  const backups = fs.readdirSync(f.pluginDir).filter(name => name.startsWith('tagstudio_canvas_entry_names_pre_v109_'));
  assert.equal(backups.length, 1);
  const backup = JSON.parse(fs.readFileSync(path.join(f.pluginDir, backups[0]), 'utf8'));
  assert.equal(backup.entries[0].name, 'Saved Canvas heading');
});

for (const legacy of [false, true]) test(`${legacy ? 'legacy numeric' : 'metadata-only UUID'} startup still reads its recovery export`, async t => {
  const recovery = ladybug.defaultCompatData();
  const id = randomUUID();
  recovery.tags.push({ id, name: 'Recovered preset', preset: 'Template' });
  const f = await startupFixture(t, { initial: ladybug.defaultCompatData(), recovery, legacy });
  assert.equal(f.reads(), 1);
  assert.ok(f.db.data.tags.some(tag => tag.id === id));
  assert.equal(f.resets(), legacy ? 1 : 0);
  assert.equal(await ladybug.hasUuidSchema(f.db._lbugConn), true);
});

for (const recovery of [undefined, '{broken JSON']) test(`empty startup keeps the default graph when recovery is ${recovery === undefined ? 'missing' : 'invalid'}`, async t => {
  const f = await startupFixture(t, { recovery });
  assert.deepEqual(f.db.data.entries, []);
  assert.deepEqual(f.db.data.tags, []);
});

test('backup export verifies and freezes the canonical database snapshot', async t => {
  const initial = ladybug.defaultCompatData();
  initial.tags.push({ id: randomUUID(), name: 'Preset', preset: 'Template', properties: { nested: { values: ['kept'] } } });
  const f = await startupFixture(t, { initial });
  const expected = ladybug.loadCompatDataSync(f.db._lbugConn);
  const filename = await f.db.exportBackup();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.pluginDir, filename), 'utf8')), expected);
  assert.deepEqual(f.db.data, expected);
  assert.ok(Object.isFrozen(f.db.data.tags[0].properties.nested.values));
});

test('instance creation dates persist and remain immutable in LadybugDB', async t => {
  const { CREATED_AT_KEY: key } = require('../src/domain/node-created-at.js');
  const { db } = await startupFixture(t);
  const first = db.upsertTagDefinition('Dated', { forceNewInstance: true });
  const stamp = db._findTagById(first.id).properties[key];
  assert.ok(Number.isFinite(Date.parse(stamp)));
  db.updateTagProperties(first.id, { [key]: 'fake', custom: 1 });
  db.updateTagDefinitionById(first.id, { properties: {} });
  assert.equal(db._findTagById(first.id).properties[key], stamp);
  assert.equal(ladybug.loadCompatDataSync(db._lbugConn).tags.find(row => row.id === first.id).properties[key], stamp);
  const plain = db.upsertTagDefinition('Plain dated');
  assert.ok(db._findTagById(plain.id).properties[key]);
});
