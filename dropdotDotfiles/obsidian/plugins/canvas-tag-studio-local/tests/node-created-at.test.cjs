const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');
const { CREATED_AT_KEY: key, newNodeProperties, preserveNodeCreatedAt, nodeCreatedAtText } = require('../src/domain/node-created-at.js');
const { InlineTagStudioCompatDb } = loadSource('src/domain/db/InlineTagStudioCompatDb.js');
const { captureTagSubtree, prepareTagPaste } = require('../src/domain/services/graph/graph-clipboard-data.js');
function fixture() {
  const db = Object.create(InlineTagStudioCompatDb.prototype);
  db.data = db._defaultData();
  db._save = () => {};
  return db;
}
test('creation time belongs to the ID and cannot be edited or injected', () => {
  const db = fixture();
  const first = db.upsertTagDefinition('Same', { forceNewInstance: true });
  const stamp = first.properties[key];
  assert.ok(Number.isFinite(Date.parse(stamp)));
  db.updateTagProperties(first.id, { [key]: 'fake', custom: true });
  db.updateTagDefinitionById(first.id, { properties: { other: 42 } });
  assert.equal(db._findTagById(first.id).properties[key], stamp);
  assert.equal(db.upsertTagDefinition('Same').id, first.id);
  const second = db.upsertTagDefinition('Same', { forceNewInstance: true });
  assert.notEqual(second.id, first.id);
  assert.ok(second.properties[key]);
  const legacy = { id: require('node:crypto').randomUUID(), name: 'Legacy' };
  db.data.tags.push(legacy);
  db.updateTagProperties(legacy.id, { [key]: stamp });
  assert.equal(nodeCreatedAtText(legacy.properties), 'Not recorded');
  assert.equal(preserveNodeCreatedAt({}, { [key]: stamp })[key], undefined);
});
test('clipboard new identities receive fresh dates while links retain dates', () => {
  const db = fixture();
  const node = db.upsertTagDefinition('Copy me', { forceNewInstance: true });
  db._findTagById(node.id).properties = newNodeProperties({}, 0);
  const clipboard = { mode: 'copy', snapshot: captureTagSubtree(db.data, node.id) };
  const copied = prepareTagPaste(db.data, clipboard, null);
  const newNode = copied.data.tags.find(row => row.id !== node.id);
  assert.ok(newNode);
  assert.notEqual(newNode.properties[key], new Date(0).toISOString());
  const linked = prepareTagPaste(db.data, clipboard, null, null, undefined, { link: true });
  assert.equal(linked.data.tags.length, 1);
  assert.equal(linked.data.tags[0].properties[key], new Date(0).toISOString());
  assert.equal(db._normalizeData(JSON.parse(JSON.stringify(copied.data))).tags.find(row => row.id === newNode.id).properties[key], newNode.properties[key]);
});
test('graph entry dates survive property replacement', () => {
  const db = fixture();
  const entry = db.createGraphEntry('Entry');
  const stamp = db.data.entries[0].properties[key];
  db.updateEntryById(entry.id, { properties: { [key]: 'fake', x: 1 } });
  assert.equal(db.data.entries[0].properties[key], stamp);
});
test('creation date renders as text without editing controls', () => {
  const { JSDOM } = require('jsdom');
  const { renderNodeCreatedAt } = require('../src/ui/inspector/node-created-at.js');
  const dom = new JSDOM('<main></main>');
  const main = dom.window.document.querySelector('main');
  const stamp = newNodeProperties({}, 0);
  const recorded = renderNodeCreatedAt(main, stamp);
  assert.equal(recorded.textContent, `Date created: ${new Date(0).toLocaleString()}`);
  assert.equal(recorded.querySelector('input, button, [contenteditable]'), null);
  assert.equal(renderNodeCreatedAt(main, {}).textContent, 'Date created: Not recorded');
  dom.window.close();
});
test('undo and redo restore the exact identity creation time', () => {
  const { createScopedPatch, applyScopedPatch } = require('../src/domain/services/graph/graph-clipboard-patch.js');
  const db = fixture();
  const before = structuredClone(db.data);
  const node = db.upsertTagDefinition('Undo');
  const after = structuredClone(db.data);
  const patch = createScopedPatch(before, after);
  const undone = applyScopedPatch(after, patch, true);
  assert.equal(undone.tags.length, 0);
  const redone = applyScopedPatch(undone, patch);
  assert.equal(redone.tags[0].properties[key], node.properties[key]);
});
