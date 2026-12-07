const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const service = require('../src/domain/services/gallery/gallery-search-favorites.js');
const dalfredPath = path.resolve(__dirname, '../../dalfred-drop-down/main.js');

function loader(context, obsidian, mocks = {}) {
  const cache = new Map();
  function load(filename) {
    filename = path.resolve(filename);
    if (mocks[filename]) return mocks[filename];
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const localRequire = (id) => id === 'obsidian' ? obsidian : id.startsWith('.')
      ? load(path.resolve(path.dirname(filename), id.endsWith('.js') ? id : `${id}.js`)) : require(id);
    vm.runInNewContext(`(function(require,module,exports){${fs.readFileSync(filename, 'utf8')}\n})`, context, { filename })(localRequire, module, module.exports);
    return module.exports;
  }
  return load;
}

function fixture({ dalfred = false } = {}) {
  const dom = new JSDOM('<!doctype html><div id="search"></div>', { pretendToBeVisual: true });
  const { window } = dom;
  for (const key of ['window', 'document', 'MutationObserver', 'HTMLElement', 'Node', 'Window', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    global[key] = typeof window[key] === 'function' && ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(key) ? window[key].bind(window) : window[key];
  }
  Object.defineProperty(global, 'navigator', { value: window.navigator, configurable: true });
  window.Range.prototype.getClientRects = () => [];
  window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
  const parent = window.document.getElementById('search');
  const listeners = new Map(), saves = [], submits = [], notices = [];
  let activeScope;
  const plugin = {
    gallerySearchFavorites: [
      { id: '1', name: 'Work', query: ':Tag{name:Work}' },
      { id: '2', name: 'Reading', query: '  :Tag{name:Books}\n' }
    ],
    app: { scope: { handleKey() {} }, workspace: {
      on(name, fn) { listeners.set(name, fn); return { name, fn }; },
      offref(ref) { listeners.delete(ref.name); },
      trigger(name) { listeners.get(name)?.(); }
    }, keymap: { pushScope(scope) { activeScope = scope; }, popScope(scope) { if (activeScope === scope) activeScope = null; } } }
  };
  const obsidian = {
    prepareFuzzySearch: (query) => (value) => value.toLowerCase().includes(query.toLowerCase()) ? { score: 1 } : null,
    setIcon() {}, Scope: class {
      constructor(parent) { this.parent = parent; this.keys = []; }
      register(modifiers, key, fn) { this.keys.push({ modifiers, key, fn }); }
      handleKey(event) {
        for (const { modifiers, key, fn } of this.keys) {
          if (key !== null && key !== event.key) continue;
          if (modifiers?.length === 0 && (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) continue;
          const result = fn(event);
          if (result !== undefined || key !== null || modifiers !== null) return result;
        }
        return this.parent?.handleKey(event);
      }
    }, Notice: class { constructor(message) { notices.push(message); } }
  };
  // Match Obsidian's earlier window listener and Scope's false-means-consumed contract.
  window.addEventListener('keydown', (event) => {
    if (activeScope?.handleKey(event) === false) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  const context = { window, document: window.document, console, setTimeout, clearTimeout };
  if (dalfred) {
    const source = fs.readFileSync(dalfredPath, 'utf8');
    const body = source.slice(source.indexOf('this._alfredKeydownHandler ='), source.indexOf("window.addEventListener('keydown', this._alfredKeydownHandler"));
    const holder = {};
    vm.runInNewContext(`(function(){${body}})`, { ...context, MouseEvent: window.MouseEvent }).call(holder);
    window.addEventListener('keydown', holder._alfredKeydownHandler, true);
  }
  const load = loader(context, obsidian, {
    [path.resolve('src/ui/search/GalleryFavoriteModals.js')]: {
      openSaveFavorite(p, query) { saves.push(query); }, openEditFavorite() {}
    }
  });
  const { mountCodeMirrorSearchInput } = load('src/ui/search/CodeMirrorSearchInput.js');
  const controller = mountCodeMirrorSearchInput(parent, {
    value: 'original query', app: plugin.app, favoritesPlugin: plugin, quickCompletionDigits: true,
    getCompletionCatalog: () => ({ nodes: [{ name: 'Work', primaryLabel: 'Tag', labels: ['Tag'], matchLabels: ['Tag'], properties: { name: 'Work' } }] }),
    onSubmit(view) { submits.push(view.state.doc.toString()); }
  });
  const key = (key, init = {}) => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  const filter = () => parent.querySelector('.tagstudio-favorites-filter');
  return { plugin, controller, parent, window, saves, submits, notices, key, filter, listeners,
    destroy() { controller.destroy(); dom.window.close(); } };
}

function dataPlugin() {
  const persisted = [];
  const plugin = { gallerySearchFavorites: [], app: { workspace: { trigger() {} } },
    async saveSettings() { persisted.push(JSON.parse(JSON.stringify(this.gallerySearchFavorites))); } };
  return { plugin, persisted };
}

test('favorites preserve exact queries, duplicates, order and edit identity through persistence', async () => {
  const { plugin, persisted } = dataPlugin();
  await service.saveGallerySearchFavorite(plugin, { name: ' Books ', query: '  Books\n' });
  await service.saveGallerySearchFavorite(plugin, { name: 'Books', query: '  Books\n' });
  const id = plugin.gallerySearchFavorites[0].id;
  assert.notEqual(id, plugin.gallerySearchFavorites[1].id);
  await service.saveGallerySearchFavorite(plugin, { id, name: 'Reading', query: ' :Tag{name:Books}\n' });
  assert.equal(plugin.gallerySearchFavorites[0].id, id);
  assert.deepEqual(service.normalizeGallerySearchFavorites(persisted.at(-1)), plugin.gallerySearchFavorites);
  assert.equal(plugin.gallerySearchFavorites[0].query, ' :Tag{name:Books}\n');
  await service.deleteGallerySearchFavorite(plugin, id);
  assert.equal(plugin.gallerySearchFavorites.length, 1);
  await assert.rejects(service.saveGallerySearchFavorite(plugin, { name: ' ', query: 'x' }));
  await assert.rejects(service.saveGallerySearchFavorite(plugin, { name: 'x', query: ' ' }));
});

test('failed save rolls back without dropping the following queued save', async () => {
  const { plugin } = dataPlugin();
  let calls = 0;
  plugin.saveSettings = async () => { if (++calls === 1) throw new Error('disk failed'); };
  const failed = service.saveGallerySearchFavorite(plugin, { name: 'Failed', query: 'a' });
  const good = service.saveGallerySearchFavorite(plugin, { name: 'Good', query: 'b' });
  await assert.rejects(failed, /disk failed/);
  await good;
  assert.deepEqual(plugin.gallerySearchFavorites.map((x) => x.name), ['Good']);
});

test('invalid persisted rows are ignored without deduplicating names or queries', () => {
  const valid = { id: 'a', name: 'A', query: ' a ' };
  assert.deepEqual(service.normalizeGallerySearchFavorites([null, valid, valid, { ...valid, id: 'b' }, { id: 'c', name: 'A', query: '' }]), [valid, { ...valid, id: 'b' }]);
  assert.deepEqual(service.normalizeGallerySearchFavorites(undefined), []);
});

test('filter and Escape preserve query, cursor and results; opening closes completion', () => {
  const f = fixture();
  try {
    const { controller } = f;
    controller.view.dispatch({ selection: { anchor: 3 } });
    controller.toggleFavorites();
    assert.equal(f.filter(), f.window.document.activeElement);
    f.filter().value = 'read';
    f.filter().dispatchEvent(new f.window.Event('input'));
    assert.equal(f.window.document.querySelectorAll('.suggestion-item').length, 1);
    assert.equal(controller.view.state.doc.toString(), 'original query');
    assert.deepEqual(f.submits, []);
    f.key('Escape');
    assert.equal(controller.view.state.selection.main.anchor, 3);
    assert.equal(controller.view.state.doc.toString(), 'original query');
    assert.equal(controller.view.hasFocus, true);
    assert.equal(f.window.document.querySelector('.tagstudio-favorites-dropdown'), null);
  } finally { f.destroy(); }
});

test('Dalfred selects the filtered row once, runs exact query, and returns to Vim insert mode', { skip: !fs.existsSync(dalfredPath) }, () => {
  const f = fixture({ dalfred: true });
  try {
    const { getCM, Vim } = require('@replit/codemirror-vim');
    Vim.exitInsertMode(getCM(f.controller.view));
    f.controller.toggleFavorites();
    f.filter().value = 'read';
    f.filter().dispatchEvent(new f.window.Event('input'));
    f.key('1', { metaKey: true, code: 'Digit1' });
    assert.deepEqual(f.submits, ['  :Tag{name:Books}\n']);
    assert.equal(f.controller.view.state.doc.toString(), f.submits[0]);
    assert.equal(f.controller.view.hasFocus, true);
    assert.equal(getCM(f.controller.view).state.vim.insertMode, true);
    f.controller.saveFavorite();
    assert.deepEqual(f.saves, [f.submits[0]]);
    f.controller.view.dispatch({ changes: { from: 0, to: 0, insert: 'edited ' } });
    assert.equal(f.plugin.gallerySearchFavorites[1].query, '  :Tag{name:Books}\n');
  } finally { f.destroy(); }
});

test('arrows and Enter select favorites without Dalfred; empty states never submit', () => {
  const f = fixture();
  try {
    f.controller.toggleFavorites();
    f.key('ArrowDown'); f.key('Enter');
    assert.deepEqual(f.submits, ['  :Tag{name:Books}\n']);
    f.controller.toggleFavorites();
    f.filter().value = 'absent'; f.filter().dispatchEvent(new f.window.Event('input'));
    assert.match(f.window.document.querySelector('.tagstudio-favorites-empty').textContent, /No matching/);
    f.key('Enter'); assert.equal(f.submits.length, 1);
    f.plugin.gallerySearchFavorites = []; f.plugin.app.workspace.trigger('tagstudio:search-favorites-changed');
    assert.match(f.window.document.querySelector('.tagstudio-favorites-empty').textContent, /No favorites yet/);
    f.key('2', { metaKey: true, code: 'Digit2' }); assert.equal(f.submits.length, 1);
    f.controller.saveFavorite(); assert.equal(f.saves.at(-1), f.submits[0]);
  } finally { f.destroy(); }
});

test('shortcut defaults respect custom overrides, built-ins, fallback and disabled keys', () => {
  const load = loader({}, {}, { [path.resolve('src/ui/search/GalleryFavoriteModals.js')]: {} });
  const { availableShortcut, registerFavoriteCommands } = load('src/ui/search/register-favorite-commands.js');
  const app = { commands: { commands: { global: {}, replace: {} } }, hotkeyManager: {
    getHotkeys: (id) => id === 'replace' ? [] : undefined,
    getDefaultHotkeys: (id) => [{ modifiers: id === 'global' ? ['Shift', 'Mod'] : ['Mod', 'Alt'], key: 'F' }]
  } };
  assert.equal(JSON.stringify(availableShortcut(app, 'F')), JSON.stringify([{ modifiers: ['Mod', 'Alt'], key: 'F' }]));
  app.hotkeyManager.getHotkeys = () => [];
  assert.equal(JSON.stringify(availableShortcut(app, 'F')), JSON.stringify([{ modifiers: ['Mod', 'Shift'], key: 'F' }]));
  const commands = [];
  registerFavoriteCommands({ app, addCommand: (command) => commands.push(command) }, class CardGalleryView {});
  assert.equal(JSON.stringify(commands[0].hotkeys), JSON.stringify([{ modifiers: ['Mod', 'Alt'], key: 'F' }]));
  assert.equal(JSON.stringify(commands[1].hotkeys), JSON.stringify([{ modifiers: ['Mod', 'Shift'], key: 'S' }]));
});


test('favorites close active completion; ordinary numbered completion resumes after editing', async () => {
  const f = fixture();
  const autocomplete = require('@codemirror/autocomplete');
  const settle = () => new Promise((resolve) => setTimeout(resolve, 110));
  try {
    const view = f.controller.view;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Work' }, selection: { anchor: 4 } });
    autocomplete.startCompletion(view);
    await settle();
    assert.equal(autocomplete.completionStatus(view.state), 'active');
    f.controller.toggleFavorites();
    assert.equal(autocomplete.completionStatus(view.state), null);
    f.key('1', { metaKey: true, code: 'Digit1' });
    assert.equal(autocomplete.completionStatus(view.state), null);
    assert.deepEqual(f.submits, [':Tag{name:Work}']);
    const end = view.state.doc.length;
    view.dispatch({ changes: { from: end, insert: ' Wo' }, selection: { anchor: end + 3 }, userEvent: 'input.type' });
    await settle();
    assert.equal(autocomplete.completionStatus(view.state), 'active');
    f.key('1', { metaKey: true, code: 'Digit1' });
    assert.equal(view.state.doc.toString(), ':Tag{name:Work} :Tag{name:Work}');
    assert.equal(f.submits.length, 1);
    f.key('Enter');
    assert.equal(f.submits.length, 2);
  } finally { f.destroy(); }
});


test('search scope forwards configured commands while consuming Escape and completion once', () => {
  const f = fixture();
  try {
    let commandCalls = 0;
    f.plugin.app.scope.handleKey = (event) => {
      if (event.metaKey && event.altKey && event.key === 'f') {
        commandCalls++;
        f.controller.toggleFavorites();
        return false;
      }
    };
    f.controller.focus();
    f.key('f', { metaKey: true, altKey: true });
    assert.equal(commandCalls, 1);
    assert.equal(f.filter(), f.window.document.activeElement);
    f.key('Escape');
    assert.equal(require('@replit/codemirror-vim').getCM(f.controller.view).state.vim.insertMode, true);
    assert.equal(f.controller.view.hasFocus, true);
    f.key('f', { metaKey: true, altKey: true });
    assert.equal(commandCalls, 2);
  } finally { f.destroy(); }
});

test('named save always creates new; separate editor updates and confirms deletion', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  const doc = dom.window.document;
  const instances = [], notices = [];
  for (const [method, tag] of [['createDiv', 'div'], ['createEl', null]]) {
    dom.window.HTMLElement.prototype[method] = function (type, options) {
      if (tag) { options = type; type = tag; }
      const el = doc.createElement(type);
      el.textContent = options?.text || '';
      el.className = options?.cls || '';
      this.appendChild(el);
      return el;
    };
  }
  dom.window.HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  class Modal {
    constructor(app) { this.app = app; this.contentEl = doc.createElement('div'); doc.body.appendChild(this.contentEl); }
    open() { instances.push(this); this.onOpen?.(); }
    close() { this.onClose?.(); this.contentEl.remove(); this.closed = true; }
  }
  class Setting {
    constructor(el) { this.el = el; }
    setName() { return this; }
    control(tag, configure) {
      const inputEl = doc.createElement(tag); this.el.appendChild(inputEl);
      const control = { inputEl,
        setValue(value) { inputEl.value = value; return control; },
        onChange(fn) { inputEl.addEventListener('input', () => fn(inputEl.value)); return control; } };
      configure(control); return this;
    }
    addText(fn) { return this.control('input', fn); }
    addTextArea(fn) { return this.control('textarea', fn); }
    addButton(fn) {
      const buttonEl = doc.createElement('button'); this.el.appendChild(buttonEl);
      const control = {
        setButtonText(text) { buttonEl.textContent = text; return control; },
        setWarning() { return control; }, setCta() { return control; },
        onClick(fn) { buttonEl.addEventListener('click', fn); return control; }
      };
      fn(control); return this;
    }
  }
  const load = loader({}, { Modal, Setting, FuzzySuggestModal: class extends Modal { setPlaceholder() {} }, Notice: class { constructor(message) { notices.push(message); } } });
  const { openSaveFavorite, openEditFavorite } = load('src/ui/search/GalleryFavoriteModals.js');
  const { plugin } = dataPlugin();
  const button = (modal, name) => Array.from(modal.contentEl.querySelectorAll('button')).find((el) => el.textContent === name);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  try {
    const query = '  :Tag{name:Books}\n';
    openSaveFavorite(plugin, query);
    const first = instances.at(-1);
    first.contentEl.querySelector('input').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    assert.equal(plugin.gallerySearchFavorites[0].query, query);
    assert.equal(first.closed, true);
    openSaveFavorite(plugin, query);
    button(instances.at(-1), 'Save new favorite').click();
    await settle();
    assert.equal(plugin.gallerySearchFavorites.length, 2);
    const original = plugin.gallerySearchFavorites[0];
    openEditFavorite(plugin);
    const picker = instances.at(-1);
    const suggestion = doc.createElement('div');
    picker.renderSuggestion({ item: original }, suggestion);
    assert.match(suggestion.textContent, /Books/);
    picker.onChooseItem(original);
    const edit = instances.at(-1);
    const name = edit.contentEl.querySelector('input');
    name.value = 'Reading'; name.dispatchEvent(new dom.window.Event('input'));
    const text = edit.contentEl.querySelector('textarea');
    text.value = 'updated query'; text.dispatchEvent(new dom.window.Event('input'));
    button(edit, 'Save changes').click();
    await settle();
    assert.equal(plugin.gallerySearchFavorites[0].id, original.id);
    assert.equal(plugin.gallerySearchFavorites[0].name, 'Reading');
    assert.equal(plugin.gallerySearchFavorites[0].query, 'updated query');
    picker.onChooseItem(plugin.gallerySearchFavorites[0]);
    const deleting = instances.at(-1);
    button(deleting, 'Delete…').click();
    button(instances.at(-1), 'Cancel').click();
    await settle();
    assert.equal(plugin.gallerySearchFavorites.length, 2);
    button(deleting, 'Delete…').click();
    button(instances.at(-1), 'Delete').click();
    await settle();
    assert.equal(plugin.gallerySearchFavorites.length, 1);
    assert.equal(deleting.closed, true);
    assert.deepEqual(notices, []);
  } finally { dom.window.close(); }
});

test('initial focus timers do not steal focus from a save dialog', async () => {
  const f = fixture();
  try {
    f.controller.focus();
    const input = f.window.document.createElement('input');
    f.window.document.body.appendChild(input);
    input.focus();
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(f.window.document.activeElement, input);
  } finally { f.destroy(); }
});
