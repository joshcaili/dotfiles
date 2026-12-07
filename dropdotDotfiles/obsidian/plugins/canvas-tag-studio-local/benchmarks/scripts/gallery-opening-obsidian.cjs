// Real Obsidian command -> painted-card opportunity diagnostic. Run through CLI;
// benchmark tabs are disposable and settings writes are suppressed while sampling.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
exports.run = async (app, options = {}) => {
  const plugin = app.plugins.plugins['canvas-filter'];
  const type = 'tagstudio-preview-gallery-view';
  const existing = new Set(app.workspace.getLeavesOfType(type).map(l => l.view));
  const live = [...existing].find(v => typeof v.renderGallery === 'function');
  const workspace = app.workspace;
  const originalLeaf = workspace.activeLeaf, originalQuery = plugin.galleryLastSearchQuery;
  const originalAddedAt=plugin.galleryCardAddedAt; plugin.galleryCardAddedAt={...originalAddedAt};
  const definitionsBefore = JSON.stringify(plugin.savedPreviewGalleries);
  const settingsBefore = fs.readFileSync(path.join(root, 'data.json'), 'utf8');
  const layoutBefore=workspace.getLayout();
  const restore = [], samples = [], warmups = [], ownedLeaves = new Set();
  const protectedLeaves=new Set();workspace.iterateAllLeaves(leaf=>protectedLeaves.add(leaf));
  let sample = null, activeProfiler;
  const wrap = (object, name, make) => {
    const descriptor = Object.getOwnPropertyDescriptor(object, name), original = object[name];
    if (typeof original !== 'function') return;
    object[name] = make(original);
    restore.push(() => descriptor ? Object.defineProperty(object, name, descriptor) : delete object[name]);
  };
  for(const name of ['createLeafInParent','getLeaf'])wrap(workspace,name,original=>function(...args){
    const leaf=original.apply(this,args);if(sample&&!sample.leaf){
      if(protectedLeaves.has(leaf))throw new Error('Benchmark command selected a pre-existing user leaf');
      sample.leaf=leaf;sample.events.push({name:'leafAcquired',leafId:leaf.id,at:performance.now()-sample.start});ownedLeaves.add(leaf);
    }return leaf;
  });
  const stage = (name, duration, sync) => {
    if (!sample) return;
    const value = sample.stages[name] ||= { calls: 0, syncMs: 0, elapsedMs: 0, maxSyncMs: 0 };
    value.calls++; value.syncMs += sync; value.elapsedMs += duration; value.maxSyncMs = Math.max(value.maxSyncMs, sync);
  };
  const instrumented=new Set();
  function instrumentPrototype(prototype) {
    if(instrumented.has(prototype))return;
    instrumented.add(prototype);
    // Explicit fixture queries reproduce earlier runs even if the user has since
    // edited a saved gallery. Override only the disposable view's initial value;
    // never mutate the user's saved definitions.
    wrap(prototype, 'getGallerySearchQuery', original => function(...args) {
      if (sample && this.leaf === sample.leaf && Object.hasOwn(options.queries || {}, sample.scenario)) {
        return String(options.queries[sample.scenario]);
      }
      return original.apply(this, args);
    });
    for (const name of ['setState','onOpen','mountSearchEditor','mountGallery','submitQuery','renderGallery','commitGalleryCardCatalog','startVirtualGallery','createVirtualGalleryRecord','renderTextCard','renderMinimapCard','renderVirtualMediaCard','renderMedia','getMediaRatio']) {
      wrap(prototype, name, original => function(...args) {
        if (!sample || this.leaf !== sample.leaf) return original.apply(this,args);
        const owner = sample, start = performance.now();
        owner.view = this; ownedLeaves.add(this.leaf);
        // Fixed pane width for comparisons; retain Obsidian's actual renderers/CSS.
        if (!this._openingBenchmarkSized) {
          this._openingBenchmarkSized=true;
          this.containerEl.style.width='1000px';this.containerEl.style.maxWidth='1000px';this.containerEl.style.minWidth='1000px';
        }
        const event = {name, at:start-owner.start};
        if (name === 'submitQuery') event.query = args[0]?.state?.doc?.toString();
        if (['setState','onOpen','mountSearchEditor','mountGallery','submitQuery','renderGallery','startVirtualGallery'].includes(name)) owner.events.push(event);
        let result;
        try { result = original.apply(this,args); }
        catch(error) { stage(name,performance.now()-start,performance.now()-start); throw error; }
        const sync = performance.now()-start;
        if (result && typeof result.then === 'function') return result.then(value => {
          if (sample === owner) stage(name,performance.now()-start,sync); return value;
        }, error => { if(sample===owner)stage(name,performance.now()-start,sync); throw error; });
        stage(name,sync,sync); return result;
      });
    }
  }
  wrap(plugin,'reconcileHouseImageEntriesAtStartup',original=>function(...args){
    const owner=sample,start=performance.now(),result=original.apply(this,args),sync=performance.now()-start;
    return Promise.resolve(result).then(value=>{
      if(sample===owner)stage('houseStartupReconciliation',performance.now()-start,sync);
      return value;
    });
  });
  wrap(plugin,'saveSettings', () => async function(){ stage('saveSettings-suppressed',0,0); });
  wrap(app.vault,'cachedRead', original => function(...args) {
    const owner=sample,t=performance.now(),r=original.apply(this,args),sync=performance.now()-t;
    return Promise.resolve(r).then(v=>{if(sample===owner)stage('canvasRead',performance.now()-t,sync);return v;});
  });
  let observer;
  try {
    // Resolve the loaded class from an unmounted constructor only. This does
    // not call onOpen, read the vault, run a search, or warm image metadata.
    // Obsidian caches creators internally, so patching viewByType alone does
    // not reliably intercept an opening after a plugin reload.
    const source=workspace.getMostRecentLeaf(),parent=source?.parent;
    const probeLeaf=parent?workspace.createLeafInParent(parent,parent.children.indexOf(source)+1):workspace.getLeaf('tab');
    if(protectedLeaves.has(probeLeaf))throw new Error('Prototype probe reused a user leaf');
    ownedLeaves.add(probeLeaf);
    const probe=app.viewRegistry.getViewCreatorByType(type)(probeLeaf);
    instrumentPrototype(Object.getPrototypeOf(probe));
    probe.unload();probe.containerEl.remove();
    await probeLeaf.detach();ownedLeaves.delete(probeLeaf);
    if(live)instrumentPrototype(Object.getPrototypeOf(live));
    observer = new PerformanceObserver(list=>{if(sample)for(const e of list.getEntries())if(e.startTime+e.duration>sample.start)sample.longTasks.push({at:e.startTime-sample.start,ms:e.duration,overlapMs:Math.min(e.duration,e.startTime+e.duration-sample.start)});});
    observer.observe({entryTypes:['longtask']});
    const school = plugin.savedPreviewGalleries.find(r=>r.name==='School|Files');
    const house = plugin.savedPreviewGalleries.find(r=>r.name==='House');
    const scenarios = options.scenarios || ['regular-search','regular-empty','House','School|Files'];
    for (const scenario of scenarios) for (const destination of options.destinations || ['tab','current']) {
      const count=options.count ?? 10;
      for(let trial=-(options.warmups??0);trial<count;trial++) {
        if (destination==='current') {
          const source=workspace.getMostRecentLeaf(),parent=source?.parent;
          const scratch=parent?workspace.createLeafInParent(parent,parent.children.indexOf(source)+1):workspace.getLeaf('tab');
          if(protectedLeaves.has(scratch))throw new Error('Scratch tab reused a pre-existing leaf');
          ownedLeaves.add(scratch);
          await scratch.setViewState({type:'empty',active:true}); await workspace.revealLeaf(scratch);
        }
        plugin.galleryLastSearchQuery = scenario==='regular-empty' ? '' : originalQuery;
        if(document.visibilityState!=='visible')throw new Error('Keep Obsidian visible for paint measurements');
        sample = {scenario,destination,trial,warmup:trial<0,visibilityAtStart:document.visibilityState,session:options.session||'warm',start:performance.now(),stages:{},events:[],longTasks:[],frameGaps:[]};
        const current=sample;
        let profiler;
        const post=(method)=>profiler.sendCommand(method);
        if(options.profile){profiler=require('electron').remote.getCurrentWebContents().debugger;profiler.attach('1.3');activeProfiler=profiler;await post('Profiler.enable');await post('Performance.enable');current.rendererMetricsBefore=(await post('Performance.getMetrics')).metrics;await post('Profiler.start');}
        let previous=current.start, raf;
        const frames=now=>{if(sample!==current)return;current.frameGaps.push(now-previous);previous=now;raf=requestAnimationFrame(frames);}; raf=requestAnimationFrame(frames);
        const id=scenario==='House'?house?.id:scenario==='School|Files'?school?.id:null;
        if ((scenario==='House'||scenario==='School|Files')&&!id) throw new Error(`Missing saved gallery ${scenario}`);
        current.fixtureQuery=options.queries?.[scenario] ?? (scenario==='regular-empty'?'':scenario==='regular-search'?originalQuery:(scenario==='House'?house:school)?.searchQuery);
        const opening=plugin.openSavedPreviewGallery(id,destination).then(()=>{current.commandPromiseMs=performance.now()-current.start;});
        let view;
        let lastSignature='', stableSince=performance.now(), pendingPaint=false;
        const limit=current.start+15000;
        while(performance.now()<limit) {
          await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0)));
          const now=performance.now();
          if(document.visibilityState!=='visible'){current.invalidVisibility=true;break;}
          view=current.view;
          if(!view)continue;
          const grid=view._galleryGridEl, virtual=view._virtualGallery;
          if (view.searchEditorView?.dom?.isConnected && current.shellMs==null)current.shellMs=now-current.start;
          if(virtual?.index) {
            const {top,height}=virtual.bounds();
            const visible=virtual.index.query(top,top+height);
            const mounted=visible.filter(r=>virtual.mounted.has(r.key));
            const withContent=mounted.filter(r=>virtual.mounted.get(r.key).card.querySelector('.canvas-preview-body'));
            if(withContent.length&&current.firstCardsMs==null)current.firstCardsMs=now-current.start;
            if(visible.length && mounted.length===visible.length && withContent.length===visible.length && current.viewportMs==null)current.viewportMs=now-current.start;
            const pendingChildren=[...virtual.mounted.values()].some(e=>e.card._galleryChildTimer!=null);
            const signature=JSON.stringify([pendingChildren,view._galleryTextMeasureFrame!=null,view.renderId,virtual.generation,virtual.packing,virtual.records.length,virtual.mounted.size,grid.style.height,visible.map(r=>[r.key,r.rect])]);
            if(signature!==lastSignature){lastSignature=signature;stableSince=now;}
            if(!virtual.packing&&!pendingChildren&&view._galleryTextMeasureFrame==null&&now-stableSince>=150&&(current.viewportMs!=null||virtual.records.length===0)) {
              current.settledMs=stableSince-current.start;current.emptyReadyMs=virtual.records.length?undefined:current.settledMs;current.records=virtual.records.length;current.width=grid.clientWidth;current.paneHeight=virtual.scrollRoot.clientHeight;
              current.virtualStats={...virtual.stats,windowMs:undefined,repacks:virtual.generation};
              if(options.captureGeometry)current.sizes=virtual.records.map(r=>view.virtualGallerySize(r));
              current.signature=createHash('sha256').update(JSON.stringify(virtual.records.map(r=>({key:r.key,target:r.descriptor.target,kind:r.kind,rect:r.rect,mediaInfo:r.mediaInfo,sortData:r.sortData})))).digest('hex');
              // Compare stable semantic/order data separately from async measured text heights.
              current.orderSignature=createHash('sha256').update(JSON.stringify(virtual.records.map(r=>({key:r.key,target:r.descriptor.target,kind:r.kind})))).digest('hex');
              break;
            }
          }
        }
        await opening;
        if(!view)throw new Error('No instrumented gallery opened');
        if(!current.settledMs)current.timeout=true;
        if(profiler){
          const {profile}=await post('Profiler.stop');
          const metrics=(await post('Performance.getMetrics')).metrics,before=new Map(current.rendererMetricsBefore.map(row=>[row.name,row.value]));
          current.rendererMetricDeltas=Object.fromEntries(metrics.filter(row=>['LayoutCount','RecalcStyleCount','LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration','JSHeapUsedSize','Nodes'].includes(row.name)).map(row=>[row.name,row.value-(before.get(row.name)||0)]));
          delete current.rendererMetricsBefore;profiler.detach();activeProfiler=null;
          const byId=new Map(profile.nodes.map(n=>[n.id,n])),totals=new Map();
          profile.samples.forEach((id,i)=>{const n=byId.get(id),c=n.callFrame,key=`${c.functionName} (${c.url}:${c.lineNumber+1})`;totals.set(key,(totals.get(key)||0)+profile.timeDeltas[i]/1000);});
          current.cpuTop=[...totals].sort((a,b)=>b[1]-a[1]).slice(0,30);
        }
        current.maxFrameGapMs=Math.max(0,...current.frameGaps);delete current.frameGaps;
        delete current.view; delete current.leaf; delete current.start;
        cancelAnimationFrame(raf);
        sample=null;
        (trial<0?warmups:samples).push(current);
        fs.writeFileSync('/tmp/gallery-opening-progress.json', JSON.stringify(samples,null,2));
        await view.leaf.detach(); ownedLeaves.delete(view.leaf);
        await new Promise(r=>setTimeout(r,60));
      }
    }
  } catch (error) {
    fs.writeFileSync('/tmp/gallery-opening-error.json', JSON.stringify({error:String(error),stack:error?.stack,sample:sample && {...sample,view:undefined,leaf:undefined},samples}, null, 2));
    throw error;
  } finally {
    sample=null;observer?.disconnect();if(activeProfiler?.isAttached())activeProfiler.detach();
    for(const leaf of ownedLeaves)await leaf.detach();
    for(const undo of restore.reverse())undo();
    plugin.galleryLastSearchQuery=originalQuery;plugin.galleryCardAddedAt=originalAddedAt;
    if(originalLeaf?.parent)await workspace.revealLeaf(originalLeaf);
    if(JSON.stringify(plugin.savedPreviewGalleries)!==definitionsBefore)throw new Error('Saved gallery definitions changed');
    if(fs.readFileSync(path.join(root,'data.json'),'utf8')!==settingsBefore)throw new Error('Plugin settings file changed');
  }
  const percentile=(values,p)=>{const a=values.filter(Number.isFinite).sort((a,b)=>a-b);return a[Math.max(0,Math.ceil(a.length*p)-1)];};
  return {styleCopies:document.querySelectorAll('#tagstudio-draggable-styles').length,viewport:{width:document.defaultView.innerWidth,height:document.defaultView.innerHeight,devicePixelRatio:document.defaultView.devicePixelRatio,rootFont:document.defaultView.getComputedStyle(document.documentElement).fontSize},note:'Real Obsidian commands/renderers. rAF + timer observes a paint opportunity, not physical scanout. Settings writes suppressed. Fresh session means plugin module caches, not OS disk cache.',layoutBefore,bundleSha256:createHash('sha256').update(fs.readFileSync(path.join(root,'main.js'))).digest('hex'),entries:plugin.db.data.entries.length,warmups,samples,
    summary: [...new Set(samples.map(s=>s.scenario+'/'+s.destination))].map(key=>{const rows=samples.filter(s=>s.scenario+'/'+s.destination===key);return {scenario:key,count:rows.length,records:rows[0]?.records,firstMedianMs:percentile(rows.map(s=>s.firstCardsMs),.5),firstP95Ms:percentile(rows.map(s=>s.firstCardsMs),.95),viewportMedianMs:percentile(rows.map(s=>s.viewportMs),.5),settledMedianMs:percentile(rows.map(s=>s.settledMs),.5),emptyReadyMedianMs:percentile(rows.map(s=>s.emptyReadyMs),.5),maxTaskMs:Math.max(0,...rows.flatMap(s=>s.longTasks.map(t=>t.ms))),maxFrameGapMs:Math.max(...rows.map(s=>s.maxFrameGapMs))};})};
};
if(require.main===module)(async()=>{
 const {execFile}=require('node:child_process'),{promisify}=require('node:util');
 const options=JSON.parse(process.env.GALLERY_OPEN_OPTIONS||'{}');
 const code=`(()=>{delete require('node:module')._cache[${JSON.stringify(__filename)}];return require(${JSON.stringify(__filename)}).run(app,${JSON.stringify(options)}).then(r=>JSON.stringify(r)).catch(e=>JSON.stringify({error:String(e),stack:e?.stack}));})()`;
 const {stdout}=await promisify(execFile)('/opt/homebrew/bin/obsidian',['vault=SharedVault','eval',`code=${code}`],{timeout:240000,maxBuffer:16*1024*1024});
 const match=stdout.match(/=> (\{.*\})/s);if(!match)throw new Error(stdout);
 const result=JSON.parse(match[1]);if(result.error)throw new Error(result.error+'\n'+result.stack);
 const output=process.argv[2];if(output)fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify({...result,samples:undefined,warmups:undefined,layoutBefore:undefined},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
