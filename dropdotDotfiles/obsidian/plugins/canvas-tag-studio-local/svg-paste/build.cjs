const path = require('node:path');
const esbuild = require('esbuild');

function build(write) {
    return esbuild.buildSync({
        absWorkingDir: __dirname,
        entryPoints: ['src/main.js'],
        outfile: path.join(__dirname, 'main.js'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'es2022',
        external: ['obsidian', '@codemirror/*'],
        write
    });
}

if (require.main === module) build(!process.argv.includes('--check'));
module.exports = { build };
