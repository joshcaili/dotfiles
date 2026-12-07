const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { isValidEntryTagName } = require('../src/domain/services/tag-service.js');

const notices = [];
class FuzzySuggestModal {
  constructor(app) {
    this.app = app;
    this.inputEl = {
      value: '', listeners: [],
      addEventListener(type, callback) { this.listeners.push(callback); },
      dispatchEvent() {}
    };
  }
  getSuggestions(query) {
    return this.getItems().filter(item => item.toLowerCase().includes(query.toLowerCase()))
      .map(item => ({ item }));
  }
  onOpen() {}
  close() { this.closed = true; }
  setInstructions() {}
  setPlaceholder() {}
}
const obsidian = {
  FuzzySuggestModal, SuggestModal: class {}, Modal: class {},
  Notice: class { constructor(message) { notices.push(message); } },
  prepareFuzzySearch: query => text => text.includes(query) ? { score: 1 } : null
};
function loadSource(relative, dependencies) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, relative), 'utf8'), {
    require: name => dependencies[name] || require(name), module, exports: module.exports, console, Event
  });
  return module.exports;
}
const { TagCommandPaletteModal } = loadSource('../src/modals/suggest-modals.js', {
  obsidian, './react-modals.js': {}
});
function event(overrides) {
  return { preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...overrides };
}

test('tag picker searches slash names literally without accessing legacy hierarchy', () => {
  const modal = new TagCommandPaletteModal({}, ['and/or', 'and', 'color > blue'], () => {});
  assert.deepEqual(Array.from(modal.getSuggestions('and/'), match => match.item), ['and/or']);
});

test('Shift+Enter creates a slash name and Option+number preserves its literal text', async () => {
  const chosen = [];
  const modal = new TagCommandPaletteModal({}, ['and/or > more'], (name, meta) => chosen.push({ name, meta }));
  modal.onOpen();
  modal.chooser = { values: [{ item: 'and/or > more' }] };
  for (const listener of modal.inputEl.listeners) {
    await listener(event({ key: '¡', code: 'Digit1', altKey: true }));
  }
  assert.equal(modal.inputEl.value, 'and/or > more');
  modal.inputEl.value = 'new/name';
  for (const listener of modal.inputEl.listeners) {
    await listener(event({ key: 'Enter', shiftKey: true }));
  }
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].name, 'new/name');
  assert.equal(chosen[0].meta.forceCreate, true);
  assert.equal(modal.closed, true);
  assert.deepEqual(notices, []);
});

test('folder picker retains slash navigation and Option+number continues the path', async () => {
  const modal = new TagCommandPaletteModal({}, ['House', 'House/Inbox', 'Elsewhere'], () => {}, { isFolderSelect: true });
  assert.deepEqual(Array.from(modal.getSuggestions('House/'), match => match.item), ['House/Inbox']);
  modal.onOpen();
  modal.chooser = { values: [{ item: 'House' }] };
  for (const listener of modal.inputEl.listeners) {
    await listener(event({ key: '¡', code: 'Digit1', altKey: true }));
  }
  assert.equal(modal.inputEl.value, 'House/');
});

test('slash tag is accepted, attached once through the plugin, and saved intact', () => {
  assert.equal(isValidEntryTagName(' #and/or ').name, 'and/or');
  assert.equal(isValidEntryTagName('   ').reason, 'empty');
  assert.equal(isValidEntryTagName('bad:name').reason, 'colon');
  const Module = require('node:module');
  const originalLoad = Module._load;
  let InlineTagStudioCompatDb;
  try {
    Module._load = function(name, ...args) {
      return name === 'obsidian' ? obsidian : originalLoad.call(this, name, ...args);
    };
    ({ InlineTagStudioCompatDb } = require('../src/domain/db/InlineTagStudioCompatDb.js'));
  } finally { Module._load = originalLoad; }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tag-slash-'));
  try {
    const db = new InlineTagStudioCompatDb({ vault: { adapter: { getBasePath: () => directory }, configDir: '.obsidian' } }, 'test');
    db.jsonPath = path.join(directory, 'data.json');
    db.data = db._defaultData();
    db.enabled = true;
    const entry = db.createGraphEntry('Test entry');
    const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
    const method = source.match(/^  addTagToEntry\([^\n]*\) \{[\s\S]*?^  \}/m)[0];
    const plugin = vm.runInNewContext(`new (class { ${method} })()`, { import_obsidian: obsidian });
    Object.assign(plugin, { db, addToCanvasJumplistFromEntryId() {} });
    const tag = plugin.addTagToEntry(entry.id, 'and/or');
    assert.equal(tag.name, 'and/or');
    assert.equal(plugin.addTagToEntry(entry.id, 'and/or').id, tag.id);
    const saved = JSON.parse(fs.readFileSync(db.jsonPath, 'utf8'));
    assert.equal(saved.tags.find(row => row.id === tag.id).name, 'and/or');
    assert.equal(saved.full_graph.edges.filter(row => row.source_id === entry.id && row.target_id === tag.id).length, 1);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
