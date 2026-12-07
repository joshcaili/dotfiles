const path = require('node:path');
require('esbuild').buildSync({
  entryPoints: [path.join(__dirname, 'editor.js')], bundle: true,
  format: 'iife', target: 'chrome120', outfile: path.join(__dirname, 'public/editor.js'),
});
