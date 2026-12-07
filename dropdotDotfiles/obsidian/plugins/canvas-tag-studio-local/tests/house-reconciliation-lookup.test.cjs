const { loadSource, controllerMethods, pluginMethods } = require('./helpers/load-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHouseFolderPathLookup,entryForFolder} = require('../src/domain/services/house/house-folder-sync-service.js');
const entry = (id, path) => ({id,canvas_path:'__tagstudio_vault_file__',node_id:'',properties:{node_file:path}});
function frozen(entries) {
  entries.forEach(e => {Object.freeze(e.properties);Object.freeze(e);});
  return Object.freeze({entries:Object.freeze(entries)});
}
test('reconciliation lookup retains normalized first-match rules and rebuilds after frozen projection replacement',()=>{
  const first=entry('first','House\\shelf'),duplicate=entry('duplicate','House/shelf');
  const db={data:frozen([first,duplicate,entry('other','House/other')])};
  const lookup=createHouseFolderPathLookup(db);
  for(const path of ['House/shelf','House\\shelf','House/other','House/missing',''])assert.equal(lookup(path),entryForFolder(db,path));
  db.data=frozen([entry('moved','House/new'),duplicate]);
  assert.equal(lookup('House/shelf'),duplicate);
  assert.equal(lookup('House/new').id,'moved');
  assert.equal(lookup('House/other'),null);
});
test('mutable JSON fallback and shallow-frozen records retain in-place path changes',()=>{
  for(const shallow of [false,true]){
    const item=entry('item','House/old');
    const data={entries:[item]};
    if(shallow){Object.freeze(data.entries);Object.freeze(data);}
    const db={data},lookup=createHouseFolderPathLookup(db);
    assert.equal(lookup('House/old'),item);
    item.properties.node_file='House/new';
    assert.equal(lookup('House/old'),null);
    assert.equal(lookup('House/new'),item);
  }
});
test('frozen reconciliation indexes Entry paths once rather than scanning for each folder',()=>{
  let reads=0;
  const entries=Array.from({length:500},(_,i)=>({id:String(i),properties:Object.freeze({get node_file(){reads++;return `House/${i}`;}})}));
  const db={data:frozen(entries)},lookup=createHouseFolderPathLookup(db);
  for(let pass=0;pass<3;pass++)for(let i=0;i<entries.length;i++)assert.equal(lookup(`House/${i}`),entries[i]);
  assert.equal(reads,entries.length);
});

const fs=require('node:fs'),vm=require('node:vm');
for(const scenario of ['unchanged','committed','filesChanged','mutable','frozenJson','partial'])test(`startup gallery refresh: ${scenario}`,async()=>{
  let timer,refreshes=0;
  const projection=scenario==='mutable'?{}:Object.freeze({});
  const host=pluginMethods(['scheduleHouseStartupReconciliation'], { globals: {setTimeout(fn){timer=fn;return 1;}} });
  Object.assign(host,{db:{enabled:true,data:projection,fallbackMode:['mutable','frozenJson'].includes(scenario)?'json':'ladybugdb'},scheduleGalleryRefresh(){refreshes++;},async reconcileHouseImageEntriesAtStartup(){
    if(scenario==='committed')this.db.data=Object.freeze({});
    return {ok:scenario!=='partial',created:scenario==='filesChanged'?[{}]:[],deleted:[],relocations:[]};
  }});
  host.scheduleHouseStartupReconciliation();timer();await host._houseStartupReconcilePromise;
  assert.equal(refreshes,scenario==='unchanged'?0:1);
});
