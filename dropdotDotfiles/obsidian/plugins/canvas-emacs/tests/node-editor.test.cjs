const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { JSDOM } = require('jsdom');
const { SessionStore, createServer } = require('../bridge.cjs');

async function fixture(t, type = 'text', trigger = 'command') {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'canvas-emacs-ui-test-'));
  const store = new SessionStore(directory, async () => {}, async () => {
    await fsp.writeFile(path.join(directory, 'node.md'), '# Finished');
    await fsp.writeFile(path.join(directory, 'result'), 'done');
  });
  const token = 'a'.repeat(64);
  const server = createServer(store, token, path.join(__dirname, '../browser/public'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const dom = new JSDOM('<div class="canvas-node"><div class="canvas-node-content"></div></div>');
  const nodeEl = dom.window.document.querySelector('.canvas-node');
  // JSDOM does not model state-preserving iframe moves; browser identity is
  // checked in the real Obsidian test, and this fixture models control replies.
  dom.window.Element.prototype.moveBefore = function(node) { this.append(node); };
  const knownFrames = new WeakSet(), controls = [];
  const viewerObserver = new dom.window.MutationObserver(() => {
    for (const frame of dom.window.document.querySelectorAll('iframe')) {
      if (knownFrames.has(frame) || !frame.src.includes('editor.html#')) continue;
      knownFrames.add(frame);
      const origin = new URL(frame.src).origin, instance = `fixture-viewer-${controls.length}`;
      const emit = data => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin, source: sourceWindow, data: { ...data, instance } }));
      const sourceWindow = { postMessage: message => {
        if (message.type !== 'canvas-emacs-control') return;
        controls.push(message);
        if (message.requestId) setImmediate(() => emit({ type: 'canvas-emacs-control-result', requestId: message.requestId }));
      } };
      Object.defineProperty(frame, 'contentWindow', { configurable: true, get: () => sourceWindow });
      setImmediate(() => emit({ type: 'canvas-emacs-viewer-ready' }));
    }
  });
  viewerObserver.observe(dom.window.document.body, { childList: true, subtree: true });
  let data = type === 'text' ? { id: 'n1', type, text: '# Original' } : { id: 'n1', type, file: 'Note.md' };
  let fileText = '# Original', saves = 0;
  const node = { id: 'n1', nodeEl, getData: () => ({ ...data }), setData: value => { data = value; },
    preDetach: () => nodeEl.querySelector('.canvas-node-content')?.remove() };
  let nativeEditing = false, creationOptions;
  const createTextNode = options => {
    creationOptions = options;
    data.text = options.text || '';
    nativeEditing = options.focus !== false;
    return node;
  };
  const canvas = { nodes: new Map([['n1', node]]), selection: new Set([node]), requestSave: () => saves++,
    createTextNode, selectOnly: selected => { canvas.selection = new Set([selected]); } };
  const leaf = { view: { canvas } };
  const commands = new Map(), cleanup = [], notices = [], clipboardWrites = [];
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  let bridgePath;
  child.kill = () => {};
  const plugin = {
    manifest: { dir: '.obsidian/plugins/canvas-emacs', id: 'canvas-emacs' },
    app: {
      workspace: { activeLeaf: leaf, getLeavesOfType: () => [leaf] },
      vault: {
        adapter: { getBasePath: () => directory },
        getAbstractFileByPath: () => ({ path: 'Note.md' }),
        read: async () => fileText,
        process: async (_, transform) => { fileText = transform(fileText); },
      },
    },
    addCommand: command => commands.set(command.id, command.callback),
    registerDomEvent: (target, name, callback, options) => {
      target.addEventListener(name, callback, options);
      cleanup.push(() => target.removeEventListener(name, callback, options));
    },
    register: callback => cleanup.push(callback),
  };
  const filename = path.resolve(__dirname, '../plugin/canvas-emacs.js');
  const sourceRequire = createRequire(filename);
  const exports = {};
  const sandbox = {
    module: { exports }, document: dom.window.document, process, setTimeout, clearTimeout, setInterval, clearInterval,
    require: name => {
      if (name === 'electron') return { clipboard: { writeText: text => clipboardWrites.push(text) } };
      if (name === 'obsidian') return { Notice: class { constructor(message) { notices.push(message); } } };
      if (name === 'child_process') return { spawn: (_command, args) => {
        bridgePath = args[0];
        setImmediate(() => {
          if (trigger === 'create-remount') nodeEl.innerHTML = '<div class="canvas-node-content"></div>';
          child.stdout.emit('data', Buffer.from(JSON.stringify({ port: server.address().port, token, recovery: directory }) + '\n'));
        });
        return child;
      } };
      return sourceRequire(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  sandbox.module.exports.registerCanvasEmacs(plugin);
  t.after(async () => {
    for (const callback of cleanup) callback();
    viewerObserver.disconnect(); dom.window.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await fsp.rm(directory, { recursive: true, force: true });
  });
  const waitFor = async predicate => {
    const end = Date.now() + 4000;
    while (!predicate()) {
      if (Date.now() > end) throw new Error('UI condition timed out: ' + notices.join('; '));
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  };
  let event;
  if (trigger === 'dblclick') {
    event = new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true });
    nodeEl.querySelector('.canvas-node-content').dispatchEvent(event);
  } else if (trigger === 'enter') {
    event = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    nodeEl.dispatchEvent(event);
  } else if (trigger.startsWith('create')) canvas.createTextNode({ pos: { x: 0, y: 0 } });
  else commands.get('canvas-emacs-edit-node')();
  await waitFor(() => nodeEl.querySelector('iframe'));
  return { directory, store, nodeEl, notices, clipboardWrites, controls, waitFor, bridgePath, commands, event, canvas, dom, child,
    close: (element = nodeEl, overrides = {}) => {
      const overlay = element.querySelector('.canvas-emacs-editor'), frame = overlay.querySelector('iframe');
      dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin: new URL(frame.src).origin,
        source: frame.contentWindow, data: { type: 'canvas-emacs-close', id: overlay.dataset.sessionId,
          generation: Number(overlay.dataset.generation), ...overrides } }));
    },
    creation: () => ({ nativeEditing, options: creationOptions }), addNode: (id, text = '# Another') => {
    const element = dom.window.document.createElement('div'); element.className = 'canvas-node'; element.innerHTML = '<div class="canvas-node-content"></div>'; dom.window.document.body.append(element);
    let value = { id, type: 'text', text };
    const added = { id, nodeEl: element, getData: () => ({ ...value }), setData: next => { value = next; } };
    canvas.nodes.set(id, added); return added;
  }, data: () => data, saves: () => saves,
    setText: value => { if (type === 'text') data.text = value; else fileText = value; }, fileText: () => fileText };
}

test('node editor mounts within the node, syncs saved Markdown, and finishes', async t => {
  const f = await fixture(t);
  assert.match(f.nodeEl.querySelector('iframe').src, /127\.0\.0\.1.*editor\.html#/);
  await fsp.writeFile(path.join(f.directory, 'node.md'), '# Saved');
  await f.waitFor(() => f.data().text === '# Saved');
  assert.equal(f.saves(), 1);
  assert.equal(f.nodeEl.querySelector('button'), null, 'Editor toolbar was retained');
  f.close(undefined, { id: 'obsolete-session' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(f.nodeEl.querySelector('iframe'), 'An obsolete viewer closed the active session');
  f.close();
  await f.waitFor(() => !f.nodeEl.querySelector('iframe'));
  assert.equal(f.data().text, '# Finished');
});

test('failed finish restores input binding and permits retry in the same windowless viewer', async t => {
  const f = await fixture(t);
  await f.waitFor(() => f.controls.some(value => value.action === 'bind'));
  const frame = f.nodeEl.querySelector('iframe'), id = f.store.id;
  const finish = f.store.finishEditor;
  f.store.finishEditor = async () => { throw new Error('Temporary flush failure'); };
  f.close();
  await f.waitFor(() => f.controls.filter(value => value.action === 'bind').length === 2);
  assert.equal(f.store.id, id, 'A failed finish released the editing session');
  assert.equal(f.nodeEl.querySelector('iframe'), frame);
  assert.deepEqual(f.controls.filter(value => ['bind', 'quiesce'].includes(value.action)).map(value => value.action), ['bind', 'quiesce', 'bind']);
  assert.equal(f.controls.at(-1).id, id, 'Input was rebound to another session');
  await f.waitFor(() => f.notices.some(message => message.includes('Temporary flush failure')));
  f.store.finishEditor = finish;
  f.close();
  await f.waitFor(() => f.store.id === null);
  assert.equal(f.data().text, '# Finished');
  assert.equal(f.dom.window.document.querySelector('.canvas-emacs-parking iframe'), frame);
});

test('focused creation opens an empty node in Emacs without starting the Obsidian editor', async t => {
  const f = await fixture(t, 'text', 'create');
  assert.equal(f.data().text, '');
  assert.equal(f.creation().nativeEditing, false);
  assert.equal(f.creation().options.focus, false);
  assert.match(f.bridgePath, /browser\/bridge\.cjs$/);
  await fsp.writeFile(path.join(f.directory, 'node.md'), 'First text');
  await f.waitFor(() => f.data().text === 'First text');
});

test('creation attaches to the current node content when Canvas remounts during bridge startup', async t => {
  const f = await fixture(t, 'text', 'create-remount');
  assert.ok(f.nodeEl.querySelector('.canvas-node-content iframe').isConnected);
  await fsp.writeFile(path.join(f.directory, 'node.md'), 'Saved after remount');
  await f.waitFor(() => f.data().text === 'Saved after remount');
});

test('double-clicking empty Canvas space is left to Canvas even with a node selected', async t => {
  const f = await fixture(t);
  const event = new f.dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true });
  f.dom.window.document.body.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false);
});

test('closing waits for the backend to release its session before allowing reopening', async t => {
  const f = await fixture(t);
  const release = f.store.release.bind(f.store);
  let unblock;
  const blocked = new Promise(resolve => { unblock = resolve; });
  let releasing = false;
  f.store.release = async id => { releasing = true; await blocked; release(id); };
  t.after(() => unblock());
  f.close();
  await f.waitFor(() => releasing);
  assert.ok(f.nodeEl.querySelector('iframe'), 'The editor disappeared before the backend released it');
  f.commands.get('canvas-emacs-edit-node')();
  assert.ok(f.nodeEl.querySelector('iframe'));
  assert.ok(!f.notices.some(message => message.includes('already open')));
  unblock();
  const oldId = f.store.id;
  await f.waitFor(() => f.store.id && f.store.id !== oldId && f.nodeEl.querySelector('iframe'));
});

test('default windowless command mounts in Canvas and selects the window-free bridge', async t => {
  const f = await fixture(t, 'text');
  assert.match(f.bridgePath, /browser\/bridge\.cjs$/);
  assert.match(f.nodeEl.querySelector('iframe').title, /windowless editor/);
  assert.ok(f.commands.has('canvas-emacs-toggle-opening'));
  await fsp.writeFile(path.join(f.directory, 'node.md'), '# Browser save');
  await f.waitFor(() => f.data().text === '# Browser save');
  f.close();
  await f.waitFor(() => !f.nodeEl.querySelector('iframe'));
  assert.equal(f.data().text, '# Finished');
});



test('an exited bridge releases the editing slot and a deliberate opening can restart it', async t => {
  const f = await fixture(t), frame = f.nodeEl.querySelector('iframe');
  await f.waitFor(() => f.controls.some(message => message.action === 'bind'));
  // The fake HTTP fixture models a restarted private process by releasing its
  // server-side session. Production shutdown archives that session's draft.
  f.store.release(f.store.id);
  f.child.emit('exit', 1);
  assert.equal(frame.isConnected, false);
  assert.ok(f.notices.some(message => message.includes('Draft recovery')));
  f.commands.get('canvas-emacs-edit-node')();
  await f.waitFor(() => f.nodeEl.querySelector('iframe') && f.store.id);
  assert.notEqual(f.nodeEl.querySelector('iframe'), frame);
  assert.match(f.bridgePath, /browser\/bridge\.cjs$/);
});

for (const trigger of ['dblclick', 'enter']) {
  test(`${trigger} opens the windowless editor`, async t => {
    const f = await fixture(t, 'text', trigger);
    assert.ok(f.event.defaultPrevented);
    assert.match(f.bridgePath, /browser\/bridge\.cjs$/);
    assert.match(f.nodeEl.querySelector('iframe').title, /windowless editor/);
    assert.ok(f.commands.has('canvas-emacs-edit-node'));
    assert.deepEqual([...f.commands.keys()].sort(), ['canvas-emacs-edit-node', 'canvas-emacs-toggle-opening']);
  });
}

test('node editor keeps an outside text edit and leaves the conflict open', async t => {
  const f = await fixture(t);
  f.setText('# Outside');
  await fsp.writeFile(path.join(f.directory, 'node.md'), '# Emacs');
  await f.waitFor(() => f.notices.some(message => message.includes('changed outside Emacs')));
  assert.equal(f.data().text, '# Outside');
  assert.ok(f.nodeEl.querySelector('iframe'));
});

test('Markdown file editor updates through vault.process and keeps file conflicts', async t => {
  const f = await fixture(t, 'file');
  await fsp.writeFile(path.join(f.directory, 'node.md'), '# Saved file');
  await f.waitFor(() => f.fileText() === '# Saved file');
  f.setText('# Outside file');
  await fsp.writeFile(path.join(f.directory, 'node.md'), '# Conflicting file');
  await f.waitFor(() => f.notices.some(message => message.includes('changed outside Emacs')));
  assert.equal(f.fileText(), '# Outside file');
});


test('double-clicking another node flushes and releases the old session before opening it', async t => {
  const f = await fixture(t);
  const second = f.addNode('n2');
  const third = f.addNode('n3');
  const oldId = f.store.id;
  const release = f.store.release.bind(f.store), releases = [];
  f.store.release = id => { releases.push(id); release(id); };
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  t.after(() => unblock());
  const finish = f.store.finishEditor;
  f.store.finishEditor = async () => { await gate; await finish(); };
  second.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new f.dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  assert.ok(f.nodeEl.querySelector('iframe'));
  assert.equal(second.nodeEl.querySelector('iframe'), null);
  // Rapid switches retain the most recently requested node.
  third.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new f.dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  unblock();
  await f.waitFor(() => third.nodeEl.querySelector('iframe'));
  assert.equal(f.data().text, '# Finished');
  assert.equal(f.nodeEl.querySelector('iframe'), null);
  assert.equal(second.nodeEl.querySelector('iframe'), null);
  assert.notEqual(f.store.id, oldId);
  assert.equal(f.dom.window.document.querySelectorAll('.canvas-emacs-editor:not([data-parked="true"])').length, 1);
  assert.ok(releases.includes(oldId), 'Switching should release the original session');
  f.close(third.nodeEl);
  await f.waitFor(() => !third.nodeEl.querySelector('iframe'));
  assert.equal(f.dom.window.document.querySelector('.canvas-emacs-parking iframe')?.isConnected, true, 'Close should park a connected viewer');
});

test('switching preserves an outside edit and keeps the conflicted editor open', async t => {
  const f = await fixture(t);
  const second = f.addNode('n2');
  f.setText('# Outside');
  second.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new f.dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  await f.waitFor(() => f.notices.some(message => message.includes('changed outside Emacs')));
  assert.equal(f.data().text, '# Outside');
  assert.ok(f.nodeEl.querySelector('iframe'));
  assert.equal(second.nodeEl.querySelector('iframe'), null);
});


test('Canvas virtualization flushes the latest text before releasing a detached node', async t => {
  const f = await fixture(t);
  f.nodeEl.remove();
  await f.waitFor(() => f.store.id === null);
  assert.equal(f.data().text, '# Finished');
  assert.equal(f.nodeEl.querySelector('iframe'), null);
});

test('reopening the same node during virtualization waits for flush/release and rebinds the parked viewer', async t => {
  const f = await fixture(t);
  await f.waitFor(() => f.controls.some(value => value.action === 'bind'));
  const node = f.canvas.nodes.get('n1'), frame = f.nodeEl.querySelector('iframe'), oldId = f.store.id;
  const finish = f.store.finishEditor, release = f.store.release.bind(f.store);
  let unblockFinish, unblockRelease, releasing = false;
  const finishGate = new Promise(resolve => { unblockFinish = resolve; });
  const releaseGate = new Promise(resolve => { unblockRelease = resolve; });
  f.store.finishEditor = async () => { await finishGate; await finish(); };
  f.store.release = async id => { releasing = true; await releaseGate; release(id); };
  t.after(() => { unblockFinish(); unblockRelease(); });

  node.preDetach();
  assert.equal(f.nodeEl.querySelector('.canvas-node-content'), null, 'Canvas did not unmount content');
  assert.equal(f.dom.window.document.querySelector('.canvas-emacs-parking iframe'), frame, 'Viewer was not parked before content unmounted');
  assert.equal(frame.isConnected, true);
  const content = f.dom.window.document.createElement('div'); content.className = 'canvas-node-content'; f.nodeEl.append(content);
  f.commands.get('canvas-emacs-edit-node')();
  assert.equal(content.querySelector('iframe'), null, 'The parked viewer rebound before flushing');
  unblockFinish();
  await f.waitFor(() => releasing);
  assert.equal(f.store.id, oldId, 'Reopening replaced the session before backend release');
  assert.equal(content.querySelector('iframe'), null);
  unblockRelease();
  await f.waitFor(() => f.store.id && f.store.id !== oldId && content.querySelector('iframe'));
  assert.equal(content.querySelector('iframe'), frame);
  await f.waitFor(() => f.controls.filter(value => value.action === 'bind').length === 2);
  assert.equal(f.controls.filter(value => value.action === 'bind').at(-1).id, f.store.id);
  assert.equal(f.data().text, '# Finished');
});

test('Close and reopen keep the same connected viewer and rebind a fresh session', async t => {
  const f = await fixture(t);
  const frame = f.nodeEl.querySelector('iframe'), previous = f.store.id;
  f.close();
  await f.waitFor(() => !f.nodeEl.querySelector('iframe'));
  assert.equal(f.dom.window.document.querySelector('.canvas-emacs-parking iframe'), frame);
  f.commands.get('canvas-emacs-edit-node')();
  await f.waitFor(() => f.nodeEl.querySelector('iframe') && f.store.id !== previous);
  assert.equal(f.nodeEl.querySelector('iframe'), frame);
  await f.waitFor(() => f.controls.filter(c => c.action === 'bind').length === 2);
  assert.equal(f.controls.filter(c => c.action === 'bind').at(-1).id, f.store.id);
});


test('only the current trusted viewer can write copied source to the system clipboard', async t => {
  const f = await fixture(t);
  const frame = f.nodeEl.querySelector('iframe'), overlay = f.nodeEl.querySelector('.canvas-emacs-editor');
  const data = {type:'canvas-emacs-copy',id:overlay.dataset.sessionId,generation:Number(overlay.dataset.generation),text:'**日本** 🌱'};
  const emit = (overrides = {}, origin = new URL(frame.src).origin, source = frame.contentWindow) =>
    f.dom.window.dispatchEvent(new f.dom.window.MessageEvent('message',{origin,source,data:{...data,...overrides}}));
  emit(); assert.deepEqual(f.clipboardWrites,['**日本** 🌱']);
  emit({id:'expired'}); emit({generation:data.generation+1}); emit({},'https://untrusted.test'); emit({},undefined,{});
  assert.equal(f.clipboardWrites.length,1);
});
