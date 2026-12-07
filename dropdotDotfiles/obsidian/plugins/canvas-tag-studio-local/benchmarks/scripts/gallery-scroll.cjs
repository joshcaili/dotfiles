// Synthetic browser benchmark: real layout/DOM/observers, deterministic text content.
// Does not use the vault, change settings, or claim to measure Markdown parser cost.
const fs = require('node:fs');
const path = require('node:path');
const { withBrowser } = require('../../tests/helpers/gallery-browser.cjs');
const root = path.resolve(__dirname, '../..');
const baseline = process.argv.includes('--baseline');
const count = Number(process.env.GALLERY_BENCH_COUNT || 6000);
(async () => {
    let bundle = '';
    if (!baseline) bundle = require('esbuild').buildSync({ stdin: { contents: 'window.GalleryVirtualizer = require("./src/gallery/gallery-virtualizer.js").GalleryVirtualizer;', resolveDir: root }, bundle: true, write: false, platform: 'browser' }).outputFiles[0].text;
    const result = await withBrowser(async ({ evaluate }) => evaluate(`(async () => {
        ${bundle}
        document.body.style.margin = '0';
        const style = document.createElement('style'); style.textContent = '.grid {position:relative;width:1000px;display:grid;grid-template-columns:repeat(auto-fill,1px);grid-auto-rows:1px;grid-auto-flow:dense}.card {box-sizing:border-box;border:1px solid gray;overflow:hidden}.body {width:100%;height:100%}'; document.head.append(style);
        const pane = document.createElement('div'); pane.style.cssText = 'width:1000px;height:700px;overflow:auto;overflow-anchor:none';document.body.append(pane);
        const grid = document.createElement('div');grid.className='grid';pane.append(grid);
        let renders=0, peak=0; const tasks=[], samples=[];
        const observer=new PerformanceObserver(list=>tasks.push(...list.getEntries().map(e=>e.duration)));observer.observe({entryTypes:['longtask']});
        const records=Array.from({length:${count}},(_,i)=>({key:String(i),width:180+(i%5)*20,height:120+(i%7)*17}));
        const create = r => {const c=document.createElement('div');c.className='card';c.style.gridColumnEnd='span '+r.width;c.style.gridRowEnd='span '+r.height;if (!${baseline}) fill(c);return c;};
        function fill(c) {renders++;const b=document.createElement('div');b.className='body';for(let i=0;i<12;i++){const p=document.createElement('p');p.textContent='Gallery content '+i;b.append(p);}c.append(b);}
        let controller, io;
        const started=performance.now();
        if (${baseline}) {
            io=new IntersectionObserver(entries=>{for(const {target:c,isIntersecting} of entries){if(isIntersecting&&!c.firstChild){fill(c);}else if(!isIntersecting)c.replaceChildren();}},{root:pane,rootMargin:'200px'});
            for(const r of records){const c=create(r);c.replaceChildren();grid.append(c);io.observe(c);}
        } else {
            grid.style.display='block';
            controller=new GalleryVirtualizer({grid,scrollRoot:pane,records,size:r=>r,create,dispose:c=>c.remove()});
        }
        if (controller) await controller.ready;
        grid.getBoundingClientRect();
        const initialMs=performance.now()-started;
        await new Promise(r=>setTimeout(r,150));
        const step=async y=>{const t=performance.now();pane.scrollTop=y;controller?.update();await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0)));samples.push(performance.now()-t);peak=Math.max(peak,grid.children.length);};
        // Visit separated regions to stress both shell accumulation and cache eviction.
        for(const y of [0,2000,4000,6000,10000,20000,40000,80000,120000])await step(y);
        for(const y of [120000,120500,121000,120500,120000])await step(y);
        const beforeWarm=renders;
        for(let i=0;i<5;i++)for(const y of [120000,120500,121000,120500,120000])await step(y);
        samples.sort((a,b)=>a-b);
        const result={mode:${JSON.stringify(baseline ? 'baseline' : 'virtualized')},count:${count},initialMs,frameP95Ms:samples[Math.floor(samples.length*.95)],peakMounted:peak,finalMounted:grid.children.length,renders,warmRenders:renders-beforeWarm,windowP95Ms:controller ? [...controller.stats.windowMs].sort((a,b)=>a-b)[Math.floor(controller.stats.windowMs.length*.95)] : null,longTasks:tasks.filter(n=>n>50),stats:controller?.stats};
        controller?.destroy();io?.disconnect();observer.disconnect();return result;
    })()`));
    const output = process.argv.indexOf('--output');
    if (output >= 0) fs.writeFileSync(process.argv[output + 1], JSON.stringify(result, null, 2)+'\n');
    console.log(JSON.stringify(result, null, 2));
})().catch(error => {console.error(error);process.exitCode=1;});
