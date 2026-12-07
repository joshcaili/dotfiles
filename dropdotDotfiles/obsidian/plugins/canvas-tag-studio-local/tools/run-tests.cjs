const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const kind = process.argv[2] || 'node';
if (!['node', 'browser'].includes(kind)) throw new Error('Expected node or browser');
const suffix = kind === 'browser' ? '.browser.cjs' : '.test.cjs';
const files = fs.readdirSync(path.join(root, 'tests')).filter(name => name.endsWith(suffix)).sort();
const result = spawnSync(process.execPath, ['--test', ...files.map(name => `tests/${name}`)], {
  cwd: root, stdio: 'inherit', env: process.env
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
