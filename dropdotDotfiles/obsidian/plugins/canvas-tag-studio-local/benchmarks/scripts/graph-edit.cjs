const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const patch = require('../../src/domain/services/graph/graph-clipboard-patch.js');
const history = require('../../src/domain/services/graph/graph-history-service.js');
const { InlineTagStudioCompatDb } = require('../../src/domain/db/InlineTagStudioCompatDb.js');
const { createFullGraphNodeAndEdge } = require('../../src/domain/full-graph-mutations.js');
const argumentsByName = new Map();
for (let index = 2; index < process.argv.length; index += 2) argumentsByName.set(process.argv[index], process.argv[index + 1]);

function loadBaseline(filename, originalPath) {
  return require('../helpers/load-baseline.cjs').loadBaselineSource(
    fs.readFileSync(filename, 'utf8'), path.relative(root, originalPath)
  );
}

function timed(callback) {
  const started = performance.now();
  const result = callback();
  return { result, milliseconds: Number((performance.now() - started).toFixed(3)) };
}

async function main() {
  const results = { environment: { node: process.version, database: 'real synchronous Ladybug WASM, in-memory; no IndexedDB mount',
    note: 'Database comparisons use the same current history/patch helpers. Counts exclude fixture creation. Browser repaint and battery use are not measured.' }, patches: [], database: [] };
  const baselinePatchPath = argumentsByName.get('--baseline-patch');
  const baselinePatch = baselinePatchPath ? require(path.resolve(baselinePatchPath)) : null;
  for (const count of [500, 2500, 10000]) {
    const before = { tags: Array.from({ length: count }, (_, index) => ({ id: String(index), name: `Tag ${index}`, properties: { note: 'unchanged' } })) };
    for (const operation of ['small edit', 'remove 100']) {
      const after = operation === 'small edit' ? { tags: before.tags.map((tag, index) => index ? tag : { ...tag, name: 'Renamed' }) }
        : { tags: before.tags.slice(100) };
      const optimized = timed(() => patch.createScopedPatch(before, after));
      const previous = baselinePatch ? timed(() => baselinePatch.createScopedPatch(before, after)) : null;
      if (previous) assert.deepEqual(optimized.result, previous.result);
      assert.deepEqual(patch.applyScopedPatch(before, optimized.result).tags, after.tags);
      results.patches.push({ records: count, operation, beforeMs: previous?.milliseconds, afterMs: optimized.milliseconds });
    }
  }

  const runtime = require('../../vendor/ladybug-idbfs-sync.cjs');
  await runtime.init();
  const currentLadybug = require('../../tagstudio-ladybugdb.js');
  const baselineLadybugPath = argumentsByName.get('--baseline-ladybug');
  const previousLadybug = baselineLadybugPath ? loadBaseline(baselineLadybugPath, path.join(root, 'tagstudio-ladybugdb.js')) : null;
  for (const count of [250, 1000]) {
    for (const implementation of [previousLadybug ? 'before' : null, 'after'].filter(Boolean)) {
      const ladybug = implementation === 'before' ? previousLadybug : currentLadybug;
      const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1);
      const connection = new runtime.Connection(database, 1);
      const data = ladybug.defaultCompatData();
      data.tags = Array.from({ length: count }, (_, index) => ({ id: randomUUID(), name: `Tag ${index}`, shorthand: null }));
      await ladybug.ensureSchema(connection);
      await ladybug.saveCompatData(connection, data);
      const db = new (ladybug.wrapCompatDb(InlineTagStudioCompatDb))({}, 'benchmark');
      db._lbugDb = database; db._lbugConn = connection; db._refreshProjectionSync();
      db.configureFamilyRelations({ sharedTagRelationLabels: [] });
      const plugin = { db, saveSettings: async () => {}, subtreeCutPasteRenderers: new Set(), getFamilyRelationPolicy: () => ({ sharedTagRelationLabels: [] }) };
      db.plugin = plugin; history.installGraphHistory(plugin);
      const parent = data.tags[0].id;
      const counts = { projectionReads: 0, commits: 0, checkpoints: 0, refreshRequests: 0 };
      const query = connection.query.bind(connection);
      connection.query = statement => {
        if (statement === 'COMMIT') counts.commits++;
        if (statement === 'CHECKPOINT') counts.checkpoints++;
        if (statement.includes('RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand')) counts.projectionReads++;
        return query(statement);
      };
      try {
        const measurement = timed(() => history.runGraphOperation(plugin, 'Create and connect benchmark', () => {
          if (implementation === 'before') {
            const state = patch.clone(db.getFullGraphState());
            const created = db.upsertTagDefinition('Benchmark child', { forceNewInstance: true });
            db.setFullGraphState(state);
            counts.refreshRequests++;
            const connected = patch.clone(db.getFullGraphState());
            connected.edges.push({ id: randomUUID(), source_id: parent, target_id: created.id, relation_type: 'contains', properties: {} });
            db.setFullGraphState(connected);
            counts.refreshRequests++;
          } else {
            createFullGraphNodeAndEdge(db, { rawId: parent }, 'Tag', 'Benchmark child', 'contains', { tagOptions: { forceNewInstance: true } });
            counts.refreshRequests++;
          }
        }));
        assert.equal(plugin.graphClipboardHistory.undo.length, 1);
        results.database.push({ records: count, implementation, operation: 'create and connect', milliseconds: measurement.milliseconds, ...counts });
        for (const operation of ['remove one', 'remove 20']) {
          for (const key of Object.keys(counts)) counts[key] = 0;
          plugin.graphClipboardHistory.undo.length = 0;
          const selected = db.data.tags.slice(2, operation === 'remove one' ? 3 : 22).map(tag => tag.id);
          const removal = timed(() => history.runGraphOperation(plugin, operation, () => {
            if (implementation === 'before') {
              for (const id of selected) { db.deleteTagDefinitionById(id); counts.refreshRequests++; }
            } else {
              db.runGraphEditBatch(operation, staged => {
                for (const id of selected) staged.deleteTagDefinitionById(id);
                return true;
              });
              counts.refreshRequests++;
            }
          }));
          assert.equal(plugin.graphClipboardHistory.undo.length, 1);
          results.database.push({ records: count, implementation, operation, milliseconds: removal.milliseconds, ...counts });
        }
      } finally { await db.close(); }
    }
  }
  const contents = JSON.stringify(results, null, 2) + '\n';
  if (argumentsByName.get('--output')) fs.writeFileSync(argumentsByName.get('--output'), contents);
  process.stdout.write(contents);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
