const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/gallery-browser.cjs');
const root = path.resolve(__dirname, '..');
const bundle = esbuild.buildSync({stdin:{contents:'window.galleryLayout = require("./src/gallery/gallery-layout.js"); window.galleryVirtual = require("./src/gallery/gallery-virtualizer.js"); Object.assign(window, require("./src/gallery/gallery-selection.js"), require("./src/gallery/gallery-media.js"), require("./src/gallery/gallery-group-labels.js"));',resolveDir:root},bundle:true,write:false,platform:'browser'}).outputFiles[0].text;

function nativeCss() {
    const file='/Applications/Obsidian.app/Contents/Resources/obsidian.asar';
    if (!fs.existsSync(file)) throw new Error('Set up installed Obsidian for the native gallery sizing check.');
    const bytes=fs.readFileSync(file),header=JSON.parse(bytes.subarray(16,16+bytes.readUInt32LE(12))),entry=header.files['app.css'];
    const offset=8+bytes.readUInt32LE(4)+Number(entry.offset);
    return bytes.subarray(offset,offset+entry.size).toString();
}

test('dense rectangles match native CSS grid pixel for pixel',async()=>{
    const result=await withBrowser(async({evaluate})=>evaluate(`(()=>{
        ${bundle}
        let seed=19231;const rand=n=>((seed=(seed*1664525+1013904223)>>>0)%n);
        const failures=[];let checked=0;
        for(const width of [47,101,333.5,700,1000])for(let trial=0;trial<8;trial++){
            const sizes=Array.from({length:75},(_,i)=>({width:Math.max(2,Math.min(Math.floor(width),2+rand(900))),height:2+rand(i%9===0?2000:350)}));
            const grid=document.createElement('div');grid.style.cssText='position:absolute;left:0;top:0;display:grid;grid-template-columns:repeat(auto-fill,1px);grid-auto-rows:1px;grid-auto-flow:dense;width:'+width+'px';document.body.append(grid);
            const packer=new galleryLayout.DenseGalleryPacker(Math.floor(width)),expected=sizes.map(s=>packer.place(s.width,s.height));
            for(const s of sizes){const c=document.createElement('div');c.style.gridColumnEnd='span '+s.width;c.style.gridRowEnd='span '+s.height;grid.append(c);}
            [...grid.children].forEach((c,i)=>{const r=c.getBoundingClientRect(),e=expected[i];checked++;if(r.x!==e.x||r.y!==e.y||r.width!==e.width||r.height!==e.height)failures.push({width,i,actual:{x:r.x,y:r.y,width:r.width,height:r.height},expected:e});});grid.remove();
        }
        return {checked,failures:failures.slice(0,4)};
    })()`));
    assert.equal(result.checked,3000);assert.deepEqual(result.failures,[]);
});

test('detached cache observes native image loads and releases media without evicting text', async () => {
    const result = await withBrowser(async ({ evaluate }) => evaluate(`(async () => {
        ${bundle}
        const pane=document.createElement('div');pane.style.cssText='height:200px;width:500px;overflow:auto';document.body.append(pane);
        const grid=document.createElement('div');grid.style.cssText='position:relative;width:500px';pane.append(grid);
        const disposed=[];
        const records=Array.from({length:100},(_,i)=>({key:String(i),width:250,height:100}));
        const virtual=new galleryVirtual.GalleryVirtualizer({grid,scrollRoot:pane,records,size:r=>r,
            create:record=>{const card=document.createElement('div');card.textContent=record.key;return card;},
            dispose:(card,record)=>{disposed.push(record.key);for(const image of card.querySelectorAll('img'))image.removeAttribute('src');card.remove();}});
        await virtual.ready;
        for(let i=0;i<20;i++)virtual.update();
        const text=virtual.mounted.get('0').card;
        for(const y of [400,1200]){pane.scrollTop=y;for(let i=0;i<20;i++)virtual.update();}
        const textReused=virtual.cache.get('0').card===text;
        const imageCard=virtual.cache.get('1').card;
        const image=document.createElement('img');imageCard.append(image);
        await Promise.resolve();
        const unknown={cards:virtual.cacheMediaCards,bytes:virtual.cacheImageBytes};
        await new Promise((resolve,reject)=>{
            image.onload=resolve;image.onerror=reject;
            image.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"></svg>');
        });
        const afterLoad={cached:virtual.cache.has('1'),cards:virtual.cacheMediaCards,bytes:virtual.cacheImageBytes,source:image.hasAttribute('src')};
        for(const entry of [...virtual.cache.values()].filter(entry=>entry.record.key!=='0').slice(0,9))entry.card.append(document.createElement('video'));
        await Promise.resolve();
        const capped={cards:virtual.cacheMediaCards,text:virtual.cache.get('0')?.card===text};
        pane.scrollTop=0;for(let i=0;i<20;i++)virtual.update();
        const reused=virtual.mounted.get('0').card===text;
        virtual.destroy();
        return {textReused,unknown,afterLoad,capped,reused,disposed};
    })()`));
    assert.equal(result.textReused, true);
    assert.deepEqual(result.unknown, { cards: 1, bytes: 0 });
    assert.deepEqual(result.afterLoad, { cached: false, cards: 0, bytes: 0, source: false });
    assert.deepEqual(result.capped, { cards: 8, text: true });
    assert.equal(result.reused, true);
    assert.ok(result.disposed.includes('1'));
});

test('actual gallery renderers retain full-height images, selection, components and DOM across virtualization',async()=>{
    const viewSource=fs.readFileSync(path.join(root,'src/views/CardGalleryView.js'),'utf8');
    const classSource=viewSource.slice(viewSource.indexOf('class CardGalleryView'),viewSource.indexOf('module.exports'));
    const css=nativeCss()+fs.readFileSync(path.join(root,'styles.css'),'utf8');
    const result=await withBrowser(async({evaluate})=>evaluate(`(async()=>{
        ${bundle}
        const style=document.createElement('style');style.textContent=${JSON.stringify(css)};document.head.append(style);
        const pane=document.createElement('div');pane.style.cssText='position:relative;overflow:auto;width:700px;height:450px;overflow-anchor:none';document.body.append(pane);
        HTMLElement.prototype.createDiv=function(options={}){const el=document.createElement('div');el.className=options.cls||'';if(options.text)el.textContent=options.text;this.append(el);return el;};
        HTMLElement.prototype.createEl=function(tag,options={}){const el=document.createElement(tag);if(options.cls)el.className=options.cls;if(options.text)el.textContent=options.text;this.append(el);return el;};
        HTMLElement.prototype.empty=function(){this.replaceChildren();};
        let markdown=0,components=0,unloads=0,renderOwner=true;
        class Component{constructor(){components++;}unload(){unloads++;}}
        const import_obsidian = {
            ItemView: class { addChild() {} removeChild(c) { c.unload(); } },
            Component,
            MarkdownRenderer: {
                renderMarkdown(text, preview, file, owner) {
                    markdown++;
                    renderOwner = renderOwner && owner instanceof Component;
                    preview.innerHTML = '<p>Gallery text</p>' + (text === 'image fixture'
                        ? '<a href="#attachment"><span>Open attachment</span><img></a>' : '');
                    const img = preview.querySelector('img');
                    if (img) setTimeout(() => {
                        img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><rect width="600" height="900" fill="green"/></svg>');
                    }, 80);
                }
            }
        };
        const require=()=>galleryVirtual;
        const TAGSTUDIO_VAULT_FILE_SENTINEL='__tagstudio_vault_file__';
        const View=${classSource};
        const view=new View(null,{textZoom:12,groupZoom:3,mediaZoom:3});
        view.app={metadataCache:{getFirstLinkpathDest(){return null;}},vault:{getResourcePath(){return 'data:image/png,invalid';}}};
        view.gridContainer=pane;view.paneWidthPx=700;view.cardRenderers=new WeakMap();view.lazyObserver={observe(){},disconnect(){}};
        view._galleryGridEl=pane.createDiv({cls:'canvas-preview-gallery'});
        const records=Array.from({length:300},(_,i)=>view.createVirtualGalleryRecord('text',{key:String(i),target:{canvasPath:'a.canvas',nodeId:String(i)}},{id:String(i),width:700,height:100,text:i===0?'image fixture':'fixture'},'a.canvas'));
        view.startVirtualGallery(view._galleryGridEl,records);await view._virtualGallery.ready;
        await new Promise(r=>setTimeout(r,450));
        const first=view._virtualGallery.mounted.get('0')?.card;
        const preview=first.querySelector('.markdown-preview-view');
        const imageResult={nodeHeight:first.querySelector('.canvas-node').clientHeight,previewHeight:preview.clientHeight,scrollHeight:preview.scrollHeight,overflow:getComputedStyle(preview).overflowY};
        const image = preview.querySelector('img');
        const imageRect = image.getBoundingClientRect();
        const clientX = imageRect.left + imageRect.width / 2;
        const clientY = imageRect.top + 10;
        const hit = document.elementFromPoint(clientX, clientY);
        const imageHitsCard = hit !== image && hit?.closest('.canvas-preview-card') === first;
        const openings = [];
        view.plugin.openGalleryCanvasTarget = (path, id, { action, preserveZoom }) => {
            openings.push([path, id, action, preserveZoom === true]);
        };
        const clickImage = (type, options) => hit.dispatchEvent(new MouseEvent(type, {
            clientX, clientY, detail: 1, bubbles: true, cancelable: true, ...options
        }));
        const rightClickPrevented = !clickImage('contextmenu', { button: 2 });
        let activated;
        view.activateGalleryCardNormally = target => { activated = target; };
        const linkedImageClickPrevented = !clickImage('click', { button: 0 });
        const selected = [...view.selectedGalleryCardKeys];
        view.plugin.galleryMultiSelectModifier = 'alt';
        view.syncGallerySelectionSidebar = () => {};
        clickImage('pointerdown', { button: 0, altKey: true });
        clickImage('click', { button: 0, altKey: true });
        const toggledOff = view.selectedGalleryCardKeys.size === 0;
        const linkText = preview.querySelector('a span');
        const textRect = linkText.getBoundingClientRect();
        const linkTextClickable = linkText.dispatchEvent(new MouseEvent('click', {
            clientX: textRect.left + 1, clientY: textRect.top + 1, detail: 1,
            bubbles: true, cancelable: true
        }));
        view.clearGallerySelection();
        view.attachGalleryGridInteractions(view._galleryGridEl);
        for (const [type, offset] of [['pointerdown', 0], ['pointermove', 12], ['pointerup', 12]]) {
            hit.dispatchEvent(new PointerEvent(type, {
                clientX: clientX + offset, clientY: clientY + offset, pointerId: 1,
                button: 0, shiftKey: true, bubbles: true, cancelable: true
            }));
        }
        const marqueeSelection = [...view.selectedGalleryCardKeys];
        pane.scrollTop=1800;view._virtualGallery.update();await new Promise(r=>setTimeout(r,200));
        const afterAway=markdown;
        pane.scrollTop=0;view._virtualGallery.update();await new Promise(r=>setTimeout(r,180));
        const reattached=view._virtualGallery.mounted.get('0')?.card;
        const reuse={same:first===reattached,selected:reattached.classList.contains('is-gallery-selected'),additionalRenders:markdown-afterAway};
        const virtual=view._virtualGallery;
        const group=view.createVirtualGalleryRecord('group',{key:'group',target:{}},{id:'group',width:2000,height:2000,label:'Dense group'},'a.canvas',null,Array.from({length:40},(_,i)=>({type:'text',text:'child',width:100,height:100,x:i*10,y:0})));
        const badImage=view.createVirtualGalleryRecord('standalone',{key:'bad',target:{}},null,'broken.png',{path:'broken.png',name:'broken.png',extension:'png',stat:{mtime:1,size:1}});
        virtual.append([group,badImage]);
        await new Promise(r=>setTimeout(r,80));
        for(let i=0;i<4;i++){pane.scrollTop=group.rect.y;virtual.update();await new Promise(r=>setTimeout(r,160));}
        const groupCard=virtual.mounted.get('group')?.card;
        const groupResult={children:groupCard?.querySelectorAll('.minimap-node').length,label:groupCard?.querySelector('.tagstudio-group-label-overlay')?.textContent,rect:group.rect,top:pane.scrollTop,bounds:virtual.bounds(),mounted:[...virtual.mounted.keys()]};
        const failedMetadata=badImage.mediaInfo?.ratio;
        const responsiveImage=groupCard.createEl('img');responsiveImage.srcset='data:image/png,invalid 1x';
        const picture=groupCard.createEl('picture'),pictureSource=picture.createEl('source');pictureSource.srcset='data:image/png,invalid 1x';
        const video=groupCard.createEl('video'),videoSource=video.createEl('source');videoSource.src='data:video/mp4,invalid';
        let releasedBeforeLoad=false;video.load=()=>{releasedBeforeLoad=!videoSource.hasAttribute('src');};
        view.teardownGalleryHost(pane);
        const sourcesReleased=!responsiveImage.hasAttribute('srcset')&&!pictureSource.hasAttribute('srcset')&&!videoSource.hasAttribute('src')&&releasedBeforeLoad;
        return {
            imageResult, imageHitsCard, rightClickPrevented, openings, activated, selected,
            linkedImageClickPrevented, linkTextClickable, toggledOff, marqueeSelection, reuse, groupResult,
            failedMetadata, renderOwner, components, unloads, sourcesReleased,
            mounted: virtual.mounted.size, cached: virtual.cache.size, layouts: view.galleryCardLayouts.size
        };
    })()`));
    assert.ok(result.imageResult.previewHeight>800,JSON.stringify(result));
    assert.equal(result.imageResult.nodeHeight,result.imageResult.previewHeight);
    assert.equal(result.imageResult.scrollHeight,result.imageResult.previewHeight);
    assert.equal(result.imageResult.overflow,'visible');
    assert.equal(result.imageHitsCard, true);
    assert.equal(result.rightClickPrevented, true);
    assert.deepEqual(result.openings, [['a.canvas', '0', 'current', true]]);
    assert.equal(result.linkedImageClickPrevented, true);
    assert.equal(result.linkTextClickable, true);
    assert.deepEqual(result.activated, { canvasPath: 'a.canvas', nodeId: '0' });
    assert.deepEqual(result.selected, ['0']);
    assert.equal(result.toggledOff, true);
    assert.deepEqual(result.marqueeSelection, ['0']);
    assert.equal(result.reuse.same,true);assert.equal(result.reuse.selected,true);assert.equal(result.reuse.additionalRenders,0);
    assert.equal(result.groupResult.children,40,JSON.stringify(result.groupResult));assert.equal(result.groupResult.label,'Dense group');assert.equal(result.failedMetadata,1);
    assert.equal(result.renderOwner,true);assert.equal(result.components,result.unloads);
    assert.equal(result.sourcesReleased,true);
    assert.equal(result.mounted,0);assert.equal(result.cached,0);assert.equal(result.layouts,0);
});
