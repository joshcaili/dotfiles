const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { focusedEntryFile, openEntryInEmacs, addOpenInEmacsButton } = require('../src/plugin/open-entry-in-emacs.js');

function fixture() {
  const files = new Map(['House/folder', 'House/renamed', 'icons/avatar.png'].map(path => [path, { path }]));
  const entry = { id: 'entry', properties: { node_file: 'House/folder' } };
  const node = { id: 'node', type: 'file', file: 'icons/avatar.png' };
  const vault = { adapter: { getBasePath: () => '/vault' }, getAbstractFileByPath: path => files.get(path) || null };
  const view = { app: { vault }, plugin: { db: { data: { entries: [entry] } } } };
  return { files, entry, node, vault, view };
}

test('canonical folder wins over avatar; absent canonical path falls back to file node', () => {
  const f = fixture();
  assert.equal(focusedEntryFile(f.view, 'entry', f.node).path, 'House/folder');
  f.entry.properties.node_file = 'House/missing';
  assert.equal(focusedEntryFile(f.view, 'entry', f.node), null);
  delete f.entry.properties.node_file;
  assert.equal(focusedEntryFile(f.view, 'entry', f.node).path, 'icons/avatar.png');
  assert.equal(focusedEntryFile(f.view, 'entry', { type: 'text' }), null);
  f.files.clear();
  assert.equal(focusedEntryFile(f.view, 'entry', f.node), null);
});

test('launcher passes difficult filenames as a single Lisp string without a shell', async () => {
  const f = fixture();
  const name = 'House/a space "quote" \\ backslash $(`command`) 日本語\nline';
  await openEntryInEmacs(f.vault, { path: name }, (client, args, options, callback) => {
    assert.equal(client, '/opt/homebrew/bin/emacsclient');
    assert.equal(args[1], '--eval');
    assert.ok(args[2].includes(JSON.stringify('/vault/' + name)));
    assert.equal(options.shell, undefined);
    assert.equal(options.timeout, 15000);
    callback(null, 't', '');
  });
  await assert.rejects(openEntryInEmacs(f.vault, null), /no longer/);
  await assert.rejects(openEntryInEmacs(f.vault, { path: '../outside' }), /outside/);
  await assert.rejects(openEntryInEmacs({ adapter: {} }, { path: 'file' }), /local vault/);
});

for (const [error, stderr, message] of [
  [{ code: 'ENOENT' }, '', /not found/],
  [{ killed: true }, '', /15 seconds/],
  [{ code: 1 }, '*ERROR*: Invalid target', /Invalid target/]
]) test(`launcher reports ${message}`, async () => {
  await assert.rejects(openEntryInEmacs(fixture().vault, { path: 'file' },
    (_client, _args, _options, callback) => callback(error, '', stderr)), message);
});

test('closed Emacs launches once, waits for server, then opens the entry once', async () => {
  const calls = []; let connected = false, probes = 0;
  const run = (command, args, options, callback) => {
    calls.push({ command, args });
    if (command === '/usr/bin/open') {
      assert.deepEqual(args, ['-a', '/Applications/Emacs.app']);
      assert.equal(options.shell, undefined);
      callback(null, '', '');
    } else if (!connected) {
      if (args[2] === 't' && ++probes === 3) { connected = true; callback(null, 't', ''); }
      else callback({ code: 1 }, '', "emacsclient: can't find socket; have you started the server?");
    } else callback(null, 't', '');
  };
  await openEntryInEmacs(fixture().vault, { path: 'House/folder' }, run, { wait: async () => {} });
  assert.equal(calls.filter(c => c.command === '/usr/bin/open').length, 1);
  assert.equal(probes, 3);
  assert.equal(calls.filter(c => c.args[2]?.includes('minifiles-buffer-visit-tab')).length, 2,
    'one failed connection attempt followed by one successful tab request');
  assert.match(calls.at(-1).args[2], /minifiles-buffer-visit-tab/);
});

test('startup failures are reported and a subsequent click can retry startup', async () => {
  let launches = 0, clock = 0;
  const run = (command, _args, _options, callback) => {
    if (command === '/usr/bin/open') { launches++; callback(null, '', ''); }
    else callback({ code: 1 }, '', "can't connect to socket: Connection refused");
  };
  const options = { now: () => clock, wait: async ms => { clock += ms; }, startupTimeoutMs: 1000 };
  for (let i = 0; i < 2; i++) {
    await assert.rejects(openEntryInEmacs(fixture().vault, { path: 'file' }, run, options), /server was not ready/);
  }
  assert.equal(launches, 2);
});

test('failure to launch Emacs produces an actionable error', async () => {
  await assert.rejects(openEntryInEmacs(fixture().vault, { path: 'file' },
    (command, _args, _options, callback) => command === '/usr/bin/open'
      ? callback({ code: 1 }, '', 'Application not found')
      : callback({ code: 1 }, '', "can't find socket")), /Could not launch Emacs: Application not found/);
});

test('Emacs Lisp errors mentioning server do not trigger a launch or repeat the request', async () => {
  let calls = 0;
  await assert.rejects(openEntryInEmacs(fixture().vault, { path: 'file' },
    (_command, _args, _options, callback) => {
      calls++; callback({ code: 1 }, '', '*ERROR*: server command failed');
    }), /server command failed/);
  assert.equal(calls, 1);
});

test('concurrent requests share startup but each opens its own entry', async () => {
  let launches = 0, ready = false; const opened = [];
  const run = (command, args, _options, callback) => {
    if (command === '/usr/bin/open') {
      launches++; setImmediate(() => { ready = true; callback(null, '', ''); });
    } else if (!ready) callback({ code: 1 }, '', "can't find socket");
    else { if (args[2] !== 't') opened.push(args[2]); callback(null, 't', ''); }
  };
  await Promise.all(['first', 'second'].map(path => openEntryInEmacs(fixture().vault, { path }, run)));
  assert.equal(launches, 1);
  assert.equal(opened.length, 2);
});

test('button resolves renamed entries at click time, prevents overlap and recovers after errors', async () => {
  const f = fixture(), dom = new JSDOM('<div></div>');
  const root = dom.window.document.querySelector('div');
  root.createEl = (tag, opts) => {
    const el = dom.window.document.createElement(tag); el.textContent = opts.text;
    for (const [key, value] of Object.entries(opts.attr)) el.setAttribute(key, value);
    root.appendChild(el); return el;
  };
  const opened = [], errors = []; let reject;
  const button = addOpenInEmacsButton(root, f.view, 'entry', f.node, {}, message => errors.push(message),
    async (_vault, file) => { opened.push(file?.path); await new Promise((_resolve, fail) => { reject = fail; }); });
  assert.equal(button.disabled, false);
  f.view.plugin.db.data.entries = [{ id: 'entry', properties: { node_file: 'House/renamed' } }];
  button.click(); button.click();
  assert.deepEqual(opened, ['House/renamed']);
  assert.equal(button.disabled, true);
  reject(new Error('Emacs unavailable'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['Emacs unavailable']);
  assert.equal(button.disabled, false);
  assert.match(button.title, /House\/renamed/);
  f.files.delete('House/renamed');
  button.click(); reject(new Error('Missing target'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened[1], undefined);
  assert.equal(button.disabled, true);
  assert.match(button.title, /no existing/);
  dom.window.close();
});

test('entries with graph-only paths render a disabled button', () => {
  const f = fixture(); f.entry.properties = {}; f.node.type = 'text';
  let button;
  addOpenInEmacsButton({ createEl() { return button = { addEventListener() {} }; } }, f.view, 'entry', f.node, {}, () => {});
  assert.equal(button.disabled, true);
  assert.match(button.title, /no existing/);
});
