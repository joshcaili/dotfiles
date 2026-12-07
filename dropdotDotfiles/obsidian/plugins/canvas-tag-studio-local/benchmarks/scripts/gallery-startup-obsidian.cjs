// Isolated collection/geometry profiling against the read-only live vault.
// No tabs, editor state, database records, or plugin settings are changed.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');

exports.run = async app => {
  const livePlugin = app.plugins.plugins['canvas-filter'];
  const liveView = app.workspace.getLeavesOfType('tagstudio-preview-gallery-view')[0]?.view;
  assert.ok(liveView, 'Keep a preview gallery open for the isolated diagnostic');
  const source = fs.readFileSync(path.join(root, 'src/views/CardGalleryView.js'), 'utf8');
  const method = source.match(/^    async renderGallery\([^\n]*\) \{[\s\S]*?^    \}/m)[0];
  const sourceRequire = createRequire(path.join(root, 'src/views/CardGalleryView.js'));
  const benchmarkNow = Date.now();
  const environment = {
    require: id => {
      const loaded = sourceRequire(id);
      return id === '../gallery/gallery-sort.js' ? { ...loaded,
        sortGalleryRecords: (records, options) => loaded.sortGalleryRecords(records, { ...options, now: benchmarkNow })
      } : loaded;
    },
    console: { error: (...args) => { throw args.at(-1); } },
    import_obsidian: { TFolder: app.vault.getRoot().constructor },
    ...sourceRequire('../gallery/gallery-path.js'),
    ...sourceRequire('../gallery/gallery-media.js'),
    ...sourceRequire('../domain/services/gallery/gallery-search-result-filter.js'),
    TAGSTUDIO_ANY_CANVAS_SEARCH_PATH: '__tagstudio_any_canvas_search__',
    TAGSTUDIO_VAULT_FILE_SENTINEL: '__tagstudio_vault_file__'
  };
  const compile = body => new Function(...Object.keys(environment), `return ({ ${body} }).renderGallery;`)(...Object.values(environment));
  const sourceRender = compile(method);
  // Restore precisely the pre-optimization loop so both sides use the same
  // current source/dependencies, even when Obsidian has an older bundle loaded.
  const beforeMethod = method.replace(/                    if \(inHouse && this.plugin.houseFilesystemVersion >= 2\) \{[\s\S]*?                        if \(!houseAvatarLookup\(file.path\)\) continue;\n                    \}/,
    `                    if (inHouse && this.plugin.houseFilesystemVersion >= 2
                        && (!this.plugin.isCurrentHouseGalleryAvatar || !this.plugin.isCurrentHouseGalleryAvatar(file.path))) continue;`);
  assert.notEqual(beforeMethod, method, 'Expected optimized House icon loop');
  const baselineRender = compile(beforeMethod);
  const settingsBefore = fs.readFileSync(path.join(root, 'data.json'), 'utf8');
  const samples = [];
  let expectedSignature, expectedRecords;
  for (const [mode, render] of [['before', baselineRender], ['after', sourceRender]]) {
    for (let trial = 0; trial < 3; trial++) {
      const counters = { mode, trial, reads: 0, readMs: 0, avatarCalls: 0, avatarMs: 0, records: 0 };
      const plugin = Object.create(livePlugin);
      plugin.galleryCardAddedAt = { ...livePlugin.galleryCardAddedAt };
      plugin.saveSettings = async () => {};
      plugin.isCurrentHouseGalleryAvatar = function(...args) {
        const t = performance.now();
        try { return livePlugin.isCurrentHouseGalleryAvatar(...args); }
        finally { counters.avatarCalls++; counters.avatarMs += performance.now() - t; }
      };
      const vault = Object.create(app.vault);
      vault.cachedRead = async file => {
        const t = performance.now();
        try { return await app.vault.cachedRead(file); }
        finally { counters.reads++; counters.readMs += performance.now() - t; }
      };
      const fixtureApp = Object.create(app); fixtureApp.vault = vault;
      const container = document.createElement('div');
      container.style.cssText = 'position:fixed;left:-10000px;width:700px;height:500px';
      document.body.append(container);
      const start = performance.now();
      const host = Object.create(liveView);
      Object.assign(host, {
        app: fixtureApp, plugin, savedGalleryId: null, unsavedGalleryState: null, gridContainer: container,
        _virtualGallery: null, _galleryMetadata: null, _galleryGridCleanup: null, _galleryRecordData: null, _galleryResizeFrame: null,
        galleryCardDescriptors: new Map(), renderedGalleryCards: new Map(), galleryCardLayouts: new Map(),
        selectedGalleryCardKeys: new Set(), activeSearchHits: null,
        attachGalleryGridInteractions() {}, clearGalleryCardLayouts() {}, scheduleGalleryLayout() {},
        commitGalleryCardCatalog() { counters.catalogMs = performance.now() - start; },
        startVirtualGallery(grid, records) {
          counters.records = records.length;
          counters.totalMs = performance.now() - start;
          counters.geometryMs = counters.totalMs - counters.catalogMs;
          // Include order, targets, children, geometry and sort data in parity.
          const comparable = records.map(r => ({
            key: r.key, kind: r.kind, target: r.descriptor.target, node: r.node,
            children: r.children, version: r.version, mediaInfo: r.mediaInfo, sortData: r.sortData
          }));
          const signature = createHash('sha256').update(JSON.stringify(comparable)).digest('hex');
          expectedSignature ||= signature;
          expectedRecords ||= comparable;
          const first = comparable.findIndex((r, i) => JSON.stringify(r) !== JSON.stringify(expectedRecords[i]));
          const differentFields = first < 0 ? [] : Object.keys(comparable[first]).filter(k => JSON.stringify(comparable[first][k]) !== JSON.stringify(expectedRecords[first]?.[k]));
          assert.equal(signature, expectedSignature, `Before/after parity: counts ${expectedRecords.length}/${records.length}, first ${first}, fields ${differentFields.join(',')}`);
        }
      });
      try {
        await render.call(host);
        assert.ok(Number.isFinite(counters.totalMs), 'Collection must reach the virtualizer');
        samples.push(counters);
      } finally { container.remove(); }
    }
  }
  assert.equal(fs.readFileSync(path.join(root, 'data.json'), 'utf8'), settingsBefore);
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return { note: 'Live vault, same source with original per-icon lookup versus index; fixed fixture clock. Collection and image geometry only; excludes React, packing, rendering and image decode.',
    identicalCards: true, samples,
    medians: Object.fromEntries(['before', 'after'].map(mode => [mode,
      Object.fromEntries(['totalMs', 'catalogMs', 'geometryMs'].map(key => [key, median(samples.filter(s => s.mode === mode).map(s => s[key]))]))])) };
};

if (require.main === module) (async () => {
  const { promisify } = require('node:util'), { execFile } = require('node:child_process');
  const code = `(()=>{delete require('node:module')._cache[${JSON.stringify(__filename)}];return require(${JSON.stringify(__filename)}).run(app).then(result=>JSON.stringify(result)).catch(error=>JSON.stringify({error:error.message,stack:error.stack}));})()`;
  const { stdout } = await promisify(execFile)('/opt/homebrew/bin/obsidian', ['vault=SharedVault', 'eval', `code=${code}`], { timeout: 60000 });
  const match = stdout.match(/=> (\{.*\})/s); if (!match) throw new Error(stdout);
  const result = JSON.parse(match[1]); if (result.error) throw new Error(`${result.error}\n${result.stack}`);
  fs.writeFileSync(path.join(root, 'benchmarks/results/2026-10-21/2026-10-21-gallery-startup-obsidian.json'), JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
