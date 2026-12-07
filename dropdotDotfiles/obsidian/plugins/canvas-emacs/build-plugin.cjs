// Produce a self-contained Obsidian plugin, with no Canvas Filter dependency.
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const esbuild = require('esbuild');

function buildPlugin(destination) {
  if (!destination) throw new Error('Usage: node build-plugin.cjs OUTPUT_DIRECTORY');
  const output = path.resolve(destination);
  const runtime = path.join(output, 'emacs-canvas');
  if (output === path.dirname(__dirname)) throw new Error('Output must not overwrite the parent directory.');
  fs.mkdirSync(output, { recursive: true });
  esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'plugin/main.js')], bundle: true,
    external: ['obsidian', 'electron', ...builtinModules],
    format: 'cjs', target: 'es2022', outfile: path.join(output, 'main.js'),
  });
  if (output !== __dirname) fs.copyFileSync(path.join(__dirname, 'manifest.json'), path.join(output, 'manifest.json'));
  fs.mkdirSync(runtime, { recursive: true });
  for (const file of ['bridge.cjs', 'autosave.el', 'resources.el'])
    fs.copyFileSync(path.join(__dirname, file), path.join(runtime, file));
  for (const directory of ['native', 'public', 'browser'])
    fs.rmSync(path.join(runtime, directory), { recursive: true, force: true });
  for (const file of ['bridge.cjs', 'protocol.cjs', 'keys.js', 'bootstrap.el', 'headless.el', 'terminal.py', 'images.cjs', 'public/editor.html', 'public/editor.js']) {
    const target = path.join(runtime, 'browser', file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'browser', file), target);
  }
  fs.cpSync(path.join(__dirname, 'node_modules/ws'), path.join(runtime, 'node_modules/ws'), { recursive: true });
  return output;
}

if (require.main === module) {
  if (process.argv.includes('--new') && fs.existsSync(path.resolve(process.argv[2])))
    throw new Error('New plugin installation refused: destination already exists.');
  console.log(buildPlugin(process.argv[2]));
}
module.exports = { buildPlugin };
