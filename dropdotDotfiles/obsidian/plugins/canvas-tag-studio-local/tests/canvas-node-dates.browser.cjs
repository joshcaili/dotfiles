const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { modalBrowserPlugin } = require('./helpers/modal-browser-adapter.cjs');
const { withBrowser } = require('./helpers/gallery-browser.cjs');

test('card dates accept a pasted timestamp and submit it with Enter', async () => {
  const bundle = (await esbuild.build({
    stdin: { contents: `module.exports = {
      ...require('../src/ui/canvas-node-dates.js'),
      ...require('../src/domain/canvas-node-dates.js')
    };`, resolveDir: __dirname },
    plugins: [modalBrowserPlugin], bundle: true, platform: 'browser', format: 'iife', globalName: 'CardDates', write: false
  })).outputFiles[0].text;
  await withBrowser(async ({ evaluate, send }) => {
    await evaluate(`${bundle}
      window.card = { id: 'card', type: 'text' };
      const service = {
        enabled: true, listeners: new Set(), canWrite: () => true,
        async changeModifiedDate(path, id, value, remove) {
          const date = CardDates.normalizeModifiedDate(value);
          if (!date) throw new Error('Invalid date');
          const dates = new Set(CardDates.nodeDates(card).modifiedDates);
          if (remove) dates.delete(date); else dates.add(date);
          card = CardDates.withNodeDates(card, { modifiedDates: CardDates.sortedModifiedDates([...dates]) });
          return card;
        }
      };
      CardDates.renderCanvasNodeDates(document.body, { canvasNodeDates: service }, 'board.canvas', card);
      document.querySelector('input').focus();
    `);
    assert.equal(await evaluate('document.querySelector("input").type'), 'text');
    await send('Input.insertText', { text: '2026-11-08T14:30:15-05:00' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    assert.deepEqual(await evaluate('CardDates.nodeDates(card).modifiedDates'), ['2026-11-08T19:30:15.000Z']);
    assert.equal(await evaluate('document.querySelector("time[datetime]").dateTime'), '2026-11-08T19:30:15.000Z');
    await evaluate('document.querySelector("button[aria-label^=Remove]").click()');
    assert.deepEqual(await evaluate('CardDates.nodeDates(card).modifiedDates'), []);
    await evaluate('document.querySelector("input").focus()');
    await send('Input.insertText', { text: '2026-11-10_00-59-38' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    const expected = await evaluate('new Date("2026-11-10T00:59:38").toISOString()');
    assert.deepEqual(await evaluate('CardDates.nodeDates(card).modifiedDates'), [expected]);
    assert.equal(await evaluate('document.querySelector("time[datetime]").dateTime'), expected);
  });
});
