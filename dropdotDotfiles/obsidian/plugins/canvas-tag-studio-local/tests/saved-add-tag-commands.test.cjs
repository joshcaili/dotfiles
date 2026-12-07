const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const commands = require('../src/plugin/saved-add-tag-commands.js');

const definition = (id, tagName, name = `Global: Add ${tagName}`) => ({
  id, name, tagName, presetName: null, forceNewInstance: true, edgeLabel: ''
});

function sourceMethod(name, next, globals = {}) {
  return pluginMethods([name], { obsidian: globals.import_obsidian || {} })[name];
}

function pluginFixture(definitions) {
  const registry = new Map(), notices = [], persisted = [];
  const plugin = {
    manifest: { id: 'fixture' }, savedAddTagCommands: structuredClone(definitions),
    app: { commands: { removeCommand: id => registry.delete(id) } },
    addCommand: command => registry.set(`fixture:${command.id}`, command),
    async saveSettings() { persisted.push(commands.normalizeSavedAddTagCommands(this.savedAddTagCommands)); },
    syncSavedAddTagCommands() { this._savedAddTagCommandIds = commands.syncSavedAddTagCommands(this, this._savedAddTagCommandIds); },
    getFocusedTagAddTargets: () => [{ nodeId: 'fixture-target' }],
    async applyGlobalTagAddSelectionToTargets(selection) { this.applied = selection.tagName; return { ok: true }; },
    refreshSidebarViews() {}, refreshFullGraphPages() {}
  };
  const globals = { import_obsidian: { Notice: class { constructor(message) { notices.push(message); } } } };
  plugin.saveSavedAddTagCommandSelection = sourceMethod('saveSavedAddTagCommandSelection', 'beginSavedAddTagCommandFactory(', globals);
  plugin.renameSavedAddTagCommand = sourceMethod('renameSavedAddTagCommand', 'promptRenameSavedAddTagCommand(', globals);
  plugin.runSavedAddTagCommand = sourceMethod('runSavedAddTagCommand', 'async renameSavedAddTagCommand(', globals);
  plugin.syncSavedAddTagCommands();
  return { plugin, registry, notices, persisted };
}

test('reconfiguring a generated command derives its name from the new target and keeps its ID', () => {
  const previous = definition('mapped', 'tagged');
  const definitions = [previous, definition('other', 'ebay')];
  const updated = commands.createSavedAddTagCommandDefinition({ tagName: 'ebay', presetName: 'Preset', forceNewInstance: false, edgeLabel: 'contains' }, definitions,
    { id: previous.id, name: previous.name, excludeId: previous.id });
  assert.equal(updated.id, 'mapped');
  assert.equal(updated.tagName, 'ebay');
  assert.equal(updated.name, 'Global: Add ebay (2)');
  assert.equal(updated.presetName, 'Preset');
  assert.equal(updated.forceNewInstance, false);
  assert.equal(updated.edgeLabel, 'contains');
  assert.equal(previous.name, 'Global: Add tagged');
  assert.equal(previous.tagName, 'tagged');
});

test('loading repairs stale generated names and keeps collisions distinct without changing targets or IDs', () => {
  const input = [definition('mapped', 'ebay', 'Global: Add tagged'), definition('other', 'ebay')];
  const restored = commands.normalizeSavedAddTagCommands(input);
  assert.deepEqual(restored.map(row => [row.id, row.tagName, row.name]), [
    ['mapped', 'ebay', 'Global: Add ebay'], ['other', 'ebay', 'Global: Add ebay (2)']
  ]);
  assert.deepEqual(commands.normalizeSavedAddTagCommands(restored), restored);
  assert.equal(input[0].name, 'Global: Add tagged');
});

test('matching duplicate suffixes and tag names containing parentheses remain stable', () => {
  for (const suffix of ['', ' (2)', ' (10)', ' (23)']) {
    assert.equal(commands.normalizeSavedAddTagCommand(definition('mapped', 'tagged', `Global: Add tagged${suffix}`)).name, `Global: Add tagged${suffix}`);
  }
  assert.equal(commands.normalizeSavedAddTagCommand(definition('mapped', 'tagged (2)')).name, 'Global: Add tagged (2)');
  const changed = commands.createSavedAddTagCommandDefinition({ tagName: 'tagged (2)' }, [], { id: 'mapped', name: 'Global: Add ebay (10)' });
  assert.equal(changed.name, 'Global: Add tagged (2)');
});

test('custom names keep their label and show the actual target after reconfiguration', () => {
  const previous = definition('mapped', 'tagged', 'Shopping');
  const updated = commands.createSavedAddTagCommandDefinition({ tagName: 'ebay' }, [previous], { id: previous.id, name: previous.name });
  assert.equal(updated.name, 'Shopping');
  assert.equal(commands.savedAddTagCommandDisplayName(updated), 'Shopping — Add tag: ebay');
  assert.equal(commands.savedAddTagCommandDisplayName(previous), 'Shopping — Add tag: tagged');
});

test('the actual save and registration paths keep both shortcut IDs and displayed target aligned', async () => {
  const { plugin, registry, persisted } = pluginFixture([definition('mapped', 'tagged'), definition('other', 'ebay')]);
  const bindings = new Map([['Ctrl+T', 'fixture:saved-add-tag-mapped'], ['Ctrl+G', 'fixture:saved-add-tag-mapped']]);
  await plugin.saveSavedAddTagCommandSelection({ tagName: 'ebay', forceNewInstance: true }, 'mapped');
  assert.equal(plugin.savedAddTagCommands[0].name, 'Global: Add ebay (2)');
  assert.equal(persisted.at(-1)[0].name, 'Global: Add ebay (2)');
  for (const key of ['Ctrl+T', 'Ctrl+G']) {
    const command = registry.get(bindings.get(key));
    assert.equal(command.name, 'Global: Add ebay (2)');
    await command.checkCallback(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(plugin.applied, 'ebay');
  }
  await plugin.saveSavedAddTagCommandSelection({ tagName: 'tagged', forceNewInstance: true }, 'mapped');
  assert.equal(registry.get(bindings.get('Ctrl+T')).name, 'Global: Add tagged');
  await registry.get(bindings.get('Ctrl+G')).checkCallback(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(plugin.applied, 'tagged');
  assert.equal(plugin.savedAddTagCommands[0].id, 'mapped');
  assert.equal(plugin.savedAddTagCommands[1].name, 'Global: Add ebay');
});

test('rename cannot mislabel a generated target and custom renames remain explicit', async () => {
  const { plugin, registry, notices, persisted } = pluginFixture([definition('mapped', 'ebay')]);
  assert.equal(await plugin.renameSavedAddTagCommand('mapped', 'Global: Add tagged'), false);
  assert.equal(persisted.length, 0);
  assert.equal(plugin.savedAddTagCommands[0].name, 'Global: Add ebay');
  assert.match(notices[0], /Reconfigure/);
  assert.equal(await plugin.renameSavedAddTagCommand('mapped', 'Shopping'), true);
  assert.equal(registry.get('fixture:saved-add-tag-mapped').name, 'Shopping — Add tag: ebay');
  await registry.get('fixture:saved-add-tag-mapped').checkCallback(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(plugin.applied, 'ebay');
});

test('registration repairs stale state restored outside the command editor', () => {
  const { plugin, registry } = pluginFixture([definition('mapped', 'tagged')]);
  plugin.savedAddTagCommands[0].tagName = 'ebay';
  plugin.syncSavedAddTagCommands();
  assert.equal(plugin.savedAddTagCommands[0].name, 'Global: Add ebay');
  assert.equal(registry.get('fixture:saved-add-tag-mapped').name, 'Global: Add ebay');
});
