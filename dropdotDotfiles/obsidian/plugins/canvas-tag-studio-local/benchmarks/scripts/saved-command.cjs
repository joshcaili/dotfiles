const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '../..');

function method(directory, name, globals) {
  if (directory === root) return require('../../tests/helpers/load-source.cjs').pluginMethods([name], { obsidian: globals.import_obsidian || {}, globals })[name];
  const source = fs.readFileSync(path.join(directory, 'src/main.js'), 'utf8');
  const start = source.search(new RegExp(`^  (?:async )?${name}\\(`, 'm'));
  const match = /\n  (?:async )?\w+\(/.exec(source.slice(start + 4));
  return vm.runInNewContext(`({ ${source.slice(start, start + 4 + match.index)} })`, globals)[name];
}

async function main() {
  const beforeRoot = process.argv[2] || fs.readFileSync('/tmp/saved-command-baseline-path.txt', 'utf8').trim();
  const runtime = require('../../vendor/ladybug-idbfs-sync.cjs'); await runtime.init();
  const snapshot = JSON.parse(fs.readFileSync(path.join(root, 'tagstudio_compat.json'), 'utf8'));
  const settings = JSON.parse(fs.readFileSync(path.join(root, 'data.json'), 'utf8'));
  const results = [];
  for (const [implementation, directory] of [['before', beforeRoot], ['after', root]]) {
    const requireSource = createRequire(path.join(directory, 'package.json'));
    const ladybug = requireSource('./tagstudio-ladybugdb.js');
    const Inline = requireSource('./src/domain/db/InlineTagStudioCompatDb.js').InlineTagStudioCompatDb;
    const historyFile = fs.existsSync(path.join(directory, 'src/domain/services/graph/graph-history-service.js')) ? './src/domain/services/graph/graph-history-service.js' : './src/domain/services/graph-history-service.js';
    const history = requireSource(historyFile);
    const database = new runtime.Database(':memory:', 64 * 1024 * 1024, 1), connection = new runtime.Connection(database, 1);
    try {
      await ladybug.ensureSchema(connection); await ladybug.saveCompatData(connection, snapshot);
      const db = new (ladybug.wrapCompatDb(Inline))({}, 'saved-command-benchmark', 'isolated');
      db._lbugDb = database; db._lbugConn = connection; db._refreshProjectionSync();
      db.configureFamilyRelations({ sharedTagRelationLabels: settings.sharedTagRelationLabels || [], familyIdentityRules: settings.familyIdentityRules });
      const fixtureNode = { id: 'saved-command-fixture', type: 'text' }, canvasPath = 'saved-command-fixture.canvas';
      const entry = db.ensureEntryForNode(canvasPath, fixtureNode);
      const globals = {
        require: requireSource, import_obsidian: { Notice: class {} }, TAGSTUDIO_VAULT_FILE_SENTINEL: '__tagstudio_vault_file__',
        tagStudioNormalizeGlobalTagAddEdgeLabel: value => String(value || '').trim().toLowerCase(),
        import_canvas_node_index: { getNodeTitle: () => '' },
        attachResolvedTagToGraphTarget: requireSource('./src/domain/services/global-tag-add-service.js').attachResolvedTagToGraphTarget
      };
      const counts = { commits: 0, projectionReads: 0, sidebarRefreshes: 0 };
      const query = connection.query.bind(connection);
      connection.query = statement => {
        if (statement === 'COMMIT') counts.commits++;
        if (statement.includes('RETURN t.id AS id, t.name AS name, t.shorthand AS shorthand')) counts.projectionReads++;
        return query(statement);
      };
      const plugin = { db, saveSettings: async () => {}, subtreeCutPasteRenderers: new Set(),
        app: { workspace: { activeLeaf: { view: {} } } },
        getFamilyRelationPolicy: () => db._familyRelationPolicy,
        getGlobalTagAddTargets: () => [{ canvasPath, nodeId: fixtureNode.id }],
        getActiveCanvasContext: () => ({ file: { path: canvasPath }, nodeIndex: new Map([[fixtureNode.id, fixtureNode]]) }),
        ensureEntryForNode(target, node) { return this.db.ensureEntryForNode(target, node); },
        showInstanceLinkNotice() {},
        refreshSidebarViews() { counts.sidebarRefreshes++; db.ensureEntryForNode(canvasPath, fixtureNode); db.ensureEntryForNode(canvasPath, fixtureNode); },
        refreshFullGraphPages() {},
        savedAddTagCommands: [{ id: 'fixture', tagName: 'Saved command benchmark child', forceNewInstance: true, edgeLabel: 'contains' }]
      };
      plugin.applyGlobalTagAddSelectionToTargets = method(directory, 'applyGlobalTagAddSelectionToTargets', globals);
      plugin.runSavedAddTagCommand = method(directory, 'runSavedAddTagCommand', globals);
      plugin.getExistingTagNames = method(directory, 'getExistingTagNames', globals);
      db.plugin = plugin; history.installGraphHistory(plugin);
      await new Promise(resolve => setTimeout(resolve, 0));
      const measure = async (operation, callback) => {
        const samples = [];
        for (let iteration = 0; iteration < 3; iteration++) {
          for (const key of Object.keys(counts)) counts[key] = 0;
          const started = performance.now(); await callback(iteration);
          await new Promise(resolve => setTimeout(resolve, 0));
          samples.push({ milliseconds: +(performance.now() - started).toFixed(3), ...counts });
        }
        const median = samples.slice().sort((a, b) => a.milliseconds - b.milliseconds)[1];
        results.push({ implementation, operation, ...median, samples });
      };
      await measure('four unchanged sidebar entry lookups', () => { for (let index = 0; index < 4; index++) db.ensureEntryForNode(canvasPath, fixtureNode); });
      await measure('saved relation picker names', () => plugin.getExistingTagNames());
      await measure('saved tag command and repeated sidebar ensures', async () => assert.equal(await plugin.runSavedAddTagCommand('fixture'), true));
      const tagId = db.data.tag_entries.find(row => String(row.entry_id) === String(entry)).tag_id;
      await measure('single native membership edit', iteration => assert.equal(db.runGraphEditBatch('Benchmark edge label', staged => staged.updateEntryTagRecord(entry, tagId, { label: iteration % 2 ? 'contains' : 'related' })), true));
    } finally { connection.close(); database.close(); }
  }
  const report = { environment: 'Real Ladybug WASM, isolated in-memory copies of tagstudio_compat.json; no user writes or browser painting',
    tags: snapshot.tags.length, entries: snapshot.entries.length, results };
  fs.writeFileSync(path.join(root, 'benchmarks/results/2026-10-19/2026-10-19-saved-command.json'), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
