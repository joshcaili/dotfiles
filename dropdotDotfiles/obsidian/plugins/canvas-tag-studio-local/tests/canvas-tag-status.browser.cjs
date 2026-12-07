const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/gallery-browser.cjs');

test('tagged cards and groups have dashed outlines that track live zoom without tag reads', async () => {
  const bundle = (await esbuild.build({ entryPoints: [path.join(__dirname, '../src/plugin/canvas-tag-status.js')],
    bundle: true, platform: 'browser', format: 'iife', globalName: 'TagStatus', write: false,
    plugins: [{ name: 'obsidian-icon-adapter', setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'icon-adapter' }));
      build.onLoad({ filter: /.*/, namespace: 'icon-adapter' }, () => ({ contents: `exports.setIcon = el => { el.innerHTML = '<svg viewBox="0 0 24 24"><path d="M20 13 13 20 3 10V3h7Z"/></svg>'; };` }));
    } }] })).outputFiles[0].text;
  const bytes = fs.readFileSync('/Applications/Obsidian.app/Contents/Resources/obsidian.asar');
  const header = JSON.parse(bytes.subarray(16, 16 + bytes.readUInt32LE(12)));
  const entry = header.files['app.css'];
  const offset = 8 + bytes.readUInt32LE(4) + Number(entry.offset);
  const css = bytes.subarray(offset, offset + entry.size).toString()
    + '\n' + fs.readFileSync(path.join(__dirname, '../styles.css'), 'utf8');
  await withBrowser(async ({ evaluate }) => {
    await evaluate(`${bundle}
      const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style);
      document.body.innerHTML = '<div id="board" class="canvas-wrapper" style="position:relative;width:800px;height:600px"><div class="canvas" style="transform-origin:top left"><div class="canvas-node is-selected" style="position:absolute;left:40px;top:40px;width:300px;height:200px;background:rgb(170,90,40);border:3px solid blue"><div class="canvas-node-container" style="width:100%;height:100%"><textarea style="width:100%;height:100%"></textarea></div></div></div></div>';
      window.nodeEl = document.querySelector('.canvas-node');
      window.tagged = false; window.ignored = false;
      window.leaf = { view: { file: { path: 'test.canvas' }, containerEl: document.querySelector('#board'), canvas: { nodes: new Map([['n', { id: 'n', nodeEl }]]) } } };
      window.tagReads = 0;
      window.plugin = { db: { enabled: true, get data() { tagReads++; return {
        entries: [{ id: 'entry', canvas_path: 'test.canvas', node_id: 'n' }],
        tags: [{ id: 'ordinary', name: 'ordinary' }, { id: 'ignore', name: ' Ignore ' }],
        tag_entries: [...(tagged ? [{ entry_id: 'entry', tag_id: 'ordinary' }] : []), ...(ignored ? [{ entry_id: 'entry', tag_id: 'ignore' }] : [])],
        full_graph: { edges: [] }
      }; } }, app: { workspace: { getLeavesOfType: () => [leaf] } } };
      window.controller = new TagStatus.CanvasTagStatusController(plugin); controller.reconcile();
      window.settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      settle();`);
    for (const group of [false, true]) {
    await evaluate(`nodeEl.classList.toggle('canvas-node-group', ${group});`);
    for (const theme of ['theme-light', 'theme-dark']) {
      for (const zoom of [0.1, 0.239, 0.5, 1, 2]) {
        const result = await evaluate(`(async () => {
          document.body.className = ${JSON.stringify(theme)};
          tagged = !tagged; controller.reconcile(); await settle();
          const readsBeforeZoom = tagReads;
          document.querySelector('.canvas').style.transform = 'scale(${zoom})';
          // Keep the native multiplier stale throughout the gesture.
          document.querySelector('#board').style.setProperty('--zoom-multiplier', '1');
          await settle();
          const container = nodeEl.querySelector('.canvas-node-container'), style = getComputedStyle(container);
          const box = container.getBoundingClientRect();
          return { tagged, classApplied: nodeEl.classList.contains('tagstudio-canvas-tagged'),
            extraReads: tagReads - readsBeforeZoom,
            target: document.elementFromPoint(box.x + box.width/2, box.y + box.height/2)?.tagName,
            outline: style.outlineStyle, outlineColor: style.outlineColor,
            outlinePixels: parseFloat(style.outlineWidth) * ${zoom},
            background: style.backgroundImage, color: getComputedStyle(nodeEl).backgroundColor,
            border: getComputedStyle(nodeEl).borderTopColor,
            children: nodeEl.children.length, legacyLayers: nodeEl.querySelectorAll('.tagstudio-canvas-tag-status').length };

        })()`);
        assert.equal(result.classApplied, result.tagged);
        assert.equal(result.target, 'TEXTAREA');
        assert.equal(result.extraReads, 0);
        assert.equal(result.outline, result.tagged ? 'dashed' : 'none');
        if (result.tagged) {
          assert.equal(result.outlineColor, 'rgb(34, 197, 94)');
          // Chrome quantizes outline widths to whole CSS pixels before zoom.
          assert.ok(Math.abs(result.outlinePixels - 4) <= zoom + 0.05,
            `Expected roughly 4 screen pixels at zoom ${zoom}, got ${result.outlinePixels}`);
        }
        assert.equal(result.background, 'none');
        assert.equal(result.color, 'rgb(170, 90, 40)');
        assert.equal(result.border, 'rgb(0, 0, 255)');
        assert.equal(result.children, 1);
        assert.equal(result.legacyLayers, 0);
      }
    }
    }
    const animation = await evaluate(`(async () => {
      tagged = true; controller.reconcile(); await settle();
      const before = tagReads, widths = [];
      for (const zoom of [1, 0.8, 0.6, 0.4, 0.2, 0.5, 1, 2]) {
        await new Promise(resolve => requestAnimationFrame(() => {
          document.querySelector('.canvas').style.transform = 'scale(' + zoom + ')'; resolve();
        }));
        // Observe each in-flight frame rather than waiting for a gesture to end.
        await Promise.resolve();
        widths.push({ zoom, width: parseFloat(getComputedStyle(nodeEl.firstElementChild).outlineWidth) * zoom });
      }
      return { widths, extraReads: tagReads - before };
    })()`);
    assert.equal(animation.extraReads, 0);
    for (const { zoom, width } of animation.widths) {
      assert.ok(Math.abs(width - 4) <= zoom + 0.05, 'Outline must stay at roughly 4 screen pixels during zoom');
    }
    for (const group of [false, true]) {
      for (const theme of ['theme-light', 'theme-dark']) {
        for (const zoom of [0.1, 0.5, 1, 2]) {
          const result = await evaluate(`(async () => {
            nodeEl.classList.toggle('canvas-node-group', ${group});
            document.body.className = ${JSON.stringify(theme)};
            ignored = true; tagged = true; controller.reconcile(); await settle();
            const reads = tagReads;
            document.querySelector('.canvas').style.transform = 'scale(${zoom})'; await settle();
            const icon = nodeEl.querySelector('.tagstudio-canvas-ignore-icon'), box = icon.getBoundingClientRect();
            const host = nodeEl.getBoundingClientRect();
            return { width: box.width, height: box.height, top: box.top - host.top,
              right: host.right - box.right, outline: getComputedStyle(nodeEl.firstElementChild).outlineStyle,
              extraReads: tagReads - reads, icons: nodeEl.querySelectorAll('.tagstudio-canvas-ignore-icon').length,
              pointerEvents: getComputedStyle(icon).pointerEvents,
              target: document.elementFromPoint(box.x + box.width/2, box.y + box.height/2)?.tagName };
          })()`);
          assert.equal(result.outline, 'none');
          assert.equal(result.icons, 1);
          assert.equal(result.extraReads, 0);
          assert.equal(result.pointerEvents, 'none');
          assert.notEqual(result.target, 'SPAN');
          assert.notEqual(result.target, 'svg');
          assert.ok(Math.abs(result.width - 18) < 0.1);
          assert.ok(Math.abs(result.height - 18) < 0.1);
          assert.ok(Math.abs(result.top) <= 6.1);
          assert.ok(Math.abs(result.right) <= 6.1);
        }
      }
    }
    const churn = await evaluate(`(async () => {
      await settle();
      const reads = tagReads, before = nodeEl.querySelector('.tagstudio-canvas-ignore-icon');
      let computedReads = 0;
      const nativeGetComputedStyle = window.getComputedStyle;
      window.getComputedStyle = (...args) => { computedReads++; return nativeGetComputedStyle(...args); };
      try {
        for (let i = 0; i < 20; i++) {
          nodeEl.querySelector('textarea').after(document.createElement('span'));
          document.querySelector('.canvas').style.transform = 'translate(' + i + 'px, 0px) scale(2)';
          await settle();
        }
        return { extraReads: tagReads - reads, computedReads,
          sameIcon: before === nodeEl.querySelector('.tagstudio-canvas-ignore-icon') };
      } finally { window.getComputedStyle = nativeGetComputedStyle; }
    })()`);
    assert.deepEqual(churn, { extraReads: 0, computedReads: 0, sameIcon: true });
    assert.deepEqual(await evaluate(`controller.dispose(); ({
      remaining: document.querySelectorAll('.tagstudio-canvas-tagged, .tagstudio-canvas-ignore-icon').length,
      scale: leaf.view.containerEl.style.getPropertyValue('--tagstudio-canvas-inverse-zoom')
    })`), { remaining: 0, scale: '' });
  });
});
