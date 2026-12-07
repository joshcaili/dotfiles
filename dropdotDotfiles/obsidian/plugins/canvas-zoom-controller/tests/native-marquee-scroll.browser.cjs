const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/browser.cjs');

test('real wheel input while holding native marquee pans both axes and refreshes selection without pointer motion', async () => {
  const bundle = (await esbuild.build({ stdin: { contents: `module.exports = {
      ...require('../native-marquee-scroll.ts'), ...require('../additive-selection.ts'),
      ...require('./helpers/native-canvas.cjs')
    };`, resolveDir: __dirname }, bundle: true, platform: 'browser', format: 'iife',
    globalName: 'Marquee', write: false })).outputFiles[0].text;
  await withBrowser(async ({ evaluate, send }) => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
    await evaluate(`${bundle}
      document.head.innerHTML = '<style>body{margin:0}.canvas-wrapper{position:absolute;left:100px;top:50px;width:800px;height:600px}.canvas{position:absolute;inset:0;pointer-events:none}</style>';
      document.body.innerHTML = '<div class="canvas-wrapper"><div class="canvas"></div></div>';
      window.root = document.querySelector('.canvas-wrapper');
      window.board = { wrapperEl:root, canvasEl:root.firstChild, zoom:0 };
      window.native = Marquee.installNativeCanvas(board,root);
      window.additive = new Marquee.AdditiveSelectionController(board,root);
      window.scroll = new Marquee.NativeMarqueeScrollController(board,root);
      native.add('visible',100,30,20,20); native.add('partial',195,95,30,30); native.add('offscreen',450,400,20,20);
      board.selection.add(native.add('previous',-1000,-1000,20,20));
      window.ids = () => [...board.selection].map(n=>n.id).sort();
      window.normalWheels = 0;
      root.addEventListener('wheel',e=>{if(!board.isDragging){e.preventDefault();normalWheels++;}});
    `);
    const mouse = (type, x, y, pressed) => send('Input.dispatchMouseEvent', {
      type, x: x + 100, y: y + 50, button: 'left', buttons: pressed ? 1 : 0,
      clickCount: type === 'mouseMoved' ? 0 : 1
    });
    const wheel = async (deltaX, deltaY, pressed = true) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 450,
        deltaX, deltaY, buttons: pressed ? 1 : 0 });
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    };
    await mouse('mousePressed', 100, 100, true);
    await mouse('mouseMoved', 600, 400, true);
    assert.deepEqual(await evaluate('ids()'), ['partial','visible']);
    const initial = await evaluate('({...board.nativeBox})');
    await wheel(400, 400);
    assert.deepEqual(await evaluate('ids()'), ['offscreen','partial','visible']);
    assert.equal(await evaluate('board.x'), 372); assert.equal(await evaluate('board.y'), 372);
    assert.equal(await evaluate('board.zoom'), 0); assert.equal(await evaluate('board.isDragging'), true);
    const box = await evaluate('({...board.nativeBox})');
    assert.equal(box.minX, initial.minX); assert.equal(box.minY, initial.minY);
    assert.equal(box.maxX, initial.maxX + 372); assert.equal(box.maxY, initial.maxY + 372);
    assert.equal(await evaluate('root.querySelector(".native-marquee").style.width'), '872px');
    assert.equal(await evaluate('normalWheels'), 0);
    await wheel(0.5, -0.25);
    assert.equal(await evaluate('board.x'), 372 + 0.5 * 0.93);
    await mouse('mouseReleased', 600, 400, false);
    assert.equal(await evaluate('board.isDragging'), false);
    assert.equal(await evaluate('root.querySelector(".native-marquee")'), null);
    const x = await evaluate('board.x'); await wheel(200, 200, false);
    assert.equal(await evaluate('board.x'), x); assert.equal(await evaluate('normalWheels'), 1);

    // A second native drag scrolls, then Escape restores that drag's starting selection.
    const previous = await evaluate('ids()');
    await mouse('mousePressed', 100, 100, true); await mouse('mouseMoved', 600, 400, true);
    await wheel(-200, -200);
    await send('Input.dispatchKeyEvent', { type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27 });
    await send('Input.dispatchKeyEvent', { type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27 });
    assert.deepEqual(await evaluate('ids()'), previous);
    const cancelledX = await evaluate('board.x'); await wheel(200, 200);
    assert.equal(await evaluate('board.x'), cancelledX);
    await mouse('mouseReleased', 600, 400, false);
    assert.equal(await evaluate('root.querySelector(".native-marquee")'), null);
    await evaluate('scroll.dispose(); additive.dispose(); native.dispose()');
  });
});
