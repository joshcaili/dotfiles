// Compare the original and final collectors/packers against the SAME current
// vault, independently of live files added between the long benchmark runs.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname, '../..');
exports.run=async app=>{
  const plugin=app.plugins.plugins['canvas-filter'];
  let live=app.workspace.getLeavesOfType('tagstudio-preview-gallery-view').map(l=>l.view).find(v=>v.renderGallery);
  let probe;
  if(!live){probe=app.viewRegistry.getViewCreatorByType('tagstudio-preview-gallery-view')(app.workspace.activeLeaf);live=probe;}
  if(!live)throw new Error('Gallery runtime must be ready');
  const filename=path.join(root,'src/views/CardGalleryView.js'),currentRequire=Module.createRequire(filename),now=Date.now();
  const sourceRequire=id=>currentRequire(id.replace(/^\.\.\/(gallery-[^/]+\.js)$/, '../gallery/$1').replace('../domain/services/gallery-', '../domain/services/gallery/gallery-'));
  const environment={require:id=>{
    const value=sourceRequire(id);
    return ['../gallery-sort.js','../gallery/gallery-sort.js'].includes(id)?{...value,sortGalleryRecords:(records,options)=>value.sortGalleryRecords(records,{...options,now})}:value;
  },console:{error:(...args)=>{throw args.at(-1);}},
    import_obsidian:{TFolder:app.vault.getRoot().constructor},
    ...sourceRequire('../gallery-path.js'),...sourceRequire('../gallery-media.js'),
    ...sourceRequire('../domain/services/gallery-search-result-filter.js'),
    TAGSTUDIO_ANY_CANVAS_SEARCH_PATH:'__tagstudio_any_canvas_search__',TAGSTUDIO_VAULT_FILE_SENTINEL:'__tagstudio_vault_file__'};
  const compile=source=>new Function(...Object.keys(environment),`return ({${source.match(/^    async renderGallery\([^\n]*\) \{[\s\S]*?^    \}/m)[0]}}).renderGallery;`)(...Object.values(environment));
  const sources={before:fs.readFileSync(path.join(root,'benchmarks/fixtures/gallery-opening-baseline/CardGalleryView.js'),'utf8'),after:fs.readFileSync(filename,'utf8')};
  const layoutFile=path.join(root,'src/gallery/gallery-layout.js'),old=new Module(layoutFile);old.filename=layoutFile;old.paths=Module._nodeModulePaths(path.dirname(layoutFile));old._compile(fs.readFileSync(path.join(root,'benchmarks/fixtures/gallery-opening-baseline/gallery-layout.js'),'utf8'),layoutFile);
  const final=sourceRequire('../gallery-layout.js');
  const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  let expected;
  const samples=[];
  for(const [mode,source] of Object.entries(sources)){
    const fixture=Object.create(plugin);fixture.galleryCardAddedAt={...plugin.galleryCardAddedAt};fixture.saveSettings=async()=>{};
    const container=document.createElement('div');container.style.cssText='position:fixed;left:-20000px;width:956px;height:700px';document.body.append(container);
    const host=Object.create(live);let completed=false;
    Object.assign(host,{plugin:fixture,savedGalleryId:null,unsavedGalleryState:null,gridContainer:container,
      _virtualGallery:null,_galleryMetadata:null,_galleryGridCleanup:null,_galleryRecordData:null,_galleryResizeFrame:null,
      galleryCardDescriptors:new Map(),renderedGalleryCards:new Map(),galleryCardLayouts:new Map(),selectedGalleryCardKeys:new Set(),activeSearchHits:null,
      attachGalleryGridInteractions(){},clearGalleryCardLayouts(){},scheduleGalleryLayout(){},commitGalleryCardCatalog(){},
      startVirtualGallery(grid,records){
        completed=true;
        const comparable=records.map(r=>({key:r.key,target:r.descriptor.target,kind:r.kind,node:r.node,children:r.children,version:r.version,mediaInfo:r.mediaInfo,sortData:r.sortData}));
        const sizes=records.map(record=>host.virtualGallerySize(record));
        const width=956,minWidth=Math.min(width,...sizes.map(s=>Math.max(2,Math.min(width,Math.ceil(s.width))))),minHeight=Math.min(...sizes.map(s=>Math.max(2,Math.ceil(s.height))));
        const Packer=(mode==='before'?old.exports:final).DenseGalleryPacker,packer=new Packer(width,{minWidth,minHeight});
        const rectangles=sizes.map(s=>packer.place(s.width,s.height));
        const value={records:records.length,orderedRecords:hash(comparable),sizes:hash(sizes),rectangles:hash(rectangles),height:packer.height};
        expected ||= value;assert.deepEqual(value,expected,'Same-vault ordered records, source data, geometry and dense placement');
        samples.push({mode,...value});
      }});
    try{await compile(source).call(host);assert.ok(completed);}finally{container.remove();}
  }
  if(probe){probe.unload();probe.containerEl.remove();}
  return {note:'Same live vault and fixed fixture clock; isolated source collector and dense packer, no user tabs/settings/DB changed.',samples,identical:true};
};
