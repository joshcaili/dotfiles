const { loadBaselineSource } = require("../helpers/load-baseline.cjs");
// Same frozen live DB projection and vault on both sides. Writes are blocked;
// run only after startup reconciliation is idle. Used to attribute fresh-open
// interference without changing any House records or files.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname, '../..');
exports.run=async app=>{
  const plugin=app.plugins.plugins['canvas-filter'];
  if(plugin._houseStartupReconcilePromise||plugin._houseStartupReconcileTimer)throw new Error('Wait for startup reconciliation to finish');
  const data=plugin.db.data;
  const blocked=()=>{throw new Error('Diagnostic forbids database/filesystem writes');};
  const db=new Proxy({data,getFullGraphState:()=>data.full_graph},{get:(target,key)=>key in target?target[key]:blocked});
  const vault=new Proxy(app.vault,{get(target,key){
    if(['create','createBinary','delete','rename','modify','modifyBinary','trash','process','createFolder'].includes(key)||key==='adapter')return blocked;
    const value=target[key];return typeof value==='function'?value.bind(target):value;
  }});
  const file=path.join(root,'src/domain/services/house/house-folder-sync-service.js');
  const compile=source=>{const m=new Module(file);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m._compile(source,file);return m.exports;};
  const versions={before:loadBaselineSource(fs.readFileSync(path.join(root,'benchmarks/fixtures/gallery-opening-baseline/house-folder-sync-service.js'),'utf8'), 'src/domain/services/house-folder-sync-service.js'),after:compile(fs.readFileSync(file,'utf8'))};
  const samples=[];let expected;
  for(let trial=0;trial<3;trial++)for(const [mode,service]of Object.entries(versions)){
    const start=performance.now();
    const result=await service.reconcileHouseFolderTree({vault,db,housePath:plugin.housePath,iconsPath:plugin.iconsPath||'icons'});
    const ms=performance.now()-start;
    assert.equal(result.created?.length||0,0,'Read-only fixture must not create entries');
    assert.equal(result.deleted?.length||0,0,'Read-only fixture must not delete entries');
    assert.ok(!(result.failed||[]).some(row=>String(row.error).includes('Diagnostic forbids')),'Fixture attempted a write');
    const signature=createHash('sha256').update(JSON.stringify(result)).digest('hex');
    expected ||= signature;assert.equal(signature,expected,'Reconciliation output parity');
    samples.push({mode,trial,ms,scanned:result.scanned,created:result.created?.length,deleted:result.deleted?.length,failed:result.failed?.length,signature});
  }
  assert.equal(plugin.db.data,data,'Live database projection changed during diagnostic');
  return {note:'Read-only same-projection reconciliation against the live vault; no gallery rendering. Writes are blocked.',entries:data.entries.length,deepFrozen:Object.isFrozen(data),samples};
};
