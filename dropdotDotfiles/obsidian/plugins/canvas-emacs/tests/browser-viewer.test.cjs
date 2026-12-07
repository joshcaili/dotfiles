const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const esbuild = require('esbuild');

function fixture(t) {
  const html = fs.readFileSync(path.join(__dirname, '../browser/public/editor.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:1234/editor.html#token=test', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const window = dom.window, requests = [], notices = [], frames = new Map();
  let socket, observe, frameId = 0;
  class Socket extends window.EventTarget {
    static OPEN = 1;
    constructor(url) { super(); socket = this; this.url = url; this.readyState = 1; }
    send(value) { requests.push(JSON.parse(value)); }
    close() {}
  }
  window.WebSocket = Socket;
  window.ResizeObserver = class { constructor(callback) { observe = callback; } observe() {} disconnect() {} };
  window.requestAnimationFrame = callback => { const id = ++frameId; frames.set(id, callback); return id; };
  window.cancelAnimationFrame = id => frames.delete(id);
  Object.defineProperty(window.document.getElementById('document'), 'clientWidth', { value: 640 });
  Object.defineProperty(window.document.getElementById('document'), 'clientHeight', { value: 400 });
  window.postMessage = value => notices.push(value);
  const bundle = esbuild.buildSync({ entryPoints: [path.join(__dirname, '../browser/editor.js')], bundle: true, format: 'iife', write: false }).outputFiles[0].text;
  window.eval(bundle);
  const parent = data => window.dispatchEvent(new window.MessageEvent('message', { source: window.parent, data: { type: 'canvas-emacs-control', ...data } }));
  const response = data => socket.dispatchEvent(new window.MessageEvent('message', { data: JSON.stringify(data) }));
  const binding = (id = 'one', generation = 1, requestId = id) => parent({ action: 'bind', id, generation, requestId });
  const bound = (id = 'one', generation = 1, requestId = id) => response({ op: 'bound', sessionId: id, generation, requestId });
  const render = (id = 'one', generation = 1, text = id) => response({ op: 'render', sessionId: id, generation, point: 1,
    nativeWindows: 0, runs: [{ start: 1, end: text.length + 1, text }], palette: { default: { family: 'Arial', size: 130 } } });
  const paint = () => { for (const [id, callback] of [...frames]) { frames.delete(id); callback(); } };
  const key = value => window.document.querySelector('textarea').dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true }));
  socket.dispatchEvent(new window.Event('open'));
  return { window, requests, notices, socket, parent, response, binding, bound, render, paint, key, observe: () => observe() };
}

test('windowless viewer binds one socket, ignores old state, and reports every same-size binding', t => {
  const f = fixture(t);
  assert.equal(new URL(f.socket.url).searchParams.has('id'), false);
  assert.equal(f.notices[0].type, 'canvas-emacs-viewer-ready');
  f.binding(); f.bound(); f.render(); f.paint();
  assert.equal(f.window.document.getElementById('document').textContent.includes('one'), true);
  assert.equal(f.notices.at(-1).id, 'one');
  assert.equal(f.notices.at(-1).nativeWindows, 0);
  f.binding('two', 2); f.bound('two', 2); f.render('one', 1, 'stale');
  assert.equal(f.window.document.getElementById('document').textContent, '');
  f.render('two', 2); f.paint();
  assert.equal(f.notices.filter(value => value.type === 'canvas-emacs-ready').length, 2);
  assert.equal(f.notices.at(-1).id, 'two');
  f.response({ op: 'error', sessionId: 'one', generation: 1, error: 'Stale error' });
  assert.notEqual(f.window.document.getElementById('echo').textContent, 'Stale error');
  f.parent({ action: 'park' }); const count = f.requests.length;
  f.observe(); f.key('x'); f.render('two', 2, 'parked update'); f.paint();
  assert.equal(f.requests.length, count, 'Parked viewer emitted input or resize');
});

test('a delayed bind acknowledgement cannot enable input after quiesce', t => {
  const f = fixture(t);
  f.binding(); f.render();
  f.parent({ action: 'quiesce', id: 'one', generation: 1, requestId: 'stop' });
  f.bound(); f.paint();
  const count = f.requests.length; f.key('x');
  assert.equal(f.requests.length, count);
  assert.equal(f.notices.some(value => value.type === 'canvas-emacs-ready'), false);
  f.binding('two', 2); f.bound('two', 2); f.render('two', 2); f.paint(); f.key('y');
  assert.equal(f.requests.at(-1).key, 'y');
  assert.equal(f.requests.at(-1).sessionId, 'two');
  assert.equal(f.requests.at(-1).generation, 2);
});

test('suspended composition commits to the old binding before the ordered quiesce barrier', t => {
  const f = fixture(t); f.binding(); f.bound(); f.render(); f.paint();
  const input = f.window.document.querySelector('textarea');
  input.dispatchEvent(new f.window.CompositionEvent('compositionstart'));
  input.value = '日本';
  f.parent({ action: 'suspend' });
  f.parent({ action: 'quiesce', id: 'one', generation: 1, requestId: 'stop' });
  assert.deepEqual(f.requests.slice(-2).map(value => value.op), ['text', 'quiesce']);
  assert.equal(f.requests.at(-2).text, '日本');
  assert.equal(f.requests.at(-2).sessionId, 'one');
  const count = f.requests.length;
  input.dispatchEvent(new f.window.CompositionEvent('compositionend', { data: '日本' }));
  f.key('late');
  assert.equal(f.requests.length, count);
  assert.equal(input.value, '');
});

test('system paste shortcuts preserve the browser clipboard event and insert once into the current session', t => {
  const f = fixture(t); f.binding(); f.bound(); f.render(); f.paint();
  const input = f.window.document.querySelector('textarea');
  for (const shortcut of [{ key: 'v', metaKey: true }, { key: 'v', ctrlKey: true }, { key: 'Insert', shiftKey: true }]) {
    const count = f.requests.length;
    const key = new f.window.KeyboardEvent('keydown', { ...shortcut, bubbles: true, cancelable: true });
    input.dispatchEvent(key);
    assert.equal(key.defaultPrevented, false, 'System paste was swallowed as an Emacs key');
    assert.equal(f.requests.length, count);
    assert.equal(f.window.document.activeElement, input);
  }
  const paste = text => {
    const event = new f.window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: format => format === 'text/plain' ? text : '' } });
    input.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  };
  const count = f.requests.length;
  paste('Clipboard 日本\nsecond line');
  assert.equal(f.requests.length, count + 1);
  assert.deepEqual(f.requests.at(-1), { op: 'text', text: 'Clipboard 日本\nsecond line', sessionId: 'one', generation: 1 });
  const yank = new f.window.KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true });
  input.dispatchEvent(yank);
  assert.equal(yank.defaultPrevented, true);
  assert.equal(f.requests.at(-1).key, 'C-y');
  Object.defineProperty(f.window.navigator, 'platform', { value: 'MacIntel' });
  const scroll = new f.window.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true });
  input.dispatchEvent(scroll);
  assert.equal(scroll.defaultPrevented, true);
  assert.equal(f.requests.at(-1).key, 'C-v', 'macOS Control-V should keep its Emacs binding');
  f.parent({ action: 'quiesce', id: 'one', generation: 1, requestId: 'stop' });
  const stopped = f.requests.length; paste('late clipboard');
  assert.equal(f.requests.length, stopped, 'Paste escaped the session barrier');
});

test('Control-G requests closing the current editor, commits composition through quiesce, and ignores idle input', t => {
  const f = fixture(t); f.binding(); f.bound(); f.render(); f.paint();
  const input = f.window.document.querySelector('textarea');
  input.dispatchEvent(new f.window.CompositionEvent('compositionstart'));
  input.value = '最後';
  const count = f.requests.length;
  const close = () => input.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
  assert.equal(close(), false);
  assert.equal(f.requests.length, count, 'C-g was sent into Emacs rather than closing');
  assert.equal(f.notices.at(-1).type, 'canvas-emacs-close');
  assert.equal(f.notices.at(-1).id, 'one');
  assert.equal(f.notices.at(-1).generation, 1);
  f.parent({ action: 'quiesce', id: 'one', generation: 1, requestId: 'stop' });
  assert.deepEqual(f.requests.slice(-2).map(request => request.op), ['text', 'quiesce']);
  assert.equal(f.requests.at(-2).text, '最後');
  f.parent({ action: 'park' });
  const notices = f.notices.length; close();
  assert.equal(f.notices.length, notices);
});

test('clipboard images import once, preserve typing order, and finish before quiesce', async t => {
  const f = fixture(t); f.binding(); f.bound(); f.render(); f.paint();
  const input = f.window.document.querySelector('textarea');
  const file = new f.window.File([new Uint8Array([137,80,78,71])], 'clipboard.png', {type:'image/png'});
  const paste = new f.window.Event('paste', {bubbles:true,cancelable:true});
  Object.defineProperty(paste,'clipboardData',{value:{items:[{kind:'file',type:file.type,getAsFile:()=>file}],files:[file],getData:()=> 'ignored image fallback'}});
  input.dispatchEvent(paste);
  assert.equal(paste.defaultPrevented,true);
  f.key('x');
  f.parent({action:'suspend'});
  f.parent({action:'quiesce',id:'one',generation:1,requestId:'stop'});
  for(let n=0;n<100&&!f.notices.some(m=>m.type==='canvas-emacs-paste-image');n++)await new Promise(r=>setTimeout(r,5));
  const imports=f.notices.filter(m=>m.type==='canvas-emacs-paste-image');
  assert.equal(imports.length,1,'Both clipboard items and files were imported');
  const request=imports[0];
  assert.equal(request.bytes.byteLength,4);
  assert.equal(f.requests.some(m=>m.op==='quiesce'),false,'Close overtook asynchronous image import');
  f.window.dispatchEvent(new f.window.MessageEvent('message',{source:f.window.parent,data:{
    type:'canvas-emacs-paste-image-result',requestId:request.requestId,id:'one',generation:1,text:'![](../Attachments/pasted.png)'}}));
  for(let n=0;n<100&&!f.requests.some(m=>m.op==='quiesce');n++)await new Promise(r=>setTimeout(r,5));
  assert.deepEqual(f.requests.slice(-3).map(m=>m.op),['text','key','quiesce']);
  assert.equal(f.requests.at(-3).text,'![](../Attachments/pasted.png)');
  assert.equal(f.requests.at(-3).sessionId,'one');
  assert.equal(f.requests.at(-2).key,'x');
});

test('image paste errors surface without inserting text, and parked viewers ignore images', async t => {
  const f=fixture(t);f.binding();f.bound();f.render();f.paint();
  const input=f.window.document.querySelector('textarea');
  const paste=()=>{
    const event=new f.window.Event('paste',{bubbles:true,cancelable:true});
    Object.defineProperty(event,'clipboardData',{value:{files:[new f.window.File(['image'],'clipboard.png',{type:'image/png'})],getData:()=>''}});
    input.dispatchEvent(event);
  };
  paste();
  for(let n=0;n<100&&!f.notices.some(m=>m.type==='canvas-emacs-paste-image');n++)await new Promise(r=>setTimeout(r,5));
  const request=f.notices.find(m=>m.type==='canvas-emacs-paste-image');
  f.window.dispatchEvent(new f.window.MessageEvent('message',{source:f.window.parent,data:{
    type:'canvas-emacs-paste-image-result',requestId:request.requestId,id:'one',generation:1,error:'Attachment folder is read-only'}}));
  await new Promise(r=>setTimeout(r,5));
  assert.equal(f.window.document.getElementById('echo').textContent,'Attachment folder is read-only');
  assert.equal(f.requests.some(m=>m.op==='text'),false);
  f.parent({action:'park'});const count=f.notices.length;paste();
  await new Promise(r=>setTimeout(r,5));assert.equal(f.notices.length,count);
});

test('a delayed image import cannot insert its embed into a different node', async t=>{
  const f=fixture(t);f.binding();f.bound();f.render();f.paint();
  const event=new f.window.Event('paste',{bubbles:true,cancelable:true});
  Object.defineProperty(event,'clipboardData',{value:{files:[new f.window.File(['image'],'image.png',{type:'image/png'})]}});
  f.window.document.querySelector('textarea').dispatchEvent(event);
  for(let n=0;n<100&&!f.notices.some(m=>m.type==='canvas-emacs-paste-image');n++)await new Promise(r=>setTimeout(r,5));
  const request=f.notices.find(m=>m.type==='canvas-emacs-paste-image');
  f.binding('two',2);f.bound('two',2);f.render('two',2);f.paint();
  f.window.dispatchEvent(new f.window.MessageEvent('message',{source:f.window.parent,data:{
    type:'canvas-emacs-paste-image-result',requestId:request.requestId,id:'one',generation:1,text:'![](old.png)'}}));
  await new Promise(r=>setTimeout(r,5));
  assert.equal(f.requests.some(m=>m.op==='text'),false);
});

test('Cmd-C and the Copy menu request Emacs source text and only current clipboard replies reach the app', t=>{
  const f=fixture(t);f.binding();f.bound();f.render();f.paint();
  const shortcut=new f.window.KeyboardEvent('keydown',{key:'c',metaKey:true,bubbles:true,cancelable:true});
  f.window.document.querySelector('textarea').dispatchEvent(shortcut);
  assert.equal(shortcut.defaultPrevented,true);
  assert.equal(f.requests.at(-1).op,'copy');
  assert.equal(f.requests.at(-1).sessionId,'one');
  const text=f.window.document.querySelector('#document [data-source-end]').firstChild;
  const range=f.window.document.createRange();range.setStart(text,0);range.setEnd(text,2);
  const selection=f.window.getSelection();selection.removeAllRanges();selection.addRange(range);
  const copy=new f.window.Event('copy',{bubbles:true,cancelable:true});text.parentElement.dispatchEvent(copy);
  assert.equal(copy.defaultPrevented,true);
  assert.deepEqual(f.requests.at(-1),{op:'copy',point:3,mark:1,sessionId:'one',generation:1});
  f.response({op:'clipboard',sessionId:'one',generation:1,text:'**source** 日本'});
  assert.equal(f.notices.at(-1).type,'canvas-emacs-copy');
  assert.equal(f.notices.at(-1).text,'**source** 日本');
  f.binding('two',2);f.bound('two',2);f.render('two',2);
  const count=f.notices.length;
  f.response({op:'clipboard',sessionId:'one',generation:1,text:'stale'});
  assert.equal(f.notices.length,count);
  f.parent({action:'park'});f.response({op:'clipboard',sessionId:'two',generation:2,text:'idle'});
  assert.equal(f.notices.length,count);
});
