const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SessionStore, createServer } = require('../bridge.cjs');
const { nextCanvasEmacsText } = require('../plugin/canvas-emacs-sync');

test('saved edits merge only when the vault has not diverged', () => {
  assert.deepEqual(nextCanvasEmacsText('old', 'old', 'new'), { changed: true, text: 'new' });
  assert.deepEqual(nextCanvasEmacsText('external', 'old', 'old'), { changed: false, text: 'external' });
  assert.deepEqual(nextCanvasEmacsText('new', 'old', 'new'), { changed: false, text: 'new' });
  assert.throws(() => nextCanvasEmacsText('external', 'old', 'new'), /changed outside Emacs/);
});

test('one editor session, saved snapshots, finish and expired IDs', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-emacs-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let openCount = 0;
  const store = new SessionStore(directory, async () => { openCount++; }, async () => {
    await fs.writeFile(path.join(directory, 'node.md'), '# Finished\n');
    await fs.writeFile(path.join(directory, 'result'), 'done');
  });
  const { id } = await store.create('# Original\n');
  assert.equal(openCount, 1);
  await assert.rejects(store.create('second'), /already open/);
  assert.deepEqual(await store.snapshot(id), { text: '# Original\n', result: '' });
  await store.finish(id);
  assert.deepEqual(await store.snapshot(id), { text: '# Finished\n', result: 'done' });
  store.release(id);
  await assert.rejects(store.snapshot(id), /expired/);
  const next = await store.create('different node');
  assert.notEqual(next.id, id);
  assert.deepEqual(await store.snapshot(next.id), { text: 'different node', result: '' });
});

test('failed editor startup releases the lock for retry', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-emacs-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let fail = true;
  const store = new SessionStore(directory, async () => { if (fail) throw new Error('no display'); });
  await assert.rejects(store.create('text'), /no display/);
  fail = false;
  assert.ok((await store.create('retry')).id);
});

test('HTTP bridge rejects missing tokens and foreign origins, and persists Markdown', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-emacs-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new SessionStore(directory, async () => {});
  const server = createServer(store, 'test-token', path.join(__dirname, '../browser/public'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/api/session`)).status, 403);
  assert.equal((await fetch(`${base}/api/session`, { headers: { ...headers, Origin: 'https://evil.invalid' } })).status, 403);
  const text = '# Heading\n\nUnicode: café 日本語\n';
  const created = await fetch(`${base}/api/session`, { method: 'POST', headers, body: JSON.stringify({ text }) });
  assert.equal(created.status, 200);
  const { id } = await created.json();
  const snapshot = await fetch(`${base}/api/session?id=${id}`, { headers });
  assert.deepEqual(await snapshot.json(), { text, result: '' });
  assert.equal((await fetch(`${base}/api/session`, { method: 'POST', headers, body: JSON.stringify({ text }) })).status, 409);
  assert.equal((await fetch(`${base}/api/session`, { method: 'POST', headers, body: '{' })).status, 400);
  assert.equal((await fetch(`${base}/unknown`)).status, 404);
  const html = await fetch(`${base}/editor.html`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-security-policy'), /script-src 'self'/);
});
