const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('gallery search restores and reapplies the saved query, saves edits and clearing, and flushes on close', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/views/CardGalleryView.js'), 'utf8');
  const method = source.match(/^    mountSearchEditor\([^\n]*\) \{[\s\S]*?^    \}/m)[0];
  const startup = source.match(/^    startMountedGallery\([^\n]*\) \{[\s\S]*?^    \}/m)[0];
  let options, timer, saved, submits = [], destroyed = false;
  const plugin = { galleryLastSearchQuery: ':Tag{name:blue}', app: {}, saveSettings() { saved = this.galleryLastSearchQuery; } };
  const host = vm.runInNewContext(`({ ${method}, ${startup} })`, {
    mountCodeMirrorSearchInput(parent, opts) {
      options = opts;
      return { view: { state: { doc: { toString: () => opts.value } } }, destroy() { destroyed = true; } };
    },
    gallerySearchCompletionCatalog: () => [],
    setTimeout(fn) { timer = fn; return 1; }, clearTimeout() { timer = null; }
  });
  Object.assign(host, { plugin, gridContainer:{isConnected:true}, renderGallery(){}, getGallerySearchQuery() { return plugin.galleryLastSearchQuery; }, setGallerySearchQuery(value) { plugin.galleryLastSearchQuery = value; }, submitQuery(view) { submits.push(view.state.doc.toString()); } });
  const cleanup = host.mountSearchEditor({});
  assert.equal(options.value, ':Tag{name:blue}');
  assert.deepEqual(submits, [':Tag{name:blue}']);
  options.onChange(':Tag{name:navy}');
  assert.equal(plugin.galleryLastSearchQuery, ':Tag{name:navy}');
  timer();
  assert.equal(saved, ':Tag{name:navy}');
  options.onChange('');
  cleanup();
  assert.equal(saved, '');
  assert.equal(destroyed, true);
  submits = [];
  host.mountSearchEditor({});
  assert.equal(options.value, '');
  assert.deepEqual(submits, []);
});
