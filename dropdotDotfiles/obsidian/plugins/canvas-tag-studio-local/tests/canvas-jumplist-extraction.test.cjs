const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const methods = ['recordCanvasJumpFrom', 'addToCanvasJumplist', 'addToCanvasJumplistFromEntryId']
  .map(name => source.match(new RegExp(`^  ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^  \\}`, 'm'))[0]).join('\n');
const bridge = () => vm.runInNewContext(`new (class { ${methods} })()`, { TAGSTUDIO_VAULT_FILE_SENTINEL: 'vault-file' });

test('Canvas Filter has no history storage, navigation commands, or jumplist sidebar implementation', () => {
  assert.equal(fs.existsSync(path.join(root, 'src/views/TagStudioJumplistSidebarView.js')), false);
  for (const name of ['src/main.js', 'main.js']) {
    const text = fs.readFileSync(path.join(root, name), 'utf8');
    assert.doesNotMatch(text, /canvasJumplistIndex|this\.canvasJumplist\s*=|async canvasJumpBack\(|async canvasJumpForward\(|TagStudioJumplistSidebarView/, name);
    assert.doesNotMatch(text, /id: ["']tagstudio-(?:jump-back|jump-forward|zoom-and-record)["']/, name);
  }
});

test('Canvas Filter navigation and recording hooks work when the standalone plugin is disabled', () => {
  const plugin = bridge(); plugin.app = {};
  assert.equal(plugin.addToCanvasJumplist('one.canvas', 'node'), false);
  assert.doesNotThrow(() => plugin.recordCanvasJumpFrom());
});

test('gallery and entry hooks forward targets to Canvas Jumplist without owning history', () => {
  const plugin = bridge(), calls = [];
  plugin.app = { plugins: { getPlugin(id) {
    assert.equal(id, 'canvas-jumplist');
    return { record: (...args) => { calls.push(args); return true; }, recordCurrentSelection: () => calls.push('current') };
  } } };
  plugin.db = { data: { entries: [{ id: 'entry', canvas_path: 'one.canvas', node_id: 'node' },
    { id: 'file', canvas_path: 'vault-file', node_id: 'image.png' }] } };
  assert.equal(plugin.addToCanvasJumplist('two.canvas', 'gallery'), true);
  plugin.recordCanvasJumpFrom();
  plugin.addToCanvasJumplistFromEntryId('entry');
  plugin.addToCanvasJumplistFromEntryId('file');
  assert.deepEqual(calls, [['two.canvas', 'gallery'], 'current', ['one.canvas', 'node']]);
  assert.equal(Object.hasOwn(plugin, 'canvasJumplist'), false);
});
