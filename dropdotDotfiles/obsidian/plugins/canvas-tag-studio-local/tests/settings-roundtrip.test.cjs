const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadSource } = require('./helpers/load-source.cjs');

const Plugin = loadSource('src/main.js').default;
const { loadSettings } = loadSource('src/plugin/settings/load-settings.js');

test('settings survive save/restore through canonical controllers, including legacy House destinations and presets', async () => {
  const saved = {
    clipboardVaultId: 'same-vault', galleryPath: 'Media', housePath: 'House', iconsPath: 'icons',
    newHouseIconDestinationPath: 'House/tools', houseFilesystemVersion: 2,
    houseSidebarWidgetOrder: ['graph-properties', 'applied-tags', 'house-graph', 'node-preview'],
    gallerySortMode: 'name', gallerySortReverse: true, ignoredTags: ['private'],
    tagPresets: [{ id: 'stable-preset', name: 'Fixture', tags: [{ key: 'tag', name: 'Fixture tag' }] }],
    savedAddRelationCommands: [{ id: 'stable-command', name: 'Custom relation', edgeLabel: 'contains' }]
  };
  const first = new Plugin();
  first.loadData = async () => structuredClone(saved);
  await loadSettings(first);
  assert.equal(first.newHouseIconDestinationName, 'tools');
  assert.deepEqual(first.houseSidebarWidgetOrder, ['graph-properties', 'house-graph', 'node-preview']);
  assert.equal(first.tagPresets[0].id, 'stable-preset');
  let serialized;
  first.saveData = async value => { serialized = structuredClone(value); };
  await first.saveSettings();
  assert.equal(serialized.savedAddRelationCommands[0].id, 'stable-command');
  assert.equal(serialized.newHouseIconDestinationName, 'tools');
  assert.equal(Object.hasOwn(serialized, 'newHouseIconDestinationPath'), false);
  const second = new Plugin();
  second.loadData = async () => serialized;
  await loadSettings(second);
  let restored;
  second.saveData = async value => { restored = structuredClone(value); };
  await second.saveSettings();
  // Preset edge IDs have always been session-generated; compare persisted meaning.
  const semantic = value => ({ ...value, tagPresets: value.tagPresets.map(preset => ({
    ...preset, edges: preset.edges.map(({ id, ...edge }) => edge)
  })) });
  assert.deepEqual(semantic(restored), semantic(serialized));
});

test('settings section folds default to expanded and keep the latest queued save', async () => {
  const plugin = new Plugin();
  plugin.loadData = async () => ({});
  await loadSettings(plugin);
  assert.deepEqual(plugin.collapsedSettingsSectionIds, []);

  const { installGraphHistory } = loadSource('src/domain/services/graph/graph-history-service.js');
  installGraphHistory(plugin);
  const { promise: firstWriteStarted, resolve: startFirstWrite } = Promise.withResolvers();
  const { promise: releaseFirstWrite, resolve: finishFirstWrite } = Promise.withResolvers();
  const writes = [];
  plugin.saveData = async data => {
    if (writes.length === 0) {
      startFirstWrite();
      await releaseFirstWrite;
    }
    writes.push(structuredClone(data));
  };

  plugin.collapsedSettingsSectionIds = ['search-navigation'];
  const first = plugin.saveSettings();
  await firstWriteStarted;

  plugin.collapsedSettingsSectionIds = ['search-navigation', 'gallery-zoom-ranges'];
  const second = plugin.saveSettings();
  plugin.collapsedSettingsSectionIds = ['gallery-zoom-ranges'];
  const third = plugin.saveSettings();
  finishFirstWrite();
  await Promise.all([first, second, third]);

  assert.deepEqual(writes[0].collapsedSettingsSectionIds, ['search-navigation']);
  const restarted = new Plugin();
  restarted.loadData = async () => writes.at(-1);
  await loadSettings(restarted);
  assert.deepEqual(restarted.collapsedSettingsSectionIds, ['gallery-zoom-ranges']);
});

test('database re-enable reloads the external wrapper and its shared helpers', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tagstudio-loader-'));
  const pluginDir = path.join(directory, '.obsidian/plugins/fixture');
  const helper = path.join(pluginDir, 'src/domain/utils/entry-name.js');
  fs.mkdirSync(path.dirname(helper), { recursive: true });
  const wrapper = path.join(pluginDir, 'tagstudio-ladybugdb.js');
  fs.writeFileSync(wrapper, 'const helper = require("./src/domain/utils/entry-name.js"); module.exports = { wrapCompatDb: Base => class ActiveDatabase extends Base { static marker = helper.marker; } };');
  const loader = loadSource('src/domain/db/db-loader.js');
  const app = { vault: { configDir: '.obsidian', adapter: { getBasePath: () => directory } } };
  try {
    fs.writeFileSync(helper, 'module.exports = { marker: "first" };');
    assert.equal(loader.enableLadybugDbWrapper(app, 'fixture'), true);
    assert.equal(loader.getTagStudioDbClass().marker, 'first');
    fs.writeFileSync(helper, 'module.exports = { marker: "second" };');
    assert.equal(loader.enableLadybugDbWrapper(app, 'fixture'), true);
    assert.equal(loader.getTagStudioDbClass().marker, 'second');
    assert.equal(loader.getTagStudioDbLoadError(), null);
  } finally {
    delete require.cache[wrapper]; delete require.cache[helper];
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
