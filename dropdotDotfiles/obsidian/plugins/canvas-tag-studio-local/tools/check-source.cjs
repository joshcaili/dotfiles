const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(directory, entry.name);
    return entry.isDirectory() ? files(filename) : /\.(js|ts|tsx)$/.test(filename) ? [filename] : [];
  });
}
(async () => {
  const { buildOptions } = await import('../esbuild.config.mjs');
  await require('esbuild').build(buildOptions({ write: false, production: true }));
  const sources = [...files(path.join(root, 'src')), path.join(root, 'tagstudio-ladybugdb.js')];
  for (const filename of sources) {
    const source = fs.readFileSync(filename, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    for (const [, request] of source.matchAll(/require\(["'](\.[^"']+)["']\)/g)) {
      const target = path.resolve(path.dirname(filename), request);
      if (![target, target + '.js', target + '.ts', path.join(target, 'index.js')].some(candidate => fs.existsSync(candidate))) {
        throw new Error(`${path.relative(root, filename)}: missing local module ${request}`);
      }
    }
  }
  new vm.Script(fs.readFileSync(path.join(root, 'tagstudio-ladybugdb.js'), 'utf8'));
  console.log(`Bundle, database adapter syntax and local imports checked (${sources.length} source files).`);
})().catch(error => { console.error(error); process.exitCode = 1; });
