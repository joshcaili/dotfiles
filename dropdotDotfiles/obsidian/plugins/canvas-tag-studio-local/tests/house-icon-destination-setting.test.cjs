const test = require('node:test');
const assert = require('node:assert/strict');
const {validateHouseIconDestination,saveHouseIconDestination} = require('../src/domain/services/house/house-icon-destination-setting.js');
function fixture(){
 const paths=['House','House/room/0newitems','House/room/duplicate','House/other/duplicate'];
 const entries=paths.map((path,i)=>({id:String(i),canvas_path:'__tagstudio_vault_file__',node_type:'folder',node_id:'',properties:{node_file:path}}));
 const folders=new Map(paths.map(path=>[path,{path,children:[]}]));
 return {housePath:'House',newHouseIconDestinationName:'0newitems',db:{data:{entries}},app:{vault:{getAbstractFileByPath:path=>folders.get(path)}},saves:0,async saveSettings(){this.saves++;}};
}
test('valid destination resolves, trims and saves',async()=>{const p=fixture();const result=await saveHouseIconDestination(p,'  0newitems  ');assert.equal(result.destinationPath,'House/room/0newitems');assert.equal(p.newHouseIconDestinationName,'0newitems');assert.equal(p.saves,1);});
test('missing, ambiguous and path values never persist',async()=>{for(const value of ['icons','duplicate','House/room/0newitems','room\\0newitems']){const p=fixture();const r=await saveHouseIconDestination(p,value);assert.equal(r.ok,false);assert.ok(r.message.length);assert.equal(p.newHouseIconDestinationName,'0newitems');assert.equal(p.saves,0);}});
test('blank uses House root',async()=>{const p=fixture();assert.equal((await saveHouseIconDestination(p,'')).destinationPath,'House');assert.equal(p.newHouseIconDestinationName,'');});
test('unmanaged folder rejected',()=>{const p=fixture();p.db.data.entries=p.db.data.entries.filter(e=>e.properties.node_file!=='House/room/0newitems');assert.equal(validateHouseIconDestination(p,'0newitems').ok,false);});
test('missing root rejected',()=>{const p=fixture();p.housePath='Missing';assert.equal(validateHouseIconDestination(p,'').ok,false);});
test('failed save restores previous setting',async()=>{const p=fixture();p.saveSettings=async()=>{throw Error('write failed')};await assert.rejects(saveHouseIconDestination(p,''),/write failed/);assert.equal(p.newHouseIconDestinationName,'0newitems');});
