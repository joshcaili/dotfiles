const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { buildPlugin } = require('../build-plugin.cjs');

test('standalone plugin owns its commands and includes a runtime independent of Canvas Filter', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-emacs-package-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  buildPlugin(directory);
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
  assert.equal(manifest.id, 'canvas-emacs');
  const runtimeRequire = createRequire(path.join(directory, 'emacs-canvas/browser/bridge.cjs'));
  assert.equal(typeof runtimeRequire('./bridge.cjs').BrowserRuntime, 'function');
  assert.equal(typeof runtimeRequire('../node_modules/ws').WebSocketServer, 'function');
  for (const file of ['browser/bootstrap.el', 'browser/headless.el', 'browser/terminal.py', 'browser/public/editor.js', 'browser/protocol.cjs', 'browser/keys.js', 'autosave.el', 'resources.el'])
    assert.ok(fs.existsSync(path.join(directory, 'emacs-canvas', file)), `Missing runtime asset ${file}`);
  const commands = [], cleanup = [];
  class Plugin {
    constructor() {
      this.manifest = manifest;
      this.app = { vault: { configDir: '.obsidian', adapter: { getBasePath: () => directory } },
        workspace: { getLeavesOfType: () => [] } };
    }
    addCommand(command) { commands.push(command); }
    register(callback) { cleanup.push(callback); }
    registerDomEvent() {}
  }
  const sandbox = { module: { exports: {} }, document: {}, process, setTimeout, clearTimeout, setInterval, clearInterval,
    require: name => name === 'obsidian' ? { Plugin, Notice: class {} } : require(name) };
  vm.runInNewContext(fs.readFileSync(path.join(directory, 'main.js'), 'utf8'), sandbox);
  new sandbox.module.exports().onload();
  assert.ok(commands.some(command => command.id === 'canvas-emacs-edit-node'));
  assert.deepEqual(commands.map(command => command.id).sort(), ['canvas-emacs-edit-node', 'canvas-emacs-toggle-opening']);
  assert.ok(commands.some(command => command.id === 'canvas-emacs-toggle-opening'));
  cleanup.reverse().forEach(callback => callback());
  assert.doesNotMatch(fs.readFileSync(path.join(directory, 'main.js'), 'utf8'), /canvas-filter|registerCanvasFilter|registerCanvasNativeEmacs|native\/bridge|captureScale/);
  for (const name of ['native', 'public']) assert.equal(fs.existsSync(path.join(directory, 'emacs-canvas', name)), false);
  assert.doesNotMatch(fs.readFileSync(path.join(directory, 'emacs-canvas/browser/public/editor.js'), 'utf8'), /legacyId|\/native\?/);
});

test('upgrading an installation removes obsolete capture output and retains recovery files', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-emacs-upgrade-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const file of ['native/canvas-native.el', 'native/canvas-emacs-capture', 'native/canvas-offscreen-window-v4.dylib', 'public/editor.js', 'browser/obsolete.js', 'sessions/example/draft.md']) {
    const target = path.join(directory, 'emacs-canvas', file);
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, 'old');
  }
  buildPlugin(directory);
  for (const file of ['native', 'public', 'browser/obsolete.js']) assert.equal(fs.existsSync(path.join(directory, 'emacs-canvas', file)), false);
  assert.equal(fs.readFileSync(path.join(directory, 'emacs-canvas/sessions/example/draft.md'), 'utf8'), 'old');
  assert.equal(typeof require(path.join(directory, 'emacs-canvas/browser/bridge.cjs')).BrowserRuntime, 'function');
});
