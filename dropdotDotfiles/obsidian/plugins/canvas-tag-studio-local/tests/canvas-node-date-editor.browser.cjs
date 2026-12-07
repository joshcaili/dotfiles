const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/gallery-browser.cjs');
const { modalBrowserPlugin } = require('./helpers/modal-browser-adapter.cjs');

async function setup(evaluate) {
  const bundle = (await esbuild.build({
    stdin: { contents: `module.exports = {
      ...require('../src/ui/canvas-node-dates.js'),
      ...require('../src/ui/CanvasNodeDateEditor.js'),
      ...require('../src/plugin/canvas-node-dates.js'),
      ...require('../src/domain/canvas-node-dates.js'),
      ...require('@replit/codemirror-vim')
    };`, resolveDir: __dirname }, plugins: [modalBrowserPlugin],
    bundle: true, platform: 'browser', format: 'iife', globalName: 'Dates', write: false
  })).outputFiles[0].text;
  await evaluate(`${bundle}
    window.card = { id: 'a', canvasFilterMeta: { createdAt: 1, lastOpenedAt: 2, modifiedDates: ['2026-11-10T12:30:15.123Z'] } };
    window.writes = 0;
    window.canvas = {
      nodes: new Map([['a', { getData: () => card, setData: value => { card = value; } }]]),
      history: { data: [] }, getData: () => ({ nodes: [card] }), requestSave() {},
      view: { file: { path: 'board.canvas' }, async save() { writes++; if (window.fail) throw new Error('Disk write failed'); } }
    };
    window.plugin = { app: { workspace: { getLeavesOfType: () => [{ view: { canvas } }] } } };
    plugin.canvasNodeDates = new Dates.CanvasNodeDates(plugin, true);
    Dates.renderCanvasNodeDates(document.body, plugin, 'board.canvas', card);
    window.editor = () => plugin.canvasNodeDates.dateEditor;
    window.text = () => editor().view.state.doc.toString();
    window.selectAll = () => editor().selectPart(2);
    window.openModified = () => document.querySelector('button[aria-label^="Edit modified"]').click();
    openModified();
  `);
}
async function key(send, key, modifiers = 0) {
  const code = key === 'Escape' ? 27 : key === 'Enter' ? 13 : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, modifiers, ...(key.length === 1 && !modifiers ? { text: key } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code, modifiers });
}

test('date editor selects portions, supports Vim changes, and saves with Enter', async () => {
  await withBrowser(async ({ evaluate, send }) => {
    await setup(evaluate);
    assert.equal(await evaluate('editor().view.state.selection.main.to'), (await evaluate('text()')).length);
    const initial = await evaluate('text()');
    assert.equal(await evaluate('Dates.normalizeModifiedDate(text())'), '2026-11-10T12:30:15.123Z');
    await key(send, '1', 2);
    await send('Input.insertText', { text: '2027-11-12' });
    assert.equal((await evaluate('text()')).slice(10), initial.slice(10));
    await key(send, '2', 2);
    await send('Input.insertText', { text: '01:02:03.456' });
    assert.match(await evaluate('text()'), /^2027-11-12 01:02:03.456/);
    await key(send, 'Escape');
    assert.equal(await evaluate('Dates.getCM(editor().view).state.vim.insertMode'), false);
    // Real Vim replace in Normal mode: move to start, replace the first digit.
    await key(send, '0'); await key(send, 'r'); await key(send, '2');
    await key(send, 'l');
    assert.equal(await evaluate('editor().view.state.selection.main.head'), 1);
    const expected = await evaluate('Dates.normalizeModifiedDate(text())');
    await key(send, 'Enter');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), [expected]);
    assert.equal(await evaluate('writes'), 1);
  });
});

test('Vim increments and decrements decimal date fields, preserving padding and repeat', async () => {
  await withBrowser(async ({ evaluate, send }) => {
    await setup(evaluate);
    await send('Input.insertText', { text: '2026-08-09 09:08:07.009-05:00' });
    await key(send, 'Escape');
    const cursor = anchor => evaluate(`editor().view.dispatch({ selection: { anchor: ${anchor} } })`);
    await cursor(4); // The hyphen before the month.
    await key(send, 'a', 2);
    assert.equal(await evaluate('text()'), '2026-09-09 09:08:07.009-05:00');
    await key(send, '.');
    assert.equal(await evaluate('text()'), '2026-10-09 09:08:07.009-05:00');
    await key(send, 'x', 2);
    assert.equal(await evaluate('text()'), '2026-09-09 09:08:07.009-05:00');
    await cursor(8);
    await key(send, '2'); await key(send, 'a', 2);
    await cursor(11);
    await key(send, 'a', 2);
    assert.equal(await evaluate('text()'), '2026-09-11 10:08:07.009-05:00');
    await key(send, 'Enter');
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-09-11T15:08:07.009Z']);
  });
});

test('leaving saves the draft and Escape or Cancel can discard it', async () => {
  await withBrowser(async ({ evaluate, send }) => {
    await setup(evaluate);
    await send('Input.insertText', { text: 'invalid' });
    await evaluate('document.querySelector(".modal-close-button").click()');
    assert.match(await evaluate('document.querySelector(".modal-container [role=alert]").textContent'), /valid date/);
    assert.equal(await evaluate('text()'), 'invalid');
    await evaluate('selectAll()');
    await send('Input.insertText', { text: '2026-11-11' });
    await evaluate('window.fail = true; document.querySelector(".modal-close-button").click()');
    assert.match(await evaluate('document.querySelector(".modal-container [role=alert]").textContent'), /Disk write/);
    assert.equal(await evaluate('text()'), '2026-11-11');
    await evaluate('window.fail = false; document.querySelector(".modal-close-button").click()');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-11']);
    await evaluate('openModified(); selectAll()');
    await send('Input.insertText', { text: '2026-11-12' });
    await evaluate('document.querySelector(".modal-container").click()');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-12']);
    await evaluate('openModified(); selectAll()');
    await send('Input.insertText', { text: '2026-11-13' });
    await key(send, 'Escape'); await key(send, 'Escape');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-12']);
    await evaluate('openModified(); selectAll()');
    await send('Input.insertText', { text: 'invalid' });
    await key(send, 'Enter');
    assert.match(await evaluate('document.querySelector(".modal-container [role=alert]").textContent'), /valid date/);
    await evaluate('[...document.querySelectorAll(".modal-container button")].find(button => button.textContent === "Cancel").click()');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-12']);
    // Focus leaving the modal saves, too.
    await evaluate('openModified(); selectAll()');
    await send('Input.insertText', { text: '2026-11-14' });
    await evaluate('document.querySelector("input").focus()');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-14']);
  });
});

test('one Escape closes an empty date editor without invoking save', async () => {
  await withBrowser(async ({ evaluate, send }) => {
    await setup(evaluate);
    await evaluate(`void Dates.openCanvasNodeDateEditor(plugin, {
      path: 'board.canvas', label: 'created date and time', value: null,
      save: () => { writes++; throw new Error('The empty draft tried to save'); }
    })`);
    assert.equal(await evaluate('text()'), '');
    const before = await evaluate('writes');
    await key(send, 'Escape');
    assert.equal(await evaluate('editor()'), null);
    assert.equal(await evaluate('writes'), before);
  });
});

test('Vim write and quit commands stay local and timestamps can be edited from their rows', async () => {
  await withBrowser(async ({ evaluate, send }) => {
    await setup(evaluate);
    await send('Input.insertText', { text: '2026-11-15' });
    await key(send, 'Escape'); await key(send, ':'); await key(send, 'w'); await key(send, 'Enter');
    assert.equal(await evaluate('Boolean(editor())'), true);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-15']);
    await evaluate('selectAll()');
    await send('Input.insertText', { text: '2026-11-16' });
    await key(send, 'Escape'); await key(send, ':'); await key(send, 'q'); await key(send, '!'); await key(send, 'Enter');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-16']);
    for (const field of ['created', 'last opened']) {
      await evaluate(`document.querySelector('button[aria-label="Edit date ${field}"]').click()`);
      await send('Input.insertText', { text: '2026-11-17' });
      await key(send, 'Enter');
      const stored = field === 'created' ? 'createdAt' : 'lastOpenedAt';
      assert.equal(await evaluate(`Dates.nodeDates(card).${stored}`), await evaluate('new Date("2026-11-17T00:00:00").getTime()'));
    }
    await evaluate('canvas.readonly = true; document.body.replaceChildren(); Dates.renderCanvasNodeDates(document.body, plugin, "board.canvas", card)');
    assert.equal(await evaluate('[...document.querySelectorAll(".tagstudio-date-value")].every(button => button.disabled)'), true);
  });
});

test('conflicts retain drafts with explicit recovery, refreshes preserve selection, and teardown saves', async () => {
  await withBrowser(async ({ evaluate, send }) => {
    await setup(evaluate);
    await send('Input.insertText', { text: '2026-11-20' });
    await evaluate(`
      window.selectionBefore = editor().view.state.selection.main.head;
      card = Dates.withNodeDates(card, { modifiedDates: ['2026-11-19'], lastOpenedAt: 50 });
      plugin.canvasNodeDates.notify('board.canvas', 'a', card);
    `);
    assert.equal(await evaluate('text()'), '2026-11-20');
    assert.equal(await evaluate('editor().view.state.selection.main.head'), await evaluate('selectionBefore'));
    await key(send, 'Enter');
    assert.match(await evaluate('document.querySelector(".modal-container [role=alert]").textContent'), /another view/);
    await evaluate('[...document.querySelectorAll(".modal-container button")].find(button => button.textContent === "Save as new date").click()');
    assert.equal(await evaluate('editor()'), null);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-20', '2026-11-19']);
    assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), 'Edit modified date 2026-11-20');
    await evaluate('document.querySelector(\'button[aria-label="Edit date last opened"]\').click()');
    await send('Input.insertText', { text: '2026-11-21' });
    await evaluate('card = Dates.withNodeDates(card, { lastOpenedAt: 60 })');
    await key(send, 'Enter');
    assert.match(await evaluate('document.querySelector(".modal-container [role=alert]").textContent'), /another view/);
    await evaluate('[...document.querySelectorAll(".modal-container button")].find(button => button.textContent === "Replace latest value").click()');
    assert.equal(await evaluate('Dates.nodeDates(card).lastOpenedAt'), await evaluate('new Date("2026-11-21T00:00:00").getTime()'));
    await evaluate('openModified(); selectAll()');
    await send('Input.insertText', { text: '2026-11-22' });
    await evaluate('plugin.canvasNodeDates.dispose()');
    assert.equal(await evaluate('editor()'), null);
    assert.equal(await evaluate('plugin.canvasNodeDates.disposed'), true);
    assert.deepEqual(await evaluate('Dates.nodeDates(card).modifiedDates'), ['2026-11-22', '2026-11-19']);
  });
});
