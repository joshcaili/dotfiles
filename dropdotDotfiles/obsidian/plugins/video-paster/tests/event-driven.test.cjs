const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

class TFile { constructor(name) { this.name = name; this.path = name; } }
function bus() {
  const listeners = new Map();
  return { on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); return () => listeners.get(name).delete(fn); }, emit(name, ...args) { for (const fn of listeners.get(name) || []) fn(...args); } };
}
function setup(html = '') {
  const dom = new JSDOM(`<body>${html}</body>`);
  const { window } = dom;
  const frames = new Map(), timers = new Map(), files = new Map();
  let id = 0, scans = 0, reads = 0;
  window.requestAnimationFrame = fn => { const next = id++; frames.set(next, fn); return next; };
  window.cancelAnimationFrame = next => frames.delete(next);
  const query = window.document.body.querySelectorAll.bind(window.document.body);
  window.document.body.querySelectorAll = selector => { if (selector === 'video') scans++; return query(selector); };
  const metadataCache = bus(), vault = bus();
  metadataCache.getFirstLinkpathDest = name => { reads++; return files.get(name); };
  vault.getResourcePath = file => `app://vault/${file.path}`;
  const registrations = [];
  class Plugin {
    registerDomEvent(target, name, fn, options) { target.addEventListener(name, fn, options); registrations.push(() => target.removeEventListener(name, fn, options)); }
    registerEvent(off) { registrations.push(off); }
  }
  const sandbox = { module: { exports: {} }, console: { log() {}, error: console.error }, window, document: window.document, Node: window.Node, MutationObserver: window.MutationObserver,
    setTimeout: fn => { const next = id++; timers.set(next, fn); return next; }, clearTimeout: next => timers.delete(next),
    setInterval: () => { throw new Error('polling forbidden'); },
    require(name) { if (name === 'obsidian') return { Plugin, TFile, MarkdownView: class {}, Notice: class {} }; if (name === '@codemirror/view') return { EditorView: {} }; throw new Error(name); }
  };
  vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, '../main.js'), 'utf8'), sandbox);
  const plugin = new sandbox.module.exports();
  plugin.app = { metadataCache, vault, workspace: { getActiveViewOfType: () => null, activeLeaf: null } };
  async function flush() {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      const pending = [...frames.values()]; frames.clear();
      for (const fn of pending) fn();
    }
  }
  function stop() { plugin.onunload(); for (const off of registrations) off(); dom.window.close(); }
  return { plugin, window, frames, timers, files, metadataCache, vault, flush, stop, stats: () => ({ scans, reads }) };
}

test('one startup scan, no idle polling, mutations coalesce without reacting to own wrapping', async () => {
  const h = setup('<video src="https://example.test/a.mp4" width="320"></video>');
  try {
    h.plugin.onload();
    assert.equal(h.frames.size, 1);
    assert.equal(h.timers.size, 0);
    await h.flush();
    const first = h.window.document.querySelector('video');
    assert.equal(first.parentElement.style.width, '320px');
    assert.equal(h.window.document.querySelectorAll('.vp-resize-handle').length, 1);
    const baseline = h.stats();
    await h.flush(); await h.flush();
    assert.deepEqual(h.stats(), baseline);
    assert.equal(h.frames.size, 0);
    let processed = 0;
    const process = h.plugin._processVideo.bind(h.plugin);
    h.plugin._processVideo = video => { processed++; process(video); };
    const section = h.window.document.createElement('section');
    section.innerHTML = '<video src="https://example.test/b.mp4"></video>';
    h.window.document.body.append(section);
    const video = section.querySelector('video');
    h.plugin._queueVideo(video); h.plugin._queueVideo(video);
    await h.flush();
    assert.equal(processed, 1);
    assert.equal(h.stats().scans, 1);
    assert.equal(h.frames.size, 0);
  } finally { h.stop(); }
});

test('late src and replacement src resolve without replacing video or resetting playback state', async () => {
  const h = setup('<video width="400"></video>');
  try {
    h.files.set('first.mp4', new TFile('first.mp4'));
    h.files.set('second.mp4', new TFile('second.mp4'));
    h.plugin.onload(); await h.flush();
    const video = h.window.document.querySelector('video');
    video.currentTime = 17;
    video.setAttribute('src', 'first.mp4'); await h.flush();
    assert.equal(video.getAttribute('src'), 'app://vault/first.mp4');
    video.setAttribute('src', 'second.mp4'); await h.flush();
    assert.equal(video.getAttribute('src'), 'app://vault/second.mp4');
    assert.equal(video.getAttribute('data-vp-original-src'), 'second.mp4');
    video.setAttribute('src', 'https://example.test/remote.mp4'); await h.flush();
    assert.equal(video.hasAttribute('data-vp-original-src'), false);
    assert.equal(video.currentTime, 17);
    assert.equal(h.window.document.querySelector('video'), video);
    assert.equal(h.window.document.querySelectorAll('.vp-resize-handle').length, 1);
    assert.equal(h.frames.size, 0);
  } finally { h.stop(); }
});

test('unresolved sources retry only on matching vault changes or metadata resolution', async () => {
  const h = setup('<video src="later.mp4"></video>');
  try {
    h.plugin.onload(); await h.flush();
    assert.equal(h.plugin._unresolvedVideos.size, 1);
    const reads = h.stats().reads;
    h.vault.emit('create', new TFile('unrelated.md')); await h.flush();
    assert.equal(h.stats().reads, reads);
    h.metadataCache.emit('resolved'); await h.flush();
    assert.equal(h.stats().reads, reads + 1);
    h.files.set('later.mp4', new TFile('later.mp4'));
    h.vault.emit('create', h.files.get('later.mp4')); await h.flush();
    assert.equal(h.plugin._unresolvedVideos.size, 0);
    assert.equal(h.window.document.querySelector('video').getAttribute('src'), 'app://vault/later.mp4');
  } finally { h.stop(); }
});

test('stripped wrappers and handles are repaired once, keeping video identity and width', async () => {
  const h = setup('<video src="https://example.test/a.mp4" width="450"></video>');
  try {
    h.plugin.onload(); await h.flush();
    const video = h.window.document.querySelector('video');
    let wrap = video.parentElement;
    wrap.querySelector('.vp-resize-handle').remove(); await h.flush();
    assert.equal(video.parentElement.style.width, '450px');
    wrap = video.parentElement;
    wrap.replaceWith(video); await h.flush();
    assert.equal(h.window.document.querySelector('video'), video);
    assert.ok(video.parentElement.classList.contains('vp-video-wrap'));
    assert.equal(video.parentElement.style.width, '450px');
    assert.equal(h.window.document.querySelectorAll('.vp-resize-handle').length, 1);
    assert.equal(h.plugin._videoHandleCleanups.size, 1);
    video.parentElement.remove(); await h.flush();
    assert.equal(h.plugin._videoHandleCleanups.size, 0);
  } finally { h.stop(); }
});

test('canvas rerenders drop disconnected work and initialize replacement videos', async () => {
  const h = setup('<section></section>');
  try {
    h.plugin.onload();
    const section = h.window.document.querySelector('section');
    section.innerHTML = '<video src="missing.mp4"></video>';
    const old = section.querySelector('video');
    h.plugin._queueVideo(old);
    section.innerHTML = '<video src="https://example.test/new.mp4"></video>';
    await h.flush();
    assert.equal(old.hasAttribute('data-vp-resizable'), false);
    assert.equal(h.plugin._unresolvedVideos.size, 0);
    assert.equal(section.querySelectorAll('.vp-resize-handle').length, 1);
  } finally { h.stop(); }
});

test('resize still persists width and unload cancels transient interaction timers', async () => {
  const h = setup('<video src="https://example.test/a.mp4" width="300"></video>');
  try {
    h.plugin.onload(); await h.flush();
    const video = h.window.document.querySelector('video');
    const wrap = video.parentElement, handle = wrap.querySelector('.vp-resize-handle');
    wrap.getBoundingClientRect = () => ({ width: parseInt(wrap.style.width, 10) });
    let saved;
    h.plugin._persistWidth = (target, width) => { saved = [target, width]; };
    for (const [type, x] of [['pointerdown', 100], ['pointermove', 180], ['pointerup', 180]]) {
      handle.dispatchEvent(new h.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x }));
    }
    assert.equal(saved[0], video);
    assert.equal(saved[1], 380);
    assert.equal(h.plugin._replaceWidthInText('<video src="a.mp4" width="300"></video>', 'a.mp4', 380), '<video src="a.mp4" width="380"></video>');
    assert.equal(h.timers.size, 2);
    h.plugin.onunload();
    assert.equal(h.timers.size, 0);
    assert.equal(h.window.document.querySelector('video'), video);
    assert.equal(h.window.document.querySelectorAll('.vp-video-wrap').length, 0);
  } finally { h.stop(); }
});

test('unload cancels animation frame zero and ignores late events', async () => {
  const h = setup('<video src="missing.mp4"></video>');
  try {
    h.plugin.onload();
    assert.equal(h.plugin._videoFrame, 0);
    h.plugin.onunload();
    assert.equal(h.frames.size, 0);
    h.metadataCache.emit('resolved');
    await h.flush();
    assert.equal(h.stats().reads, 0);
    assert.equal(h.plugin._videoHandleCleanups.size, 0);
  } finally { h.stop(); }
});
