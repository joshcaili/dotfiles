const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '../..');
const bundles = new Map();

/** Load authored modules with a small, explicit Obsidian adapter and optional globals. */
function loadSource(relativePath, { obsidian = {}, globals = {}, mocks = {} } = {}) {
  const filename = path.join(root, relativePath);
  const key = filename + JSON.stringify(Object.keys(mocks).sort());
  if (!bundles.has(key)) {
    bundles.set(key, esbuild.buildSync({
      absWorkingDir: root, entryPoints: [filename], bundle: true, platform: 'node', format: 'cjs',
      packages: 'external', write: false,
      external: Object.keys(mocks).map(name => path.join(root, name))
    }).outputFiles[0].text);
  }
  class HostObject {
    constructor(app) { this.app = app; }
    open() {}
    close() {}
  }
  const host = Object.assign({
    Plugin: HostObject, PluginSettingTab: HostObject, ItemView: HostObject,
    Modal: HostObject, FuzzySuggestModal: HostObject, SuggestModal: HostObject,
    Scope: HostObject, Component: HostObject, TFolder: HostObject, TFile: HostObject,
    Notice: HostObject, Menu: HostObject
  }, obsidian);
  const compiled = new Module(filename, module);
  compiled.filename = filename;
  compiled.paths = Module._nodeModulePaths(path.dirname(filename));
  const parentRequire = compiled.require.bind(compiled);
  compiled.require = name => name === 'obsidian' ? host
    : Object.hasOwn(mocks, name) ? mocks[name]
    : Object.hasOwn(mocks, path.relative(root, path.resolve(root, name)))
      ? mocks[path.relative(root, path.resolve(root, name))]
    : Object.hasOwn(mocks, path.relative(root, path.resolve(path.dirname(filename), name)))
      ? mocks[path.relative(root, path.resolve(path.dirname(filename), name))] : parentRequire(name);
  const nativeRequire = Module.createRequire(filename);
  compiled.require.resolve = nativeRequire.resolve;
  compiled.require.cache = require.cache;
  const overrides = globals;
  const isolatedGlobal = new Proxy(globalThis, {
    get(target, name) {
      if (Object.hasOwn(overrides.globalThis || {}, name)) return overrides.globalThis[name];
      if (Object.hasOwn(overrides, name)) return overrides[name];
      return Reflect.get(target, name);
    }
  });
  globals = { ...globals, globalThis: isolatedGlobal };
  const names = Object.keys(globals).filter(name => !['require', 'module', 'exports', '__filename', '__dirname'].includes(name));
  // Explicit parameters isolate timer/DOM fakes without modifying Node globals.
  const initialize = new Function('module', 'exports', 'require', '__filename', '__dirname', ...names, bundles.get(key));
  initialize(compiled, compiled.exports, compiled.require, filename, path.dirname(filename), ...names.map(name => globals[name]));
  return compiled.exports;
}

/** Expose controller operations on lightweight plugin fixtures, preserving their receiver. */
function controllerMethods(Controller, names = Object.getOwnPropertyNames(Controller.prototype).filter(name => name !== 'constructor')) {
  return Object.fromEntries(names.map(name => [name, function(...args) {
    return new Controller(this)[name](...args);
  }]));
}

function pluginMethods(names, options) {
  const Plugin = loadSource('src/main.js', options).default;
  return Object.fromEntries(names.map(name => {
    if (typeof Plugin.prototype[name] !== 'function') throw new Error(`Unknown plugin operation: ${name}`);
    return [name, Plugin.prototype[name]];
  }));
}

module.exports = { loadSource, controllerMethods, pluginMethods };
