// Exercise the real settings method with an in-memory serialization sink.
// No disk writes. Measures construction/JSON cost, not storage I/O latency.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname, '../..');
exports.run=async app=>{
  const plugin=app.plugins.plugins['canvas-filter'];
  const descriptor=Object.getOwnPropertyDescriptor(plugin,'saveData'),before=fs.readFileSync(path.join(root,'data.json'));
  const definitions=JSON.stringify(plugin.savedPreviewGalleries),samples=[];
  const saveSettings=Object.getPrototypeOf(plugin).saveSettings;
  let current;
  plugin.saveData=async data=>{const t=performance.now(),serialized=JSON.stringify(data,null,2);current.serializationMs=performance.now()-t;current.bytes=Buffer.byteLength(serialized);};
  try{
    for(let trial=0;trial<10;trial++){
      current={trial};const t=performance.now();await saveSettings.call(plugin);current.totalMs=performance.now()-t;samples.push(current);
    }
  }finally{
    if(descriptor)Object.defineProperty(plugin,'saveData',descriptor);else delete plugin.saveData;
  }
  if(!before.equals(fs.readFileSync(path.join(root,'data.json')))||definitions!==JSON.stringify(plugin.savedPreviewGalleries))throw new Error('Diagnostic unexpectedly changed settings');
  return {note:'Direct real saveSettings body plus JSON serialization into memory. No disk I/O or history-wrapper cost is measured.',samples};
};
