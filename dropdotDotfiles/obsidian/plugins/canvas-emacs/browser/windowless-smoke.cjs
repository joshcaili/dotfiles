// Isolated process/OS verification. Does not connect to the user's Emacs server.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { WebSocket } = require('ws');
const run = promisify(execFile), delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let child, socket, token, session, processId, errors = '';
async function until(predicate, message) {
  for (let n = 0; n < 80; n++) { const value = await predicate(); if (value) return value; await delay(100); }
  throw new Error(message);
}
async function privateEmacsPid(bridgePid) {
  const { stdout } = await run('/bin/ps', ['-axo', 'pid=,ppid=,comm=']);
  const rows = stdout.split('\n').map(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    return match && { pid: Number(match[1]), parent: Number(match[2]), command: match[3] };
  }).filter(Boolean);
  const descendants = new Set([bridgePid]);
  for (let n = 0; n < rows.length; n++) for (const row of rows) if (descendants.has(row.parent)) descendants.add(row.pid);
  const emacs = rows.filter(row => descendants.has(row.pid) && /\bemacs(?:-\d[\w.]*)?$/i.test(row.command));
  assert.equal(emacs.length, 1, 'Expected exactly one isolated terminal Emacs process');
  return emacs[0].pid;
}
async function nativeWindowCount(pid) {
  const script = path.join(__dirname, '../tests/browser-windows.swift');
  const { stdout } = await run('/usr/bin/swift', [script, String(pid)], { timeout: 60000 });
  const count = Number(stdout.trim());
  assert.ok(Number.isSafeInteger(count) && count >= 0, 'Invalid Quartz enumeration result');
  return count;
}
async function main() {
  assert.equal(process.platform, 'darwin', 'This check verifies native macOS window absence');
  const coldBegan = Date.now();
  child = spawn(process.execPath, [path.join(__dirname, 'bridge.cjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', data => { errors = (errors + data).slice(-3000); });
  const info = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', data => { output += data; if (output.includes('\n')) resolve(JSON.parse(output.split('\n')[0])); });
    child.once('exit', code => reject(new Error(`Windowless bridge exited (${code}): ${errors}`)));
  });
  const bridgeStartupMs = Date.now() - coldBegan;
  token = info.token;
  const origin = `http://127.0.0.1:${info.port}`;
  const api = async (method, suffix, body) => {
    const response = await fetch(`${origin}/api/${suffix}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json(); assert.equal(response.status, 200, value.error); return value;
  };
  const preload = await api('POST', 'prewarm');
  const coldPreloadMs = Date.now() - coldBegan;
  assert.equal(preload.prepared, true); assert.equal(preload.nativeWindows, 0);
  processId = await privateEmacsPid(child.pid);
  assert.equal(preload.pid, processId);
  assert.equal(await nativeWindowCount(processId), 0, 'The isolated Emacs process owns a Quartz window');
  let state, requestId = 0;
  const pending = new Map(), renderWaiters = new Set();
  socket = new WebSocket(`ws://127.0.0.1:${info.port}/editor?token=${token}`, { origin });
  socket.on('message', data => {
    const value = JSON.parse(data.toString());
    if (value.op === 'render') {
      state = value;
      for (const waiter of renderWaiters) {
        if (value.sessionId === waiter.id && value.generation === waiter.generation) {
          clearTimeout(waiter.timer); renderWaiters.delete(waiter); waiter.resolve(value);
        }
      }
    }
    const item = pending.get(value.requestId);
    if (item) { pending.delete(value.requestId); clearTimeout(item.timer); value.error ? item.reject(new Error(value.error)) : item.resolve(value); }
  });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const control = op => new Promise((resolve, reject) => {
    const request = ++requestId;
    const timer = setTimeout(() => { pending.delete(request); reject(new Error(`Viewer ${op} timed out`)); }, 8000);
    pending.set(request, { resolve, reject, timer });
    socket.send(JSON.stringify({ op, requestId: request, sessionId: session.id, generation: session.generation }));
  });
  const input = message => socket.send(JSON.stringify({ ...message, sessionId: session.id, generation: session.generation }));
  const nextRender = () => new Promise((resolve, reject) => {
    const waiter = { id: session.id, generation: session.generation, resolve };
    waiter.timer = setTimeout(() => { renderWaiters.delete(waiter); reject(new Error('Retained display published no fresh generation')); }, 8000);
    renderWaiters.add(waiter);
  });
  session = await api('POST', 'session', { text: '# Windowless verification\n\nA disposable buffer.\n' });
  let fresh = nextRender(); await control('bind'); await fresh;
  assert.equal(state.nativeWindows, 0, 'Emacs owns a graphical frame');
  assert.equal(state.mode, 'markdown-modern-mode');
  // The dedicated runtime blocks graphical frame commands, including attempts
  // made from the actual Emacs minibuffer, without starting Cocoa.
  input({ op: 'key', key: 'M-x' });
  await until(() => state.minibuffer, 'Could not open the Emacs minibuffer');
  input({ op: 'text', text: 'make-frame' });
  input({ op: 'key', key: 'RET' });
  await until(() => /native frames are disabled/.test(state.message), 'Native frame creation was not blocked');
  assert.equal(state.nativeWindows, 0);
  assert.equal(await nativeWindowCount(processId), 0, 'Blocked frame creation still produced a Quartz window');
  // The input event and barrier share one ordered WebSocket. Saving immediately
  // after typing must drain the old node rather than delivering text to the next.
  input({ op: 'key', key: 'i' }); input({ op: 'text', text: 'QUEUED_WINDOWLESS_INPUT ' });
  await control('quiesce');
  await api('POST', `finish?id=${session.id}`);
  assert.ok((await api('GET', `session?id=${session.id}`)).text.includes('QUEUED_WINDOWLESS_INPUT'));
  const released = await api('DELETE', `session?id=${session.id}`);
  assert.ok((await fs.readFile(path.join(released.recovery, 'draft.md'), 'utf8')).includes('QUEUED_WINDOWLESS_INPUT'));
  await delay(5500);
  assert.equal(socket.readyState, WebSocket.OPEN, 'Close destroyed the persistent viewer socket');
  const times = [];
  for (let n = 0; n < 20; n++) {
    const began = Date.now();
    // Identical content is deliberate: a new generation still needs a redraw.
    session = await api('POST', 'session', { text: '# Retained display\n\nSame document.\n' });
    assert.equal(session.pid, processId); assert.equal(session.displayReused, true);
    fresh = nextRender(); await control('bind'); await fresh;
    times.push(Date.now() - began);
    await control('quiesce');
    await api('DELETE', `session?id=${session.id}`);
  }
  assert.equal(await nativeWindowCount(processId), 0, 'Reopening created a Quartz window');
  assert.ok((await fs.readFile(path.join(released.recovery, 'draft.md'), 'utf8')).includes('QUEUED_WINDOWLESS_INPUT'), 'Reuse overwrote archived draft');
  const sorted = [...times].sort((a, b) => a - b);
  const measurements = { bridgeStartupMs, prepareMs: preload.timings?.prewarmMs, coldPreloadMs,
    warmMedianMs: sorted[10], warmP95Ms: sorted[18], warmOpenMs: times, nativeWindows: 0,
    retainedProcess: true, retainedWebSocket: true, opens: 20, closeIdleMs: 5500 };
  assert.equal(await nativeWindowCount(processId), 0, 'Session release produced a Quartz window');
  // Closing Obsidian is allowed while an Emacs prompt is active. The private
  // process still exits and its draft is archived, even when drain refuses a
  // normal node transition until the prompt has been answered.
  session = await api('POST', 'session', { text: '# Unload recovery\n' });
  await control('bind');
  input({ op: 'key', key: 'i' }); input({ op: 'text', text: 'UNLOAD_RECOVERY ' });
  await control('quiesce'); await control('bind');
  input({ op: 'key', key: 'M-x' });
  await until(() => state?.sessionId === session.id && state.minibuffer, 'Could not open the unload-test prompt');
  child.kill();
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
  assert.ok((await fs.readFile(path.join(session.recovery, 'draft.md'), 'utf8')).includes('UNLOAD_RECOVERY'), 'Unload lost the active prompt session draft');
  await until(() => { try { process.kill(processId, 0); return false; } catch (error) { return error.code === 'ESRCH'; } }, 'Private Emacs did not stop with its bridge');
  measurements.unloadPromptRecovery = true; measurements.privateProcessStopped = true;
  await fs.writeFile('/private/tmp/canvas-emacs-windowless-benchmark.json', JSON.stringify(measurements, null, 2) + '\n');
  console.log(JSON.stringify(measurements));
  console.log('One private terminal Emacs process and WebSocket survive 20 opens and Close beyond five seconds; Quartz confirms zero native windows. Queued input and archived recovery survive reuse.');
  console.log('Unload during an active minibuffer archives the latest draft and stops the private Emacs process.');
}
const deadline = setTimeout(() => { socket?.terminate(); child?.kill(); console.error('Windowless verification timed out'); process.exit(1); }, 120000);
main().catch(error => { console.error(String(error.message).replaceAll(token || '__no_token__', '[redacted]')); process.exitCode = 1; })
  .finally(async () => {
    clearTimeout(deadline); socket?.terminate();
    if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
    if (processId) {
      await until(() => { try { process.kill(processId, 0); return false; } catch (error) { return error.code === 'ESRCH'; } }, 'Private Emacs did not stop with its bridge');
    }
  });
