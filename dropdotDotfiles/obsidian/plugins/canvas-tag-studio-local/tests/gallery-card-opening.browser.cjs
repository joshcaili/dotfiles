const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { withBrowser } = require('./helpers/gallery-browser.cjs');
const source = fs.readFileSync(require.resolve('../src/views/CardGalleryView.js'), 'utf8');
const method = source.match(/^    registerGalleryCardOpeners\([^\n]*\) \{[\s\S]*?^    \}/m)[0];
const css = fs.readFileSync(require.resolve('../styles.css'), 'utf8');

test('native middle and right mouse gestures on media invoke exactly one card action', async () => {
  await withBrowser(async ({ evaluate, send }) => {
    await evaluate(`(() => {
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(css)};
      document.head.append(style);
      document.body.innerHTML = '<div class="canvas-preview-card" style="width:300px;height:200px"><video controls style="width:300px;height:200px"></video></div>'
        + '<div class="canvas-preview-card" style="width:300px;height:200px"><img style="width:300px;height:200px" src="data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27/%3E"></div>';
      window.actions = [];
      const view = { leaf: { id: 'source' }, ${method} };
      for (const card of document.querySelectorAll('.canvas-preview-card')) {
        view.registerGalleryCardOpeners(card, options => actions.push(options));
      }
    })()`);
    for (const y of [80, 280]) {
      for (const [button, modifiers, action] of [
        ['middle', 0, 'tab'], ['middle', 4, 'reveal'], ['middle', 12, 'reveal'],
        ['right', 8, 'split'], ['right', 4, 'external'], ['right', 12, 'external'], ['right', 0, 'current']
      ]) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y, button, modifiers, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 100, y, button, modifiers, clickCount: 1 });
        const actions = await evaluate('actions.splice(0)');
        assert.deepEqual(actions, [{ leaf: { id: 'source' }, action,
          ...(action === 'current' ? { preserveZoom: true } : {}) }]);
      }
    }
  });
});
