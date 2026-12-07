const path = require('node:path');
const { createRequire } = require('node:module');
const dev = createRequire(process.env.FLASH_TEST_DEPENDENCIES || path.resolve(__dirname, '../../canvas-filter/package.json'));
dev('esbuild').buildSync({
    entryPoints: [path.resolve(__dirname, '../src/main.js')],
    outfile: path.resolve(__dirname, '../main.js'),
    bundle: true, platform: 'node', format: 'cjs', target: 'es2020',
    external: ['obsidian', '@codemirror/state', '@codemirror/view']
});
