const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');
const { planCanvasEntryMigration, migrateCanvasEntryPaths } = loadSource('src/domain/services/canvas-entry-migration.js');
const { normalizeCanvasEntryImport } = loadSource('src/plugin/canvas-entry-inventory.js', {
  globals: { console: { warn() {} } }
});
const { reviewEmptyCanvasEntries } = loadSource('src/domain/services/graph/canvas-entry-lifecycle.js');
const sentinel = '__tagstudio_vault_file__';

const entry = (id, nodeId = id, properties, path = sentinel, type = 'file') => ({
  id, canvas_path: path, node_id: nodeId, node_type: type, properties
});
const canvas = (path, ...ids) => ({ path, nodes: ids.map(id => ({ id, type: 'file' })) });

test('backup imports normalize unique bindings and retain unresolved Entries and their relationships', async () => {
  const file = { path: 'test.canvas', extension: 'canvas', stat: { mtime: 1, size: 30 } };
  const vault = { getFiles: () => [file], getAbstractFileByPath: () => null,
    read: async () => JSON.stringify(canvas(file.path, 'found')) };
  const data = { entries: [entry('matched', 'found'), entry('unresolved', 'missing', { __tagstudio_canvas_entry: true })],
    tag_entries: [{ entry_id: 'matched', tag_id: 'a' }, { entry_id: 'unresolved', tag_id: 'b' }] };
  const imported = await normalizeCanvasEntryImport(data, vault);
  assert.deepEqual(imported.entries, [{ ...data.entries[0], canvas_path: file.path }, data.entries[1]]);
  assert.deepEqual(imported.tag_entries, data.tag_entries);
  assert.equal(data.entries[0].canvas_path, sentinel);
});

test('migration fixes proven paths and retains ambiguous, missing, occupied and standalone entries', () => {
  const entries = [entry('unique', 'one', { custom: true }, ''), entry('hinted', 'copy', { canvas_path: 'a.canvas' }),
    entry('ambiguous', 'two-copies'), entry('missing', 'gone', { __tagstudio_canvas_entry: true }),
    entry('occupied', 'taken'), entry('actual', 'taken', null, 'a.canvas'), entry('standalone', 'image.png'),
    entry('collision', 'real-file'), entry('dup-1', 'two-entries'), entry('dup-2', 'two-entries')];
  const canvases = [canvas('a.canvas', 'one', 'copy', 'two-copies', 'taken', 'real-file', 'two-entries'),
    canvas('b.canvas', 'copy', 'two-copies')];
  const hasVaultPath = path => ['image.png', 'real-file'].includes(path);
  const plan = planCanvasEntryMigration(entries, canvases, hasVaultPath);
  assert.deepEqual(plan.moves.map(({ id, to }) => [id, to]), [['unique', 'a.canvas'], ['hinted', 'a.canvas']]);
  assert.deepEqual(Object.fromEntries(plan.unresolved.map(({ id, reason }) => [id, reason])), {
    ambiguous: 'multiple-cards', missing: 'missing-card', occupied: 'existing-entry', collision: 'standalone-path-conflict',
    'dup-1': 'multiple-entries', 'dup-2': 'multiple-entries'
  });
  const data = { entries, tag_entries: [{ entry_id: 'unique', tag_id: 'tag' }], fields: [{ entry_id: 'hinted', value: 42 }] };
  const migrated = migrateCanvasEntryPaths(data, plan.moves);
  assert.deepEqual(migrated.entries, entries.map(e => plan.moves.some(move => move.id === e.id) ? { ...e, canvas_path: 'a.canvas' } : e));
  assert.equal(migrated.tag_entries, data.tag_entries);
  assert.equal(migrated.fields, data.fields);
  assert.equal(entries[0].canvas_path, '');
  assert.deepEqual(planCanvasEntryMigration(migrated.entries, canvases, hasVaultPath).moves, []);
  assert.throws(() => migrateCanvasEntryPaths(migrated, plan.moves), /binding changed/);
});

test('audit is read-only and migration takes a backup before patching and flushing', async () => {
  const reports = [], notices = [], actions = [], commands = new Map();
  const { registerCanvasEntryMigrationCommands } = loadSource('src/plugin/commands/canvas-entry-migration-commands.js', {
    globals: { console: { info(_label, data) { reports.push(data); }, error(_label, error) { assert.fail(error); } } },
    mocks: {
      'src/domain/services/graph/graph-history-service.js': { runGraphOperation(_plugin, _label, callback) { callback(); } },
      'src/domain/services/system-graph-clipboard.js': { protectedCuts() { return []; } },
      'src/domain/services/graph/graph-cut-paste.js': { refresh() { actions.push('refresh'); } }
    }
  });
  const db = { enabled: true, fallbackMode: 'ladybugdb', data: { entries: [entry('legacy')] },
    async exportBackup() { actions.push('backup'); return 'backup.json'; },
    applyGraphClipboardPatch(patch) {
      actions.push('patch');
      assert.deepEqual(patch[0].path, ['entries']);
      this.data = { entries: [patch[0].added[0].value] };
      return true;
    }, async _flushLadybug() { actions.push('flush'); } };
  const file = { path: 'source.canvas', extension: 'canvas', stat: { mtime: 1, size: 50 } };
  const plugin = { db, app: { vault: { getFiles: () => [file], getAbstractFileByPath: () => null,
    read: async () => JSON.stringify(canvas(file.path, 'legacy')) } }, addCommand(cmd) { commands.set(cmd.id, cmd); } };
  registerCanvasEntryMigrationCommands(plugin, class { constructor(message) { notices.push(message); } });
  await commands.get('audit-legacy-canvas-entries').callback();
  assert.deepEqual(actions, []);
  assert.equal(reports[0].moves.length, 1);
  await commands.get('migrate-legacy-canvas-entries').callback();
  assert.deepEqual(actions, ['backup', 'patch', 'refresh', 'flush']);
  assert.equal(reports[1].backup, 'backup.json');
  assert.match(notices[1], /1 Canvas Entries migrated/);
  assert.equal(db.data.entries[0].canvas_path, file.path);
});

test('empty Entry review cleans uniquely hinted legacy bindings and preserves contested cards', () => {
  const entries = [entry('hinted', 'copy', { canvas_path: 'a.canvas' }),
    entry('direct', 'contested', null, 'a.canvas'), entry('legacy', 'contested'),
    entry('reused-id', 'conflicting-id', null, 'a.canvas'), entry('reused-id', 'standalone.png'),
    entry('duplicate-card', 'same-path')];
  const canvases = [canvas('a.canvas', 'copy', 'contested', 'conflicting-id', 'same-path'), canvas('b.canvas', 'copy')];
  canvases[0].nodes.push({ id: 'same-path', type: 'text' });
  const report = reviewEmptyCanvasEntries({ entries }, canvases, path => path === 'standalone.png');
  assert.deepEqual(report.ids, ['hinted']);
  assert.deepEqual(report.review.map(item => item.id).sort(), ['direct', 'duplicate-card', 'legacy', 'reused-id']);
});

test('empty Entry confirmation rechecks native cards, saved graph data and active database', async t => {
  for (const change of ['card missing', 'saved field', 'database connection changed']) await t.test(change, async () => {
    const file = { path: 'source.canvas', extension: 'canvas', stat: { mtime: 1, size: 50 } };
    const card = { id: 'native-card', type: 'text' };
    const record = entry('empty', card.id, {}, file.path, card.type);
    let canvasData = { nodes: [card] };
    const db = { enabled: true, _lbugConn: {}, data: { entries: [record] },
      applyGraphClipboardPatch() { assert.fail('stale cleanup wrote to the database'); } };
    const commands = new Map();
    const notices = [];
    const plugin = { db, app: { vault: { getFiles: () => [file], getAbstractFileByPath: () => null,
      read: async () => JSON.stringify(canvasData) } }, addCommand(cmd) { commands.set(cmd.id, cmd.callback); } };
    let modalOpened;
    let confirm;
    const opened = new Promise(resolve => { modalOpened = resolve; });
    class Modal {
      titleEl = { setText() {} };
      contentEl = { createEl(_tag, { text }) {
        return { addEventListener(_event, callback) { if (text === 'Remove empty Entries') confirm = callback; } };
      } };
      open() { this.onOpen(); modalOpened(); }
      close() { this.onClose(); }
    }
    const { registerCanvasEntryMigrationCommands } = loadSource('src/plugin/commands/canvas-entry-migration-commands.js', {
      obsidian: { Modal }, globals: { console: { info() {} } }
    });
    registerCanvasEntryMigrationCommands(plugin, class Notice { constructor(message) { notices.push(message); } });
    const running = commands.get('review-empty-canvas-entries')();
    await opened;
    if (change === 'card missing') {
      canvasData = { nodes: [] };
      file.stat.mtime++;
    } else if (change === 'saved field') db.data.fields = [{ entry_id: record.id, key: 'custom' }];
    else db._lbugConn = {};
    confirm();
    await running;
    assert.deepEqual(db.data.entries, [record]);
    assert.match(notices.at(-1), /eligible Entries changed|active database changed/);
  });
});
