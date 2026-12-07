const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/gallery-browser.cjs');
const root = path.resolve(__dirname, '..');
const viewSource = fs.readFileSync(path.join(root, 'src/views/CardGalleryView.js'), 'utf8');
const methods = ['holdGalleryRefreshLayout', 'releaseGalleryRefreshLayout', 'async renderGallery']
    .map(name => viewSource.match(new RegExp('^    ' + name + '\\([^\\n]*\\) \\{[\\s\\S]*?^    \\}', 'm'))[0]).join(',');
const mainSource = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const scheduler = mainSource.match(/^  scheduleGalleryRefresh\([^\n]*\) \{[\s\S]*?^  \}/m)[0];
const historySource = fs.readFileSync(path.join(root, 'src/domain/services/graph/graph-history-service.js'), 'utf8');
const refresh = historySource.match(/^function refresh\([^\n]*\) \{[\s\S]*?^\}/m)[0];
const bundle = esbuild.buildSync({ stdin: { contents: 'window.GalleryVirtualizer = require("./src/gallery/gallery-virtualizer.js").GalleryVirtualizer;', resolveDir: root }, bundle: true, write: false, platform: 'browser' }).outputFiles[0].text;

test('history refresh preserves gallery scroll across async reads and sliced packing without overriding navigation', async () => {
    const result = await withBrowser(async ({ evaluate }) => evaluate(`(async () => {
        ${bundle}
        const pane = document.createElement('div');
        pane.style.cssText = 'height:400px;width:600px;overflow:auto;overflow-anchor:none;';
        const host = document.createElement('div'); host.style.minHeight = '25px'; pane.append(host); document.body.append(pane);
        const css = document.createElement('style'); css.textContent = '.canvas-preview-gallery { position:relative; }'; document.head.append(css);
        HTMLElement.prototype.empty = function() { this.replaceChildren(); };
        HTMLElement.prototype.createDiv = function(options) { const div=document.createElement('div');div.className=options?.cls||'';this.append(div);return div; };
        let pendingRead, reads=0, sizes=0, count=1800;
        const file = {path:'test.canvas',extension:'canvas'};
        const import_obsidian = {}, TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE='gallery';
        const resolveGalleryFolder=()=>({configured:false,path:''});
        const isPathInGalleryFolder=()=>false, isGallerySearchMatch=()=>true;
        const require=name=>name.includes('gallery-sort') ? {sortGalleryRecords:()=>false} : {prepareGalleryImageDimensions:async()=>{}};
        const view = { ${methods} };
        const plugin = { ${scheduler}, app:{workspace:{getLeavesOfType:()=>[{view}]}}, saveSettings:async()=>{} };
        Object.assign(view, {
            plugin, gridContainer:host, gallerySettings:{textZoom:3}, renderedGalleryCards:new Map(),
            app:{vault:{getFiles:()=>[file],adapter:{},cachedRead:async()=>{reads++;void host.offsetHeight;if(pendingRead)await pendingRead.promise;return JSON.stringify({nodes:Array.from({length:count},(_,i)=>({id:String(i),type:'text',width:200,height:100,text:'card'}))});}}},
            clearGalleryCardLayouts(){}, attachGalleryGridInteractions(){}, commitGalleryCardCatalog(){}, scheduleGalleryLayout(){},
            rememberGalleryCardDescriptor(catalog,file,id){const descriptor={key:id};catalog.set(id,descriptor);return descriptor;},
            createVirtualGalleryRecord(kind,descriptor){return {key:descriptor.key};},
            startVirtualGallery(grid,records){this._virtualGallery=new GalleryVirtualizer({grid,scrollRoot:pane,records,size:r=>{
                sizes++;const until=performance.now()+.01;while(performance.now()<until){};return {width:200,height:100};
            },create:()=>document.createElement('div'),dispose:card=>card.remove()});}
        });
        ${refresh}
        await view.renderGallery(); pane.scrollTop=12000;void pane.offsetHeight;
        const original=pane.scrollTop;
        let release;pendingRead={promise:new Promise(resolve=>release=resolve)};
        refresh(plugin);
        await new Promise(resolve=>setTimeout(resolve,240));
        const duringRead=pane.scrollTop;
        pane.scrollTop=12500;void pane.offsetHeight;
        pendingRead=null;release();
        for(let i=0; i<300 && (reads<2 || view._galleryRefreshLayout); i++)await new Promise(resolve=>setTimeout(resolve,10));
        if(reads<2 || view._galleryRefreshLayout)throw new Error('refresh did not finish: '+JSON.stringify({reads,sizes,held:!!view._galleryRefreshLayout}));
        const after=pane.scrollTop,minHeight=host.style.minHeight;
        const oldGrid=host.firstChild;
        // Two refreshes can overlap. The superseded one must not release the newer hold.
        let releaseOld,releaseNew;
        pendingRead={promise:new Promise(resolve=>releaseOld=resolve)};
        const old=view.renderGallery();
        pendingRead={promise:new Promise(resolve=>releaseNew=resolve)};
        const newer=view.renderGallery();
        releaseOld();await old;
        const overlapping=pane.scrollTop,held=host.style.minHeight;
        pendingRead=null;releaseNew();await newer;
        const afterOverlap=pane.scrollTop;
        // A genuinely shorter result set should clamp to its new bottom, without stale blank space.
        count=3;await view.renderGallery();void host.offsetHeight;
        const shortened={top:pane.scrollTop,height:pane.scrollHeight,minHeight:host.style.minHeight};
        view._virtualGallery.destroy();pane.remove();
        return {original,duringRead,after,minHeight,overlapping,held,afterOverlap,shortened,sizes};
    })()`));
    assert.equal(result.original, 12000);
    assert.equal(result.duringRead, 12000, 'clearing old cards must not collapse the scroll range');
    assert.equal(result.after, 12500, 'refresh must preserve navigation made while reading');
    assert.equal(result.minHeight, '25px');
    assert.equal(result.overlapping, 12500);
    assert.notEqual(result.held, '25px', 'an old render cannot release the new render hold');
    assert.equal(result.afterOverlap, 12500);
    assert.equal(result.shortened.top, 0);
    assert.equal(result.shortened.minHeight, '25px');
    assert.ok(result.shortened.height <= 400);
});
