import esbuild from 'esbuild';
await esbuild.build({
  entryPoints: ['src/main.js'],
  outfile: 'main.js',
  bundle: true,
  external: ['obsidian'],
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  logLevel: 'info'
});
