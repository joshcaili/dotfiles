const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/browser.cjs');

test('real mouse input preserves clicks, captures drags, pans, commits and cancels cleanly', async () => {
  const bundle = (await esbuild.build({ entryPoints: [path.resolve(__dirname, '../additive-selection.ts')],
    bundle: true, platform: 'browser', format: 'iife', globalName: 'SelectionPlugin', write: false })).outputFiles[0].text;
  const css = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
  await withBrowser(async ({ evaluate, send }) => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
    await evaluate(`${bundle}
      document.head.innerHTML = ${JSON.stringify('<style>body {margin:0; --interactive-accent:#55f; --text-selection:#55f3;} .canvas-wrapper {position:absolute;left:100px;top:50px;width:800px;height:600px;} .canvas {position:absolute;inset:0;}' + css + '</style>')};
      document.body.innerHTML = '<div class="canvas-wrapper"><div class="canvas"></div></div>';
      window.root = document.querySelector('.canvas-wrapper');
      window.nativeEvents = [];
      window.board = { x:0, y:0, zoom:0, wrapperEl:root, canvasEl:root.firstChild, nodes:new Map(), selection:new Set(),
        getViewportBBox() {return {minX:this.x-400,minY:this.y-300,maxX:this.x+400,maxY:this.y+300};},
        setViewport(x,y,z) {this.x=x;this.y=y;this.zoom=z;},
        select(node) {this.selection.add(node);},
        requestSave() {throw new Error('must not save');}
      };
      window.add = (id,x,y,width,height) => {
        const el = document.createElement('div'); el.className = 'canvas-node'; root.firstChild.append(el);
        const node = {id,nodeEl:el,getData:()=>({id,x,y,width,height,type:'text'})}; board.nodes.set(id,node); return node;
      };
      board.selection.add(add('previous',600,500,50,50));
      add('first',-250,-150,50,50); add('offscreen',410,100,30,30);
      window.controller = new SelectionPlugin.AdditiveSelectionController(board,root);
      for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) root.addEventListener(type, e => {
        nativeEvents.push(type);
        // A native click that leaks through would clear the previous selection.
        if (type === 'click' && !e.shiftKey) board.selection.clear();
      });
      window.ids = () => [...board.selection].map(n=>n.id).sort();
    `);
    const mouse = (type, x, y, pressed, shift = true) => send('Input.dispatchMouseEvent', {
      type, x: x + 100, y: y + 50, button: type === 'mouseMoved' && !pressed ? 'none' : 'left',
      buttons: pressed ? 1 : 0, modifiers: shift ? 8 : 0, clickCount: type === 'mouseMoved' ? 0 : 1
    });
    await mouse('mousePressed', 100, 100, true);
    await mouse('mouseReleased', 101, 101, false);
    assert.deepEqual(await evaluate('nativeEvents'), ['pointerdown','mousedown','pointerup','mouseup','click']);
    await evaluate('nativeEvents.length=0');

    await mouse('mousePressed', 100, 100, true);
    await mouse('mouseMoved', 300, 300, true);
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    assert.equal(await evaluate('!!root.querySelector(".canvas-additive-selection-overlay")'), true);
    assert.equal(await evaluate('getComputedStyle(root.querySelector(".canvas-additive-selection-overlay")).pointerEvents'), 'none');
    assert.deepEqual(await evaluate('ids()'), ['previous']);
    assert.equal(await evaluate('root.querySelectorAll(".canvas-additive-selection-preview").length'), 1);
    assert.equal(await evaluate('root.hasPointerCapture(1)'), true);
    // Releasing Shift after starting the drag still commits and suppresses click.
    await mouse('mouseReleased', 300, 300, false, false);
    assert.deepEqual(await evaluate('ids()'), ['first','previous']);
    assert.deepEqual(await evaluate('nativeEvents'), []);
    assert.equal(await evaluate('root.hasPointerCapture(1)'), false);

    await mouse('mousePressed', 100, 100, true);
    await mouse('mouseMoved', 799, 590, true);
    await evaluate(`new Promise((resolve,reject)=>{
      const deadline=performance.now()+2000;
      function check(){if(board.x>80)resolve();else if(performance.now()>deadline)reject(new Error('auto-pan did not run'));else requestAnimationFrame(check);}check();
    })`);
    assert.equal(await evaluate('board.zoom'), 0);
    await mouse('mouseReleased', 799, 590, false);
    assert.deepEqual(await evaluate('ids()'), ['first','offscreen','previous']);
    const stoppedX = await evaluate('board.x');
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    assert.equal(await evaluate('board.x'), stoppedX);

    await mouse('mousePressed', 100, 100, true);
    await mouse('mouseMoved', 400, 400, true);
    await send('Input.dispatchKeyEvent', { type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27 });
    await send('Input.dispatchKeyEvent', { type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27 });
    await evaluate('new Promise(resolve=>requestAnimationFrame(resolve))');
    await mouse('mouseReleased', 400, 400, false, false);
    assert.deepEqual(await evaluate('ids()'), ['first','offscreen','previous']);
    assert.equal(await evaluate('root.querySelectorAll(".canvas-additive-selection-overlay,.canvas-additive-selection-preview").length'), 0);
    await evaluate('controller.dispose()');
    await mouse('mousePressed', 100, 100, true, false);
    await mouse('mouseReleased', 100, 100, false, false);
    assert.deepEqual(await evaluate('ids()'), []);
  });
});
