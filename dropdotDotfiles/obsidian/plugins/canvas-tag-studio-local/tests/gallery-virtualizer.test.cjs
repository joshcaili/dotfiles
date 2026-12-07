const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { GalleryVirtualizer, GalleryMetadataQueue } = require('../src/gallery/gallery-virtualizer.js');

function fixture(count = 500, contentNodes = 1, preserveOrder = false, decorate = () => {}) {
    const dom = new JSDOM('<div id="pane"><div id="grid"></div></div>', { pretendToBeVisual: true });
    const pane = dom.window.document.querySelector('#pane'), grid = pane.firstChild;
    Object.defineProperties(pane, {clientHeight:{value:200},clientTop:{value:0}});
    Object.defineProperty(grid,'clientWidth',{value:500,configurable:true});
    pane.getBoundingClientRect=()=>({top:0});grid.getBoundingClientRect=()=>({top:-pane.scrollTop});
    const records=Array.from({length:count},(_,i)=>({key:String(i),width:250,height:100}));
    let renders=0,disposals=0,detaches=0,attaches=0;
    const controller = new GalleryVirtualizer({grid,scrollRoot:pane,records,preserveOrder,size:r=>r,
        create:r=>{renders++;const c=dom.window.document.createElement('div');c.dataset.key=r.key;for(let i=0;i<contentNodes;i++)c.append(dom.window.document.createElement('span'));decorate(c,r);return c;},
        attachCard:()=>attaches++,detachCard:()=>detaches++,dispose:c=>{disposals++;c.remove();}
    });
    return {dom,pane,grid,records,controller,counts:()=>({renders,disposals,detaches,attaches}),close(){controller.destroy();dom.window.close();}};
}

function addImage(card, width = 0, height = 0) {
    const image = card.ownerDocument.createElement('img');
    Object.defineProperties(image, {
        naturalWidth: { configurable: true, value: width },
        naturalHeight: { configurable: true, value: height }
    });
    card.append(image);
    return image;
}

test('reversal reuses detached DOM and only keeps viewport shells attached', async()=>{
    const f=fixture();try{
        await f.controller.ready;f.controller.update();
        for(let i=0;i<20;i++)f.controller.update();
        const first=f.controller.mounted.get('0').card;
        f.pane.scrollTop=600;for(let i=0;i<20;i++)f.controller.update();
        assert.ok(!first.isConnected);assert.ok(f.controller.cache.has('0'));
        const renders=f.counts().renders;
        f.pane.scrollTop=0;for(let i=0;i<20;i++)f.controller.update();
        assert.equal(f.controller.mounted.get('0').card,first);
        assert.equal(f.counts().renders,renders);
        assert.ok(f.grid.children.length<=14);
        assert.equal(f.records.length,500);
        assert.ok(f.controller.stats.cacheHits>0);
    }finally{f.close();}
});

test('cache enforces both node and card limits and disposes on teardown',async()=>{
    for(const nodes of [1,900]){
        const f=fixture(500,nodes);try{
            await f.controller.ready;
            for(let y=0;y<24000;y+=1000){f.pane.scrollTop=y;for(let i=0;i<10;i++)f.controller.update();}
            assert.ok(f.controller.cache.size<=120);assert.ok(f.controller.cacheNodes<=10000);
            assert.ok(f.counts().disposals>0);
            const created=f.counts().renders;
            f.controller.destroy();
            assert.equal(f.counts().disposals,created);
            assert.equal(f.grid.children.length,0);
            assert.equal(f.controller.cache.size,0);
            f.controller.update();assert.equal(f.counts().renders,created);
        }finally{f.close();}
    }
});

test('media card budget evicts media first while retaining text DOM for scroll reversal', async () => {
    const f = fixture(100, 1, false, (card, record) => {
        if (Number(record.key) % 2) addImage(card, 100, 100);
    });
    try {
        await f.controller.ready;
        for (let i = 0; i < 20; i++) f.controller.update();
        const firstText = f.controller.mounted.get('0').card;
        const firstImage = f.controller.mounted.get('1').card;
        for (let y = 200; y <= 2400; y += 200) {
            f.pane.scrollTop = y;
            for (let i = 0; i < 20; i++) f.controller.update();
            assert.ok(f.controller.cacheMediaCards <= 8);
            assert.ok(f.controller.cacheImageBytes <= 32 * 1024 * 1024);
        }
        assert.equal(f.controller.cacheMediaCards, 8);
        assert.equal(f.controller.cache.get('0').card, firstText);
        assert.equal(f.controller.cache.has('1'), false);
        f.pane.scrollTop = 0;
        for (let i = 0; i < 20; i++) f.controller.update();
        assert.equal(f.controller.mounted.get('0').card, firstText);
        assert.notEqual(f.controller.mounted.get('1').card, firstImage);
        f.controller.destroy();
        assert.equal(f.controller.cacheMediaCards, 0);
        assert.equal(f.controller.cacheImageBytes, 0);
    } finally { f.close(); }
});

test('decoded image budget accounts for every image embedded in a cached card', async () => {
    const f = fixture(100, 1, false, (card, record) => {
        if (Number(record.key) % 2) {
            addImage(card, 2048, 1024);
            addImage(card, 2048, 1024);
        }
    });
    try {
        await f.controller.ready;
        for (let y = 0; y <= 2000; y += 200) {
            f.pane.scrollTop = y;
            for (let i = 0; i < 20; i++) f.controller.update();
            assert.ok(f.controller.cacheImageBytes <= 32 * 1024 * 1024);
        }
        assert.equal(f.controller.cacheMediaCards, 2);
        assert.equal(f.controller.cacheImageBytes, 32 * 1024 * 1024);
        assert.ok(f.controller.cache.has('0'), 'Text cards survive image-budget eviction');
    } finally { f.close(); }
});

test('late detached media insertion and image loads reapply media budgets', async () => {
    const f = fixture(100);
    try {
        await f.controller.ready;
        for (let i = 0; i < 20; i++) f.controller.update();
        for (const y of [400, 1200]) {
            f.pane.scrollTop = y;
            for (let i = 0; i < 20; i++) f.controller.update();
        }
        const cached = f.controller.cache.get('0');
        const image = addImage(cached.card);
        await Promise.resolve();
        assert.equal(f.controller.cacheMediaCards, 1);
        assert.equal(f.controller.cacheImageBytes, 0);
        Object.defineProperties(image, {
            naturalWidth: { configurable: true, value: 4096 },
            naturalHeight: { configurable: true, value: 4096 }
        });
        image.dispatchEvent(new f.dom.window.Event('load'));
        assert.equal(f.controller.cache.has('0'), false);
        assert.equal(f.controller.cacheMediaCards, 0);
        assert.equal(f.controller.cacheImageBytes, 0);
        const nodes = f.controller.cacheNodes;
        addImage(cached.card, 4096, 4096);
        image.dispatchEvent(new f.dom.window.Event('load'));
        await Promise.resolve();
        assert.equal(f.controller.cacheNodes, nodes, 'Eviction disconnects media and DOM tracking');
        const entries = [...f.controller.cache.values()].slice(0, 9);
        assert.equal(entries.length, 9);
        for (const entry of entries) entry.card.append(f.dom.window.document.createElement('video'));
        await Promise.resolve();
        assert.equal(f.controller.cacheMediaCards, 8);
        assert.equal(f.controller.cache.has(entries[0].record.key), false);
    } finally { f.close(); }
});

test('marquee uses model geometry for unmounted cards; resize and height updates anchor the view',async()=>{
    const f=fixture();try{
        await f.controller.ready;f.controller.update();
        assert.equal(f.controller.hitTest(0,2000,500,2100).length,2);
        assert.ok(!f.controller.mounted.has('40'));
        f.pane.scrollTop=1000;f.controller.update();
        const anchor=f.controller.anchor();
        f.records[0].height=200;f.controller.repack();
        await new Promise(r=>f.dom.window.setTimeout(r,30));
        assert.equal(anchor.record.rect.y-f.controller.bounds().top,anchor.offset);
        Object.defineProperty(f.grid,'clientWidth',{value:250,configurable:true});
        f.controller.repack();await new Promise(r=>setTimeout(r,30));
        assert.ok(f.records.every(r=>r.rect.width<=250));
    }finally{f.close();}
});

test('append reuses dense state unless smaller cards require previously discarded holes',async()=>{
    const f=fixture(10);try{
        await f.controller.ready;const packer=f.controller.packer;
        const more={key:'more',width:250,height:100};f.controller.append([more]);
        assert.equal(f.controller.packer,packer);assert.ok(more.rect);
        const small={key:'small',width:2,height:2};f.controller.append([small]);
        await new Promise(r=>setTimeout(r,30));
        assert.ok(small.rect);assert.notEqual(f.controller.packer,packer);
    }finally{f.close();}
});

test('destroy cancels in-progress packing and scheduled scroll updates',async()=>{
    const f=fixture(10000);f.controller.schedule();f.close();await f.controller.ready;
    assert.equal(f.controller.frame === null || f.controller.destroyed,true);
    assert.equal(f.controller.index,null);assert.equal(f.grid.children.length,0);
});

test('metadata is deduplicated, limited to four concurrent probes, and cancels stale work',async()=>{
    const queue=new GalleryMetadataQueue(4),pending=[];let started=0,aborted=0;
    const loader=signal=>new Promise(resolve=>{started++;signal.addEventListener('abort',()=>{aborted++;resolve(null);});pending.push(resolve);});
    const jobs=Array.from({length:10},(_,i)=>queue.request(String(i),loader));
    assert.equal(queue.request('0',loader),jobs[0]);
    await Promise.resolve();assert.equal(started,4);
    pending[0]({ratio:2});await new Promise(r=>setImmediate(r));assert.equal(started,5);
    queue.destroy();const values=await Promise.all(jobs);
    assert.equal(values[0].ratio,2);assert.ok(values.slice(1).every(v=>v===null));assert.equal(aborted,4);
    assert.equal(queue.jobs.size,0);assert.equal(queue.pending.length,0);
});

test('completed and failed metadata jobs release loaders and only deduplicate in-flight requests', async () => {
    const queue = new GalleryMetadataQueue(4);
    const first = queue.request('same', () => ({ ratio: 2 }));
    assert.equal(queue.request('same', () => { throw new Error('Duplicate work'); }), first);
    assert.deepEqual(await first, { ratio: 2 });
    assert.equal(queue.jobs.size, 0);
    const second = queue.request('same', () => ({ ratio: 3 }));
    assert.notEqual(second, first);
    assert.deepEqual(await second, { ratio: 3 });
    const results = await Promise.all(Array.from({ length: 1000 }, (_, i) => queue.request(String(i), () => {
        if (i % 2) throw new Error('Unreadable media');
        return { ratio: 1 };
    })));
    assert.equal(results.filter(Boolean).length, 500);
    assert.equal(queue.jobs.size, 0);
    assert.equal(queue.pending.length, 0);
    queue.destroy();
});

test('late detached Markdown growth cannot escape the cache node limit',async()=>{
    const f=fixture(100);try{
        await f.controller.ready;for(let i=0;i<20;i++)f.controller.update();
        f.pane.scrollTop=600;for(let i=0;i<20;i++)f.controller.update();
        const cached=f.controller.cache.get('0');assert.ok(cached);
        cached.card.innerHTML='<span></span>'.repeat(10001);
        await Promise.resolve();
        assert.ok(f.controller.cacheNodes<=10000);assert.equal(f.controller.cache.has('0'),false);
    }finally{f.close();}
});

test('visible metadata takes priority over later overscan requests',async()=>{
    const queue=new GalleryMetadataQueue(1),order=[];let release;
    const blocker=queue.request('active',()=>new Promise(resolve=>{release=resolve;}));
    const visible=queue.request('visible',()=>{order.push('visible');return 1;},1);
    const overscan=queue.request('overscan',()=>{order.push('overscan');return 1;},0);
    await Promise.resolve();release(1);await Promise.all([blocker,visible,overscan]);
    assert.deepEqual(order,['visible','overscan']);queue.destroy();
});

test('repacking honors navigation made while layout work is in progress',async()=>{
    const f=fixture(100);try{
        await f.controller.ready;f.controller.update();
        // A sizing provider may yield new viewport state before the layout commits.
        let navigated=false;
        f.controller.size=record=>{if(!navigated){navigated=true;f.pane.scrollTop=1000;}return record;};
        f.controller.repack();await new Promise(r=>setTimeout(r,30));
        assert.equal(f.pane.scrollTop,1000);
    }finally{f.close();}
});


test('sorted gallery keeps reading order across resize, height changes and appended cards', async () => {
    const f = fixture(5, 1, true);
    try {
        f.records.forEach((record, i) => Object.assign(record, { width: [300, 200, 100, 200, 250][i], height: [200, 50, 100, 300, 40][i] }));
        f.controller.repack();
        await f.controller.ready;
        const ordered = () => {
            for (let i = 1; i < f.controller.records.length; i++) {
                const a = f.controller.records[i - 1].rect, b = f.controller.records[i].rect;
                assert.ok(b.y > a.y || (b.y === a.y && b.x >= a.x + a.width));
            }
        };
        ordered();
        assert.equal(f.records[2].rect.y, 200);
        f.records[1].height = 600;
        f.controller.repack();
        assert.equal(f.records[2].rect.y, 600);
        ordered();
        Object.defineProperty(f.grid, 'clientWidth', { value: 400, configurable: true });
        f.controller.repack();
        ordered();
        f.controller.append([{ key: 'new', width: 50, height: 20 }]);
        ordered();
    } finally { f.close(); }
});
