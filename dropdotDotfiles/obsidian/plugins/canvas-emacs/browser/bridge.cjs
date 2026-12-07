const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { SessionStore, createServer } = require('../bridge.cjs');
const { WebSocketServer } = require('ws');
const { validateBrowserInput, validateTypography, SerialQueue } = require('./protocol.cjs');
const { ImageAssets } = require('./images.cjs');

function validateResources(options) {
  if (options.baseDirectory !== undefined && (typeof options.baseDirectory !== 'string' || !path.isAbsolute(options.baseDirectory)))
    throw Object.assign(new Error('Invalid Markdown resource directory'), { status: 400 });
  if (options.resources !== undefined && (!options.resources || Array.isArray(options.resources) || typeof options.resources !== 'object' ||
      Object.values(options.resources).some(file => typeof file !== 'string' || !path.isAbsolute(file))))
    throw Object.assign(new Error('Invalid Markdown resource map'), { status: 400 });
}

function validateSessionOptions(options) {
  validateResources(options);
  if (options.typography) validateTypography(options.typography);
  // Validate before SessionStore replaces the retained buffer's snapshot.
  if (options.width !== undefined || options.height !== undefined || options.tableColumns !== undefined) {
    try {
      validateBrowserInput({ op: 'resize', width: options.width, height: options.height,
        tableColumns: options.tableColumns });
    } catch (error) { throw Object.assign(error, { status: 400 }); }
  }
}

class BrowserConnection {
  constructor(socket, render) {
    this.socket = socket; this.sequence = 0; this.pending = new Map(); this.closed = false;
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buffer += chunk;
      while (buffer.includes('\n')) {
        const end = buffer.indexOf('\n'), line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const value = JSON.parse(line);
          if (value.op === 'render' || value.op === 'error' || value.op === 'clipboard') { render(value); continue; }
          const item = this.pending.get(value.id);
          if (!item) continue;
          this.pending.delete(value.id); clearTimeout(item.timer);
          if (value.error) item.reject(new Error(value.error)); else item.resolve(value.value);
        } catch (error) { this.fail(error); }
      }
    });
    socket.on('error', error => this.fail(error));
    socket.on('close', () => { this.closed = true; this.fail(new Error('Windowless Emacs disconnected')); });
  }
  fail(error) {
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
  }
  send(message) {
    if (this.closed || this.socket.destroyed) return Promise.reject(new Error('Windowless Emacs disconnected'));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Windowless Emacs input timed out')); }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(JSON.stringify({ ...message, id }) + '\n', error => {
        if (!error) return;
        clearTimeout(timer); this.pending.delete(id); reject(error);
      });
    });
  }
}

// One private terminal Emacs process remains alive between node sessions. The
// same queue covers lifecycle transitions and input from all browser viewers.
class BrowserRuntime {
  constructor({ directory, emacs, images = new ImageAssets(''), pid, renderTimeout = 15000 }) {
    Object.assign(this, { directory, emacs, images, pid, renderTimeout });
    this.queue = new SerialQueue(); this.viewers = new Map(); this.waiters = new Set();
    this.activeSession = null; this.generation = 0; this.latest = null;
    this.acceptInput = false; this.paused = true; this.prepared = false; this.shuttingDown = false;
    this.typography = null; this.configuration = { width: 640, height: 400, tableColumns: 60 };
  }

  identity(extra = {}) {
    return { backend: 'browser', windowless: true, nativeWindows: 0, pid: this.pid, generation: this.generation, ...extra };
  }
  recovery(id) { return path.join(this.directory, 'sessions', id); }
  freeze(id) { if (id === this.activeSession) this.acceptInput = false; }

  waitForRender(generation) {
    return new Promise((resolve, reject) => {
      const waiter = { generation,
        resolve: () => { clearTimeout(timer); this.waiters.delete(waiter); resolve(); },
        reject: error => { clearTimeout(timer); this.waiters.delete(waiter); reject(error); } };
      const timer = setTimeout(() => waiter.reject(new Error('Windowless Emacs did not produce a fresh display')), this.renderTimeout);
      this.waiters.add(waiter);
    });
  }
  failRenders(error) { for (const waiter of this.waiters) waiter.reject(error); }

  sendFrame(ws, binding) {
    if (!this.latest || this.paused || binding.sessionId !== this.activeSession ||
        binding.generation !== this.generation || ws.readyState !== 1 || ws.bufferedAmount >= 2 * 1024 * 1024) return;
    ws.send(JSON.stringify(this.latest));
  }

  receiveRender(value) {
    if (this.shuttingDown || this.paused || !this.activeSession) return;
    if (value.sessionId !== this.activeSession || value.generation !== this.generation) return;
    if (value.op === 'clipboard') {
      if (typeof value.text !== 'string' || Buffer.byteLength(value.text) > 4 * 1024 * 1024) return;
      for (const [ws, binding] of this.viewers) {
        if (binding.sessionId === this.activeSession && binding.generation === this.generation && ws.readyState === 1)
          ws.send(JSON.stringify(value));
      }
      return;
    }
    if (value.op === 'error') {
      const error = new Error(typeof value.error === 'string' && value.error ? value.error : 'Windowless Emacs rendering failed');
      for (const waiter of this.waiters) if (waiter.generation === this.generation) waiter.reject(error);
      for (const [ws, binding] of this.viewers) {
        if (binding.sessionId === this.activeSession && binding.generation === this.generation && ws.readyState === 1)
          ws.send(JSON.stringify(value));
      }
      return;
    }
    if (value.op !== 'render') return;
    this.latest = this.images.decorate(value);
    for (const [ws, binding] of this.viewers) this.sendFrame(ws, binding);
    for (const waiter of this.waiters) if (waiter.generation === this.generation) waiter.resolve();
  }

  async prepare() {
    if (this.prepared) return this.identity({ prepared: true, displayReused: true, timings: { prewarmMs: 0 } });
    if (this.shuttingDown) throw new Error('Canvas Emacs is closing');
    const began = Date.now();
    const result = await this.emacs.send({ op: 'prepare', directory: this.directory, typography: this.typography });
    if (result?.deferred) return this.identity({ prepared: false, deferred: true });
    if (result?.pid) this.pid = result.pid;
    this.prepared = true;
    return this.identity({ prepared: true, displayReused: false, timings: { ...(result?.timings || {}), prewarmMs: Date.now() - began } });
  }

  async setTypography(value) {
    const typography = validateTypography(value);
    if (JSON.stringify(typography) === JSON.stringify(this.typography)) return { updated: false };
    if (this.prepared) {
      const result = await this.emacs.send({ op: 'typography', typography });
      if (result?.deferred) return result;
    }
    this.typography = typography;
    return { updated: true };
  }

  async open(options) {
    if (this.shuttingDown) throw new Error('Canvas Emacs is closing');
    validateResources(options);
    if (options.width !== undefined && options.height !== undefined) {
      const size = validateBrowserInput({ op: 'resize', width: options.width, height: options.height, tableColumns: options.tableColumns });
      this.configuration = { ...this.configuration, width: size.width, height: size.height, ...(size.tableColumns ? { tableColumns: size.tableColumns } : {}) };
    }
    const typography = options.typography ? validateTypography(options.typography) : this.typography;
    const began = Date.now(), reused = this.prepared;
    this.activeSession = options.id; this.acceptInput = false; this.paused = false; this.latest = null;
    this.generation = this.generation >= 0xffffffff ? 1 : this.generation + 1;
    this.images.begin(options.id);
    const fresh = this.waitForRender(this.generation); fresh.catch(() => {});
    try {
      const loaded = await this.emacs.send({ op: 'open', directory: this.directory,
        sessionId: options.id, generation: this.generation, baseDirectory: options.baseDirectory || this.directory,
        resources: options.resources || {}, typography, ...this.configuration });
      const bufferMs = Date.now() - began;
      await fresh;
      if (loaded?.pid) this.pid = loaded.pid;
      this.prepared = true; this.typography = typography;
      return this.identity({ prepared: true, displayReused: reused, bufferMs,
        renderMs: Date.now() - began - bufferMs, timings: { ...(loaded?.timings || {}), openMs: Date.now() - began } });
    } catch (error) {
      this.acceptInput = false; this.paused = true; this.activeSession = null; this.latest = null;
      this.failRenders(error); this.images.begin(null);
      await this.emacs.send({ op: 'detach' }).catch(() => {});
      throw error;
    }
  }

  async drainAndFinish() {
    await this.emacs.send({ op: 'drain' });
    await this.emacs.send({ op: 'finish' });
  }

  async archive(id) {
    const target = this.recovery(id);
    await fs.mkdir(target, { recursive: true, mode: 0o700 });
    for (const name of ['node.md', 'draft.md', 'result']) {
      await fs.copyFile(path.join(this.directory, name), path.join(target, name)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    return target;
  }

  async detach(id) {
    this.freeze(id);
    await this.emacs.send({ op: 'drain' });
    await this.emacs.send({ op: 'detach' });
    const recovery = await this.archive(id);
    this.activeSession = null; this.paused = true; this.latest = null; this.images.begin(null);
    for (const binding of this.viewers.values()) {
      binding.sessionId = null; binding.generation = null;
    }
    return { recovery };
  }

  bind(ws, sessionId, generation) {
    if (!sessionId || sessionId !== this.activeSession || generation !== this.generation)
      throw new Error('Editor session expired');
    const binding = this.viewers.get(ws);
    if (!binding) throw new Error('Editor viewer expired');
    binding.sessionId = sessionId; binding.generation = generation; this.acceptInput = true;
    return this.identity({ sessionId });
  }

  input(message, binding) {
    const sessionId = message?.sessionId, generation = message?.generation;
    if (!this.acceptInput || sessionId !== this.activeSession || generation !== this.generation ||
        binding.sessionId !== sessionId || binding.generation !== generation)
      return Promise.reject(new Error('Editor input is paused or the session expired'));
    const valid = validateBrowserInput(message);
    return this.queue.run(async () => {
      if (sessionId !== this.activeSession || generation !== this.generation) throw new Error('Editor session expired');
      if (valid.op === 'resize') {
        const next = { width: valid.width, height: valid.height,
          tableColumns: valid.tableColumns || this.configuration.tableColumns };
        if (next.width === this.configuration.width && next.height === this.configuration.height &&
            next.tableColumns === this.configuration.tableColumns) { this.configuration = next; return; }
        this.configuration = next;
      }
      await this.emacs.send({ ...valid, sessionId, generation });
    });
  }

  async destroyDisplay() {
    this.shuttingDown = true; this.acceptInput = false; this.paused = true; this.latest = null;
    this.failRenders(new Error('Windowless Emacs closed'));
    await this.emacs.send({ op: 'close' });
    this.prepared = false;
  }
}

function browserStore(runtime) {
  let opened;
  const store = new SessionStore(runtime.directory, async options => { opened = await runtime.open(options); }, () => runtime.drainAndFinish());
  const create = store.create.bind(store), finish = store.finish.bind(store), release = store.release.bind(store), snapshot = store.snapshot.bind(store);
  store.create = (text, options = {}) => runtime.queue.run(async () => {
    validateSessionOptions(options);
    const value = await create(text, options);
    return { ...value, ...opened, recovery: runtime.recovery(value.id) };
  });
  store.snapshot = id => runtime.queue.run(() => snapshot(id));
  store.finish = id => { runtime.freeze(id); return runtime.queue.run(() => finish(id)); };
  store.release = id => {
    runtime.freeze(id);
    return runtime.queue.run(async () => { store.check(id); const result = await runtime.detach(id); release(id); return result; });
  };
  return store;
}

function attachBrowserWebSockets(server, runtime, store, token) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const origin = `http://127.0.0.1:${server.address().port}`, url = new URL(req.url, origin);
    if (url.pathname !== '/editor' || url.searchParams.get('token') !== token || req.headers.origin !== origin ||
        url.searchParams.has('id')) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => {
      const binding = { sessionId: null, generation: null };
      runtime.viewers.set(ws, binding);
      const reply = value => { if (ws.readyState === 1) ws.send(JSON.stringify(value)); };
      const inputError = (error, message) => reply({ op: 'error', error: error.message,
        sessionId: message?.sessionId ?? binding.sessionId, generation: message?.generation ?? binding.generation });
      ws.on('message', (data, binary) => {
        if (binary) return;
        let message;
        try { message = JSON.parse(data.toString()); }
        catch { reply({ op: 'error', error: 'Invalid browser editor input' }); return; }
        if (message?.op === 'bind' || message?.op === 'quiesce') {
          const { op, sessionId, generation, requestId } = message;
          if ((typeof requestId !== 'string' && typeof requestId !== 'number') || String(requestId).length > 100) {
            reply({ op, requestId, error: 'Invalid browser control request' }); return;
          }
          if (op === 'quiesce' && sessionId === binding.sessionId && generation === binding.generation) runtime.freeze(sessionId);
          runtime.queue.run(async () => {
            store.check(sessionId);
            if (generation !== runtime.generation) throw new Error('Editor session expired');
            if (op === 'bind') {
              runtime.bind(ws, sessionId, generation);
              reply({ op: 'bound', requestId, sessionId, generation });
              runtime.sendFrame(ws, binding);
            } else {
              if (binding.sessionId !== sessionId || binding.generation !== generation) throw new Error('Editor session expired');
              await runtime.emacs.send({ op: 'drain' });
              reply({ op: 'quiesced', requestId, sessionId, generation });
            }
          }).catch(error => reply({ op: op === 'bind' ? 'bound' : 'quiesced', requestId, sessionId, generation, error: error.message }));
        } else {
          try { runtime.input(message, binding).catch(error => inputError(error, message)); }
          catch (error) { inputError(error, message); }
        }
      });
      ws.on('close', () => runtime.viewers.delete(ws)); ws.on('error', () => runtime.viewers.delete(ws));
    });
  });
  return wss;
}

async function start() {
  const directory = await fs.mkdtemp('/private/tmp/canvas-emacs-browser-');
  await fs.chmod(directory, 0o700);
  const socketPath = path.join(directory, 'input.sock');
  const terminal = spawn(process.env.CANVAS_EMACS_PYTHON || '/usr/bin/python3', [
    path.join(__dirname, 'terminal.py'), process.env.CANVAS_EMACS_BINARY || '/opt/homebrew/bin/emacs',
    '-nw', '-Q', '-l', path.join(__dirname, 'bootstrap.el'),
  ], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, TERM: 'xterm-256color', CANVAS_BROWSER_SOCKET: socketPath } });
  let errors = '', stopping = false, startupError, server, emacs, runtime;
  terminal.stderr.on('data', data => { errors = (errors + data).slice(-4000); });
  terminal.on('error', error => { startupError = error; errors += error.message; });
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    if (runtime) {
      runtime.shuttingDown = true; runtime.acceptInput = false;
      runtime.failRenders(new Error('Windowless Emacs is closing'));
    }
    server?.close();
    for (const ws of runtime?.viewers.keys() || []) ws.close();
    if (runtime) await runtime.queue.run(async () => {
      if (runtime.activeSession) await runtime.detach(runtime.activeSession).catch(async () => {
        // Unload may arrive while a minibuffer or read-char loop prevents a
        // normal detach. Keep that session's latest draft before the private
        // process exits, even though no node switch can be completed.
        await runtime.archive(runtime.activeSession).catch(() => {});
      });
      await runtime.destroyDisplay().catch(() => {});
    });
    emacs?.socket.destroy();
    if (terminal.exitCode === null && terminal.signalCode === null && !startupError) {
      // Python owns/reaps the PTY child. Wait for it before exiting this bridge;
      // otherwise an interrupted prompt can leave a temporary orphan/zombie.
      await new Promise(resolve => {
        const done = () => { clearTimeout(timer); terminal.off('exit', done); resolve(); };
        const timer = setTimeout(() => {
          if (runtime?.pid && runtime.pid !== terminal.pid) {
            try { process.kill(runtime.pid, 'SIGKILL'); } catch {}
          }
          terminal.kill('SIGKILL'); done();
        }, 5000);
        terminal.once('exit', done); terminal.kill();
      });
    }
  };
  process.on('SIGTERM', () => stop().finally(() => process.exit(0)));
  process.on('SIGINT', () => stop().finally(() => process.exit(0)));
  try {
    let found = false;
    for (let attempt = 0; attempt < 950; attempt++) {
      if (startupError) throw startupError;
      try { await fs.access(socketPath); found = true; break; } catch {}
      if (terminal.exitCode !== null) throw new Error(errors || 'Terminal Emacs exited during startup');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!found) throw new Error('Windowless Emacs did not start its private socket. ' + errors.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, ''));
    const socket = net.createConnection(socketPath);
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
    const token = crypto.randomBytes(32).toString('hex'), images = new ImageAssets(token);
    emacs = new BrowserConnection(socket, value => runtime?.receiveRender(value));
    runtime = new BrowserRuntime({ directory, emacs, images, pid: terminal.pid });
    const store = browserStore(runtime);
    server = createServer(store, token, path.join(__dirname, 'public'), {
      readImage: asset => images.read(asset), prewarm: () => runtime.queue.run(() => runtime.prepare()),
      typography: value => runtime.queue.run(() => runtime.setTypography(value)),
    });
    attachBrowserWebSockets(server, runtime, store, token);
    terminal.on('exit', () => { if (!stopping) { runtime.failRenders(new Error('Windowless Emacs exited')); stop().finally(() => process.exit(1)); } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.stdout.write(JSON.stringify({ port: server.address().port, token, recovery: directory, backend: 'browser', windowless: true, pid: terminal.pid }) + '\n');
  } catch (error) { await stop(); throw error; }
}
if (require.main === module) start().catch(error => { process.stderr.write(error.message + '\n'); process.exit(1); });
module.exports = { BrowserConnection, BrowserRuntime, browserStore, attachBrowserWebSockets, validateBrowserInput, validateResources };
