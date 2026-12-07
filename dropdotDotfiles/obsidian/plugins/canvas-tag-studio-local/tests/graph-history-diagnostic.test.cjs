const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

for (const suite of ['graph-history', 'entry-clipboard']) test(`renderer ${suite} passes real JSON and Ladybug undo regressions`, () => {
  // Select renderer history only while loading the service. The WASM runtime
  // retains Node's environment, and the suite installs its normal Notice stub.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['-e', `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function(name, ...args) {
      if (!name.endsWith('/graph-history-service.js')) return load.call(this, name, ...args);
      const previous = process.type;
      process.type = 'renderer';
      try { return load.call(this, name, ...args); }
      finally { if (previous === undefined) delete process.type; else process.type = previous; }
    };
    require('./tests/${suite}.test.cjs');
  `], { cwd: path.resolve(__dirname, '..'), env, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, result.error?.message || result.stdout + result.stderr);
});

test('renderer restores history wrappers without loading async_hooks', async () => {
  const filename = path.resolve(__dirname, '../src/domain/services/graph/graph-history-service.js');
  const sourceRequire = createRequire(filename);
  const notices = [], warnings = [], loaded = [];
  const context = vm.createContext({ process: { type: 'renderer' }, console: { warn: text => warnings.push(text) } });
  const module = { exports: {} };
  const requireIsolated = name => {
    loaded.push(name);
    if (name === 'async_hooks') throw new Error('Native promise hooks must not load in the renderer');
    if (name === 'obsidian') return { Notice: class { constructor(text) { notices.push(text); } } };
    return sourceRequire(name);
  };
  vm.runInContext(`(function(require, module, exports) { ${fs.readFileSync(filename, 'utf8')}\n})`, context)(requireIsolated, module, module.exports);
  const history = module.exports;
  const saveSettings = async () => {}, updateTagProperties = () => true, deleteNode = () => true;
  const plugin = { db: { enabled: true, updateTagProperties }, saveSettings };
  const renderer = { plugin, editorView: { deleteNode }, adapter: { deleteNode } };
  history.installGraphHistory(plugin);
  history.installGraphHistory(plugin);
  history.installGraphViewHistory(renderer);
  assert.notEqual(plugin.saveSettings, saveSettings);
  assert.notEqual(plugin.db.updateTagProperties, updateTagProperties);
  assert.notEqual(renderer.editorView.deleteNode, deleteNode);
  assert.notEqual(renderer.adapter.deleteNode, deleteNode);
  assert.equal(notices.length, 0);
  assert.equal(warnings.length, 0);
  assert.equal(loaded.includes('async_hooks'), false);
  let calls = 0;
  assert.equal(history.runGraphOperation(plugin, 'edit', () => { calls++; return 42; }), 42);
  assert.equal(await history.runGraphOperation(plugin, 'async edit', async () => { calls++; return 43; }), 43);
  assert.equal(calls, 2);
  assert.equal(plugin._graphHistoryOperation, null);
  assert.equal(await history.replayGraphHistory(plugin), false);
  context.window = {};
  let registered = false;
  plugin.registerDomEvent = () => { registered = true; };
  history.registerGraphHistoryShortcuts(plugin);
  assert.equal(registered, true);
});
