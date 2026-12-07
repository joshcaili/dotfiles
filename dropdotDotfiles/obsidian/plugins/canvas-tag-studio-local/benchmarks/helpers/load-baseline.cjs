const path = require('node:path');
const Module = require('node:module');
const moved = require('./legacy-source-paths.json');
const root = path.resolve(__dirname, '../..');

/** Execute archived source with its original relative imports, leaving fixture bytes intact. */
function loadBaselineSource(source, originalRelativePath) {
  const filename = path.join(root, originalRelativePath);
  const compiled = new Module(filename, module);
  compiled.filename = filename;
  compiled.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = compiled.require.bind(compiled);
  compiled.require = request => {
    if (!request.startsWith('.')) return originalRequire(request);
    const target = path.relative(root, path.resolve(path.dirname(filename), request));
    const updated = moved[target] || moved[target + '.js'];
    return originalRequire(updated ? path.join(root, updated) : path.resolve(path.dirname(filename), request));
  };
  compiled._compile(source, filename);
  return compiled.exports;
}

module.exports = { loadBaselineSource };
