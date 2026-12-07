const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const emacs = require('../src/plugin/open-entry-in-emacs.js');
const source = fs.readFileSync(require.resolve('../src/plugin/register-commands.js'), 'utf8');
const start = source.lastIndexOf('plugin.addCommand({', source.indexOf('id: "open-focused-entry-in-emacs"'));
const end = source.indexOf('\n    });', start) + '\n    });'.length;
const sentinel = '__tagstudio_vault_file__';

function fixture(count = 1, sidebar = false) {
  const selected = Array.from({ length: count }, (_, i) => ({ canvasPath: sentinel, nodeId: `icons/card${i}.png` }));
  const entry = { id: 'folder-entry', properties: { node_file: 'House/real-folder' } };
  const files = new Map(['House/real-folder', 'icons/card0.png', 'notes/file.md'].map(path => [path, { path }]));
  const opened = [], notices = [], resolved = [];
  const gallery = {
    selectedGalleryCardKeys: new Set(selected.map(t => t.nodeId)),
    getSelectedTagTargets: () => selected,
    isGalleryKeyboardContext: () => true
  };
  const plugin = {
    app: { workspace: { activeLeaf: { view: sidebar ? {} : gallery } },
      vault: { getAbstractFileByPath: path => files.get(path) || null } },
    db: { data: { entries: [entry] } }, gallerySelectionOwner: gallery,
    getEntryDetails(canvasPath, nodeId) { resolved.push([canvasPath, nodeId]); return { entry }; },
    getActiveCanvasContext() { throw new Error('A gallery command must not use the background Canvas'); },
    getNodeByCanvasPathNodeId: async () => ({ id: 'canvas-node', type: 'file', file: 'notes/file.md' }),
    addCommand(command) { this.command = command; }
  };
  vm.runInNewContext(source.slice(start, end), {
    plugin, TAGSTUDIO_VAULT_FILE_SENTINEL: sentinel,
    import_obsidian: { Notice: class { constructor(message) { notices.push(message); } } },
    require(name) {
      assert.equal(name, './open-entry-in-emacs.js');
      return { ...emacs, async openEntryInEmacs(_vault, file) {
        if (!file) throw new Error('This entry no longer has an existing file or folder.');
        opened.push(file.path);
      } };
    }
  });
  return { plugin, selected, gallery, entry, files, opened, notices, resolved };
}

for (const sidebar of [false, true]) {
  test(`${sidebar ? 'gallery sidebar' : 'gallery'} opens the single card's folder rather than its avatar`, async () => {
    const f = fixture(1, sidebar);
    await f.plugin.command.callback();
    assert.equal(f.plugin.command.id, 'open-focused-entry-in-emacs');
    assert.deepEqual(f.opened, ['House/real-folder']);
    assert.deepEqual(f.notices, []);
  });
  for (const count of [0, 2, 3]) test(`${sidebar ? 'sidebar' : 'gallery'} rejects ${count} selected cards without opening or resolving anything`, async () => {
    const f = fixture(count, sidebar);
    await f.plugin.command.callback();
    assert.deepEqual(f.opened, []);
    assert.deepEqual(f.resolved, []);
    assert.deepEqual(f.notices, ['Select exactly one gallery card to open in Emacs.']);
  });
}

test('an unresolved extra selected key still blocks the command', async () => {
  const f = fixture(); f.gallery.selectedGalleryCardKeys.add('missing-card');
  await f.plugin.command.callback();
  assert.equal(f.notices.length, 1); assert.equal(f.opened.length, 0);
});

test('a regular vault-file card opens its file when it has no canonical folder', async () => {
  const f = fixture(); f.entry.properties = {};
  await f.plugin.command.callback();
  assert.deepEqual(f.opened, ['icons/card0.png']);
});

test('Canvas-backed gallery cards resolve their linked file', async () => {
  const f = fixture(); f.entry.properties = {};
  f.selected[0] = { canvasPath: 'source.canvas', nodeId: 'canvas-node' };
  await f.plugin.command.callback();
  assert.deepEqual(f.resolved, [['source.canvas', 'canvas-node']]);
  assert.deepEqual(f.opened, ['notes/file.md']);
});

test('missing canonical folders report a failure without opening the avatar', async () => {
  const f = fixture(); f.files.delete('House/real-folder');
  await f.plugin.command.callback();
  assert.deepEqual(f.opened, []);
  assert.match(f.notices[0], /no longer/);
});

test('outside gallery context the original Canvas selection takes priority', async () => {
  const f = fixture(); f.gallery.isGalleryKeyboardContext = () => false;
  f.plugin.app.workspace.activeLeaf.view = {};
  const node = { id: 'canvas-node', type: 'file', file: 'notes/file.md' };
  f.plugin.getActiveCanvasContext = () => ({ file: { path: 'source.canvas' }, canvas: {}, nodeIndex: new Map([[node.id, node]]) });
  f.plugin.getSelectedNodeIds = () => [node.id];
  f.plugin.ensureEntryForNode = () => assert.fail('Opening a Canvas card must not create an Entry');
  f.plugin.getEntryDetails = (path, id) => { f.resolved.push([path, id]); return null; };
  f.plugin.canvasNodeIndex = { getNodeTitle: () => 'Note' };
  await f.plugin.command.callback();
  assert.deepEqual(f.opened, ['notes/file.md']);
  assert.deepEqual(f.resolved, [['source.canvas', node.id]]);
});
