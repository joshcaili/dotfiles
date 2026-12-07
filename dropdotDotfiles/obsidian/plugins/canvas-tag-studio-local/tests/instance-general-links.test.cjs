const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  AUTO_INSTANCE_LINK, CUT_INSTANCE_SUPPRESSIONS, reconcileInstanceGeneralLinks: reconcile
} = require('../src/domain/services/instance-general-link-service.js');
const { tagPreset } = require('../src/domain/services/preset-tag-duplicate-service.js');
const { InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js');
const { clone, createScopedPatch } = require('../src/domain/services/graph/graph-clipboard-patch.js');
const { createFullGraphNodeAndEdge } = require('../src/domain/full-graph-mutations.js');
const history = require('../src/domain/services/graph/graph-history-service.js');

const instance = (name, extra = {}) => ({ id: randomUUID(), name, shorthand: null, ...extra });
const preset = (name, value = 'preset') => instance(name, { preset: value });
function graph(tags) {
  const db = new InlineTagStudioCompatDb({}, 'test');
  return { ...db._defaultData(), tags };
}
function assertLink(data, general, tag) {
  const links = data.full_graph.edges.filter(edge => edge.source_id === general.id && edge.target_id === tag.id);
  assert.equal(links.length, 1);
  assert.equal(links[0].relation_type, 'hasInstance');
  assert.equal(links[0].properties[AUTO_INSTANCE_LINK], true);
  return links[0];
}

test('standalone instance gets a fresh preset without copying instance properties', () => {
  const plastic = instance(' Plastic ', { color: 'blue', properties: { thickness: 0.25 } });
  const data = graph([plastic]);
  const result = reconcile(data);
  assert.equal(result.createdPresets.length, 1);
  const general = result.createdPresets[0];
  assert.notEqual(general.id, plastic.id);
  assert.equal(general.name, 'Plastic');
  assert.equal(general.preset, 'preset');
  assert.equal(general.color, undefined);
  assert.deepEqual(Object.keys(general.properties), ["__tagstudio_created_at"]);
  assert.ok(Number.isFinite(Date.parse(general.properties.__tagstudio_created_at)));
  assert.deepEqual(plastic.properties, { thickness: 0.25 });
  assertLink(data, general, plastic);
  const after = clone(data);
  assert.deepEqual(reconcile(data), { added: [], removed: 0, createdPresets: [] });
  assert.deepEqual(data, after);
});

test('case and whitespace variants share one preset; preset nodes and blank names do not generate presets', () => {
  const tags = [instance('Plastic'), instance(' plastic '), instance('PLASTIC'), instance('  '), preset('Only preset')];
  const data = graph(tags);
  const result = reconcile(data);
  assert.equal(result.createdPresets.length, 1);
  for (const tag of tags.slice(0, 3)) assertLink(data, result.createdPresets[0], tag);
  assert.equal(result.added.length, 3);
});

test('reuses a unique existing preset regardless of preset marker storage', () => {
  for (const general of [preset('Plastic', 'Custom'), instance('Plastic', { properties: { preset: 'preset' } })]) {
    const plastic = instance('plastic');
    const data = graph([general, plastic]);
    assert.equal(reconcile(data).createdPresets.length, 0);
    assertLink(data, general, plastic);
  }
});

test('ambiguous presets do not gain automatic links or generate another preset', () => {
  const data = graph([preset('Plastic', 'A'), preset('plastic', 'B'), instance('Plastic')]);
  assert.deepEqual(reconcile(data), { added: [], removed: 0, createdPresets: [] });
  assert.equal(data.tags.length, 3);
});

test('manual links in both directions and legacy storage prevent duplicate automatic links', () => {
  for (const storage of ['full_graph', 'tag_parents', 'tag_compositions', 'tag_permanent_attributes']) {
    for (const reversed of [false, true]) {
      const general = preset('Plastic'), plastic = instance('Plastic');
      const data = graph([general, plastic]);
      const [source, target] = reversed ? [plastic.id, general.id] : [general.id, plastic.id];
      if (storage === 'full_graph') data.full_graph.edges.push({ id: randomUUID(), source_id: source, target_id: target, relation_type: 'hasInstance' });
      else if (storage === 'tag_parents') data.tag_parents.push({ parent_id: source, child_id: target, relationType: 'hasInstance' });
      else data[storage].push({ subject_id: source, attribute_id: target, rel_type: 'hasInstance' });
      const before = clone(data);
      assert.equal(reconcile(data).added.length, 0);
      assert.deepEqual(data, before);
    }
  }
});

test('swapped automatic links retain their ID, direction, and properties', () => {
  const plastic = instance('Plastic'), data = graph([plastic]);
  const { createdPresets: [general] } = reconcile(data);
  const edge = assertLink(data, general, plastic);
  [edge.source_id, edge.target_id] = [edge.target_id, edge.source_id];
  edge.properties.note = 'Keep me';
  const before = clone(data);
  assert.equal(reconcile(data).added.length, 0);
  assert.deepEqual(data, before);
});

test('cut instances and presets stay suppressed without replacement presets', () => {
  for (const cutGeneral of [false, true]) {
    const plastic = instance('Plastic'), general = preset('Plastic');
    const data = graph(cutGeneral ? [general, plastic] : [plastic]);
    data._metaProperties[CUT_INSTANCE_SUPPRESSIONS] = [cutGeneral ? general.id : plastic.id];
    const result = reconcile(data);
    assert.equal(result.createdPresets.length, 0);
    assert.equal(result.added.length, 0);
  }
});

test('history replay leaves the recorded graph untouched, including missing presets', () => {
  const data = graph([instance('Plastic')]), before = clone(data);
  assert.deepEqual(reconcile(data, { replay: true }), { added: [], removed: 0, createdPresets: [] });
  assert.deepEqual(data, before);
});

let runtime;
async function fixture(backend, seed = graph([])) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'instance-general-links-'));
  const app = { vault: { adapter: { getBasePath: () => directory }, configDir: '.obsidian' } };
  let db, database, connection, ladybug;
  const dbPath = `/instance-links-${randomUUID()}.lbug`;
  function openLadybug() {
    database = new runtime.Database(dbPath, 64 * 1024 * 1024, 1);
    connection = new runtime.Connection(database, 1);
    db._lbugDb = database; db._lbugConn = connection;
    db._refreshProjectionSync();
  }
  function reconcileLadybugOnOpen() {
    connection.query('BEGIN TRANSACTION').close();
    try {
      ladybug.reconcileInstanceLinksSync(connection);
      connection.query('COMMIT').close();
    } catch (error) {
      connection.query('ROLLBACK').close();
      throw error;
    }
    db._refreshProjectionSync();
  }
  if (backend === 'json') {
    const jsonPath = path.join(directory, '.obsidian', 'plugins', 'test', 'tagstudio_compat.json');
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(seed));
    db = new InlineTagStudioCompatDb(app, 'test');
    db.initialize();
    db.data._metaProperties.__tagstudio_full_graph = db.data.full_graph;
    db._save();
  } else {
    runtime ||= require('../vendor/ladybug-idbfs-sync.cjs');
    await runtime.init();
    ladybug = require('../tagstudio-ladybugdb.js');
    db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))(app, 'test');
    database = new runtime.Database(dbPath, 64 * 1024 * 1024, 1);
    connection = new runtime.Connection(database, 1);
    await ladybug.ensureSchema(connection);
    await ladybug.saveCompatData(connection, seed);
    db._lbugDb = database; db._lbugConn = connection;
    reconcileLadybugOnOpen();
    db.configureFamilyRelations({ sharedTagRelationLabels: [] });
  }
  const notices = [];
  const plugin = { db, saveSettings: async () => {}, subtreeCutPasteRenderers: new Set(),
    showInstanceLinkNotice: message => notices.push(message), refreshSidebarViews() {}, refreshFullGraphPages() {} };
  db.plugin = plugin;
  history.installGraphHistory(plugin);
  return { db, plugin, notices, ladybug,
    reload() {
      if (backend === 'json') { db._load(); db._save(); }
      else { connection.close(); database.close(); openLadybug(); reconcileLadybugOnOpen(); }
    },
    close() {
      db._closed = true;
      clearTimeout(db._instanceLinkRefreshTimer);
      if (connection) connection.close();
      if (database) database.close();
      if (runtime && backend === 'ladybug') runtime.getFS().unlink(dbPath);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

for (const backend of ['json', 'ladybug']) {
  test(`${backend}: last instance removes its isolated preset, notifies after commit, and undoes together`, async () => {
    const first = instance('Plastic'), second = instance('plastic');
    const f = await fixture(backend, graph([first, second]));
    try {
      const general = f.db.data.tags.find(tag => tagPreset(tag));
      f.db.deleteTagDefinitionById(first.id);
      assert.ok(f.db.data.tags.some(tag => tag.id === general.id));
      const beforeLast = clone(f.db.data);
      f.db.deleteTagDefinitionById(second.id);
      assert.equal(f.db.data.tags.length, 0);
      assert.equal(f.db.data.full_graph.edges.length, 0);
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.ok(f.notices.some(message => message.includes(`“${general.name}” has been deleted from the database`)));
      assert.equal(await history.replayGraphHistory(f.plugin), true);
      assert.deepEqual(f.db.data, beforeLast);
      assert.equal(await history.replayGraphHistory(f.plugin, true), true);
      assert.equal(f.db.data.tags.length, 0);
      f.reload();
      assert.equal(f.db.data.tags.length, 0);
    } finally { f.close(); }
  });

  test(`${backend}: deleting a preset keeps its instance and does not regenerate the preset on reload`, async () => {
    const plastic = instance('Plastic');
    const f = await fixture(backend, graph([plastic]));
    try {
      const general = f.db.data.tags.find(tag => tagPreset(tag));
      const before = clone(f.db.data);
      f.db.deleteTagDefinitionById(general.id);
      assert.deepEqual(f.db.data.tags.map(tag => tag.id), [plastic.id]);
      assert.equal(await history.replayGraphHistory(f.plugin), true);
      assert.deepEqual(f.db.data, before);
      assert.equal(await history.replayGraphHistory(f.plugin, true), true);
      f.reload();
      assert.deepEqual(f.db.data.tags.map(tag => tag.id), [plastic.id]);
    } finally { f.close(); }
  });

  test(`${backend}: last-instance cleanup preserves a preset with another semantic connection`, async () => {
    const plastic = instance('Plastic'), general = preset('Plastic'), parent = preset('Materials');
    const seed = graph([plastic, general, parent]);
    seed.tag_parents.push({ parent_id: parent.id, child_id: general.id, relationType: 'parentof' });
    const f = await fixture(backend, seed);
    try {
      f.db.deleteTagDefinitionById(plastic.id);
      assert.ok(f.db.data.tags.some(tag => tag.id === general.id));
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(f.notices.some(message => message.includes('deleted from the database')), false);
    } finally { f.close(); }
  });

  test(`${backend}: failed last-instance deletion retains both nodes and sends no deletion notice`, async () => {
    const f = await fixture(backend, graph([instance('Plastic')]));
    const before = clone(f.db.data), plastic = before.tags.find(tag => !tagPreset(tag));
    let restore;
    try {
      if (backend === 'json') {
        const rename = fs.renameSync;
        fs.renameSync = () => { throw new Error('simulated cleanup failure'); };
        restore = () => { fs.renameSync = rename; };
      } else {
        const query = f.db._lbugConn.query;
        f.db._lbugConn.query = function(statement, ...args) {
          if (statement === 'COMMIT') throw new Error('simulated cleanup failure');
          return query.call(this, statement, ...args);
        };
        restore = () => { f.db._lbugConn.query = query; };
      }
      assert.throws(() => f.db.deleteTagDefinitionById(plastic.id), /simulated cleanup failure/);
      assert.deepEqual(f.db.data, before);
      restore(); restore = null;
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(f.notices.length, 0);
      assert.equal(f.plugin.graphClipboardHistory.undo.length, 0);
      f.reload();
      assert.deepEqual(f.db.data, before);
    } finally { restore?.(); f.close(); }
  });

  test(`${backend}: backfills existing standalone instances and persists preset IDs across reopen`, async () => {
    const plastics = [instance('Plastic'), instance('plastic')];
    const f = await fixture(backend, graph(plastics));
    try {
      const general = f.db.data.tags.find(tag => tagPreset(tag));
      assert.equal(f.db.data.tags.length, 3);
      for (const plastic of plastics) assertLink(f.db.data, general, plastic);
      const before = clone(f.db.data);
      f.reload();
      assert.deepEqual(f.db.data, before);
      if (backend === 'ladybug') assert.deepEqual(f.ladybug.loadCompatDataSync(f.db._lbugConn), before);
    } finally { f.close(); }
  });

  test(`${backend}: creation is one undoable action and redo restores the same IDs`, async () => {
    const f = await fixture(backend);
    try {
      const before = clone(f.db.data);
      const plastic = f.db.upsertTagDefinition('Plastic', { forceNewInstance: true });
      const general = f.db.data.tags.find(tag => tagPreset(tag));
      assertLink(f.db.data, general, plastic);
      assert.equal(f.plugin.graphClipboardHistory.undo.length, 1);
      const after = clone(f.db.data);
      assert.equal(await history.replayGraphHistory(f.plugin), true);
      assert.deepEqual(f.db.data, before);
      assert.equal(await history.replayGraphHistory(f.plugin, true), true);
      assert.deepEqual(f.db.data, after);
      f.reload();
      assert.deepEqual(f.db.data, after);
      const second = f.db.upsertTagDefinition('plastic', { forceNewInstance: true });
      assertLink(f.db.data, general, second);
      assert.equal(f.db.data.tags.filter(tag => tagPreset(tag)).length, 1);
      f.db.deleteTagDefinitionById(plastic.id);
      assert.ok(f.db.data.tags.some(tag => tag.id === general.id), 'deleting an instance retains the reusable preset');
    } finally { f.close(); }
  });

  test(`${backend}: compound graph creation retains both user and automatic connections`, async () => {
    const f = await fixture(backend);
    try {
      const entry = f.db.createGraphEntry('Package');
      const before = clone(f.db.data);
      const created = createFullGraphNodeAndEdge(f.db, { rawId: entry.id }, 'Tag', 'Plastic', 'has material',
        { tagOptions: { forceNewInstance: true } });
      const general = f.db.data.tags.find(tag => tagPreset(tag));
      assertLink(f.db.data, general, created.record);
      assert.ok(f.db.data.full_graph.edges.some(edge => edge.source_id === entry.id && edge.target_id === created.record.id && edge.relation_type === 'has material'));
      const after = clone(f.db.data);
      assert.equal(await history.replayGraphHistory(f.plugin), true);
      assert.deepEqual(f.db.data, before);
      assert.equal(await history.replayGraphHistory(f.plugin, true), true);
      assert.deepEqual(f.db.data, after);
    } finally { f.close(); }
  });

  test(`${backend}: history replay can restore an instance without regenerating a missing preset`, async () => {
    const f = await fixture(backend);
    try {
      const before = clone(f.db.data), after = clone(before);
      after.tags.push(instance('Legacy instance'));
      f.db.applyGraphHistoryPatch(createScopedPatch(before, after), false, { historySteps: [createScopedPatch(before, after)] });
      assert.deepEqual(f.db.data, after);
    } finally { f.close(); }
  });

  test(`${backend}: failed persistence rolls back instance, preset, link, and history`, async () => {
    const f = await fixture(backend);
    const before = clone(f.db.data);
    let restore;
    try {
      if (backend === 'json') {
        const rename = fs.renameSync;
        fs.renameSync = () => { throw new Error('simulated disk failure'); };
        restore = () => { fs.renameSync = rename; };
      } else {
        const query = f.db._lbugConn.query;
        f.db._lbugConn.query = function(statement, ...args) {
          if (statement === 'COMMIT') throw new Error('simulated COMMIT failure');
          return query.call(this, statement, ...args);
        };
        restore = () => { f.db._lbugConn.query = query; };
      }
      assert.throws(() => f.db.upsertTagDefinition('Plastic', { forceNewInstance: true }), /simulated/);
      assert.deepEqual(f.db.data, before);
      assert.equal(f.plugin.graphClipboardHistory.undo.length, 0);
      restore(); restore = null;
      f.reload();
      assert.deepEqual(f.db.data, before);
      assert.equal(f.notices.length, 0);
    } finally { restore?.(); f.close(); }
  });
}
