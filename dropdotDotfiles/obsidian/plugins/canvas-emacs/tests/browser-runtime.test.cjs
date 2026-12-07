const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');
const { createServer } = require('../bridge.cjs');
const { BrowserRuntime, browserStore, attachBrowserWebSockets, validateBrowserInput } = require('../browser/bridge.cjs');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-browser-runtime-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls = []; let text = '', textGate, deferred = false, renderError, current, runtime;
  const render = () => runtime.receiveRender({ op: 'render', sessionId: current.sessionId, generation: current.generation,
    point: 1, runs: [{ start: 1, end: text.length + 1, text }], nativeWindows: 0 });
  const emacs = { send: async message => {
    calls.push(message);
    if ((message.op === 'prepare' || message.op === 'typography') && deferred) return { deferred: true };
    if (message.op === 'prepare') return { prepared: true, pid: 123 };
    if (message.op === 'open') {
      current = message; text = await fs.readFile(path.join(directory, 'node.md'), 'utf8');
      setImmediate(() => renderError ? runtime.receiveRender({ op: 'error', sessionId: message.sessionId,
        generation: message.generation, error: renderError }) : render());
      return { pid: 123, timings: { bufferMs: 1 } };
    }
    if (message.op === 'text') {
      if (textGate) await textGate;
      text += message.text; await fs.writeFile(path.join(directory, 'draft.md'), text); render();
    }
    if (message.op === 'finish') {
      await fs.writeFile(path.join(directory, 'node.md'), text); await fs.writeFile(path.join(directory, 'result'), 'done');
    }
    if (message.op === 'detach') await fs.writeFile(path.join(directory, 'draft.md'), text);
    return true;
  } };
  runtime = new BrowserRuntime({ directory, emacs, pid: 456, renderTimeout: 1000 });
  const store = browserStore(runtime);
  t.after(() => runtime.queue.run(() => runtime.destroyDisplay()));
  const viewer = { readyState: 1, bufferedAmount: 0, packets: [], send(value) { this.packets.push(JSON.parse(value)); }, close() { this.readyState = 3; } };
  const binding = { sessionId: null, generation: null };
  runtime.viewers.set(viewer, binding);
  return { runtime, store, directory, calls, viewer, binding, gate: value => { textGate = value; },
    defer: value => { deferred = value; }, renderError: value => { renderError = value; } };
}

test('clipboard writes are bound to the current session and are not replayed as display snapshots',async t=>{
  const f=await fixture(t),first=await f.store.create('copy source');
  f.runtime.bind(f.viewer,first.id,first.generation);
  const latest=f.runtime.latest;
  const message={op:'clipboard',sessionId:first.id,generation:first.generation,text:'copied 日本'};
  f.runtime.receiveRender(message);
  assert.equal(f.viewer.packets.at(-1).text,message.text);
  assert.equal(f.runtime.latest,latest);
  await f.store.release(first.id);
  const count=f.viewer.packets.length;
  f.runtime.receiveRender(message);
  const second=await f.store.create('different');f.runtime.bind(f.viewer,second.id,second.generation);
  f.runtime.receiveRender(message);
  assert.equal(f.viewer.packets.length,count);
  assert.equal(validateBrowserInput({op:'copy'}).op,'copy');
  assert.throws(()=>validateBrowserInput({op:'copy',point:1}),/Invalid/);
});

test('tagged rendering failures reject fresh-display waits immediately and permit a later open', async t => {
  const f = await fixture(t);
  f.renderError('Markdown display overlay failed');
  await assert.rejects(f.store.create('failed'), /Markdown display overlay failed/);
  assert.equal(f.store.id, null); assert.equal(f.runtime.activeSession, null);
  assert.equal(f.runtime.paused, true); assert.equal(f.runtime.waiters.size, 0);
  assert.ok(f.calls.some(call => call.op === 'detach'));
  f.renderError(null);
  const opened = await f.store.create('recovered'); f.runtime.bind(f.viewer, opened.id, opened.generation);
  const waiting = f.runtime.waitForRender(opened.generation);
  const rejected = assert.rejects(waiting, /Current rendering failure/);
  f.runtime.receiveRender({ op: 'error', sessionId: 'obsolete', generation: opened.generation - 1, error: 'Stale failure' });
  assert.equal(f.runtime.waiters.size, 1); assert.equal(f.viewer.packets.length, 0);
  f.runtime.receiveRender({ op: 'error', sessionId: opened.id, generation: opened.generation, error: 'Current rendering failure' });
  await rejected;
  assert.equal(f.viewer.packets.at(-1).error, 'Current rendering failure');
  assert.equal(f.runtime.waiters.size, 0);
});

test('windowless prewarm claims no node or files and repeated opens retain the private display and viewer', async t => {
  const f = await fixture(t);
  const prepared = await f.runtime.queue.run(() => f.runtime.prepare());
  assert.equal(prepared.pid, 123); assert.equal(prepared.nativeWindows, 0);
  assert.equal(f.store.id, null); assert.equal(f.runtime.paused, true);
  assert.deepEqual(await fs.readdir(f.directory), []);
  const first = await f.store.create('first');
  assert.equal(first.displayReused, true); f.runtime.bind(f.viewer, first.id, first.generation);
  await f.runtime.input({ op: 'text', text: ' saved', sessionId: first.id, generation: first.generation }, f.binding);
  await f.store.finish(first.id); const released = await f.store.release(first.id);
  assert.equal(await fs.readFile(path.join(released.recovery, 'draft.md'), 'utf8'), 'first saved');
  assert.equal(f.viewer.readyState, 1); assert.equal(f.runtime.paused, true);
  const second = await f.store.create('second');
  assert.equal(second.pid, first.pid); assert.ok(second.generation > first.generation);
  assert.equal(await fs.readFile(path.join(released.recovery, 'draft.md'), 'utf8'), 'first saved');
  assert.equal(f.calls.filter(call => call.op === 'prepare').length, 1);
  assert.equal(f.calls.filter(call => call.op === 'close').length, 0);
});

test('windowless finish freezes admission and drains accepted input before saving', async t => {
  const f = await fixture(t), first = await f.store.create('first');
  f.runtime.bind(f.viewer, first.id, first.generation);
  let unblock; f.gate(new Promise(resolve => { unblock = resolve; })); t.after(() => unblock());
  const accepted = f.runtime.input({ op: 'text', text: ' final', sessionId: first.id, generation: first.generation }, f.binding);
  const finishing = f.store.finish(first.id);
  await assert.rejects(f.runtime.input({ op: 'text', text: ' late', sessionId: first.id, generation: first.generation }, f.binding), /paused/);
  unblock(); await accepted; await finishing;
  assert.equal((await f.store.snapshot(first.id)).text, 'first final');
  const ops = f.calls.map(value => value.op);
  assert.ok(ops.lastIndexOf('text') < ops.lastIndexOf('drain'));
  assert.ok(ops.lastIndexOf('drain') < ops.lastIndexOf('finish'));
  await f.store.release(first.id); const second = await f.store.create('second');
  f.runtime.bind(f.viewer, second.id, second.generation);
  await assert.rejects(f.runtime.input({ op: 'text', text: ' wrong', sessionId: first.id, generation: first.generation }, f.binding), /expired/);
  assert.equal((await f.store.snapshot(second.id)).text, 'second');
});

test('idle, untagged, and delayed previous-session redraws cannot overwrite the destination', async t => {
  const f = await fixture(t), first = await f.store.create('same');
  f.runtime.bind(f.viewer, first.id, first.generation); f.runtime.sendFrame(f.viewer, f.binding);
  await f.store.release(first.id);
  const parkedCount = f.viewer.packets.length;
  f.runtime.receiveRender({ op: 'render', sessionId: first.id, generation: first.generation, runs: [{ text: 'idle' }] });
  assert.equal(f.viewer.packets.length, parkedCount);
  const second = await f.store.create('same');
  f.runtime.bind(f.viewer, second.id, second.generation); f.runtime.sendFrame(f.viewer, f.binding);
  const count = f.viewer.packets.length;
  f.runtime.receiveRender({ op: 'render', sessionId: first.id, generation: first.generation, runs: [{ text: 'old' }] });
  f.runtime.receiveRender({ op: 'render', runs: [{ text: 'untagged' }] });
  assert.equal(f.viewer.packets.length, count);
  assert.equal(f.viewer.packets.at(-1).sessionId, second.id);
  assert.equal(f.viewer.packets.at(-1).generation, second.generation);
  assert.equal(f.viewer.packets.at(-1).runs[0].text, 'same');
});

test('prewarm and typography can defer safely during prompts, and repeated metrics skip work', async t => {
  const f = await fixture(t), typography = { bodyPx: 14, headingPx: [28, 24, 20, 18, 16, 14] };
  await f.runtime.setTypography(typography); f.defer(true);
  assert.equal((await f.runtime.prepare()).deferred, true); assert.equal(f.runtime.prepared, false);
  f.defer(false); await f.runtime.prepare();
  assert.deepEqual(f.calls.find(call => call.op === 'prepare').typography, typography);
  const next = { bodyPx: 16, headingPx: [30, 26, 22, 20, 18, 16] };
  f.defer(true); assert.deepEqual(await f.runtime.setTypography(next), { deferred: true });
  assert.deepEqual(f.runtime.typography, typography);
  f.defer(false); await f.runtime.setTypography(next);
  const count = f.calls.length; assert.deepEqual(await f.runtime.setTypography(next), { updated: false });
  assert.equal(f.calls.length, count);
  const session = await f.store.create('text'); f.runtime.bind(f.viewer, session.id, session.generation);
  const input = { op: 'resize', width: 640, height: 400, tableColumns: 60, sessionId: session.id, generation: session.generation };
  await f.runtime.input(input, f.binding);
  assert.equal(f.calls.filter(call => call.op === 'resize').length, 0);
  await f.runtime.input(input, f.binding);
  assert.equal(f.calls.filter(call => call.op === 'resize').length, 0);
  await f.runtime.input({ ...input, tableColumns: 70 }, f.binding);
  assert.equal(f.calls.filter(call => call.op === 'resize').length, 1);
});

test('invalid resources are rejected before replacing the shared buffer files', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.directory, 'node.md'), 'preserved');
  await assert.rejects(f.store.create('replacement', { resources: { bad: '../relative.png' } }), /resource map/);
  assert.equal(await fs.readFile(path.join(f.directory, 'node.md'), 'utf8'), 'preserved');
  await assert.rejects(f.store.create('replacement', { width: 0, height: 400 }), /Invalid/);
  assert.equal(await fs.readFile(path.join(f.directory, 'node.md'), 'utf8'), 'preserved');
  assert.throws(() => validateBrowserInput(null), /Invalid/);
  assert.throws(() => validateBrowserInput({ op: 'resize', width: 640, height: 400, tableColumns: 2 }), /table width/);
});

function nextMessage(ws, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', listener); reject(new Error('WebSocket reply timed out')); }, 1000);
    const listener = (data, binary) => {
      if (binary) return;
      const value = JSON.parse(data.toString());
      if (!predicate(value)) return;
      clearTimeout(timer); ws.off('message', listener); resolve(value);
    };
    ws.on('message', listener);
  });
}

test('authenticated persistent WebSocket survives quiesce and rebinding', async t => {
  const f = await fixture(t);
  const server = createServer(f.store, 'token', path.join(__dirname, '../browser/public'), { prewarm: () => f.runtime.queue.run(() => f.runtime.prepare()) });
  attachBrowserWebSockets(server, f.runtime, f.store, 'token');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, url = `ws://127.0.0.1:${server.address().port}/editor?token=token`;
  const ws = new WebSocket(url, { origin: base });
  t.after(async () => { ws.terminate(); for (const socket of f.runtime.viewers.keys()) socket.terminate?.(); await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  for (const [candidate, origin] of [[url, 'https://untrusted.example'], [url.replace('token=token', 'token=wrong'), base], [url + '&id=obsolete', base], [url.replace('/editor?', '/native?'), base]]) {
    const rejected = new WebSocket(candidate, { origin });
    await assert.rejects(new Promise((resolve, reject) => { rejected.once('open', resolve); rejected.once('error', reject); }), /hang up|reset|closed/i);
    rejected.terminate();
  }
  const prepared = await fetch(`${base}/api/prewarm`, { method: 'POST', headers: { Authorization: 'Bearer token' } });
  assert.equal((await prepared.json()).prepared, true);
  const first = await f.store.create('first');
  let ack = nextMessage(ws, value => value.op === 'bound'), render = nextMessage(ws, value => value.op === 'render');
  ws.send(JSON.stringify({ op: 'bind', sessionId: first.id, generation: first.generation, requestId: 'one' }));
  assert.equal((await ack).requestId, 'one'); assert.equal((await render).generation, first.generation);
  ws.send(JSON.stringify({ op: 'text', text: ' queued', sessionId: first.id, generation: first.generation }));
  ack = nextMessage(ws, value => value.op === 'quiesced');
  ws.send(JSON.stringify({ op: 'quiesce', sessionId: first.id, generation: first.generation, requestId: 'stop' }));
  assert.equal((await ack).requestId, 'stop');
  await f.store.finish(first.id); assert.equal((await f.store.snapshot(first.id)).text, 'first queued');
  await f.store.release(first.id); assert.equal(ws.readyState, WebSocket.OPEN);
  const second = await f.store.create('second');
  ack = nextMessage(ws, value => value.op === 'bound');
  ws.send(JSON.stringify({ op: 'bind', sessionId: second.id, generation: second.generation, requestId: 'two' }));
  assert.equal((await ack).sessionId, second.id);
  const rejected = nextMessage(ws, value => value.op === 'error');
  ws.send(JSON.stringify({ op: 'text', text: ' stale', sessionId: first.id, generation: first.generation }));
  const stale = await rejected;
  assert.equal(stale.sessionId, first.id); assert.equal(stale.generation, first.generation);
  const missingBinding = nextMessage(ws, value => value.op === 'error');
  ws.send(JSON.stringify({ op: 'text', text: ' unbound' }));
  assert.match((await missingBinding).error, /paused|expired/);
  assert.equal((await f.store.snapshot(second.id)).text, 'second');

});
