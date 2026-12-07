const { loadBaselineSource } = require("../helpers/load-baseline.cjs");
// Reproducible same-snapshot comparison with the working-tree evaluator saved
// before the opening optimizations. No database is opened or written.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '../..');
const filename = path.join(root, 'src/domain/services/query-language.js');
const current = require(filename);
const { connectedEntryToGalleryHit } = require('../../src/domain/services/full-graph-entry-search.js');
const { galleryCardKey } = require('../../src/gallery/gallery-selection.js');
exports.run = async ({ snapshot = '/tmp/gallery-opening-live-data.json', baseline = path.join(root, 'benchmarks/fixtures/gallery-opening-baseline/query-language.js') } = {}) => {
  const data = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
  const old = loadBaselineSource(fs.readFileSync(baseline, 'utf8'), 'src/domain/services/query-language.js');
  const settings=JSON.parse(fs.readFileSync(path.join(root,'data.json'),'utf8'));
  const options = {
    projectLabeledNodes: true,
    underRelationTypes:settings.graphPathBreadcrumbRelationTypes,
    entryResultKey(entry) {
      const hit = connectedEntryToGalleryHit(entry, { housePath: 'House', iconsPath: 'icons' });
      return hit?.canvas_path && hit.node_id
        ? galleryCardKey(hit.match_any_canvas ? '__tagstudio_any_canvas_search__' : hit.canvas_path, hit.node_id) : null;
    }
  };
  const queries = [
    ':Tag{name:garden}', 'foodpr', 'garden', '-:Tag{name:garden}',
    ':Entry{}', ':Entry{name:*}', '{name:garden}',
    ':Tag{name:garden} or :Tag{name:bottle}',
    ':Tag{name:garden} and -:Tag{name:ignore}',
    ':Entry{} -contains-> :Entry{}', ':Entry{} -contains*-> :Entry{}',
    '{name:garden} or {name:bottle}'
  ];
  for(const row of settings.savedPreviewGalleries||[]){
    const query=row.searchQuery?.trim();
    if(query&&!queries.includes(query)&&!current.isRawCypherQuery(query)&&!current.isLegacyGallerySearchQuery(query))queries.push(query);
  }
  const samples = [];
  for (const query of queries) {
    const started = performance.now();
    const expected = old.evaluateEntryQuery(data, query, options).map(entry => entry.id);
    const baselineMs = performance.now() - started;
    const syncStarted = performance.now();
    const synchronous = current.evaluateEntryQuery(data, query, options).map(entry => entry.id);
    const syncMs = performance.now() - syncStarted;
    const asyncStarted = performance.now();
    const asynchronous = (await current.evaluateEntryQueryAsync(data, query, options)).map(entry => entry.id);
    const asyncMs = performance.now() - asyncStarted;
    assert.deepEqual(synchronous, expected, `sync ordered IDs: ${query}`);
    assert.deepEqual(asynchronous, expected, `async ordered IDs: ${query}`);
    samples.push({ query, hits: expected.length, baselineMs, syncMs, asyncMs, identicalOrderedIds: true });
  }
  for (const query of [':Entry{name:*}', ':Tag{name:garden}', '{name:garden}', '-:Entry{name:*}']) {
    assert.deepEqual(current.evaluateNodeQuery(data, query).map(node => node.id), old.evaluateNodeQuery(data, query).map(node => node.id), `node query: ${query}`);
  }
  return { note: 'Same live-data snapshot; Node timing includes runtime/JIT and cooperative scheduling overhead, not Obsidian opening time.', entries: data.entries.length, samples, nodeQueriesCompared: 4 };
};
if (require.main === module) exports.run().then(result => {
  if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
}).catch(error => { console.error(error); process.exitCode = 1; });
