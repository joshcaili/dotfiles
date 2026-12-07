const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { checkpointSafeIdbfsBackend } = require('../src/domain/services/idbfs-sync.js');
const runtime = require('../vendor/ladybug-idbfs-sync.cjs');
const ladybug = require('../tagstudio-ladybugdb.js');
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');

// Use the shipped WASM filesystem and IDBFS reconcile implementation, with an
// isolated asynchronous object store so no Obsidian user storage is accessed.
function remoteStore(idbfs) {
  const entries = new Map(), pending = [];
  const db = { transaction() {
    const transaction = { objectStore: () => ({
      put(entry, path) {
        entries.set(path, structuredClone(entry));
        const request = {};
        queueMicrotask(() => request.onsuccess?.({ target: request }));
        return request;
      },
      delete(path) {
        entries.delete(path);
        const request = {};
        queueMicrotask(() => request.onsuccess?.({ target: request }));
        return request;
      },
      get(path) {
        const request = { result: structuredClone(entries.get(path)) };
        queueMicrotask(() => request.onsuccess?.({ target: request }));
        return request;
      }
    }) };
    setImmediate(() => transaction.oncomplete?.());
    return transaction;
  } };
  const original = idbfs.getRemoteSet;
  idbfs.getRemoteSet = (mount, callback) => pending.push(() => callback(null, {
    type: 'remote', db, entries: Object.fromEntries([...entries].map(([path, entry]) => [path, { timestamp: entry.timestamp }]))
  }));
  return { entries, pending, restore: () => { idbfs.getRemoteSet = original; },
    release() { assert.equal(pending.length, 1); pending.shift()(); } };
}

test('a checkpoint removing a listed file reproduces the original IDBFS ENOENT and the mounted fix saves 58 imports', async () => {
  await runtime.init();
  const FS = runtime.getFS(), idbfs = FS.filesystems.IDBFS;
  const mountPath = '/idbfs-import-' + randomUUID();
  const remote = remoteStore(idbfs);
  const sync = (backend, mount, populate = false) => new Promise((resolve, reject) =>
    backend.syncfs(mount, populate, error => error ? reject(error) : resolve()));
  FS.mkdir(mountPath);
  const backend = checkpointSafeIdbfsBackend(idbfs);
  let mount = FS.mount(backend, {}, mountPath).mount;
  let database, connection, db;
  try {
    const temporary = mountPath + '/checkpoint.shadow';
    FS.writeFile(temporary, 'temporary checkpoint data');
    const broken = assert.rejects(sync(idbfs, mount), /No such file or directory/);
    FS.unlink(temporary);
    remote.release();
    await broken;
    // The failed transaction can still complete after its error callback.
    await new Promise(resolve => setImmediate(resolve));

    database = new runtime.Database(mountPath + '/graph.lbug', 64 * 1024 * 1024, 1);
    connection = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(connection);
    await ladybug.saveCompatData(connection, ladybug.defaultCompatData());
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))({ vault: { getAbstractFileByPath: () => null } }, 'import-test');
    Object.assign(db, { _lbugDb: database, _lbugConn: connection, _lbugFs: FS, _idbfsMountPath: mountPath });
    db._refreshProjectionSync();
    const paths = Array.from({ length: 58 }, (_, i) => `Images/import-${i}.png`);
    const importedIds = [];
    for (let offset = 0; offset < paths.length; offset += 10) {
      importedIds.push(...db.ensureVaultFileEntries(paths.slice(offset, offset + 10)));
      db._deferredCheckpoint.flush();
      FS.writeFile(temporary, 'transient');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(remote.pending.length, 1);
      // Force a checkpoint between starting the save and the remote cursor
      // callback, exactly where the original code retained stale local paths.
      db.updateEntryProperties(importedIds[0], { imported: importedIds.length });
      db._deferredCheckpoint.flush();
      FS.unlink(temporary);
      remote.release();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      // The revision queued during the save must also reach persistent bytes.
      while (remote.pending.length) {
        remote.release();
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));
      }
      await db._flushLadybug();
      assert.equal(db._fsSyncError, null);
    }
    assert.equal(importedIds.length, 58);
    await db.close();
    connection = database = null;
    mount = FS.mount(backend, {}, mountPath).mount;
    const populate = sync(backend, mount, true);
    remote.release();
    await populate;
    database = new runtime.Database(mountPath + '/graph.lbug', 64 * 1024 * 1024, 1);
    connection = new runtime.Connection(database, 1);
    const restored = await ladybug.loadCompatData(connection);
    assert.deepEqual(restored.entries.map(entry => entry.id).sort(), importedIds.slice().sort());
    assert.deepEqual(restored.entries.map(entry => entry.node_id).sort(), paths.slice().sort());
    assert.equal(restored.entries.find(entry => entry.id === importedIds[0]).properties.imported, 58);
    assert.equal(remote.entries.has(temporary), false);
  } finally {
    db?._deferredCheckpoint?.cancel();
    connection?.close(); database?.close();
    try { FS.unmount(mountPath); } catch {}
    FS.rmdir(mountPath);
    remote.restore();
  }
});

test('populate keeps the original backend and save errors reach callers', () => {
  const failure = new Error('IndexedDB unavailable'), mount = {};
  let populated = 0, reconciled = 0;
  const idbfs = {
    syncfs(target, populate, callback) { assert.equal(target, mount); assert.equal(populate, true); populated++; callback(); },
    getRemoteSet(target, callback) { callback(failure); },
    getLocalSet() { assert.fail('must not read local files after a remote error'); },
    reconcile() { reconciled++; }
  };
  const backend = checkpointSafeIdbfsBackend(idbfs);
  backend.syncfs(mount, true, error => assert.equal(error, undefined));
  backend.syncfs(mount, false, error => assert.equal(error, failure));
  idbfs.getRemoteSet = (target, callback) => callback(null, {});
  idbfs.getLocalSet = (target, callback) => callback(failure);
  backend.syncfs(mount, false, error => assert.equal(error, failure));
  assert.equal(populated, 1);
  assert.equal(reconciled, 0);
});
