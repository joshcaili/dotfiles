const test = require('node:test');
const assert = require('node:assert/strict');
const { createHouseCliTransactionService } = require('../src/domain/services/house/house-cli-transaction-service.js');

function fixture() {
  const files = new Set(['House/item', 'icons/item.png']);
  const cachedIcon = { path: 'icons/item.png' };
  const writes = [], reads = [], deletes = [];
  const folder = (id, path, avatar) => ({ id, node_type: 'folder', canvas_path: '__tagstudio_vault_file__', node_id: path, avatar });
  const db = {
    enabled: true, fallbackMode: 'ladybugdb',
    data: { entries: [folder('root', 'House'), folder('item', 'House/item', { imagePath: cachedIcon.path })] },
    async applyHouseCliProjection(data) { writes.push(data); db.data = data; return true; }
  };
  const vault = {
    adapter: { async exists(path) { return files.has(path); }, async rename() { throw Error('Unexpected rename'); } },
    getAbstractFileByPath(path) { return path === cachedIcon.path ? cachedIcon : path === 'House/item' ? { path, children: [] } : null; },
    async readBinary(file) { reads.push(file.path); return new Uint8Array([1, 2, 3]).buffer; },
    async delete(file) { deletes.push(file.path); files.delete(file.path); },
    async createBinary(path) { files.add(path); }
  };
  const service = createHouseCliTransactionService({ vault, db, housePath: 'House', iconsPath: 'icons', setTimeoutFn: () => 1, clearTimeoutFn() {} });
  const request = phase => service.handle({ version: 1, transactionId: 'delete-1', phase, operations: [{ type: 'delete', kind: 'folder', from: 'House/item' }] });
  return { files, vault, db, writes, reads, deletes, request };
}

test('external folder and icon trash can commit despite stale cached TFile, idempotently', async () => {
  const f = fixture();
  assert.equal((await f.request('prepare')).ok, true);
  f.files.clear(); // Emacs trashes both before Obsidian processes watcher events.
  const result = await f.request('commit');
  assert.equal(result.ok, true);
  assert.deepEqual(result.deletedEntryIds, ['item']);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.deletes, []);
  assert.deepEqual(await f.request('commit'), result);
  assert.equal(f.writes.length, 1);
});

for (const phase of ['readBinary', 'delete']) {
  test(`icon disappearing during ${phase} does not block deletion projection`, async () => {
    const f = fixture();
    assert.equal((await f.request('prepare')).ok, true);
    f.files.delete('House/item');
    f.vault[phase] = async () => { f.files.delete('icons/item.png'); throw Object.assign(Error('missing'), { code: 'ENOENT' }); };
    assert.equal((await f.request('commit')).ok, true);
    assert.equal(f.writes.length, 1);
    assert.equal(f.files.has('icons/item.png'), false);
  });
}

for (const code of ['EACCES', 'EIO', 'ENOENT']) {
  test(`existing icon with ${code} read error blocks commit and preserves graph`, async () => {
    const f = fixture();
    assert.equal((await f.request('prepare')).ok, true);
    f.files.delete('House/item');
    f.vault.readBinary = async () => { throw Object.assign(Error('unreadable'), { code }); };
    const result = await f.request('commit');
    assert.equal(result.ok, false);
    assert.equal(result.error.code, code);
    assert.equal(f.writes.length, 0);
    assert.equal(f.db.data.entries.length, 2);
  });
}

test('existing icons are removed normally and restored if database projection fails', async () => {
  const f = fixture();
  assert.equal((await f.request('prepare')).ok, true);
  f.files.delete('House/item');
  f.db.applyHouseCliProjection = async () => false;
  assert.equal((await f.request('commit')).ok, false);
  assert.deepEqual(f.deletes, ['icons/item.png']);
  assert.equal(f.files.has('icons/item.png'), true);
  assert.equal(f.db.data.entries.length, 2);
});
