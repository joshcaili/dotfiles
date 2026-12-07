const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { imageHeaderDimensions, prepareGalleryImageDimensions } = require('../src/gallery/gallery-image-dimensions.js');

function png(width, height) {
    const bytes = Buffer.alloc(32);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
    bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
    return bytes;
}
function jpeg(width, height, orientation = 1) {
    const exif = Buffer.alloc(32); exif.write('Exif\0\0II'); exif.writeUInt16LE(42, 8);
    exif.writeUInt32LE(8, 10); exif.writeUInt16LE(1, 14);
    exif.writeUInt16LE(0x112, 16); exif.writeUInt16LE(3, 18); exif.writeUInt32LE(1, 20); exif.writeUInt16LE(orientation, 24);
    const segment = Buffer.alloc(4 + exif.length); segment[0]=0xff;segment[1]=0xe1;segment.writeUInt16BE(exif.length+2,2);exif.copy(segment,4);
    const sof=Buffer.from([0xff,0xc0,0,11,8,0,0,0,0,1,1,0x11,0]);sof.writeUInt16BE(height,5);sof.writeUInt16BE(width,7);
    return Buffer.concat([Buffer.from([0xff,0xd8]),segment,sof,Buffer.from([0xff,0xda])]);
}

test('intrinsic headers return layout dimensions, including EXIF-rotated JPEGs', () => {
    assert.equal(imageHeaderDimensions(png(1200,800)).ratio,1.5);
    assert.equal(imageHeaderDimensions(jpeg(1200,800)).ratio,1.5);
    assert.equal(imageHeaderDimensions(jpeg(1200,800,6)).ratio,2/3);
    const gif=Buffer.alloc(10);gif.write('GIF89a');gif.writeUInt16LE(320,6);gif.writeUInt16LE(240,8);
    assert.equal(imageHeaderDimensions(gif).ratio,4/3);
    const webp=Buffer.alloc(30);webp.write('RIFF');webp.write('WEBP',8);webp.write('VP8X',12);webp.writeUIntLE(639,24,3);webp.writeUIntLE(479,27,3);
    assert.equal(imageHeaderDimensions(webp).ratio,4/3);
    assert.equal(imageHeaderDimensions(Buffer.from('<svg width="600" height="900"></svg>'),'svg').ratio,2/3);
    assert.equal(imageHeaderDimensions(Buffer.from('<svg viewBox="0 0 600 900"></svg>'),'svg'),null);
    for(const bytes of [Buffer.alloc(0),Buffer.from([0xff,0xd8]),png(0,10),jpeg(50,100).subarray(0,12)]) assert.equal(imageHeaderDimensions(bytes),null);
});

test('startup resolves all supported image geometry before layout and cache invalidates on file version', async () => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gallery-startup-'));
    const adapter={getFullPath:file=>path.join(dir,file)};
    try {
        fs.writeFileSync(path.join(dir,'landscape.png'),png(1600,900));
        fs.writeFileSync(path.join(dir,'portrait.jpeg'),jpeg(900,1600));
        const make=(name,version='1')=>({version,file:{path:name,extension:name.split('.').pop()}});
        const records=[make('landscape.png'),make('portrait.jpeg'),make('missing.png'),make('movie.mp4')];
        await prepareGalleryImageDimensions(records,adapter);
        assert.equal(records[0].mediaInfo.ratio,16/9);assert.equal(records[1].mediaInfo.ratio,9/16);
        assert.equal(records[2].mediaInfo,undefined);assert.equal(records[3].mediaInfo,undefined);
        fs.unlinkSync(path.join(dir,'landscape.png'));
        const cached=make('landscape.png');await prepareGalleryImageDimensions([cached],adapter);
        assert.equal(cached.mediaInfo.ratio,16/9,'Reopening reuses cached metadata without decoding');
        fs.writeFileSync(path.join(dir,'landscape.png'),png(500,1000));
        const changed=make('landscape.png','2');await prepareGalleryImageDimensions([changed],adapter);
        assert.equal(changed.mediaInfo.ratio,.5);
        const stale=make('portrait.jpeg');let calls=0;
        await prepareGalleryImageDimensions([stale],adapter,()=>++calls===1);
        assert.equal(stale.mediaInfo,undefined,'A superseded query must not publish geometry');
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('large JPEG metadata uses bounded header reads; browser fallback stays available for unsupported headers',async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gallery-startup-'));
    try{
        const padding=Buffer.alloc(50004);padding[0]=0xff;padding[1]=0xe2;padding.writeUInt16BE(50002,2);
        fs.writeFileSync(path.join(dir,'large.jpg'),Buffer.concat([Buffer.from([0xff,0xd8]),padding,jpeg(640,480).subarray(2)]));
        const record={version:'1',file:{path:'large.jpg',extension:'jpg'}};
        await prepareGalleryImageDimensions([record],{getFullPath:file=>path.join(dir,file)});
        assert.equal(record.mediaInfo.ratio,4/3);
        await prepareGalleryImageDimensions([record],{});
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('full gallery startup waits for geometry and abandons superseded renders',async()=>{
    const source=fs.readFileSync(path.join(__dirname,'../src/views/CardGalleryView.js'),'utf8');
    const method=['holdGalleryRefreshLayout', 'releaseGalleryRefreshLayout', 'async renderGallery'].map(name => source.match(new RegExp('^    '+name+'\\([^\\n]*\\) \\{[\\s\\S]*?^    \\}', 'm'))[0]).join(',');
    let resolve,started=0,prepares=0;
    const host=require('node:vm').runInNewContext(`({${method}})`,{
        resolveGalleryFolder:()=>({configured:false,path:''}),import_obsidian:{},
        require:()=>({prepareGalleryImageDimensions:async()=>{prepares++;await new Promise(r=>resolve=r);}}),console
    });
    const grid={isConnected:true};Object.assign(host,{
        gridContainer:{isConnected:true,clientWidth:700,empty(){},createDiv:()=>grid},
        app:{vault:{getFiles:()=>[],adapter:{}}},plugin:{},
        clearGalleryCardLayouts(){},renderedGalleryCards:new Map(),attachGalleryGridInteractions(){},commitGalleryCardCatalog(){},
        startVirtualGallery(){started++;},scheduleGalleryLayout(){}
    });
    const first=host.renderGallery();assert.equal(prepares,1);assert.equal(started,0);
    host.renderId++;resolve();await first;assert.equal(started,0);
    const second=host.renderGallery();resolve();await second;assert.equal(started,1);
});

test('v2 gallery startup indexes House avatars once per render and refreshes edited Entry matches', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/views/CardGalleryView.js'), 'utf8');
    const method = ['holdGalleryRefreshLayout', 'releaseGalleryRefreshLayout', 'async renderGallery'].map(name => source.match(new RegExp('^    '+name+'\\([^\\n]*\\) \\{[\\s\\S]*?^    \\}', 'm'))[0]).join(',');
    const { createHouseFolderEntryLookup } = require('../src/domain/utils/house-image-avatar.js');
    const { isPathInGalleryFolder } = require('../src/gallery/gallery-path.js');
    const { isGalleryMediaFile } = require('../src/gallery/gallery-media.js');
    const { isGallerySearchMatch } = require('../src/domain/services/gallery/gallery-search-result-filter.js');
    const sentinel = '__tagstudio_vault_file__';
    const files = [
        'icons/current.png', 'icons/stale.png', 'icons/nested.png',
        'icons/_templates/template.png', 'icons/.hidden.png', 'gallery/ordinary.md', 'elsewhere/image.png'
    ].map(filePath => ({ path: filePath, name: path.basename(filePath), extension: path.extname(filePath).slice(1) }));
    const current = { id: 'current', canvas_path: sentinel, node_id: '', properties: { node_file: 'House/current' }, avatar: { imagePath: 'icons/current.png' } };
    const nested = { id: 'nested', canvas_path: sentinel, node_id: 'obsolete-id', properties: { node_file: 'House/floor2/shelf/nested', avatar: 'icons/nested.png' } };
    const outside = { id: 'outside', canvas_path: sentinel, node_id: 'House/old', properties: { node_file: 'Elsewhere/moved' }, avatar: { imagePath: 'icons/stale.png' } };
    let lookupBuilds = 0, legacyLookups = 0, prepares = 0;
    const rendered = [], errors = [];
    const host = require('node:vm').runInNewContext(`({${method}})`, {
        resolveGalleryFolder: (_vault, folderPath) => ({ configured: !!folderPath, valid: true, path: folderPath || '' }),
        isPathInGalleryFolder, isGallerySearchMatch,
        import_obsidian: {}, TAGSTUDIO_VAULT_FILE_SENTINEL: sentinel,
        require(modulePath) {
            if (modulePath === '../domain/utils/house-image-avatar.js') return {
                createHouseFolderEntryLookup(...args) { lookupBuilds++; return createHouseFolderEntryLookup(...args); }
            };
            if (modulePath === '../gallery/gallery-sort.js') return { sortGalleryRecords: () => false };
            if (modulePath === '../gallery/gallery-image-dimensions.js') return { prepareGalleryImageDimensions: async () => { prepares++; } };
            throw new Error(`Unexpected dependency: ${modulePath}`);
        },
        console: { error: (...args) => errors.push(args) }
    });
    const grid = { isConnected: true };
    Object.assign(host, {
        gridContainer: { isConnected: true, clientWidth: 700, empty() {}, createDiv: () => grid },
        app: { vault: { getFiles: () => files, adapter: {} } },
        plugin: {
            galleryPath: 'gallery', housePath: 'House', iconsPath: 'icons', houseFilesystemVersion: 2,
            db: { data: { entries: [current, nested, outside] } },
            isCurrentHouseGalleryAvatar() { legacyLookups++; throw new Error('the standalone loop must use its render-local index'); }
        },
        gallerySettings: { mediaZoom: 3, fileZoom: 3 }, renderedGalleryCards: new Map(),
        isGalleryMediaFile, clearGalleryCardLayouts() {}, attachGalleryGridInteractions() {},
        rememberGalleryCardDescriptor(catalog, canvasPath, nodeId) {
            const descriptor = { key: `${canvasPath}:${nodeId}`, target: { canvasPath, nodeId } };
            catalog.set(descriptor.key, descriptor);
            return descriptor;
        },
        createVirtualGalleryRecord(kind, descriptor, node, filePath, file) { return { kind, key: descriptor.key, descriptor, node, filePath, file }; },
        commitGalleryCardCatalog() {}, scheduleGalleryLayout() {},
        startVirtualGallery(_grid, records) { rendered.push(Array.from(records, record => record.filePath)); }
    });
    await host.renderGallery();
    assert.deepEqual(errors, []);
    assert.equal(lookupBuilds, 1, 'all standalone icons share one lookup for the render');
    assert.equal(legacyLookups, 0);
    assert.deepEqual(rendered[0], ['icons/current.png', 'icons/nested.png', 'gallery/ordinary.md']);

    current.avatar.imagePath = 'icons/stale.png';
    host.plugin.db.data.entries = [current, outside];
    await host.renderGallery();
    assert.deepEqual(errors, []);
    assert.equal(lookupBuilds, 2, 'the next render rebuilds from the current database Entries');
    assert.equal(legacyLookups, 0);
    assert.equal(prepares, 2, 'both renders retain the image geometry preparation phase');
    assert.deepEqual(rendered[1], ['icons/stale.png', 'gallery/ordinary.md']);
});

test('known startup metadata skips decoder probes and equal-size fallback results do not repack',async()=>{
    const source=fs.readFileSync(path.join(__dirname,'../src/views/CardGalleryView.js'),'utf8');
    const method=source.match(/^    startVirtualGallery\([^\n]*\) \{[\s\S]*?^    \}/m)[0];
    let options,probes=0,invalidations=0;
    class Virtualizer{constructor(opts){options=opts;this.destroyed=false;}invalidate(){invalidations++;}}
    class Queue{request(key,load){return load();}}
    const host=require('node:vm').runInNewContext(`({${method}})`,{
        require:()=>({GalleryVirtualizer:Virtualizer,GalleryMetadataQueue:Queue}),getComputedStyle:()=>({overflowY:'auto'})
    });
    const record={key:'image',kind:'standalone',filePath:'a.png',file:{path:'a.png'},version:'1',mediaInfo:{ratio:2}};
    Object.assign(host,{gallerySettings:{},app:{metadataCache:{}},selectedGalleryCardKeys:new Set(),renderedGalleryCards:new Map(),
        cardRenderers:new WeakMap(),galleryCardLayouts:new Map(),
        virtualGallerySize:r=>({width:100*(r.mediaInfo?.ratio||1),height:100}),
        getMediaRatio:async()=>{probes++;return {ratio:1};}
    });
    host.startVirtualGallery({classList:{add(){}},parentElement:{}},[record]);
    const card={dataset:{},classList:{toggle(){}},setAttribute(){},_galleryRendered:true};
    options.attachCard(card,record,true);await Promise.resolve();
    assert.equal(probes,0);assert.equal(invalidations,0);
    record.mediaInfo=null;
    options.attachCard(card,record,true);await Promise.resolve();await Promise.resolve();
    assert.equal(probes,1);assert.equal(invalidations,0,'Square decoder fallback must not repack identical geometry');
});
