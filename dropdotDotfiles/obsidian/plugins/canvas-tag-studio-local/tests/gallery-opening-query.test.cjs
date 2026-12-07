const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {loadSource} = require('./helpers/load-source.cjs');
const {evaluateEntryQuery,evaluateEntryQueryAsync} = require('../src/domain/services/query-language.js');
function fixture(count=80){
  return {entries:Array.from({length:count},(_,i)=>({id:String(i),name:`item ${i}`,canvas_path:'a.canvas',node_id:String(i>>1)})),
    tags:[{id:'green',name:'green'},{id:'red',name:'red'}],
    tag_entries:Array.from({length:count},(_,i)=>({entry_id:String(i),tag_id:i%2?'red':'green'})),
    full_graph:{nodes:[],edges:Array.from({length:count-1},(_,i)=>({id:`edge${i}`,source_id:String(i),target_id:String(i+1),relation_type:'contains'}))}};
}
test('cooperative and synchronous searches retain ordered results, alias subtraction, paths and cycles',async()=>{
  const data=fixture();data.full_graph.edges.push({id:'cycle',source_id:'79',target_id:'0',relation_type:'contains'});
  const options={projectLabeledNodes:true,entryResultKey:e=>e.node_id};
  for(const q of [':Tag{name:green}','-:Tag{name:red}',':Tag{name:green} and -:Tag{name:red}','item',':Entry{name:"item 2"}',':Entry{} -contains-> :Entry{}','{name:green} or {name:red}']){
    assert.deepEqual((await evaluateEntryQueryAsync(data,q,options)).map(e=>e.id),evaluateEntryQuery(data,q,options).map(e=>e.id),q);
  }
});
test('a large individual lineage yields to UI tasks and can be abandoned between slices',async()=>{
  const data=fixture(500);let pauses=0;
  const result=await evaluateEntryQueryAsync(data,'{name:*}',{projectLabeledNodes:true,yieldTask:async()=>{pauses++;},isCurrent:()=>pauses<4});
  assert.equal(result,null);assert.equal(pauses,4);
  const controller=new AbortController();controller.abort();
  assert.equal(await evaluateEntryQueryAsync(data,'item',{signal:controller.signal}),null);
});
test('startup runs only when both hosts are mounted, in either mounting order, once per host pair',()=>{
  const source=fs.readFileSync(require.resolve('../src/views/CardGalleryView.js'),'utf8');
  const method=source.match(/^    startMountedGallery\([^\n]*\) \{[\s\S]*?^    \}/m)[0];
  for(const searchFirst of [true,false])for(const query of ['',':Tag{name:green}']){
    const host=vm.runInNewContext(`({${method}})`);let searches=0,renders=0;
    Object.assign(host,{submitQuery(){searches++;},renderGallery(){renders++;}});
    const editor={state:{doc:{toString:()=>query}}},grid={isConnected:true};
    host[searchFirst?'searchEditorView':'gridContainer']=searchFirst?editor:grid;host.startMountedGallery();
    assert.equal(searches+renders,0);
    host[searchFirst?'gridContainer':'searchEditorView']=searchFirst?grid:editor;
    host.startMountedGallery();host.startMountedGallery();
    assert.equal(searches,query?1:0);assert.equal(renders,query?0:1);
    host.gridContainer={isConnected:true};host.startMountedGallery();assert.equal(searches+renders,2);
  }
});

test('superseded/closed gallery queries cannot publish, and database replacement retries from fresh data',async()=>{
  const jobs=[];let renders=0;
  const {CardGalleryView}=loadSource('src/views/CardGalleryView.js',{mocks:{
    'src/domain/services/query-language.js':{
      ...require('../src/domain/services/query-language.js'),
      evaluateEntryQueryAsync(data,ast,options){return new Promise(resolve=>jobs.push({data,ast,options,resolve}));}
    },
    'src/domain/services/full-graph-entry-search.js':{connectedEntryToGalleryHit:e=>e}
  }});
  const host=Object.create(CardGalleryView.prototype);
  Object.assign(host,{plugin:{db:{data:{}}},_searchRequestId:0,renderGallery(){renders++;}});
  let text='old';const editor={state:{doc:{toString:()=>text}}};
  const a=host.submitQuery(editor);text='new node:(fresh)';const b=host.submitQuery(editor);
  assert.equal(jobs[0].options.isCurrent(),false);
  jobs[0].resolve([{canvas_path:'a',node_id:'old'}]);await a;assert.equal(renders,0);
  jobs[1].resolve([{canvas_path:'a',node_id:'new'}]);await b;assert.equal(renders,1);
  assert.deepEqual([...host.activeSearchHits.get('a')],['new']);
  assert.deepEqual(host.activeNodeSearchClauses,[{terms:['fresh'],exact:false}]);
  const c=host.submitQuery(editor);host.plugin.db.data={};jobs[2].resolve(null);await c;
  assert.equal(jobs.length,4);assert.equal(jobs[3].data,host.plugin.db.data);
  jobs[3].resolve([{canvas_path:'b',node_id:'fresh'}]);await new Promise(setImmediate);
  assert.equal(renders,2);assert.deepEqual([...host.activeSearchHits.get('b')],['fresh']);
  const d=host.submitQuery(editor);host._searchRequestId++;jobs[4].resolve(null);await d;assert.equal(renders,2);
});
