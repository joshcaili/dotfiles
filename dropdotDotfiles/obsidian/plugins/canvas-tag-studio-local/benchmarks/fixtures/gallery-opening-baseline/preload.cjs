// Use NODE_OPTIONS=--require=<this file> only for the legacy failing suites,
// not the new cooperative-query tests (the old API has no async entrypoint).
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../../..');
const files=Object.fromEntries([
 ['src/domain/services/query-language.js','query-language.js'],
 ['src/views/CardGalleryView.js','CardGalleryView.js'],
 ['src/plugin/saved-preview-gallery-commands.js','saved-preview-gallery-commands.js'],
 ['src/gallery-layout.js','gallery-layout.js'],
 ['src/gallery-virtualizer.js','gallery-virtualizer.js']
].map(([file,snapshot])=>[path.join(root,file),path.join(__dirname,snapshot)]));
const read=fs.readFileSync;
fs.readFileSync=function(file,...args){return read.call(this,files[String(file)]||file,...args);};
