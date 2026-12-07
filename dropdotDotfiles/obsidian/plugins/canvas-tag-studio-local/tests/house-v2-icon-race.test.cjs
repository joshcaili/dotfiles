const { pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const root = process.env.HOUSE_V2_PLUGIN_ROOT || path.resolve(__dirname, '..');
function source(relative) {
  const staged = process.env.HOUSE_V2_PATCH_DIR && path.join(process.env.HOUSE_V2_PATCH_DIR, relative.replaceAll('/', '__') + '.after');
  return fs.readFileSync(staged || path.join(root, relative), 'utf8');
}
function method(relative, name) {
  const found = source(relative).match(new RegExp(`^  (?:async )?${name}\\([^\\n]*\\) \\{[\\s\\S]*?^  \\}`, 'm'));
  assert.ok(found, name);
  return found[0];
}
function iconFixture() {
  const plugin = pluginMethods(['_handleQueuedHouseIconCreate']);
  let present = true, owner = null;
  const seen = [];
  Object.assign(plugin, {
    _houseFilesystemWatcherMutationDepth: 1,
    normalizeVaultPath: p => p,
    app: { vault: { getAbstractFileByPath: p => present ? { path: p } : null } },
    handleHouseIconCreate(file) { seen.push({ file, owner }); return owner ? false : 'created-duplicate'; }
  });
  return { plugin, seen, finish() { owner = 'committed-folder'; plugin._houseFilesystemWatcherMutationDepth = 0; }, remove() { present = false; } };
}

test('queued placeholder waits for its owning folder commit instead of creating a duplicate', async () => {
  const f = iconFixture();
  const pending = f.plugin._handleQueuedHouseIconCreate('icons/Foo.png');
  await new Promise(resolve => setImmediate(resolve));
  try { assert.equal(f.seen.length, 0); } finally { f.finish(); }
  assert.equal(await pending, false);
  assert.equal(f.seen.length, 1);
  assert.equal(f.seen[0].owner, 'committed-folder');
});

test('queued image is rechecked after a write and is skipped when removed or unloading', async () => {
  const f = iconFixture();
  const pending = f.plugin._handleQueuedHouseIconCreate('icons/Foo.png');
  f.remove(); f.finish();
  assert.equal(await pending, false);
  assert.equal(f.seen.length, 0);
  const closing = iconFixture(); closing.plugin._tagStudioUnloading = true;
  assert.equal(await closing.plugin._handleQueuedHouseIconCreate('icons/Foo.png'), false);
  assert.equal(closing.seen.length, 0);
});

test('real copied images remain queued and are handled sequentially after the owner commits', async () => {
  const { createHouseIconCreateQueue } = require(path.join(root, 'src/domain/services/house/house-icon-create-queue.js'));
  const f = iconFixture();
  const queue = createHouseIconCreateQueue({ handle: p => f.plugin._handleQueuedHouseIconCreate(p) });
  queue.enqueue('icons/A.png'); queue.enqueue('icons/B.png');
  await new Promise(resolve => setImmediate(resolve));
  try { assert.equal(f.seen.length, 0); } finally { f.finish(); }
  await queue.settled();
  assert.deepEqual(f.seen.map(x => x.file.path), ['icons/A.png', 'icons/B.png']);
});

for (const fails of [false, true]) {
  test(`graph path holds the icon queue until ${fails ? 'failed commit compensation finishes' : 'the complete draft commits'}`, async () => {
    let plugin, committed = false, compensated = false;
    const draft = { setFullGraphState() {} }, realDb = { runGraphEditBatch() {} };
    const code = method('src/graph/views/HouseGraphSidebarWidget.js', '_createHouseEntryPath');
    const widget = vm.runInNewContext(`new (class { ${code} })()`, {
      require(name) {
        if (name.includes('graph-edit-preparation')) return {
          createGraphEditDraft: () => draft,
          commitGraphEditDraft() { assert.ok(plugin._houseFilesystemWatcherMutationDepth > 0); if (fails) throw Error('commit failed'); committed = true; }
        };
        if (name.includes('graph-history-service')) return { withoutGraphHistory: fn => fn() };
        throw Error(name);
      },
      cloneFullGraphState: () => ({ nodes: [], edges: [] }),
      async createHouseEntryWithAvatar({ name }) { assert.ok(plugin._houseFilesystemWatcherMutationDepth > 0); return { record: { id: name }, generatedImagePath: name }; },
      async cleanupGeneratedHouseEntries() { assert.ok(plugin._houseFilesystemWatcherMutationDepth > 0); compensated = true; },
      positionFullGraphNode() {}
    });
    plugin = { houseFilesystemVersion: 2 };
    Object.assign(widget, { plugin, _db: () => realDb, _createHouseRelationEdge: () => true,
      _generatedHouseEntries: new Map(), _explicitHouseEntryNodes: new Set(),
      session: { retainDetachedNode() {} }, _refreshGraph() {} });
    if (fails) await assert.rejects(widget._createHouseEntryPath({ segments: ['A', 'B'] }), /commit failed/);
    else await widget._createHouseEntryPath({ segments: ['A', 'B'] });
    assert.equal(widget.plugin._houseFilesystemWatcherMutationDepth, 0);
    assert.equal(committed, !fails);
    assert.equal(compensated, fails);
  });
}

for (const hasPayload of [false, true]) {
  test(`rejected icon import ${hasPayload ? 'preserves a nonempty destination' : 'removes its empty destination'} and retains the input image`, async () => {
    const filename = path.join(root, 'src/domain/services/house/house-folder-sync-service.js');
    const module = new Module(filename, moduleParent());
    module.filename = filename; module.paths = Module._nodeModulePaths(path.dirname(filename));
    module._compile(source('src/domain/services/house/house-folder-sync-service.js'), filename);
    const { syncCreatedTopLevelHouseIcon } = module.exports;
    const db = { data: { entries: [{ id: 'root', node_type: 'folder', properties: { node_file: 'House' } }] } };
    const files = new Map([['House', { path: 'House', children: [] }], ['icons/Foo.png', { path: 'icons/Foo.png' }]]);
    const deleted = [];
    const vault = {
      getAbstractFileByPath: p => files.get(p),
      async createFolder(p) {
        files.set(p, { path: p, children: hasPayload ? [{ path: p + '/keep.md' }] : [] });
        // A competing folder owner commits between the two validation steps.
        db.data.entries.push({ id: 'winner', node_type: 'folder', properties: { node_file: 'House/elsewhere/Foo' } });
      },
      async delete(file) { deleted.push(file.path); files.delete(file.path); }
    };
    const result = await syncCreatedTopLevelHouseIcon({ vault, db, housePath: 'House', iconsPath: 'icons', iconPath: 'icons/Foo.png' });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'duplicate_name');
    assert.equal(files.has('House/Foo'), hasPayload);
    assert.equal(files.has('icons/Foo.png'), true);
    assert.deepEqual(deleted, hasPayload ? [] : ['House/Foo']);
  });
}
function moduleParent() { return module; }
