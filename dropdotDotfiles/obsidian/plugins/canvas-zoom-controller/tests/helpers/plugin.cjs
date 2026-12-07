const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const path = require('node:path');
const { buildSync } = require('esbuild');
const source = buildSync({ entryPoints: [path.resolve(__dirname, '../../main.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', target: 'es2018', external: ['obsidian'] }).outputFiles[0].text;

async function setup(settings = {}) {
  const dom = new JSDOM('<body></body>');
  const { window } = dom;
  const frames = new Map(), timers = new Map(), listeners = new Map(), writes = [], registrations = [], savedSettings = [];
  const commands = new Map(), notices = [];
  let id = 0, time = 0;
  window.requestAnimationFrame = fn => { const next = id++; frames.set(next, fn); return next; };
  window.cancelAnimationFrame = next => frames.delete(next);
  const workspace = {
    activeLeaf: null,
    openViews: [],
    getLeavesOfType(type) {
      const views = new Set([...this.openViews, this.activeLeaf?.view]);
      return [...views].filter(view => view?.getViewType() === type).map(view => ({ view }));
    },
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); return () => listeners.get(name).delete(fn); },
    onLayoutReady(fn) { this.ready = fn; },
    emit(name) { for (const fn of listeners.get(name) || []) fn(); }
  };
  const status = window.document.createElement('div');
  status.setText = text => { writes.push(text); status.textContent = text; };
  status.addClass = name => status.classList.add(name);
  class Plugin {
    loadData() { return Promise.resolve(settings); }
    saveData(data) { savedSettings.push({ ...data }); return Promise.resolve(); }
    addStatusBarItem() { return status; }
    addSettingTab() {}
    addCommand(command) { commands.set(command.id, command); }
    registerEvent(off) { registrations.push(off); }
    registerDomEvent(target, name, fn, options) { target.addEventListener(name, fn, options); registrations.push(() => target.removeEventListener(name, fn, options)); }
  }
  const sandbox = { module: { exports: {} }, console, window, setTimeout: fn => { const next = id++; timers.set(next, fn); return next; }, clearTimeout: next => timers.delete(next),
    setInterval: () => { throw new Error('polling forbidden'); },
    require(name) { if (name === 'obsidian') return { Plugin, PluginSettingTab: class {}, Setting: class {}, Platform: { isMacOS: true }, Notice: class { constructor(message) { notices.push(message); } } }; throw new Error(name); }
  };
  vm.runInNewContext(source, sandbox);
  const plugin = new sandbox.module.exports.default();
  plugin.app = { workspace };
  await plugin.onload();
  const makeView = (zoom = 0, hooks = true, ownerWindow = window) => {
    const root = ownerWindow.document.createElement('div');
    root.className = 'canvas-wrapper'; root.innerHTML = '<div class="canvas"></div>';
    ownerWindow.document.body.append(root);
    let currentZoom = zoom, reads = 0;
    const canvas = { wrapperEl: root, canvasEl: root.firstChild, x: 1, y: 2,
      get zoom() { reads++; return currentZoom; }, set zoom(value) { currentZoom = value; },
      setViewport(x, y, z) { this.x = x; this.y = y; this.zoom = z; this.markViewportChanged?.(); return 'viewport result'; }
    };
    if (hooks) canvas.markViewportChanged = function(...args) { if (args[0] instanceof Error) throw args[0]; return args; };
    return { canvas, containerEl: root, getViewType: () => 'canvas', reads: () => reads };
  };
  const activate = view => { workspace.activeLeaf = view ? { view } : null; workspace.emit('active-leaf-change'); };
  function step(elapsed = 16) { time += elapsed; const pending = [...frames.values()]; frames.clear(); for (const fn of pending) fn(time); }
  async function flush() { for (let i = 0; i < 4; i++) { await Promise.resolve(); step(); } }
  function runTimers() { const pending = [...timers.values()]; timers.clear(); for (const fn of pending) fn(); }
  function stop() { plugin.onunload(); for (const off of registrations) off(); dom.window.close(); }
  return { plugin, window, workspace, status, frames, timers, writes, savedSettings, commands, notices, makeView, activate, flush, step, runTimers, stop };
}

module.exports = { setup };
