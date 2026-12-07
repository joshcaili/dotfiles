const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { findHouseFolderEntry, createHouseFolderEntryLookup } = require('../src/domain/utils/house-image-avatar.js');
const { houseFolderPathForIcon } = require('../src/domain/utils/house-icon-path.js');
const { entryVaultFilePath } = require('../src/domain/utils/entry-vault-path.js');
const { normalizeHouseImagePath } = require('../src/domain/services/house/house-image-entry-sync-service.js');
const { normalizeGalleryPath, isPathInGalleryFolderCaseInsensitive } = require('../src/gallery/gallery-path.js');
const sentinel = '__tagstudio_vault_file__';
const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const methods = ['resolveFolderBackedHouseEntryId', 'ensureEntryForNode', 'ensureEntryForVaultFile', 'getEntryDetails', 'ensureHouseGalleryTargetEntry'];
function fixture(version) {
  const icon = 'icons/sharpener.jpeg', folder = 'House/floor2/shelf/sharpener';
  const fileEntry = { id: 'image-record', canvas_path: sentinel, node_id: icon, node_type: 'file' };
  const folderEntry = { id: 'house-record', canvas_path: sentinel, node_id: '', node_type: 'folder', properties: { node_file: folder }, avatar: { imagePath: icon } };
  const plugin = pluginMethods(methods);
  const creations = [];
  Object.assign(plugin, {
    houseFilesystemVersion: version, housePath: 'House', iconsPath: 'icons', normalizeVaultPath: normalizeGalleryPath,
    isIgnoredVaultPath: () => false, isIgnoredCanvasNode: () => false,
    queueHouseImageEntry: () => { throw new Error('existing folder must not queue image creation'); },
    db: {
      enabled: true, data: { entries: [fileEntry, folderEntry] },
      ensureEntryForNode: (...args) => { creations.push(args); return 'new'; },
      ensureVaultFileEntry: (...args) => { creations.push(args); return 'new'; },
      getEntryDetails: (canvasPath, nodeId) => {
        const entry = plugin.db.data.entries.find(entry => entry.canvas_path === canvasPath && (canvasPath === sentinel ? entryVaultFilePath(entry, sentinel) : entry.node_id) === nodeId);
        return entry ? { entry, tags: entry === folderEntry ? ['sharpener', 'tagged', 'Dad'] : ['Dad'] } : null;
      }
    }
  });
  return { plugin, icon, folder, folderEntry, fileEntry, creations };
}
for (const version of [1, 2]) {
  test(`version ${version}: selecting the icon and reading details use its House folder, not the duplicate file Entry`, async () => {
    const { plugin, icon, folderEntry, creations } = fixture(version);
    assert.equal(plugin.resolveFolderBackedHouseEntryId(icon), folderEntry.id);
    assert.equal(plugin.ensureEntryForNode(sentinel, { id: icon, file: icon }), folderEntry.id);
    assert.equal(plugin.ensureEntryForVaultFile(icon), folderEntry.id);
    assert.equal(await plugin.ensureHouseGalleryTargetEntry({ canvasPath: sentinel, nodeId: icon }), folderEntry.id);
    const details = plugin.getEntryDetails(sentinel, icon);
    assert.equal(details.entry, folderEntry);
    assert.deepEqual(details.tags, ['sharpener', 'tagged', 'Dad']);
    assert.equal(details.entry.avatar.imagePath, icon);
    assert.equal(creations.length, 0);
    assert.equal(plugin.houseFilesystemVersion, version, 'resolution does not migrate the filesystem');
  });
}
test('v1 unmatched icons and ordinary files retain legacy behavior; v2 unmatched icons remain blocked', () => {
  for (const version of [1, 2]) {
    const { plugin, fileEntry, icon } = fixture(version);
    plugin.db.data.entries = [fileEntry];
    assert.equal(plugin.resolveFolderBackedHouseEntryId(icon), version === 1 ? undefined : null);
    if (version === 1) assert.equal(plugin.getEntryDetails(sentinel, icon).entry, fileEntry);
    assert.equal(plugin.resolveFolderBackedHouseEntryId('attachments/ordinary.png'), undefined);
    assert.equal(plugin.ensureEntryForVaultFile('attachments/ordinary.png'), 'new');
    assert.equal(plugin.ensureEntryForNode('normal.canvas', { id: 'node' }), 'new');
  }
});
test('folder details and canvas Entries are unaffected by image resolution', () => {
  const { plugin, folder, folderEntry } = fixture(1);
  assert.equal(plugin.getEntryDetails(sentinel, folder).entry, folderEntry);
  const canvasEntry = { id: 'canvas-entry', canvas_path: 'normal.canvas', node_id: 'node' };
  plugin.db.data.entries.push(canvasEntry);
  assert.equal(plugin.getEntryDetails('normal.canvas', 'node').entry, canvasEntry);
});

test('indexed House avatar lookup preserves folder and avatar resolution rules', () => {
  const entries = [
    { id: 'top-level', canvas_path: sentinel, node_id: '', properties: { node_file: 'House/tools/top' }, avatar: { imagePath: 'icons/top.png' } },
    { id: 'property', canvas_path: sentinel, node_id: '', properties: { node_file: 'House/tools/property', avatar: 'icons/property.jpeg' } },
    { id: 'legacy', canvas_path: sentinel, node_id: 'House/tools/legacy', avatar: { imagePath: 'icons/legacy.webp' } },
    { id: 'nested', canvas_path: sentinel, node_id: 'obsolete-flat-id', properties: { node_file: 'House/floor2/shelf/nested' }, avatar: { imagePath: 'icons/nested.png' } },
    { id: 'outside', canvas_path: sentinel, node_id: 'House/old-location', properties: { node_file: 'Elsewhere/moved' }, avatar: { imagePath: 'icons/outside.png' } },
    { id: 'wrong-root', canvas_path: sentinel, node_id: 'Housekeeping/not-house', avatar: { imagePath: 'icons/wrong-root.png' } },
    { id: 'normalized', canvas_path: sentinel, node_id: '', properties: { node_file: '\\hOuSe\\floor\\normalized' }, avatar: { imagePath: 'ICONS/Case.PNG' } },
    { id: 'nested-property', canvas_path: sentinel, node_id: 'House/tools/nested-property', properties: { __tagstudio_avatar: { imagePath: 'icons/nested-property.gif' } } },
    { id: 'fallback', canvas_path: sentinel, node_id: 'House/tools/fallback', avatar: { imagePath: 'invalid.txt' }, properties: { avatar: 'icons/fallback.png' } },
    { id: 'precedence', canvas_path: sentinel, node_id: 'House/tools/precedence', avatar: { imagePath: 'icons/preferred.png' }, properties: { avatar: 'icons/ignored.png' } },
    { id: 'non-icon', canvas_path: sentinel, node_id: 'House/tools/non-icon', avatar: { imagePath: 'attachments/non-icon.png' } },
    { id: 'missing-avatar', canvas_path: sentinel, node_id: 'House/tools/missing' },
    null
  ];
  const lookup = createHouseFolderEntryLookup(entries, 'House', 'icons', sentinel);
  const queries = [
    ['icons/top.png', 'top-level'],
    ['icons/property.jpeg', 'property'],
    ['icons/legacy.webp', 'legacy'],
    ['icons/nested.png', 'nested'],
    ['/icons//./case.png', 'normalized'],
    ['\\icons\\CASE.PNG', 'normalized'],
    ['icons/nested-property.gif', 'nested-property'],
    ['icons/fallback.png', 'fallback'],
    ['icons/preferred.png', 'precedence'],
    ['icons/ignored.png', null],
    ['icons/outside.png', null],
    ['icons/wrong-root.png', null],
    ['attachments/non-icon.png', null],
    ['icons/not-found.png', null],
    ['icons2/top.png', null],
    ['icons', null],
    ['', null],
    [null, null]
  ];
  for (const [iconPath, expectedId] of queries) {
    const actual = lookup(iconPath);
    assert.equal(actual, findHouseFolderEntry(entries, iconPath, 'House', 'icons', sentinel), `same Entry for ${iconPath}`);
    assert.equal(actual?.id || null, expectedId, `expected Entry for ${iconPath}`);
  }
  const normalizedRoots = createHouseFolderEntryLookup(entries, '/HOUSE//./', '\\ICONS\\', sentinel);
  assert.equal(normalizedRoots('icons/top.png'), entries[0]);
  assert.equal(createHouseFolderEntryLookup(undefined, 'House', 'icons', sentinel)('icons/top.png'), null);
  assert.equal(createHouseFolderEntryLookup(entries, '', 'icons', sentinel)('icons/top.png'), null);
  assert.equal(createHouseFolderEntryLookup(entries, 'House', '', sentinel)('icons/top.png'), null);
});

test('indexed House avatar lookup keeps the first matching Entry for normalized duplicate icons', () => {
  const outside = { id: 'outside', properties: { node_file: 'Elsewhere/first' }, avatar: { imagePath: 'icons/shared.png' } };
  const first = { id: 'first', properties: { node_file: 'House/floor/first' }, avatar: { imagePath: 'ICONS/Shared.PNG' } };
  const second = { id: 'second', canvas_path: sentinel, node_id: 'House/floor/second', properties: { avatar: 'icons/shared.png' } };
  const entries = [outside, first, second];
  const lookup = createHouseFolderEntryLookup(entries, 'House', 'icons', sentinel);
  assert.equal(lookup('icons/shared.png'), first);
  assert.equal(lookup('\\icons\\SHARED.png'), findHouseFolderEntry(entries, '\\icons\\SHARED.png', 'House', 'icons', sentinel));
  assert.equal(createHouseFolderEntryLookup([second, first], 'House', 'icons', sentinel)('icons/shared.png'), second);
});

test('rebuilding the per-render House avatar lookup picks up Entry and configured-root changes', () => {
  const entry = { id: 'edited', canvas_path: sentinel, node_id: '', properties: { node_file: 'House/old' }, avatar: { imagePath: 'icons/old.png' } };
  const entries = [entry];
  let lookup = createHouseFolderEntryLookup(entries, 'House', 'icons', sentinel);
  assert.equal(lookup('icons/old.png'), entry);

  entry.avatar.imagePath = 'icons/new.png';
  lookup = createHouseFolderEntryLookup(entries, 'House', 'icons', sentinel);
  assert.equal(lookup('icons/old.png'), null);
  assert.equal(lookup('icons/new.png'), entry);

  entry.properties.node_file = 'Elsewhere/moved';
  lookup = createHouseFolderEntryLookup(entries, 'House', 'icons', sentinel);
  assert.equal(lookup('icons/new.png'), null);
  lookup = createHouseFolderEntryLookup(entries, 'Elsewhere', 'icons', sentinel);
  assert.equal(lookup('icons/new.png'), entry);

  entry.avatar = null;
  entry.properties.avatar = 'new-icons/new.png';
  lookup = createHouseFolderEntryLookup(entries, 'Elsewhere', 'new-icons', sentinel);
  assert.equal(lookup('icons/new.png'), null);
  assert.equal(lookup('new-icons/new.png'), entry);

  const added = { id: 'added', canvas_path: sentinel, node_id: 'Elsewhere/added', avatar: { imagePath: 'new-icons/added.png' } };
  entries.splice(0, 1, added);
  lookup = createHouseFolderEntryLookup(entries, 'Elsewhere', 'new-icons', sentinel);
  assert.equal(lookup('new-icons/new.png'), null);
  assert.equal(lookup('new-icons/added.png'), added);
});

test('House avatar lookup scans Entry avatars once per render rather than once per icon', () => {
  let avatarReads = 0;
  const entries = Array.from({ length: 256 }, (_, index) => ({
    id: `entry-${index}`, canvas_path: sentinel, node_id: '', properties: { node_file: `House/floor/item-${index}` },
    get avatar() { avatarReads++; return { imagePath: `icons/item-${index}.png` }; }
  }));
  const lookup = createHouseFolderEntryLookup(entries, 'House', 'icons', sentinel);
  assert.equal(avatarReads, entries.length, 'the render builds the avatar index in one pass');
  for (let round = 0; round < 4; round++) {
    for (let index = 0; index < entries.length; index++) {
      assert.equal(lookup(`icons/item-${index}.png`), entries[index]);
    }
    assert.equal(lookup('icons/missing.png'), null);
  }
  assert.equal(avatarReads, entries.length, 'repeated icon lookups must not rescan Entry avatars');
  const nextRenderLookup = createHouseFolderEntryLookup(entries, 'House', 'icons', sentinel);
  assert.equal(avatarReads, entries.length * 2, 'a new render refreshes the index from current Entries');
  assert.equal(nextRenderLookup('icons/item-255.png'), entries[255]);
  assert.equal(avatarReads, entries.length * 2);
});
