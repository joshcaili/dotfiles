const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BYTES = 4 * 1024 * 1024;
function authorize(req, token, origin) {
  return req.headers.authorization === `Bearer ${token}` &&
    (!req.headers.origin || req.headers.origin === origin);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Object.assign(new Error('Node text exceeds 4 MiB'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON request'), { status: 400 }); }
}

class SessionStore {
  constructor(directory, openEditor, finishEditor = async () => {}) {
    this.directory = directory;
    this.openEditor = openEditor;
    this.finishEditor = finishEditor;
    this.id = null;
    this.busy = false;
  }
  async create(text, options = {}) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES)
      throw Object.assign(new Error('Invalid Markdown text'), { status: 400 });
    if (this.id || this.busy) throw Object.assign(new Error('An Emacs node is already open'), { status: 409 });
    this.busy = true;
    const id = crypto.randomUUID();
    try {
      await fs.rm(path.join(this.directory, 'result'), { force: true });
      await fs.writeFile(path.join(this.directory, 'node.md'), text);
      await this.openEditor({ ...options, id });
      this.id = id;
      return { id };
    } finally { this.busy = false; }
  }
  check(id) {
    if (!id || id !== this.id) throw Object.assign(new Error('Editor session expired'), { status: 404 });
  }
  async snapshot(id) {
    this.check(id);
    const result = await fs.readFile(path.join(this.directory, 'result'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    const text = await fs.readFile(path.join(this.directory, 'node.md'), 'utf8');
    return { text, result };
  }
  release(id) { this.check(id); this.id = null; }
  async finish(id) { this.check(id); await this.finishEditor(); return {}; }
}

function createServer(store, token, publicPath, options = {}) {
  const server = http.createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(req.url, origin);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (url.pathname.startsWith('/api/')) {
        if (req.method === 'GET' && url.pathname === '/api/image' && options.readImage) {
          if (url.searchParams.get('token') !== token || (req.headers.origin && req.headers.origin !== origin)) {
            res.writeHead(403); res.end(); return;
          }
          store.check(url.searchParams.get('id'));
          const image = await options.readImage(url.searchParams.get('asset'));
          res.setHeader('Content-Type', image.mime);
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
          res.end(image.data); return;
        }
        if (!authorize(req, token, origin)) {
          res.writeHead(403); res.end(); return;
        }
        let result;
        if (req.method === 'POST' && url.pathname === '/api/session') {
          const body = await readBody(req);
          result = await store.create(body.text, body);
        } else if (req.method === 'POST' && url.pathname === '/api/prewarm' && options.prewarm) {
          result = await options.prewarm();
        } else if (req.method === 'POST' && url.pathname === '/api/typography' && options.typography) {
          result = await options.typography(await readBody(req));
        } else if (req.method === 'GET' && url.pathname === '/api/session') {
          result = await store.snapshot(url.searchParams.get('id'));
        } else if (req.method === 'DELETE' && url.pathname === '/api/session') {
          result = await store.release(url.searchParams.get('id')) || {};
        } else if (req.method === 'POST' && url.pathname === '/api/finish') {
          result = await store.finish(url.searchParams.get('id'));
        } else { res.writeHead(404); res.end(); return; }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(result));
        return;
      }
      const files = { '/editor.html': ['editor.html', 'text/html'], '/editor.js': ['editor.js', 'text/javascript'] };
      const entry = files[url.pathname];
      if (req.method !== 'GET' || !entry) { res.writeHead(404); res.end(); return; }
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob: data:");
      res.setHeader('Content-Type', entry[1]);
      res.end(await fs.readFile(path.join(publicPath, entry[0])));
    } catch (error) {
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  return server;
}

module.exports = { SessionStore, createServer, authorize, readBody };
