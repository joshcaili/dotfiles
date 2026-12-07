const fs=require('node:fs');
function percentile(values,p){const rows=values.filter(Number.isFinite).sort((a,b)=>a-b);return rows[Math.max(0,Math.ceil(rows.length*p)-1)];}
function summarize(samples){
  return [...new Set(samples.map(row=>`${row.scenario}/${row.destination}`))].map(key=>{
    const rows=samples.filter(row=>`${row.scenario}/${row.destination}`===key);
    const metrics={};
    for(const name of ['shellMs','commandPromiseMs','firstCardsMs','viewportMs','settledMs','emptyReadyMs','maxFrameGapMs']){
      const values=rows.map(row=>row[name]);
      metrics[name]={median:percentile(values,.5),p95:percentile(values,.95)};
    }
    return {scenario:key,count:rows.length,invalid:rows.filter(row=>row.timeout||row.invalidVisibility).length,
      records:[...new Set(rows.map(row=>row.records))],orderSignatures:[...new Set(rows.map(row=>row.orderSignature))],
      metrics,maxTaskMs:Math.max(0,...rows.flatMap(row=>row.longTasks.map(task=>task.ms))),
      maxOverlapMs:Math.max(0,...rows.flatMap(row=>row.longTasks.map(task=>task.overlapMs??task.ms))),
      longTaskCount:rows.reduce((n,row)=>n+row.longTasks.length,0),
      renderCalls:[...new Set(rows.map(row=>row.stages.renderGallery?.calls))]};
  });
}
function compare(before,after){
  const original=summarize(before),updated=summarize(after);
  return {before:original,after:updated,orderedCatalogParity:updated.every(row=>{
    const old=original.find(value=>value.scenario===row.scenario);
    return old&&JSON.stringify(old.records)===JSON.stringify(row.records)&&JSON.stringify(old.orderSignatures)===JSON.stringify(row.orderSignatures);
  })};
}
module.exports={percentile,summarize,compare};
if(require.main===module){
  const read=file=>{const value=JSON.parse(fs.readFileSync(file));return Array.isArray(value)?value:value.samples;};
  const result=compare(read(process.argv[2]),read(process.argv[3]));
  if(process.argv[4])fs.writeFileSync(process.argv[4],JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result,null,2));
}
